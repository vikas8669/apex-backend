import type { AuthenticatedActor } from '../middleware/auth.middleware';
import { assertTeacherAssignedClassAndSubject } from '../middleware/rbac.middleware';
import {
  ClassBatchModel,
  EnrollmentModel,
  type ClassAttendanceMode,
} from '../models/academic.model';
import {
  AttendanceRecordModel,
  AttendanceSessionModel,
  type AttendanceMethod,
  type AttendanceSessionMode,
  type AttendanceStatus,
} from '../models/attendance.model';
import {
  InstituteModel,
  type AttendanceGeofenceConfig,
} from '../models/institute.model';
import { UserModel } from '../models/user.model';
import { AppError } from '../utils/app-error';
import {
  computeQrWindowStep,
  deriveRotatingQrToken,
  generateRandomTokenHex,
  sha256Hex,
  timingSafeEqualHex,
} from '../utils/crypto';
import { getTodayIstCalendarDate } from '../utils/date-time';
import { evaluateGeofenceLocation } from '../utils/geo';
import { parsePagination } from '../utils/pagination';
import { recordAuditLog } from './audit.service';
import type { RequestTraceContext } from './auth.service';
import { findApprovedHolidaysForClassOnDate } from './holiday.service';

const QR_REPLAY_GRACE_MS = 5_000;

function verifyRotatingQrToken(params: {
  readonly qrSecret: string;
  readonly sessionId: string;
  readonly presentedToken: string;
  readonly rotationSeconds: number;
  readonly nowMs?: number;
}): { readonly valid: boolean; readonly matchedStep: number | null } {
  const nowMs = params.nowMs ?? Date.now();
  const safeRot = Math.max(10, params.rotationSeconds);
  const currentStep = computeQrWindowStep(safeRot, nowMs);
  // Normalize case so mobile keyboard auto-capitalization does not break hex HMAC tokens.
  const tokenNormalized = params.presentedToken.trim().toLowerCase();

  const expectedCurrent = deriveRotatingQrToken({
    secret: params.qrSecret,
    sessionId: params.sessionId,
    windowStep: currentStep,
  });

  if (
    tokenNormalized.length === expectedCurrent.length &&
    timingSafeEqualHex(
      Buffer.from(tokenNormalized, 'utf8').toString('hex'),
      Buffer.from(expectedCurrent, 'utf8').toString('hex'),
    )
  ) {
    return { valid: true, matchedStep: currentStep };
  }

  // Allow narrow boundary grace only inside the first 5 seconds of a rotation tick.
  const msIntoCurrentStep = nowMs - currentStep * safeRot * 1000;
  if (msIntoCurrentStep <= QR_REPLAY_GRACE_MS && currentStep > 0) {
    const expectedPrev = deriveRotatingQrToken({
      secret: params.qrSecret,
      sessionId: params.sessionId,
      windowStep: currentStep - 1,
    });
    if (
      tokenNormalized.length === expectedPrev.length &&
      timingSafeEqualHex(
        Buffer.from(tokenNormalized, 'utf8').toString('hex'),
        Buffer.from(expectedPrev, 'utf8').toString('hex'),
      )
    ) {
      return { valid: true, matchedStep: currentStep - 1 };
    }
  }

  return { valid: false, matchedStep: null };
}

export async function getAttendanceGeofenceConfig(actor: AuthenticatedActor) {
  if (
    actor.role !== 'admin' &&
    actor.role !== 'teacher' &&
    actor.role !== 'student' &&
    actor.role !== 'parent'
  ) {
    throw AppError.forbidden('Unauthorized to inspect campus geofence configuration.');
  }

  const institute = await InstituteModel.findById(actor.instituteId)
    .select('attendanceGeofence name')
    .lean();

  if (!institute) {
    throw AppError.notFound('Institute record not found.');
  }

  return {
    instituteId: actor.instituteId,
    instituteName: institute.name,
    attendanceGeofence: institute.attendanceGeofence,
  };
}

export async function updateAttendanceGeofenceConfig(
  actor: AuthenticatedActor,
  input: AttendanceGeofenceConfig,
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden(
      'Only administrators can configure campus geofence coordinates and radius.',
    );
  }

  if (input.lateCutoffMinutes > input.attendanceWindowMinutes) {
    throw AppError.validation(
      'lateCutoffMinutes cannot exceed attendanceWindowMinutes.',
    );
  }

  const updated = await InstituteModel.findByIdAndUpdate(
    actor.instituteId,
    { $set: { attendanceGeofence: input } },
    { new: true },
  )
    .select('attendanceGeofence')
    .lean();

  if (!updated) {
    throw AppError.notFound('Institute record not found.');
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'ATTENDANCE',
    action: 'ATTENDANCE_GEOFENCE_UPDATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'Institute',
    targetEntityId: actor.instituteId,
    nextState: input,
    reason: 'Administrator updated campus geolocation attendance settings.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated.attendanceGeofence;
}

const ALL_ATTENDANCE_MODES: readonly ClassAttendanceMode[] = [
  'MANUAL',
  'QR',
  'CODE',
  'LOCATION',
  'QR_LOCATION',
];

function verifyStudentQrForSession(params: {
  readonly sessionId: string;
  readonly qrSecret: string | null;
  readonly qrRotationSeconds: number;
  readonly qrToken?: string;
  readonly verificationCode?: string;
}): number | null {
  const token = params.qrToken ?? params.verificationCode;
  if (!token || !params.qrSecret) {
    throw AppError.validation('Dynamic rotating QR token is required.');
  }
  const check = verifyRotatingQrToken({
    qrSecret: params.qrSecret,
    sessionId: params.sessionId,
    presentedToken: token,
    rotationSeconds: params.qrRotationSeconds || 30,
  });
  if (!check.valid) {
    throw AppError.validation('QR token is invalid or expired (30s rotation).');
  }
  return check.matchedStep;
}

async function verifyStudentLocationForSession(params: {
  readonly instituteId: string;
  readonly openedAt: Date;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly accuracyMeters?: number;
  readonly baseNote: string;
  readonly qrLateAfterMinutes?: number;
}): Promise<{
  readonly distanceMeters: number;
  readonly accuracyMeters: number | null;
  readonly status: AttendanceStatus;
  readonly note: string;
}> {
  if (params.latitude === undefined || params.longitude === undefined) {
    throw AppError.validation(
      'Latitude and longitude coordinates are required for location attendance.',
    );
  }

  const institute = await InstituteModel.findById(params.instituteId)
    .select('attendanceGeofence')
    .lean();
  const geo = institute?.attendanceGeofence;
  if (
    !geo ||
    !geo.enabled ||
    geo.latitude === null ||
    geo.longitude === null
  ) {
    throw AppError.conflict(
      'Institute geofence coordinates are not configured or enabled.',
    );
  }

  const windowEndMs =
    params.openedAt.getTime() + geo.attendanceWindowMinutes * 60_000;
  if (Date.now() > windowEndMs) {
    throw AppError.conflict('Location attendance window has closed.');
  }

  const evaluation = evaluateGeofenceLocation({
    targetLat: geo.latitude,
    targetLon: geo.longitude,
    submittedLat: params.latitude,
    submittedLon: params.longitude,
    accuracyMeters: params.accuracyMeters,
    allowedRadiusMeters: geo.allowedRadiusMeters,
    uncertainBufferMeters: geo.uncertainBufferMeters,
  });

  if (evaluation.outcome === 'OUT_OF_RANGE') {
    throw AppError.validation(evaluation.reason);
  }
  if (evaluation.outcome === 'UNCERTAIN') {
    return {
      distanceMeters: evaluation.distanceMeters,
      accuracyMeters: params.accuracyMeters ?? null,
      status: 'PENDING_REVIEW',
      note: params.baseNote
        ? `${params.baseNote} | ${evaluation.reason}`
        : evaluation.reason,
    };
  }

  const effectiveLateCutoff =
    params.qrLateAfterMinutes !== undefined
      ? Math.min(params.qrLateAfterMinutes, geo.lateCutoffMinutes)
      : geo.lateCutoffMinutes;
  const isLate =
    Date.now() > params.openedAt.getTime() + effectiveLateCutoff * 60_000;
  return {
    distanceMeters: evaluation.distanceMeters,
    accuracyMeters: params.accuracyMeters ?? null,
    status: isLate ? 'LATE' : 'PRESENT',
    note: params.baseNote,
  };
}

export async function getClassAttendanceConfig(
  actor: AuthenticatedActor,
  classId: string,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden(
      'Only admins and assigned teachers can view class attendance policy.',
    );
  }

  const classBatch = await ClassBatchModel.findOne({
    _id: classId,
    instituteId: actor.instituteId,
  })
    .select(
      'classCode className batchCode batchName teacherIds enabledAttendanceModes defaultAttendanceMode',
    )
    .lean();

  if (!classBatch) {
    throw AppError.notFound('Class/batch was not found in institute.');
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    const effectiveAssigned = [
      ...(teacher?.assignedClassIds ?? []),
      ...(classBatch.teacherIds?.includes(actor.userId) ? [classId] : []),
    ];
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: effectiveAssigned,
      targetClassId: classId,
    });
  }

  const enabledModes = classBatch.enabledAttendanceModes?.length
    ? classBatch.enabledAttendanceModes
    : [...ALL_ATTENDANCE_MODES];

  return {
    classId: String(classBatch._id),
    classCode: classBatch.classCode,
    className: classBatch.className,
    batchCode: classBatch.batchCode,
    batchName: classBatch.batchName,
    enabledAttendanceModes: enabledModes,
    defaultAttendanceMode:
      classBatch.defaultAttendanceMode &&
      enabledModes.includes(classBatch.defaultAttendanceMode)
        ? classBatch.defaultAttendanceMode
        : enabledModes[0]!,
  };
}

export async function updateClassAttendanceConfig(
  actor: AuthenticatedActor,
  classId: string,
  input: {
    readonly enabledAttendanceModes: readonly ClassAttendanceMode[];
    readonly defaultAttendanceMode: ClassAttendanceMode;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden(
      'Only administrators can configure class attendance modes.',
    );
  }

  const uniqueModes = Array.from(new Set(input.enabledAttendanceModes));
  if (uniqueModes.length === 0) {
    throw AppError.validation('At least one attendance mode must be enabled.');
  }
  if (!uniqueModes.includes(input.defaultAttendanceMode)) {
    throw AppError.validation(
      'defaultAttendanceMode must be included in enabledAttendanceModes.',
    );
  }

  const existing = await ClassBatchModel.findOne({
    _id: classId,
    instituteId: actor.instituteId,
  })
    .select(
      'classCode className batchCode batchName enabledAttendanceModes defaultAttendanceMode',
    )
    .lean();

  if (!existing) {
    throw AppError.notFound('Class/batch was not found in institute.');
  }

  const updated = await ClassBatchModel.findOneAndUpdate(
    { _id: classId, instituteId: actor.instituteId },
    {
      $set: {
        enabledAttendanceModes: uniqueModes,
        defaultAttendanceMode: input.defaultAttendanceMode,
      },
    },
    { new: true },
  )
    .select(
      'classCode className batchCode batchName enabledAttendanceModes defaultAttendanceMode',
    )
    .lean();

  if (!updated) {
    throw AppError.notFound('Class/batch was not found in institute.');
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'ATTENDANCE',
    action: 'CLASS_ATTENDANCE_CONFIG_UPDATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'ClassBatch',
    targetEntityId: classId,
    previousState: {
      enabledAttendanceModes: existing.enabledAttendanceModes,
      defaultAttendanceMode: existing.defaultAttendanceMode,
    },
    nextState: {
      enabledAttendanceModes: updated.enabledAttendanceModes,
      defaultAttendanceMode: updated.defaultAttendanceMode,
    },
    reason: 'Administrator updated allowed attendance modes for class/batch.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return {
    classId: String(updated._id),
    classCode: updated.classCode,
    className: updated.className,
    batchCode: updated.batchCode,
    batchName: updated.batchName,
    enabledAttendanceModes: updated.enabledAttendanceModes,
    defaultAttendanceMode: updated.defaultAttendanceMode,
  };
}

export async function openAttendanceSession(
  actor: AuthenticatedActor,
  input: {
    readonly classId: string;
    readonly batchId?: string | null;
    readonly attendanceDate?: string;
    readonly mode: AttendanceSessionMode;
    readonly code?: string;
    readonly expiresInMinutes: number;
    readonly qrRotationSeconds?: number;
    readonly lateAfterMinutes?: number;
    readonly isSpecialHolidayClass?: boolean;
    readonly holidayOverrideReason?: string;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden(
      'Only admins and assigned teachers can open attendance sessions.',
    );
  }

  const classBatch = await ClassBatchModel.findOne({
    _id: input.classId,
    instituteId: actor.instituteId,
  })
    .select('teacherIds enabledAttendanceModes defaultAttendanceMode')
    .lean();

  if (!classBatch) {
    throw AppError.notFound('Target class/batch was not found in institute.');
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    const effectiveAssigned = [
      ...(teacher?.assignedClassIds ?? []),
      ...(classBatch.teacherIds?.includes(actor.userId) ? [input.classId] : []),
    ];
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: effectiveAssigned,
      targetClassId: input.classId,
    });
  }

  const enabledModes = classBatch.enabledAttendanceModes?.length
    ? classBatch.enabledAttendanceModes
    : [...ALL_ATTENDANCE_MODES];
  if (!enabledModes.includes(input.mode)) {
    throw AppError.forbidden(
      `Attendance mode "${input.mode}" is disabled for this class/batch. Permitted modes: ${enabledModes.join(', ')}.`,
    );
  }

  const attendanceDate = input.attendanceDate ?? getTodayIstCalendarDate();
  const holidayCheck = await findApprovedHolidaysForClassOnDate({
    instituteId: actor.instituteId,
    date: attendanceDate,
    classId: input.classId,
    batchId: input.batchId ?? null,
  });

  if (holidayCheck.hasFullDayHoliday) {
    if (!input.isSpecialHolidayClass) {
      throw AppError.conflict(
        `Attendance cannot be opened on ${attendanceDate} because it is an approved holiday. Authorize a special class to proceed without removing the holiday.`,
      );
    }
    if (!holidayCheck.allowsSpecialClass) {
      throw AppError.forbidden(
        `This approved holiday on ${attendanceDate} prohibits special class sessions.`,
      );
    }
    if (!input.holidayOverrideReason || input.holidayOverrideReason.trim().length < 3) {
      throw AppError.validation(
        'A holidayOverrideReason (at least 3 characters) is required to run an authorized special class on a holiday.',
      );
    }
  }

  if (input.mode === 'CODE' && !input.code) {
    throw AppError.validation('A verification code is required for CODE attendance.');
  }

  const qrRotationSeconds = input.qrRotationSeconds ?? 30;
  const usesRotatingQr = input.mode === 'QR' || input.mode === 'QR_LOCATION';
  const qrSecret = usesRotatingQr ? generateRandomTokenHex(32) : null;
  const verificationCodeHash = input.code
    ? sha256Hex(input.code.trim().toUpperCase())
    : null;
  const expiresAt =
    input.mode === 'MANUAL'
      ? null
      : new Date(Date.now() + input.expiresInMinutes * 60_000);

  const session = await AttendanceSessionModel.create({
    instituteId: actor.instituteId,
    classId: input.classId,
    batchId: input.batchId ?? null,
    teacherId: actor.userId,
    attendanceDate,
    mode: input.mode,
    verificationCodeHash,
    qrSecret,
    qrRotationSeconds,
    lateAfterMinutes: input.lateAfterMinutes ?? 15,
    qrExpiresAt: expiresAt,
    isSpecialHolidayClass: Boolean(input.isSpecialHolidayClass && holidayCheck.hasAnyHoliday),
    holidayOverrideReason: input.holidayOverrideReason ?? null,
    status: 'OPEN',
    openedAt: new Date(),
  });

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'ATTENDANCE',
    action: session.isSpecialHolidayClass
      ? 'ATTENDANCE_SPECIAL_HOLIDAY_SESSION_OPENED'
      : 'ATTENDANCE_SESSION_OPENED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'AttendanceSession',
    targetEntityId: String(session._id),
    nextState: {
      classId: input.classId,
      mode: input.mode,
      attendanceDate,
      isSpecialHolidayClass: session.isSpecialHolidayClass,
    },
    reason:
      input.holidayOverrideReason?.trim() || 'Attendance session opened cleanly.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  let initialQrPayload: {
    readonly qrToken: string;
    readonly qrRotationSeconds: number;
    readonly qrValidUntil: string;
  } | null = null;

  if (qrSecret) {
    const nowMs = Date.now();
    const step = computeQrWindowStep(qrRotationSeconds, nowMs);
    initialQrPayload = {
      qrToken: deriveRotatingQrToken({
        secret: qrSecret,
        sessionId: String(session._id),
        windowStep: step,
      }),
      qrRotationSeconds,
      qrValidUntil: new Date((step + 1) * qrRotationSeconds * 1000).toISOString(),
    };
  }

  return {
    id: String(session._id),
    instituteId: session.instituteId,
    classId: session.classId,
    batchId: session.batchId,
    teacherId: session.teacherId,
    attendanceDate: session.attendanceDate,
    mode: session.mode,
    isSpecialHolidayClass: session.isSpecialHolidayClass,
    lateAfterMinutes: session.lateAfterMinutes,
    qrExpiresAt: session.qrExpiresAt ? session.qrExpiresAt.toISOString() : null,
    status: session.status,
    openedAt: session.openedAt.toISOString(),
    ...(initialQrPayload ? { qr: initialQrPayload } : {}),
  };
}

export async function getRotatingQrTokenForSession(
  actor: AuthenticatedActor,
  sessionId: string,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden(
      'Students and parents cannot fetch live session QR tokens.',
    );
  }

  const session = await AttendanceSessionModel.findOne({
    _id: sessionId,
    instituteId: actor.instituteId,
  })
    .select('+qrSecret')
    .lean();

  if (!session) {
    throw AppError.notFound('Attendance session not found.');
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: session.classId,
    });
  }

  const supportsRotatingQr =
    session.mode === 'QR' || session.mode === 'QR_LOCATION';
  if (session.status !== 'OPEN' || !supportsRotatingQr || !session.qrSecret) {
    throw AppError.conflict('Dynamic QR is not active for this session.');
  }
  if (session.qrExpiresAt && session.qrExpiresAt.getTime() < Date.now()) {
    throw AppError.conflict('Attendance QR session window has expired.');
  }

  const nowMs = Date.now();
  const rotationSec = Math.max(10, session.qrRotationSeconds || 30);
  const step = computeQrWindowStep(rotationSec, nowMs);
  const qrToken = deriveRotatingQrToken({
    secret: session.qrSecret,
    sessionId: String(session._id),
    windowStep: step,
  });

  return {
    sessionId: String(session._id),
    qrToken,
    windowStep: step,
    rotationSeconds: rotationSec,
    validUntil: new Date((step + 1) * rotationSec * 1000).toISOString(),
    expiresInSeconds: Math.max(
      1,
      Math.ceil(((step + 1) * rotationSec * 1000 - nowMs) / 1000),
    ),
  };
}

export async function closeOrReopenAttendanceSession(
  actor: AuthenticatedActor,
  sessionId: string,
  action: 'CLOSE' | 'REOPEN',
  reason: string,
  trace?: RequestTraceContext,
) {
  if (action === 'REOPEN' && actor.role !== 'admin') {
    throw AppError.forbidden(
      'Only administrators can reopen a closed attendance session.',
    );
  }
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Unauthorized to modify attendance session state.');
  }

  const session = await AttendanceSessionModel.findOne({
    _id: sessionId,
    instituteId: actor.instituteId,
  });
  if (!session) {
    throw AppError.notFound('Attendance session not found.');
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: session.classId,
    });
  }

  const previousStatus = session.status;
  const nextStatus = action === 'CLOSE' ? 'CLOSED' : 'OPEN';
  const updated = await AttendanceSessionModel.findOneAndUpdate(
    { _id: sessionId, instituteId: actor.instituteId },
    {
      $set: {
        status: nextStatus,
        closedAt: action === 'CLOSE' ? new Date() : null,
        ...(action === 'REOPEN' ? { lastReopenedReason: reason } : {}),
      },
      ...(action === 'REOPEN' ? { $inc: { reopenCount: 1 } } : {}),
    },
    { new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'ATTENDANCE',
    action:
      action === 'CLOSE'
        ? 'ATTENDANCE_SESSION_CLOSED'
        : 'ATTENDANCE_SESSION_REOPENED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'AttendanceSession',
    targetEntityId: sessionId,
    previousState: { status: previousStatus },
    nextState: { status: nextStatus },
    reason,
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated;
}

export async function markAttendance(
  actor: AuthenticatedActor,
  input: {
    readonly sessionId: string;
    readonly studentId?: string;
    readonly method: AttendanceMethod;
    readonly status: 'PRESENT' | 'ABSENT' | 'LATE' | 'NOT_SUBMITTED' | 'PENDING_REVIEW';
    readonly verificationCode?: string;
    readonly qrToken?: string;
    readonly latitude?: number;
    readonly longitude?: number;
    readonly accuracyMeters?: number;
    readonly note: string;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role === 'parent') {
    throw AppError.forbidden('Parents cannot mark attendance.');
  }

  const session = await AttendanceSessionModel.findOne({
    _id: input.sessionId,
    instituteId: actor.instituteId,
  }).select('+verificationCodeHash +qrSecret');

  if (!session) {
    throw AppError.notFound('Attendance session not found.');
  }
  if (session.status !== 'OPEN') {
    throw AppError.conflict('Attendance session is closed.');
  }

  const holidayCheck = await findApprovedHolidaysForClassOnDate({
    instituteId: actor.instituteId,
    date: session.attendanceDate,
    classId: session.classId,
    batchId: session.batchId,
  });
  if (holidayCheck.hasFullDayHoliday && !session.isSpecialHolidayClass) {
    throw AppError.conflict(
      'Attendance cannot be recorded on an approved holiday without an authorized special class session.',
    );
  }

  let targetStudentId: string;
  let resolvedStatus: AttendanceStatus = input.status;
  let distanceMeters: number | null = null;
  let accuracyMeters: number | null = null;
  let qrWindowStep: number | null = null;
  let note = input.note;

  if (actor.role === 'student') {
    if (input.studentId && input.studentId !== actor.userId) {
      throw AppError.forbidden('Students can only submit their own attendance.');
    }
    targetStudentId = actor.userId;

    const [student, activeEnrollment] = await Promise.all([
      UserModel.findOne({
        _id: targetStudentId,
        instituteId: actor.instituteId,
        role: 'student',
      })
        .select('classId batchId')
        .lean(),
      EnrollmentModel.findOne({
        instituteId: actor.instituteId,
        studentId: targetStudentId,
        classId: session.classId,
        isActive: true,
      })
        .select('_id')
        .lean(),
    ]);

    if (!activeEnrollment && student?.classId !== session.classId) {
      throw AppError.forbidden('Student is not enrolled in this attendance class.');
    }
    if (
      session.batchId &&
      student?.batchId &&
      student.batchId !== session.batchId
    ) {
      throw AppError.forbidden('Student does not belong to the session batch.');
    }

    if (input.method === 'MANUAL') {
      throw AppError.forbidden('Students cannot mark themselves PRESENT manually.');
    }

    if (input.method === 'SELF_ABSENT') {
      resolvedStatus = 'ABSENT';
    } else if (
      input.status === 'PENDING_REVIEW' &&
      !input.qrToken &&
      !input.verificationCode &&
      input.latitude === undefined &&
      input.longitude === undefined
    ) {
      if (session.mode === 'MANUAL') {
        throw AppError.forbidden(
          'This session is manual-only; students cannot mark attendance directly.',
        );
      }
      if (session.mode !== input.method) {
        throw AppError.forbidden(
          `Attendance bypass denied: session requires ${session.mode}, received ${input.method}.`,
        );
      }
      if (note.trim().length < 5) {
        throw AppError.validation(
          'Provide at least 5 characters explaining the verification review request.',
        );
      }
      resolvedStatus = 'PENDING_REVIEW';
    } else {
      if (session.mode === 'MANUAL') {
        throw AppError.forbidden(
          'This session is manual-only; students cannot mark themselves PRESENT.',
        );
      }
      if (session.mode !== input.method) {
        throw AppError.forbidden(
          `Attendance bypass denied: session requires ${session.mode}, received ${input.method}.`,
        );
      }
      if (session.qrExpiresAt && session.qrExpiresAt.getTime() < Date.now()) {
        throw AppError.conflict('Attendance verification window has expired.');
      }

      if (input.method === 'QR') {
        qrWindowStep = verifyStudentQrForSession({
          sessionId: String(session._id),
          qrSecret: session.qrSecret,
          qrRotationSeconds: session.qrRotationSeconds || 30,
          qrToken: input.qrToken,
          verificationCode: input.verificationCode,
        });
        const lateMins = session.lateAfterMinutes ?? 15;
        const isLate = Date.now() > session.openedAt.getTime() + lateMins * 60_000;
        resolvedStatus = isLate ? 'LATE' : 'PRESENT';
      } else if (input.method === 'CODE') {
        if (
          !input.verificationCode ||
          !session.verificationCodeHash ||
          !timingSafeEqualHex(
            sha256Hex(input.verificationCode.trim().toUpperCase()),
            session.verificationCodeHash,
          )
        ) {
          throw AppError.validation('Invalid attendance verification code.');
        }
        const lateMins = session.lateAfterMinutes ?? 15;
        const isLate = Date.now() > session.openedAt.getTime() + lateMins * 60_000;
        resolvedStatus = isLate ? 'LATE' : 'PRESENT';
      } else if (input.method === 'LOCATION') {
        const geoCheck = await verifyStudentLocationForSession({
          instituteId: actor.instituteId,
          openedAt: session.openedAt,
          latitude: input.latitude,
          longitude: input.longitude,
          accuracyMeters: input.accuracyMeters,
          baseNote: note,
        });
        distanceMeters = geoCheck.distanceMeters;
        accuracyMeters = geoCheck.accuracyMeters;
        resolvedStatus = geoCheck.status;
        note = geoCheck.note;
      } else if (input.method === 'QR_LOCATION') {
        // Require BOTH valid rotating QR token and valid geofence coordinates before accepting attendance
        qrWindowStep = verifyStudentQrForSession({
          sessionId: String(session._id),
          qrSecret: session.qrSecret,
          qrRotationSeconds: session.qrRotationSeconds || 30,
          qrToken: input.qrToken,
          verificationCode: input.verificationCode,
        });
        const geoCheck = await verifyStudentLocationForSession({
          instituteId: actor.instituteId,
          openedAt: session.openedAt,
          latitude: input.latitude,
          longitude: input.longitude,
          accuracyMeters: input.accuracyMeters,
          baseNote: note,
          qrLateAfterMinutes: session.lateAfterMinutes ?? 15,
        });
        distanceMeters = geoCheck.distanceMeters;
        accuracyMeters = geoCheck.accuracyMeters;
        resolvedStatus = geoCheck.status;
        note = geoCheck.note;
      }
    }
  } else {
    if (actor.role === 'teacher') {
      const teacher = await UserModel.findById(actor.userId)
        .select('assignedClassIds')
        .lean();
      assertTeacherAssignedClassAndSubject({
        assignedClassIds: teacher?.assignedClassIds ?? [],
        targetClassId: session.classId,
      });
    }
    if (!input.studentId) {
      throw AppError.validation('studentId is required when staff marks attendance.');
    }
    targetStudentId = input.studentId;
    const student = await UserModel.findOne({
      _id: targetStudentId,
      instituteId: actor.instituteId,
      role: 'student',
    })
      .select('classId')
      .lean();
    if (!student) {
      throw AppError.notFound('Target student not found.');
    }
  }

  const existing = await AttendanceRecordModel.findOne({
    sessionId: input.sessionId,
    studentId: targetStudentId,
  }).lean();

  if (existing) {
    throw AppError.conflict(
      'Attendance has already been recorded for this student in this session.',
    );
  }

  let record;
  try {
    record = await AttendanceRecordModel.create({
      instituteId: actor.instituteId,
      sessionId: input.sessionId,
      studentId: targetStudentId,
      classId: session.classId,
      batchId: session.batchId,
      attendanceDate: session.attendanceDate,
      status: resolvedStatus,
      method: input.method,
      markedAt: new Date(),
      markedById: actor.userId,
      distanceMeters,
      accuracyMeters,
      qrWindowStep,
      note,
    });
  } catch (err: unknown) {
    if (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: number }).code === 11000
    ) {
      throw AppError.conflict(
        'Attendance has already been recorded for this student in this session.',
      );
    }
    throw err;
  }

  if (actor.role !== 'student') {
    await recordAuditLog({
      instituteId: actor.instituteId,
      category: 'ATTENDANCE',
      action: 'ATTENDANCE_MARKED_BY_STAFF',
      actorId: actor.userId,
      actorName: actor.fullName,
      actorRole: actor.role,
      targetEntityType: 'AttendanceRecord',
      targetEntityId: String(record._id),
      nextState: { studentId: targetStudentId, status: resolvedStatus },
      reason: note || 'Staff marked student attendance.',
      requestId: trace?.requestId,
      ipAddress: trace?.ipAddress,
    });
  }

  return record;
}

export async function bulkMarkManualAttendance(
  actor: AuthenticatedActor,
  input: {
    readonly sessionId?: string;
    readonly classId: string;
    readonly batchId?: string | null;
    readonly attendanceDate?: string;
    readonly isSpecialHolidayClass: boolean;
    readonly holidayOverrideReason?: string;
    readonly reason: string;
    readonly entries: readonly {
      readonly studentId: string;
      readonly status: 'PRESENT' | 'ABSENT' | 'LATE' | 'NOT_SUBMITTED';
      readonly remark: string;
    }[];
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden(
      'Only admins and assigned teachers can mark bulk attendance.',
    );
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: input.classId,
    });
  }

  const attendanceDate = input.attendanceDate ?? getTodayIstCalendarDate();
  const classBatch = await ClassBatchModel.findOne({
    _id: input.classId,
    instituteId: actor.instituteId,
  })
    .select('_id enabledAttendanceModes')
    .lean();
  if (!classBatch) {
    throw AppError.notFound('Target class was not found.');
  }
  if (
    Array.isArray(classBatch.enabledAttendanceModes) &&
    classBatch.enabledAttendanceModes.length > 0 &&
    !classBatch.enabledAttendanceModes.includes('MANUAL')
  ) {
    throw AppError.forbidden(
      'Manual bulk attendance is disabled for this class/batch.',
    );
  }

  let resolvedSessionId = input.sessionId;
  if (!resolvedSessionId) {
    const opened = await openAttendanceSession(
      actor,
      {
        classId: input.classId,
        batchId: input.batchId ?? null,
        attendanceDate,
        mode: 'MANUAL',
        expiresInMinutes: 60,
        isSpecialHolidayClass: input.isSpecialHolidayClass,
        holidayOverrideReason: input.holidayOverrideReason,
      },
      trace,
    );
    resolvedSessionId = opened.id;
  } else {
    const existingSession = await AttendanceSessionModel.findOne({
      _id: resolvedSessionId,
      instituteId: actor.instituteId,
      classId: input.classId,
    }).lean();
    if (!existingSession) {
      throw AppError.notFound('Target attendance session not found.');
    }
    if (existingSession.status !== 'OPEN') {
      throw AppError.conflict('Cannot mark bulk attendance on a CLOSED session.');
    }
  }

  const studentIds = input.entries.map((e) => e.studentId);
  const validStudents = await UserModel.find({
    _id: { $in: studentIds },
    instituteId: actor.instituteId,
    role: 'student',
  })
    .select('_id')
    .lean();
  const validStudentSet = new Set(validStudents.map((s) => String(s._id)));

  for (const sid of studentIds) {
    if (!validStudentSet.has(sid)) {
      throw AppError.notFound(`Student "${sid}" was not found in institute.`);
    }
  }

  const now = new Date();
  const bulkOps = input.entries.map((entry) => ({
    updateOne: {
      filter: {
        sessionId: resolvedSessionId,
        studentId: entry.studentId,
      },
      update: {
        $set: {
          instituteId: actor.instituteId,
          classId: input.classId,
          batchId: input.batchId ?? null,
          attendanceDate,
          status: entry.status,
          method: 'MANUAL' as const,
          markedAt: now,
          markedById: actor.userId,
          note: entry.remark,
          correctionReason: input.reason,
        },
      },
      upsert: true,
    },
  }));

  await AttendanceRecordModel.bulkWrite(bulkOps, { ordered: false });

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'ATTENDANCE',
    action: 'ATTENDANCE_BULK_MANUAL_RECORDED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'AttendanceSession',
    targetEntityId: resolvedSessionId,
    nextState: {
      classId: input.classId,
      attendanceDate,
      entryCount: input.entries.length,
    },
    reason: input.reason,
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return {
    sessionId: resolvedSessionId,
    classId: input.classId,
    attendanceDate,
    processedCount: input.entries.length,
  };
}

export async function correctAttendanceRecord(
  actor: AuthenticatedActor,
  recordId: string,
  input: {
    readonly status: AttendanceStatus;
    readonly reason: string;
    readonly remark?: string;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Unauthorized to correct attendance records.');
  }

  const existing = await AttendanceRecordModel.findOne({
    _id: recordId,
    instituteId: actor.instituteId,
  }).lean();
  if (!existing) {
    throw AppError.notFound('Attendance record not found.');
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: existing.classId,
    });
    const session = await AttendanceSessionModel.findById(existing.sessionId)
      .select('status')
      .lean();
    if (!session || session.status !== 'OPEN') {
      throw AppError.forbidden(
        'Teachers can only edit attendance while the session is OPEN. Ask an admin to reopen or correct closed sessions.',
      );
    }
  }

  const updated = await AttendanceRecordModel.findOneAndUpdate(
    { _id: recordId, instituteId: actor.instituteId },
    {
      $set: {
        status: input.status,
        markedById: actor.userId,
        correctionReason: input.reason,
        ...(input.remark !== undefined ? { note: input.remark } : {}),
      },
    },
    { new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'ATTENDANCE',
    action: 'ATTENDANCE_CORRECTED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'AttendanceRecord',
    targetEntityId: recordId,
    previousState: { status: existing.status },
    nextState: { status: input.status },
    reason: input.reason,
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated;
}

export async function getBatchAttendanceRecords(
  actor: AuthenticatedActor,
  batchId: string,
  query: Record<string, unknown>,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden(
      'Only admins and teachers can inspect batch attendance sheets.',
    );
  }

  const { page, limit, skip } = parsePagination(query, { limit: 50 });
  const filter: Record<string, unknown> = {
    instituteId: actor.instituteId,
    $or: [{ batchId }, { classId: batchId }],
  };

  if (typeof query.attendanceDate === 'string' && query.attendanceDate.length > 0) {
    filter.attendanceDate = query.attendanceDate;
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    const assigned = teacher?.assignedClassIds ?? [];
    if (!assigned.includes(batchId)) {
      const batch = await ClassBatchModel.findOne({
        _id: batchId,
        instituteId: actor.instituteId,
      })
        .select('_id teacherIds')
        .lean();
      if (!batch || !batch.teacherIds.includes(actor.userId)) {
        throw AppError.forbidden(
          'Teachers can only inspect attendance for their assigned classes or batches.',
        );
      }
    }
    filter.classId = { $in: assigned };
  }

  const [items, totalItems] = await Promise.all([
    AttendanceRecordModel.find(filter)
      .sort({ attendanceDate: -1, markedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AttendanceRecordModel.countDocuments(filter),
  ]);

  return { items, page, limit, totalItems };
}

export async function getStudentAttendanceSummary(
  actor: AuthenticatedActor,
  studentId: string,
  query: Record<string, unknown>,
) {
  const student = await UserModel.findOne({
    _id: studentId,
    instituteId: actor.instituteId,
    role: 'student',
  })
    .select('classId fullName rollNumber')
    .lean();

  if (!student) {
    throw AppError.notFound('Student not found.');
  }

  if (actor.role === 'student' && actor.userId !== studentId) {
    throw AppError.forbidden('Students can only view their own attendance summary.');
  }
  if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    if (!parent?.linkedStudentIds.includes(studentId)) {
      throw AppError.forbidden('Parents can only view linked child attendance.');
    }
  }
  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    if (!student.classId || !teacher?.assignedClassIds.includes(student.classId)) {
      throw AppError.forbidden('Teachers can only view attendance for assigned classes.');
    }
  }

  const filter: Record<string, unknown> = {
    instituteId: actor.instituteId,
    studentId,
  };
  if (typeof query.fromDate === 'string' || typeof query.toDate === 'string') {
    const range: Record<string, string> = {};
    if (typeof query.fromDate === 'string') range.$gte = query.fromDate;
    if (typeof query.toDate === 'string') range.$lte = query.toDate;
    filter.attendanceDate = range;
  }

  const { page, limit, skip } = parsePagination(query, {
    limit: 50,
    maxLimit: 200,
  });

  const [statusCounts, records] = await Promise.all([
    AttendanceRecordModel.aggregate<{ _id: string; count: number }>([
      { $match: filter },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    AttendanceRecordModel.find(filter)
      .select(
        'sessionId attendanceDate status method markedAt distanceMeters qrWindowStep correctionReason note',
      )
      .sort({ attendanceDate: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
  ]);

  let present = 0;
  let late = 0;
  let absent = 0;
  let notSubmitted = 0;
  let pendingReview = 0;
  let holiday = 0;

  for (const bucket of statusCounts) {
    if (bucket._id === 'PRESENT') present = bucket.count;
    else if (bucket._id === 'LATE') late = bucket.count;
    else if (bucket._id === 'ABSENT') absent = bucket.count;
    else if (bucket._id === 'NOT_SUBMITTED') notSubmitted = bucket.count;
    else if (bucket._id === 'PENDING_REVIEW') pendingReview = bucket.count;
    else if (bucket._id === 'HOLIDAY') holiday = bucket.count;
  }

  const totalMarkedSessions =
    present + late + absent + notSubmitted + pendingReview + holiday;
  const countable = present + late + absent + notSubmitted;
  const attendancePercentage =
    countable > 0 ? Math.round(((present + late) / countable) * 10000) / 100 : 100;

  return {
    studentId,
    studentName: student.fullName,
    rollNumber: student.rollNumber ?? null,
    totalMarkedSessions,
    presentCount: present,
    lateCount: late,
    absentCount: absent,
    notSubmittedCount: notSubmitted,
    pendingReviewCount: pendingReview,
    holidayCount: holiday,
    attendancePercentage,
    page,
    limit,
    totalItems: totalMarkedSessions,
    totalPages: Math.max(1, Math.ceil(totalMarkedSessions / limit)),
    records,
  };
}

export async function listAttendanceSessions(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  const { page, limit, skip } = parsePagination(query, {
    limit: 30,
    maxLimit: 100,
  });

  const filter: Record<string, unknown> = { instituteId: actor.instituteId };
  if (typeof query.attendanceDate === 'string' && query.attendanceDate.length > 0) {
    filter.attendanceDate = query.attendanceDate;
  }
  if (query.status === 'OPEN' || query.status === 'CLOSED') {
    filter.status = query.status;
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    const assigned = teacher?.assignedClassIds ?? [];
    if (typeof query.classId === 'string' && query.classId.length > 0) {
      assertTeacherAssignedClassAndSubject({
        assignedClassIds: assigned,
        targetClassId: query.classId,
      });
      filter.classId = query.classId;
    } else {
      filter.classId = { $in: assigned };
    }
  } else if (actor.role === 'student') {
    const [student, activeEnrollments] = await Promise.all([
      UserModel.findById(actor.userId).select('classId').lean(),
      EnrollmentModel.find({
        instituteId: actor.instituteId,
        studentId: actor.userId,
        isActive: true,
      })
        .select('classId')
        .lean(),
    ]);
    const allowedClassSet = new Set<string>(
      activeEnrollments.map((e) => e.classId).filter(Boolean),
    );
    if (student?.classId) {
      allowedClassSet.add(student.classId);
    }
    const allowedClassIds = Array.from(allowedClassSet);
    if (typeof query.classId === 'string' && query.classId.length > 0) {
      if (!allowedClassSet.has(query.classId)) {
        throw AppError.forbidden('Students can only view sessions for their own class.');
      }
      filter.classId = query.classId;
    } else {
      filter.classId =
        allowedClassIds.length > 0 ? { $in: allowedClassIds } : '__none__';
    }
  } else if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    const linkedIds = parent?.linkedStudentIds ?? [];
    const children =
      linkedIds.length > 0
        ? await UserModel.find({
            _id: { $in: linkedIds },
            instituteId: actor.instituteId,
          })
            .select('classId')
            .lean()
        : [];
    const allowedClasses = Array.from(
      new Set(children.map((c) => c.classId).filter((id): id is string => Boolean(id))),
    );
    if (typeof query.classId === 'string' && !allowedClasses.includes(query.classId)) {
      throw AppError.forbidden('Parents can only view linked child class sessions.');
    }
    filter.classId =
      typeof query.classId === 'string' && query.classId.length > 0
        ? query.classId
        : { $in: allowedClasses };
  } else if (typeof query.classId === 'string' && query.classId.length > 0) {
    filter.classId = query.classId;
  }

  // Never select verificationCodeHash or qrSecret in list endpoints
  const [rawItems, totalItems] = await Promise.all([
    AttendanceSessionModel.find(filter)
      .select(
        'instituteId classId batchId teacherId attendanceDate mode qrRotationSeconds lateAfterMinutes qrExpiresAt isSpecialHolidayClass holidayOverrideReason status openedAt closedAt reopenedAt reopenReason',
      )
      .sort({ attendanceDate: -1, openedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AttendanceSessionModel.countDocuments(filter),
  ]);

  const classIds = Array.from(new Set(rawItems.map((s) => s.classId).filter(Boolean)));
  const classBatches =
    classIds.length > 0
      ? await ClassBatchModel.find({
          _id: { $in: classIds },
          instituteId: actor.instituteId,
        })
          .select('classCode className batchName subjects')
          .lean()
      : [];
  const classMap = new Map(classBatches.map((c) => [String(c._id), c]));

  const items = rawItems.map((s) => {
    const cls = classMap.get(s.classId);
    return {
      ...s,
      classCode: cls?.classCode,
      className: cls?.className,
      batchName: cls?.batchName,
      subject: cls?.subjects?.[0],
    };
  });

  return { items, page, limit, totalItems };
}

export async function listAttendanceRecords(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  const { page, limit, skip } = parsePagination(query, {
    limit: 50,
    maxLimit: 200,
  });

  const filter: Record<string, unknown> = { instituteId: actor.instituteId };
  if (typeof query.batchId === 'string' && query.batchId.length > 0) {
    filter.batchId = query.batchId;
  }
  if (typeof query.sessionId === 'string' && query.sessionId.length > 0) {
    filter.sessionId = query.sessionId;
  }
  if (typeof query.attendanceDate === 'string' && query.attendanceDate.length > 0) {
    filter.attendanceDate = query.attendanceDate;
  }
  if (typeof query.status === 'string' && query.status.length > 0) {
    filter.status = query.status;
  }

  if (actor.role === 'student') {
    if (typeof query.studentId === 'string' && query.studentId !== actor.userId) {
      throw AppError.forbidden('Students can only view their own attendance records.');
    }
    filter.studentId = actor.userId;
  } else if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    const linkedIds = parent?.linkedStudentIds ?? [];
    if (typeof query.studentId === 'string' && !linkedIds.includes(query.studentId)) {
      throw AppError.forbidden('Parents can only view linked child attendance records.');
    }
    filter.studentId =
      typeof query.studentId === 'string' && query.studentId.length > 0
        ? query.studentId
        : { $in: linkedIds };
  } else if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    const assigned = teacher?.assignedClassIds ?? [];
    if (typeof query.classId === 'string' && query.classId.length > 0) {
      assertTeacherAssignedClassAndSubject({
        assignedClassIds: assigned,
        targetClassId: query.classId,
      });
      filter.classId = query.classId;
    } else {
      filter.classId = { $in: assigned };
    }
    if (typeof query.studentId === 'string' && query.studentId.length > 0) {
      filter.studentId = query.studentId;
    }
  } else {
    if (typeof query.classId === 'string' && query.classId.length > 0) {
      filter.classId = query.classId;
    }
    if (typeof query.studentId === 'string' && query.studentId.length > 0) {
      filter.studentId = query.studentId;
    }
  }

  const [items, totalItems] = await Promise.all([
    AttendanceRecordModel.find(filter)
      .sort({ attendanceDate: -1, markedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AttendanceRecordModel.countDocuments(filter),
  ]);

  return { items, page, limit, totalItems };
}
