import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import type { AuthenticatedActor } from '../middleware/auth.middleware';
import { AppError } from '../utils/app-error';
import { timeToMinutes } from '../utils/date-time';
import { escapeSearchRegex, parsePagination } from '../utils/pagination';
import { runInTransaction } from '../utils/transaction';
import {
  AcademicSessionModel,
  CalendarEventModel,
  ClassBatchModel,
  EnrollmentModel,
  TimetableSlotModel,
  type ClassAttendanceMode,
} from '../models/academic.model';
import { AttendanceRecordModel } from '../models/attendance.model';
import { ExamModel } from '../models/examination.model';
import { InstituteModel } from '../models/institute.model';
import { McqTestModel } from '../models/mcq.model';
import { NotificationModel } from '../models/notification.model';
import { UserModel } from '../models/user.model';
import { recordAuditLog } from './audit.service';
import {
  sanitizeUserForClient,
  type RequestTraceContext,
} from './auth.service';
import { findApprovedHolidaysForClassOnDate } from './holiday.service';

export async function getAdminDashboardStats(actor: AuthenticatedActor) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can access institute-wide dashboard statistics.');
  }

  const instituteId = actor.instituteId;
  const [
    institute,
    userRoleBuckets,
    activeClassBatches,
    scheduledExams,
    publishedMcqTests,
    unreadNotifications,
    attendanceStatusBuckets,
  ] = await Promise.all([
    mongoose.isValidObjectId(instituteId)
      ? InstituteModel.findById(instituteId)
          .select('name code city stateCode academicYear supportPhone')
          .lean()
      : Promise.resolve(null),
    UserModel.aggregate<{ _id: string; count: number }>([
      { $match: { instituteId, status: 'ACTIVE' } },
      { $group: { _id: '$role', count: { $sum: 1 } } },
    ]),
    ClassBatchModel.countDocuments({ instituteId, status: 'ACTIVE' }),
    ExamModel.countDocuments({ instituteId, status: { $in: ['SCHEDULED', 'ONGOING'] } }),
    McqTestModel.countDocuments({ instituteId, status: 'PUBLISHED' }),
    NotificationModel.countDocuments({ instituteId, recipientUserId: actor.userId, isRead: false }),
    AttendanceRecordModel.aggregate<{ _id: string; count: number }>([
      { $match: { instituteId } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
  ]);

  let totalStudents = 0;
  let totalTeachers = 0;
  let totalParents = 0;
  for (const bucket of userRoleBuckets) {
    if (bucket._id === 'student') totalStudents = bucket.count;
    else if (bucket._id === 'teacher') totalTeachers = bucket.count;
    else if (bucket._id === 'parent') totalParents = bucket.count;
  }

  let totalAttendanceMarks = 0;
  let presentCount = 0;
  let lateCount = 0;
  let absentCount = 0;
  let notSubmittedCount = 0;
  let pendingReviewCount = 0;
  let holidayCount = 0;

  for (const bucket of attendanceStatusBuckets) {
    totalAttendanceMarks += bucket.count;
    if (bucket._id === 'PRESENT') presentCount = bucket.count;
    else if (bucket._id === 'LATE') lateCount = bucket.count;
    else if (bucket._id === 'ABSENT') absentCount = bucket.count;
    else if (bucket._id === 'NOT_SUBMITTED') notSubmittedCount = bucket.count;
    else if (bucket._id === 'PENDING_REVIEW') pendingReviewCount = bucket.count;
    else if (bucket._id === 'HOLIDAY') holidayCount = bucket.count;
  }

  const countable =
    presentCount + lateCount + absentCount + notSubmittedCount;
  const overallAttendancePercentage =
    countable > 0
      ? Math.round(((presentCount + lateCount) / countable) * 10000) / 100
      : 100;

  return {
    institute: institute
      ? {
          id: String(institute._id),
          name: institute.name,
          code: institute.code,
          city: institute.city,
          stateCode: institute.stateCode ?? null,
          academicYear: institute.academicYear,
          supportPhone: institute.supportPhone ?? '',
        }
      : null,
    totalStudents,
    totalTeachers,
    totalParents,
    activeClassBatches,
    scheduledExams,
    publishedMcqTests,
    unreadNotifications,
    totalAttendanceMarks,
    attendanceBreakdown: {
      present: presentCount,
      late: lateCount,
      absent: absentCount,
      notSubmitted: notSubmittedCount,
      pendingReview: pendingReviewCount,
      holiday: holidayCount,
      attendancePercentage: overallAttendancePercentage,
    },
  };
}

export async function listAcademicSessions(actor: AuthenticatedActor) {
  return AcademicSessionModel.find({ instituteId: actor.instituteId })
    .sort({ isDefaultActive: -1, startDate: -1 })
    .lean();
}

export async function createAcademicSession(
  actor: AuthenticatedActor,
  input: {
    readonly name: string;
    readonly code: string;
    readonly startDate: string;
    readonly endDate: string;
    readonly status?: 'ACTIVE' | 'UPCOMING' | 'COMPLETED' | 'INACTIVE';
    readonly isDefaultActive?: boolean;
  },
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can create academic sessions.');
  }
  if (input.endDate <= input.startDate) {
    throw AppError.validation('endDate must be later than startDate.');
  }

  return runInTransaction(async (session) => {
    if (input.isDefaultActive) {
      await AcademicSessionModel.updateMany(
        { instituteId: actor.instituteId, isDefaultActive: true },
        { $set: { isDefaultActive: false } },
        session ? { session } : undefined,
      );
    }

    const payload = {
      instituteId: actor.instituteId,
      name: input.name,
      code: input.code.toUpperCase(),
      startDate: input.startDate,
      endDate: input.endDate,
      status: input.status ?? 'ACTIVE',
      isDefaultActive: Boolean(input.isDefaultActive),
    };

    if (session) {
      const created = await AcademicSessionModel.create([payload], { session });
      return created[0];
    }
    return AcademicSessionModel.create(payload);
  });
}

export async function listClassBatches(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  const filter: Record<string, unknown> = { instituteId: actor.instituteId };
  if (typeof query.sessionId === 'string' && query.sessionId.length > 0) {
    filter.sessionId = query.sessionId;
  }
  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    const assigned = teacher?.assignedClassIds ?? [];
    filter.$or = [
      { _id: { $in: assigned } },
      { teacherIds: actor.userId },
    ];
  } else if (actor.role === 'student') {
    const student = await UserModel.findById(actor.userId)
      .select('classId')
      .lean();
    if (student?.classId) {
      filter._id = student.classId;
    }
  }

  return ClassBatchModel.find(filter).sort({ className: 1, batchName: 1 }).lean();
}

export async function createClassBatch(
  actor: AuthenticatedActor,
  input: {
    readonly sessionId: string;
    readonly classCode: string;
    readonly className: string;
    readonly batchCode: string;
    readonly batchName: string;
    readonly subjects: readonly string[];
    readonly teacherIds: readonly string[];
    readonly maxCapacity?: number | null;
    readonly startTime: string;
    readonly endTime: string;
    readonly enabledAttendanceModes?: readonly ClassAttendanceMode[];
    readonly defaultAttendanceMode?: ClassAttendanceMode;
  },
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can create classes and batches.');
  }
  if (timeToMinutes(input.endTime) <= timeToMinutes(input.startTime)) {
    throw AppError.validation('endTime must be later than startTime.');
  }

  const enabledModes = Array.from(
    new Set(
      input.enabledAttendanceModes?.length
        ? input.enabledAttendanceModes
        : (['MANUAL', 'QR', 'CODE', 'LOCATION', 'QR_LOCATION'] as const),
    ),
  );
  const defaultMode = input.defaultAttendanceMode ?? 'MANUAL';
  if (!enabledModes.includes(defaultMode)) {
    throw AppError.validation(
      'defaultAttendanceMode must be included in enabledAttendanceModes.',
    );
  }

  return ClassBatchModel.create({
    instituteId: actor.instituteId,
    sessionId: input.sessionId,
    classCode: input.classCode.toUpperCase(),
    className: input.className,
    batchCode: input.batchCode.toUpperCase(),
    batchName: input.batchName,
    subjects: [...input.subjects],
    teacherIds: [...input.teacherIds],
    maxCapacity: input.maxCapacity ?? null,
    startTime: input.startTime,
    endTime: input.endTime,
    enabledAttendanceModes: enabledModes,
    defaultAttendanceMode: defaultMode,
    status: 'ACTIVE',
  });
}

const STANDARD_CLASS_GRADES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

function parseStandardClassGrade(
  classId: string,
  explicitGrade?: number,
): number | null {
  if (
    typeof explicitGrade === 'number' &&
    Number.isInteger(explicitGrade) &&
    explicitGrade >= 1 &&
    explicitGrade <= 12
  ) {
    return explicitGrade;
  }
  const normalized = classId.trim().toUpperCase();
  const match = /^(?:CLASS[-_\s]*)?(\d{1,2})$/.exec(normalized);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isInteger(num) && num >= 1 && num <= 12 ? num : null;
}

function buildRollPrefix(params: {
  readonly classId: string;
  readonly classCode?: string | null;
  readonly grade?: number | null;
}): string {
  if (params.grade && params.grade >= 1 && params.grade <= 12) {
    return `C${String(params.grade).padStart(2, '0')}`;
  }
  const code = (params.classCode ?? '').trim().toUpperCase();
  const codeGradeMatch = /^CLASS[-_]?(\d{1,2})$/.exec(code);
  if (codeGradeMatch) {
    const g = Number(codeGradeMatch[1]);
    if (g >= 1 && g <= 12) {
      return `C${String(g).padStart(2, '0')}`;
    }
  }
  if (params.classId === 'GENERAL') {
    return 'GEN';
  }
  const cleanedCode = code.replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return cleanedCode || 'STU';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function generateNextClassRollNumber(params: {
  readonly instituteId: string;
  readonly classId: string;
  readonly prefix: string;
  readonly extraOffset?: number;
}): Promise<string> {
  const rawQuery = UserModel.find({
    instituteId: params.instituteId,
    classId: params.classId,
    role: 'student',
  }) as unknown as {
    select?: (fields: string) => unknown;
    lean?: () => Promise<Array<{ rollNumber?: string }>>;
  };
  const afterSelect =
    typeof rawQuery?.select === 'function'
      ? (rawQuery.select('rollNumber') as typeof rawQuery)
      : rawQuery;
  const existingDocs =
    typeof afterSelect?.lean === 'function'
      ? await afterSelect.lean()
      : Array.isArray(afterSelect)
        ? (afterSelect as Array<{ rollNumber?: string }>)
        : [];

  const used = new Set<string>();
  const prefixRx = new RegExp(`^${escapeRegExp(params.prefix)}-(\\d+)$`, 'i');
  let maxSeq = 0;

  for (const doc of existingDocs) {
    const rn = typeof doc.rollNumber === 'string' ? doc.rollNumber.trim() : '';
    if (!rn) continue;
    used.add(rn.toUpperCase());
    const match = prefixRx.exec(rn);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxSeq) {
        maxSeq = n;
      }
    }
  }

  let candidateSeq = maxSeq + 1 + (params.extraOffset ?? 0);
  while (candidateSeq < maxSeq + 10000) {
    const candidate = `${params.prefix}-${String(candidateSeq).padStart(3, '0')}`;
    if (!used.has(candidate.toUpperCase())) {
      return candidate;
    }
    candidateSeq += 1;
  }
  return `${params.prefix}-${Date.now().toString().slice(-5)}`;
}

async function resolveStudentClassContext(params: {
  readonly instituteId: string;
  readonly classId: string;
  readonly batchId?: string;
  readonly classGrade?: number;
  readonly sessionId?: string;
  readonly isLiveDb: boolean;
  readonly createMissingStandardClass: boolean;
}): Promise<{
  readonly resolvedSessionId: string;
  readonly resolvedClassId: string;
  readonly resolvedBatchId: string;
  readonly rollPrefix: string;
}> {
  const standardGrade = parseStandardClassGrade(params.classId, params.classGrade);
  let resolvedClassId = params.classId.trim();
  let resolvedBatchId = (params.batchId ?? 'DEFAULT').trim() || 'DEFAULT';
  let resolvedClassCode: string | null = standardGrade
    ? `CLASS-${standardGrade}`
    : null;
  let resolvedSessionId = params.sessionId ?? 'default-session';

  if (params.isLiveDb) {
    if (!params.sessionId) {
      const defaultSession = await AcademicSessionModel.findOne({
        instituteId: params.instituteId,
        isDefaultActive: true,
      })
        .select('_id')
        .lean();
      if (defaultSession?._id) {
        resolvedSessionId = String(defaultSession._id);
      }
    }

    if (standardGrade !== null) {
      const stdCode = `CLASS-${standardGrade}`;
      const existingStdClass = await ClassBatchModel.findOne({
        instituteId: params.instituteId,
        classCode: stdCode,
      })
        .select('_id classCode batchName batchCode')
        .lean();

      if (existingStdClass) {
        resolvedClassId = String(existingStdClass._id);
        resolvedBatchId =
          existingStdClass.batchName || existingStdClass.batchCode || 'Batch A';
        resolvedClassCode = existingStdClass.classCode;
      } else if (params.createMissingStandardClass) {
        if (resolvedSessionId === 'default-session') {
          const createdSess = await AcademicSessionModel.create({
            instituteId: params.instituteId,
            name: 'Academic Session 2026-27',
            code: 'AY-2026-27',
            startDate: '2026-04-01',
            endDate: '2027-03-31',
            status: 'ACTIVE',
            isDefaultActive: true,
          });
          resolvedSessionId = String(createdSess._id);
        }
        const createdStdClass = await ClassBatchModel.create({
          instituteId: params.instituteId,
          sessionId: resolvedSessionId,
          classCode: stdCode,
          className: `Class ${standardGrade}`,
          batchCode: 'A',
          batchName: 'Batch A',
          subjects: ['Mathematics', 'Science', 'English'],
          teacherIds: [],
          maxCapacity: 60,
          startTime: '08:30',
          endTime: '14:00',
          enabledAttendanceModes: [
            'MANUAL',
            'QR',
            'CODE',
            'LOCATION',
            'QR_LOCATION',
          ],
          defaultAttendanceMode: 'MANUAL',
          status: 'ACTIVE',
        });
        resolvedClassId = String(createdStdClass._id);
        resolvedBatchId =
          createdStdClass.batchName || createdStdClass.batchCode || 'Batch A';
        resolvedClassCode = createdStdClass.classCode;
      }
    } else if (mongoose.isValidObjectId(resolvedClassId)) {
      const existingClass = await ClassBatchModel.findOne({
        _id: resolvedClassId,
        instituteId: params.instituteId,
      })
        .select('classCode batchName batchCode')
        .lean();
      if (existingClass) {
        resolvedClassCode = existingClass.classCode;
        if (!params.batchId || params.batchId === 'DEFAULT') {
          resolvedBatchId =
            existingClass.batchName || existingClass.batchCode || 'Batch A';
        }
      }
    }
  }

  const rollPrefix = buildRollPrefix({
    classId: resolvedClassId,
    classCode: resolvedClassCode,
    grade: standardGrade,
  });

  return {
    resolvedSessionId,
    resolvedClassId,
    resolvedBatchId,
    rollPrefix,
  };
}

export async function seedStandardClasses1To12(actor: AuthenticatedActor) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can configure institute classes.');
  }

  const existingSession = await AcademicSessionModel.findOne({
    instituteId: actor.instituteId,
    isDefaultActive: true,
  })
    .select('_id')
    .lean();

  let sessionId = existingSession ? String(existingSession._id) : '';
  if (!sessionId) {
    const createdSession = await AcademicSessionModel.create({
      instituteId: actor.instituteId,
      name: 'Academic Session 2026-27',
      code: 'AY-2026-27',
      startDate: '2026-04-01',
      endDate: '2027-03-31',
      status: 'ACTIVE',
      isDefaultActive: true,
    });
    sessionId = String(createdSession._id);
  }
  const existingClasses = await ClassBatchModel.find({
    instituteId: actor.instituteId,
  }).lean();
  const existingByCode = new Map(
    existingClasses.map((c) => [c.classCode.toUpperCase(), c]),
  );

  const createdClasses = [];
  for (const grade of STANDARD_CLASS_GRADES) {
    const classCode = `CLASS-${grade}`;
    if (existingByCode.has(classCode)) {
      continue;
    }
    const created = await ClassBatchModel.create({
      instituteId: actor.instituteId,
      sessionId,
      classCode,
      className: `Class ${grade}`,
      batchCode: 'A',
      batchName: 'Batch A',
      subjects: ['Mathematics', 'Science', 'English'],
      teacherIds: [],
      maxCapacity: 60,
      startTime: '08:30',
      endTime: '14:00',
      enabledAttendanceModes: ['MANUAL', 'QR', 'CODE', 'LOCATION', 'QR_LOCATION'],
      defaultAttendanceMode: 'MANUAL',
      status: 'ACTIVE',
    });
    createdClasses.push(created);
  }

  const allClasses = await ClassBatchModel.find({
    instituteId: actor.instituteId,
  })
    .sort({ className: 1, batchName: 1 })
    .lean();

  return {
    createdCount: createdClasses.length,
    totalCount: allClasses.length,
    classes: allClasses,
  };
}

async function assertCanAccessStudentRecord(
  actor: AuthenticatedActor,
  student: {
    readonly _id: unknown;
    readonly instituteId: string;
    readonly role: string;
    readonly classId?: string | null;
  },
): Promise<void> {
  if (student.instituteId !== actor.instituteId || student.role !== 'student') {
    throw AppError.notFound('Student record not found.');
  }

  const targetId = String(student._id);
  if (actor.role === 'admin') return;

  if (actor.role === 'student') {
    if (actor.userId !== targetId) {
      throw AppError.forbidden('Students can only access their own records.');
    }
    return;
  }

  if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    if (!parent?.linkedStudentIds.includes(targetId)) {
      throw AppError.forbidden('Parents can only access linked child records.');
    }
    return;
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    if (!student.classId || !teacher?.assignedClassIds.includes(student.classId)) {
      throw AppError.forbidden(
        'Teachers can only access students enrolled in their assigned classes.',
      );
    }
  }
}

export async function listStudents(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  const { page, limit, skip } = parsePagination(query);
  const filter: Record<string, unknown> = {
    instituteId: actor.instituteId,
    role: 'student',
  };

  if (typeof query.classId === 'string' && query.classId.length > 0) {
    filter.classId = query.classId;
  }
  if (typeof query.batchId === 'string' && query.batchId.length > 0) {
    filter.batchId = query.batchId;
  }
  if (typeof query.status === 'string' && query.status.length > 0) {
    filter.status = query.status;
  }
  if (typeof query.search === 'string' && query.search.trim().length > 0) {
    const safeRx = new RegExp(escapeSearchRegex(query.search.trim()), 'i');
    filter.$or = [
      { fullName: safeRx },
      { rollNumber: safeRx },
      { username: safeRx },
    ];
  }

  if (actor.role === 'student') {
    filter._id = actor.userId;
  } else if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    filter._id = { $in: parent?.linkedStudentIds ?? [] };
  } else if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    const assigned = teacher?.assignedClassIds ?? [];
    if (
      typeof query.classId === 'string' &&
      !assigned.includes(query.classId)
    ) {
      throw AppError.forbidden(
        'Teachers can only view students from their assigned classes.',
      );
    }
    filter.classId =
      typeof query.classId === 'string' ? query.classId : { $in: assigned };
  }

  const [docs, totalItems] = await Promise.all([
    UserModel.find(filter).sort({ rollNumber: 1, fullName: 1 }).skip(skip).limit(limit).lean(),
    UserModel.countDocuments(filter),
  ]);

  return {
    items: docs.map((d) => sanitizeUserForClient(d)),
    page,
    limit,
    totalItems,
  };
}

export async function getStudentById(
  actor: AuthenticatedActor,
  studentId: string,
) {
  const student = await UserModel.findOne({
    _id: studentId,
    instituteId: actor.instituteId,
    role: 'student',
  }).lean();

  if (!student) {
    throw AppError.notFound('Student not found.');
  }

  await assertCanAccessStudentRecord(actor, student);
  return sanitizeUserForClient(student);
}

export async function previewNextStudentRollNumber(
  actor: AuthenticatedActor,
  query: {
    readonly classId: string;
    readonly classGrade?: number;
  },
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can preview student roll numbers.');
  }

  const isLiveDb = mongoose.connection.readyState === 1;
  const context = await resolveStudentClassContext({
    instituteId: actor.instituteId,
    classId: query.classId,
    classGrade: query.classGrade,
    isLiveDb,
    createMissingStandardClass: false,
  });

  const rollNumber = await generateNextClassRollNumber({
    instituteId: actor.instituteId,
    classId: context.resolvedClassId,
    prefix: context.rollPrefix,
  });

  return {
    rollNumber,
    prefix: context.rollPrefix,
    classId: context.resolvedClassId,
  };
}

export async function createStudent(
  actor: AuthenticatedActor,
  input: {
    readonly username: string;
    readonly fullName: string;
    readonly fatherName?: string;
    readonly motherName?: string;
    readonly address?: string;
    readonly email?: string;
    readonly phone?: string;
    readonly password: string;
    readonly rollNumber?: string;
    readonly classId: string;
    readonly batchId?: string;
    readonly classGrade?: number;
    readonly sessionId?: string;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can create student accounts.');
  }

  const normalizedUsername = input.username.trim().toLowerCase();
  const normalizedEmail = input.email?.trim()
    ? input.email.trim().toLowerCase()
    : undefined;
  const isLiveDb = mongoose.connection.readyState === 1;

  if (isLiveDb) {
    // Only username (and class-wise roll number) must be unique; students may share name, phone, or email.
    const dupUser = await UserModel.findOne({
      instituteId: actor.instituteId,
      username: normalizedUsername,
    })
      .select('_id')
      .lean();
    if (dupUser) {
      throw AppError.conflict(
        `Username "${normalizedUsername}" is already in use. Please enter a different username.`,
      );
    }
  }

  const {
    resolvedSessionId,
    resolvedClassId,
    resolvedBatchId,
    rollPrefix,
  } = await resolveStudentClassContext({
    instituteId: actor.instituteId,
    classId: input.classId,
    batchId: input.batchId,
    classGrade: input.classGrade,
    sessionId: input.sessionId,
    isLiveDb,
    createMissingStandardClass: true,
  });

  const explicitRoll = input.rollNumber?.trim();
  const shouldAutoGenerateRoll =
    !explicitRoll || explicitRoll.toUpperCase() === 'AUTO';

  if (!shouldAutoGenerateRoll && isLiveDb) {
    const dupRoll = await UserModel.findOne({
      instituteId: actor.instituteId,
      classId: resolvedClassId,
      role: 'student',
      rollNumber: explicitRoll,
    })
      .select('_id')
      .lean();
    if (dupRoll) {
      throw AppError.conflict(
        `Roll number "${explicitRoll}" is already assigned in this class.`,
      );
    }
  }

  const passwordHash = await bcrypt.hash(input.password, 12);

  const attemptCreate = async (offset: number) => {
    const assignedRollNumber = shouldAutoGenerateRoll
      ? await generateNextClassRollNumber({
          instituteId: actor.instituteId,
          classId: resolvedClassId,
          prefix: rollPrefix,
          extraOffset: offset,
        })
      : explicitRoll!;

    return runInTransaction(async (session) => {
      const userPayload = {
        instituteId: actor.instituteId,
        username: normalizedUsername,
        fullName: input.fullName.trim(),
        ...(input.fatherName?.trim() ? { fatherName: input.fatherName.trim() } : {}),
        ...(input.motherName?.trim() ? { motherName: input.motherName.trim() } : {}),
        ...(input.address?.trim() ? { address: input.address.trim() } : {}),
        ...(normalizedEmail ? { email: normalizedEmail } : {}),
        ...(input.phone?.trim() ? { phone: input.phone.trim() } : {}),
        role: 'student' as const,
        status: 'ACTIVE' as const,
        passwordHash,
        rollNumber: assignedRollNumber,
        classId: resolvedClassId,
        batchId: resolvedBatchId,
      };

      const createdUser = session
        ? (await UserModel.create([userPayload], { session }))[0]!
        : await UserModel.create(userPayload);

      const enrollmentPayload = {
        instituteId: actor.instituteId,
        sessionId:
          resolvedSessionId !== 'default-session'
            ? resolvedSessionId
            : String(
                (
                  await AcademicSessionModel.findOne({
                    instituteId: actor.instituteId,
                    isDefaultActive: true,
                  })
                    .select('_id')
                    .lean()
                )?._id ?? 'default-session',
              ),
        studentId: String(createdUser._id),
        classId: resolvedClassId,
        batchId: resolvedBatchId,
        isActive: true,
      };

      if (session) {
        await EnrollmentModel.create([enrollmentPayload], { session });
      } else {
        await EnrollmentModel.create(enrollmentPayload);
      }

      await recordAuditLog(
        {
          instituteId: actor.instituteId,
          category: 'USER',
          action: 'STUDENT_CREATED',
          actorId: actor.userId,
          actorName: actor.fullName,
          actorRole: actor.role,
          targetEntityType: 'User',
          targetEntityId: String(createdUser._id),
          nextState: {
            classId: resolvedClassId,
            batchId: resolvedBatchId,
            rollNumber: assignedRollNumber,
          },
          reason: 'New student onboarded and enrolled.',
          requestId: trace?.requestId,
          ipAddress: trace?.ipAddress,
        },
        session,
      );

      return sanitizeUserForClient(createdUser);
    });
  };

  for (let attempt = 0; attempt < (shouldAutoGenerateRoll ? 3 : 1); attempt += 1) {
    try {
      return await attemptCreate(attempt);
    } catch (error) {
      const mongoErr = error as {
        code?: number;
        keyPattern?: Record<string, unknown>;
      };
      const isRollCollision =
        mongoErr?.code === 11000 &&
        shouldAutoGenerateRoll &&
        Boolean(mongoErr.keyPattern && 'rollNumber' in mongoErr.keyPattern);
      if (isRollCollision && attempt < 2) {
        continue;
      }
      throw error;
    }
  }

  throw AppError.conflict('Could not allocate a unique roll number. Please retry.');
}

export async function updateStudent(
  actor: AuthenticatedActor,
  studentId: string,
  input: {
    readonly fullName?: string;
    readonly fatherName?: string;
    readonly motherName?: string;
    readonly address?: string;
    readonly email?: string;
    readonly phone?: string;
    readonly classId?: string;
    readonly batchId?: string;
    readonly rollNumber?: string;
    readonly status?: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can update student records.');
  }

  const existing = await UserModel.findOne({
    _id: studentId,
    instituteId: actor.instituteId,
    role: 'student',
  });
  if (!existing) {
    throw AppError.notFound('Student record not found.');
  }

  const updated = await UserModel.findOneAndUpdate(
    { _id: studentId, instituteId: actor.instituteId },
    {
      $set: {
        ...(input.fullName ? { fullName: input.fullName } : {}),
        ...(input.fatherName !== undefined
          ? { fatherName: input.fatherName.trim() }
          : {}),
        ...(input.motherName !== undefined
          ? { motherName: input.motherName.trim() }
          : {}),
        ...(input.address !== undefined ? { address: input.address.trim() } : {}),
        ...(input.email ? { email: input.email.toLowerCase() } : {}),
        ...(input.phone ? { phone: input.phone } : {}),
        ...(input.classId ? { classId: input.classId } : {}),
        ...(input.batchId ? { batchId: input.batchId } : {}),
        ...(input.rollNumber ? { rollNumber: input.rollNumber } : {}),
        ...(input.status ? { status: input.status } : {}),
      },
      ...(input.status && input.status !== 'ACTIVE'
        ? { $inc: { tokenVersion: 1 }, refreshTokenHash: null }
        : {}),
    },
    { new: true },
  ).lean();

  if (!updated) {
    throw AppError.notFound('Student record not found.');
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'USER',
    action: 'STUDENT_UPDATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'User',
    targetEntityId: studentId,
    previousState: { status: existing.status, classId: existing.classId },
    nextState: input,
    reason: 'Administrator updated student profile or enrollment metadata.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return sanitizeUserForClient(updated);
}

export async function listTeachers(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Students and parents cannot browse staff directories.');
  }

  const { page, limit, skip } = parsePagination(query);
  const filter: Record<string, unknown> = {
    instituteId: actor.instituteId,
    role: 'teacher',
  };
  if (typeof query.status === 'string' && query.status.length > 0) {
    filter.status = query.status;
  }
  if (typeof query.search === 'string' && query.search.trim().length > 0) {
    const safeRx = new RegExp(escapeSearchRegex(query.search.trim()), 'i');
    filter.$or = [
      { fullName: safeRx },
      { employeeCode: safeRx },
      { username: safeRx },
    ];
  }
  if (actor.role === 'teacher') {
    filter._id = actor.userId;
  }

  const [docs, totalItems] = await Promise.all([
    UserModel.find(filter).sort({ fullName: 1 }).skip(skip).limit(limit).lean(),
    UserModel.countDocuments(filter),
  ]);

  return {
    items: docs.map((d) => sanitizeUserForClient(d)),
    page,
    limit,
    totalItems,
  };
}

export async function createTeacher(
  actor: AuthenticatedActor,
  input: {
    readonly username: string;
    readonly fullName: string;
    readonly email?: string;
    readonly phone?: string;
    readonly password: string;
    readonly employeeCode: string;
    readonly assignedClassIds: readonly string[];
    readonly assignedSubjects: readonly string[];
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can create teacher accounts.');
  }

  const normalizedUsername = input.username.trim().toLowerCase();
  const normalizedEmail = input.email?.trim()
    ? input.email.trim().toLowerCase()
    : undefined;

  if (mongoose.connection.readyState === 1) {
    const dupUser = await UserModel.findOne({
      instituteId: actor.instituteId,
      username: normalizedUsername,
    })
      .select('_id')
      .lean();
    if (dupUser) {
      throw AppError.conflict(
        `Username "${normalizedUsername}" is already in use. Please enter a different username.`,
      );
    }
    if (normalizedEmail) {
      const dupEmail = await UserModel.findOne({
        instituteId: actor.instituteId,
        email: normalizedEmail,
      })
        .select('_id')
        .lean();
      if (dupEmail) {
        throw AppError.conflict(
          `Email "${normalizedEmail}" is already registered to another user.`,
        );
      }
    }
  }

  const passwordHash = await bcrypt.hash(input.password, 12);
  const created = await UserModel.create({
    instituteId: actor.instituteId,
    username: normalizedUsername,
    fullName: input.fullName.trim(),
    ...(normalizedEmail ? { email: normalizedEmail } : {}),
    ...(input.phone?.trim() ? { phone: input.phone.trim() } : {}),
    role: 'teacher',
    status: 'ACTIVE',
    passwordHash,
    employeeCode: input.employeeCode,
    assignedClassIds: [...input.assignedClassIds],
    assignedSubjects: [...input.assignedSubjects],
  });

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'USER',
    action: 'TEACHER_CREATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'User',
    targetEntityId: String(created._id),
    nextState: {
      assignedClassIds: input.assignedClassIds,
      assignedSubjects: input.assignedSubjects,
    },
    reason: 'New teacher account provisioned.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return sanitizeUserForClient(created);
}

export async function createAdminAccount(
  actor: AuthenticatedActor,
  input: {
    readonly username: string;
    readonly fullName: string;
    readonly email?: string;
    readonly phone?: string;
    readonly password: string;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can create admin accounts.');
  }

  const passwordHash = await bcrypt.hash(input.password, 12);
  const created = await UserModel.create({
    instituteId: actor.instituteId,
    username: input.username.trim().toLowerCase(),
    fullName: input.fullName,
    email: input.email?.trim().toLowerCase(),
    phone: input.phone,
    role: 'admin',
    status: 'ACTIVE',
    passwordHash,
  });

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'USER',
    action: 'ADMIN_CREATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'User',
    targetEntityId: String(created._id),
    nextState: {
      username: created.username,
      fullName: created.fullName,
    },
    reason: 'Additional institute administrator account provisioned.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return sanitizeUserForClient(created);
}

export async function updateTeacher(
  actor: AuthenticatedActor,
  teacherId: string,
  input: {
    readonly fullName?: string;
    readonly email?: string;
    readonly phone?: string;
    readonly assignedClassIds?: readonly string[];
    readonly assignedSubjects?: readonly string[];
    readonly status?: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can modify teacher assignments or status.');
  }

  const existing = await UserModel.findOne({
    _id: teacherId,
    instituteId: actor.instituteId,
    role: 'teacher',
  });
  if (!existing) {
    throw AppError.notFound('Teacher account not found.');
  }

  const updated = await UserModel.findOneAndUpdate(
    { _id: teacherId, instituteId: actor.instituteId },
    {
      $set: {
        ...(input.fullName ? { fullName: input.fullName } : {}),
        ...(input.email ? { email: input.email.toLowerCase() } : {}),
        ...(input.phone ? { phone: input.phone } : {}),
        ...(input.assignedClassIds
          ? { assignedClassIds: [...input.assignedClassIds] }
          : {}),
        ...(input.assignedSubjects
          ? { assignedSubjects: [...input.assignedSubjects] }
          : {}),
        ...(input.status ? { status: input.status } : {}),
      },
      ...(input.status && input.status !== 'ACTIVE'
        ? { $inc: { tokenVersion: 1 }, refreshTokenHash: null }
        : {}),
    },
    { new: true },
  ).lean();

  if (!updated) {
    throw AppError.notFound('Teacher account not found.');
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'USER',
    action: 'TEACHER_UPDATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'User',
    targetEntityId: teacherId,
    previousState: {
      assignedClassIds: existing.assignedClassIds,
      status: existing.status,
    },
    nextState: input,
    reason: 'Administrator updated teacher assignments or status.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return sanitizeUserForClient(updated);
}

export async function createEnrollment(
  actor: AuthenticatedActor,
  input: {
    readonly sessionId: string;
    readonly studentId: string;
    readonly classId: string;
    readonly batchId: string;
  },
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can manage enrollments.');
  }

  return runInTransaction(async (session) => {
    const classBatch = await ClassBatchModel.findOne({
      _id: input.classId,
      instituteId: actor.instituteId,
    }).lean();

    if (classBatch?.maxCapacity) {
      const activeCount = await EnrollmentModel.countDocuments({
        instituteId: actor.instituteId,
        sessionId: input.sessionId,
        classId: input.classId,
        batchId: input.batchId,
        isActive: true,
      });
      if (activeCount >= classBatch.maxCapacity) {
        throw AppError.conflict('Selected batch has reached maximum capacity.');
      }
    }

    await EnrollmentModel.updateMany(
      {
        instituteId: actor.instituteId,
        sessionId: input.sessionId,
        studentId: input.studentId,
        isActive: true,
      },
      {
        $set: {
          isActive: false,
          endedAt: new Date(),
          endReason: 'TRANSFERRED',
        },
      },
      session ? { session } : undefined,
    );

    const payload = {
      instituteId: actor.instituteId,
      sessionId: input.sessionId,
      studentId: input.studentId,
      classId: input.classId,
      batchId: input.batchId,
      isActive: true,
      enrolledAt: new Date(),
    };

    const enrollment = session
      ? (await EnrollmentModel.create([payload], { session }))[0]!
      : await EnrollmentModel.create(payload);

    await UserModel.updateOne(
      { _id: input.studentId, instituteId: actor.instituteId },
      { $set: { classId: input.classId, batchId: input.batchId } },
      session ? { session } : undefined,
    );

    return enrollment;
  });
}

export async function listTimetableSlots(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  const filter: Record<string, unknown> = {
    instituteId: actor.instituteId,
    status: 'ACTIVE',
  };

  if (typeof query.classId === 'string' && query.classId.length > 0) {
    filter.classId = query.classId;
  }
  if (typeof query.day === 'string' && query.day.length > 0) {
    filter.day = query.day;
  }

  if (actor.role === 'student') {
    const student = await UserModel.findById(actor.userId)
      .select('classId')
      .lean();
    if (!student?.classId) return [];
    filter.classId = student.classId;
  } else if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    filter.$or = [
      { teacherId: actor.userId },
      { classId: { $in: teacher?.assignedClassIds ?? [] } },
    ];
  }

  return TimetableSlotModel.find(filter).sort({ day: 1, startTime: 1 }).lean();
}

export async function createTimetableSlot(
  actor: AuthenticatedActor,
  input: {
    readonly classId: string;
    readonly batchId?: string | null;
    readonly teacherId: string;
    readonly day: 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN';
    readonly specificDate?: string | null;
    readonly isRecurring?: boolean;
    readonly effectiveFrom?: string | null;
    readonly effectiveTo?: string | null;
    readonly isSpecialHolidaySession?: boolean;
    readonly kind: 'CLASS' | 'BREAK';
    readonly subject: string;
    readonly startTime: string;
    readonly endTime: string;
    readonly room: string;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can edit timetable slots.');
  }

  const startMins = timeToMinutes(input.startTime);
  const endMins = timeToMinutes(input.endTime);
  if (endMins <= startMins) {
    throw AppError.validation('endTime must be later than startTime.');
  }

  const [teacher, classBatch] = await Promise.all([
    UserModel.findOne({
      _id: input.teacherId,
      instituteId: actor.instituteId,
      role: 'teacher',
    })
      .select('fullName assignedClassIds assignedSubjects')
      .lean(),
    ClassBatchModel.findOne({
      _id: input.classId,
      instituteId: actor.instituteId,
    })
      .select('teacherIds')
      .lean(),
  ]);

  if (!teacher) {
    throw AppError.notFound('Assigned teacher was not found.');
  }
  if (!classBatch) {
    throw AppError.notFound('Target class was not found.');
  }

  const teacherAssignedToClass =
    teacher.assignedClassIds.includes(input.classId) ||
    classBatch.teacherIds.includes(input.teacherId);
  if (input.kind === 'CLASS' && !teacherAssignedToClass) {
    throw AppError.forbidden(
      'Cannot schedule teacher for an unassigned class. Update teacher assignments first.',
    );
  }
  if (
    input.kind === 'CLASS' &&
    teacher.assignedSubjects.length > 0 &&
    !teacher.assignedSubjects.includes(input.subject)
  ) {
    throw AppError.forbidden(
      `Teacher is not assigned to teach subject "${input.subject}".`,
    );
  }

  if (input.specificDate) {
    const hol = await findApprovedHolidaysForClassOnDate({
      instituteId: actor.instituteId,
      date: input.specificDate,
      classId: input.classId,
      batchId: input.batchId ?? null,
    });
    if (hol.hasFullDayHoliday && !input.isSpecialHolidaySession) {
      throw AppError.conflict(
        `Date ${input.specificDate} is an approved holiday. Mark as special holiday session to schedule cleanly.`,
      );
    }
    if (hol.hasFullDayHoliday && !hol.allowsSpecialClass) {
      throw AppError.forbidden(
        `Approved holiday on ${input.specificDate} does not permit special sessions.`,
      );
    }
  }

  const existingDaySlots = await TimetableSlotModel.find({
    instituteId: actor.instituteId,
    day: input.day,
    status: 'ACTIVE',
    $or: [{ teacherId: input.teacherId }, { classId: input.classId }],
  }).lean();

  for (const slot of existingDaySlots) {
    if (
      input.specificDate &&
      slot.specificDate &&
      input.specificDate !== slot.specificDate
    ) {
      continue;
    }
    const existingStart = timeToMinutes(slot.startTime);
    const existingEnd = timeToMinutes(slot.endTime);
    const overlaps = startMins < existingEnd && existingStart < endMins;
    if (!overlaps) continue;

    if (slot.teacherId === input.teacherId) {
      throw AppError.conflict(
        `Teacher already has a timetable slot (${slot.startTime}-${slot.endTime}) on ${input.day}.`,
      );
    }
    if (
      slot.classId === input.classId &&
      (!input.batchId || !slot.batchId || slot.batchId === input.batchId)
    ) {
      throw AppError.conflict(
        `Class/batch already has a timetable slot (${slot.startTime}-${slot.endTime}) on ${input.day}.`,
      );
    }
  }

  const created = await TimetableSlotModel.create({
    instituteId: actor.instituteId,
    classId: input.classId,
    batchId: input.batchId ?? null,
    teacherId: input.teacherId,
    teacherName: teacher.fullName,
    day: input.day,
    specificDate: input.specificDate ?? null,
    isRecurring: input.specificDate ? false : (input.isRecurring ?? true),
    effectiveFrom: input.effectiveFrom ?? null,
    effectiveTo: input.effectiveTo ?? null,
    isSpecialHolidaySession: Boolean(input.isSpecialHolidaySession),
    kind: input.kind,
    subject: input.subject,
    startTime: input.startTime,
    endTime: input.endTime,
    room: input.room,
    status: 'ACTIVE',
  });

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'TIMETABLE',
    action: created.isSpecialHolidaySession
      ? 'TIMETABLE_SPECIAL_HOLIDAY_SLOT_CREATED'
      : 'TIMETABLE_SLOT_CREATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'TimetableSlot',
    targetEntityId: String(created._id),
    nextState: {
      classId: input.classId,
      teacherId: input.teacherId,
      day: input.day,
      specificDate: created.specificDate,
      startTime: input.startTime,
      endTime: input.endTime,
    },
    reason: created.isSpecialHolidaySession
      ? 'Authorized special holiday session scheduled.'
      : 'Timetable slot created.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return created;
}

export async function updateTimetableSlot(
  actor: AuthenticatedActor,
  slotId: string,
  input: {
    readonly teacherId?: string;
    readonly day?: 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN';
    readonly specificDate?: string | null;
    readonly subject?: string;
    readonly startTime?: string;
    readonly endTime?: string;
    readonly room?: string;
    readonly changeReason: string;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can update timetable slots.');
  }

  const existing = await TimetableSlotModel.findOne({
    _id: slotId,
    instituteId: actor.instituteId,
  }).lean();
  if (!existing) {
    throw AppError.notFound('Timetable slot not found.');
  }

  const nextStart = input.startTime ?? existing.startTime;
  const nextEnd = input.endTime ?? existing.endTime;
  const startMins = timeToMinutes(nextStart);
  const endMins = timeToMinutes(nextEnd);
  if (endMins <= startMins) {
    throw AppError.validation('endTime must be later than startTime.');
  }

  const nextTeacherId = input.teacherId ?? existing.teacherId;
  const nextDay = input.day ?? existing.day;
  const nextSubject = input.subject ?? existing.subject;

  const teacher = await UserModel.findOne({
    _id: nextTeacherId,
    instituteId: actor.instituteId,
    role: 'teacher',
  })
    .select('fullName assignedClassIds assignedSubjects')
    .lean();
  if (!teacher) {
    throw AppError.notFound('Target teacher not found.');
  }
  if (existing.kind === 'CLASS' && !teacher.assignedClassIds.includes(existing.classId)) {
    throw AppError.forbidden('Target teacher is not assigned to this class.');
  }

  const potentialConflicts = await TimetableSlotModel.find({
    _id: { $ne: slotId },
    instituteId: actor.instituteId,
    day: nextDay,
    status: 'ACTIVE',
    $or: [{ teacherId: nextTeacherId }, { classId: existing.classId }],
  }).lean();

  for (const slot of potentialConflicts) {
    const overlaps =
      startMins < timeToMinutes(slot.endTime) &&
      timeToMinutes(slot.startTime) < endMins;
    if (!overlaps) continue;
    if (slot.teacherId === nextTeacherId) {
      throw AppError.conflict(
        `Updated slot conflicts with teacher's ${slot.startTime}-${slot.endTime} schedule.`,
      );
    }
    if (
      slot.classId === existing.classId &&
      (!existing.batchId || !slot.batchId || slot.batchId === existing.batchId)
    ) {
      throw AppError.conflict(
        `Updated slot conflicts with class/batch ${slot.startTime}-${slot.endTime} schedule.`,
      );
    }
  }

  const updated = await TimetableSlotModel.findOneAndUpdate(
    { _id: slotId, instituteId: actor.instituteId },
    {
      $set: {
        teacherId: nextTeacherId,
        teacherName: teacher.fullName,
        day: nextDay,
        specificDate:
          input.specificDate !== undefined
            ? input.specificDate
            : existing.specificDate,
        subject: nextSubject,
        startTime: nextStart,
        endTime: nextEnd,
        room: input.room ?? existing.room,
        lastChangedReason: input.changeReason,
      },
    },
    { new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'TIMETABLE',
    action: 'TIMETABLE_SLOT_UPDATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'TimetableSlot',
    targetEntityId: slotId,
    previousState: {
      day: existing.day,
      startTime: existing.startTime,
      endTime: existing.endTime,
      room: existing.room,
      teacherId: existing.teacherId,
    },
    nextState: {
      day: nextDay,
      startTime: nextStart,
      endTime: nextEnd,
      room: updated?.room,
      teacherId: nextTeacherId,
    },
    reason: input.changeReason,
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated;
}

export async function cancelTimetableSlot(
  actor: AuthenticatedActor,
  slotId: string,
  input: { readonly cancelledDate?: string; readonly reason: string },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Only admins or assigned teachers can cancel classes.');
  }

  const existing = await TimetableSlotModel.findOne({
    _id: slotId,
    instituteId: actor.instituteId,
  }).lean();
  if (!existing) {
    throw AppError.notFound('Timetable slot not found.');
  }

  if (actor.role === 'teacher' && existing.teacherId !== actor.userId) {
    throw AppError.forbidden('Teachers can only cancel their own assigned timetable slots.');
  }

  const updated = input.cancelledDate
    ? await TimetableSlotModel.findOneAndUpdate(
        { _id: slotId, instituteId: actor.instituteId },
        {
          $addToSet: { cancelledDates: input.cancelledDate },
          $set: {
            cancellationReason: input.reason,
            cancelledById: actor.userId,
          },
        },
        { new: true },
      ).lean()
    : await TimetableSlotModel.findOneAndUpdate(
        { _id: slotId, instituteId: actor.instituteId },
        {
          $set: {
            status: 'CANCELLED',
            cancellationReason: input.reason,
            cancelledById: actor.userId,
          },
        },
        { new: true },
      ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'TIMETABLE',
    action: input.cancelledDate
      ? 'TIMETABLE_DATE_CANCELLED'
      : 'TIMETABLE_SLOT_CANCELLED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'TimetableSlot',
    targetEntityId: slotId,
    nextState: {
      cancelledDate: input.cancelledDate ?? 'PERMANENT',
      status: updated?.status,
    },
    reason: input.reason,
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated;
}

export async function deleteTimetableSlot(
  actor: AuthenticatedActor,
  slotId: string,
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can delete timetable slots.');
  }

  const deleted = await TimetableSlotModel.findOneAndDelete({
    _id: slotId,
    instituteId: actor.instituteId,
  }).lean();
  if (!deleted) {
    throw AppError.notFound('Timetable slot not found.');
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'TIMETABLE',
    action: 'TIMETABLE_SLOT_DELETED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'TimetableSlot',
    targetEntityId: slotId,
    previousState: {
      classId: deleted.classId,
      subject: deleted.subject,
      day: deleted.day,
      startTime: deleted.startTime,
      endTime: deleted.endTime,
    },
    reason: 'Administrator deleted timetable slot.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return { deleted: true, id: String(deleted._id) };
}

export async function getTimetableDaySchedule(
  actor: AuthenticatedActor,
  params: { readonly date: string; readonly classId?: string },
) {
  const [y, mo, d] = params.date.split('-').map(Number);
  const weekdayIdx = new Date(Date.UTC(y!, mo! - 1, d!)).getUTCDay();
  const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
  const day = DAY_NAMES[weekdayIdx] ?? 'MON';

  const slots = await listTimetableSlots(actor, {
    ...(params.classId ? { classId: params.classId } : {}),
  });

  const activeForDay = slots.filter((s) => {
    if (s.cancelledDates?.includes(params.date)) return false;
    if (s.specificDate) return s.specificDate === params.date;
    if (s.effectiveFrom && params.date < s.effectiveFrom) return false;
    if (s.effectiveTo && params.date > s.effectiveTo) return false;
    return s.day === day;
  });

  const holidayInfo = await findApprovedHolidaysForClassOnDate({
    instituteId: actor.instituteId,
    date: params.date,
    classId: params.classId ?? null,
  });

  return {
    date: params.date,
    day,
    isHoliday: holidayInfo.hasAnyHoliday,
    hasFullDayHoliday: holidayInfo.hasFullDayHoliday,
    holidays: holidayInfo.structured,
    slots: activeForDay,
  };
}

export async function listCalendarEvents(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  const { page, limit, skip } = parsePagination(query, { limit: 30 });
  const filter: Record<string, unknown> = { instituteId: actor.instituteId };

  if (typeof query.category === 'string' && query.category.length > 0) {
    filter.category = query.category;
  }
  if (typeof query.fromDate === 'string' || typeof query.toDate === 'string') {
    const dateRange: Record<string, string> = {};
    if (typeof query.fromDate === 'string') dateRange.$gte = query.fromDate;
    if (typeof query.toDate === 'string') dateRange.$lte = query.toDate;
    filter.eventDate = dateRange;
  }

  if (actor.role === 'student') {
    const student = await UserModel.findById(actor.userId)
      .select('classId')
      .lean();
    filter.$or = [{ classId: null }, { classId: student?.classId ?? '__none__' }];
  }

  const [items, totalItems] = await Promise.all([
    CalendarEventModel.find(filter)
      .sort({ eventDate: 1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    CalendarEventModel.countDocuments(filter),
  ]);

  return { items, page, limit, totalItems };
}

export async function createCalendarEvent(
  actor: AuthenticatedActor,
  input: {
    readonly title: string;
    readonly category: 'HOLIDAY' | 'EXAM' | 'EVENT' | 'TIMETABLE_CHANGE';
    readonly eventDate: string;
    readonly startTime?: string | null;
    readonly endTime?: string | null;
    readonly classId?: string | null;
    readonly batchId?: string | null;
    readonly isHoliday?: boolean;
    readonly description: string;
  },
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can publish calendar events or holidays.');
  }

  return CalendarEventModel.create({
    instituteId: actor.instituteId,
    title: input.title,
    category: input.category,
    eventDate: input.eventDate,
    startTime: input.startTime ?? null,
    endTime: input.endTime ?? null,
    classId: input.classId ?? null,
    batchId: input.batchId ?? null,
    isHoliday: input.isHoliday ?? input.category === 'HOLIDAY',
    description: input.description,
    createdById: actor.userId,
  });
}

export async function updateCalendarEvent(
  actor: AuthenticatedActor,
  eventId: string,
  input: {
    readonly title?: string;
    readonly category?: 'HOLIDAY' | 'EXAM' | 'EVENT' | 'TIMETABLE_CHANGE';
    readonly eventDate?: string;
    readonly startTime?: string | null;
    readonly endTime?: string | null;
    readonly classId?: string | null;
    readonly batchId?: string | null;
    readonly isHoliday?: boolean;
    readonly description?: string;
  },
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can update calendar events.');
  }

  const updates: Record<string, unknown> = {};
  if (input.title !== undefined) updates.title = input.title;
  if (input.category !== undefined) updates.category = input.category;
  if (input.eventDate !== undefined) updates.eventDate = input.eventDate;
  if (input.startTime !== undefined) updates.startTime = input.startTime;
  if (input.endTime !== undefined) updates.endTime = input.endTime;
  if (input.classId !== undefined) updates.classId = input.classId;
  if (input.batchId !== undefined) updates.batchId = input.batchId;
  if (input.isHoliday !== undefined) updates.isHoliday = input.isHoliday;
  if (input.description !== undefined) updates.description = input.description;

  const updated = await CalendarEventModel.findOneAndUpdate(
    { _id: eventId, instituteId: actor.instituteId },
    { $set: updates },
    { new: true },
  ).lean();

  if (!updated) {
    throw AppError.notFound('Calendar event not found.');
  }
  return updated;
}

export async function deleteCalendarEvent(
  actor: AuthenticatedActor,
  eventId: string,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can delete calendar events.');
  }

  const deleted = await CalendarEventModel.findOneAndDelete({
    _id: eventId,
    instituteId: actor.instituteId,
  }).lean();

  if (!deleted) {
    throw AppError.notFound('Calendar event not found.');
  }
  return { deleted: true, id: String(deleted._id) };
}
