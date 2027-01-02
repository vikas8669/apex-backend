import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import type { AuthenticatedActor } from '../middleware/auth.middleware';
import {
  CalendarEventModel,
  ClassBatchModel,
  TimetableSlotModel,
} from '../models/academic.model';
import { AttendanceRecordModel } from '../models/attendance.model';
import { MarksSheetModel } from '../models/examination.model';
import { HolidayRecordModel } from '../models/holiday.model';
import { McqAttemptModel } from '../models/mcq.model';
import { NotificationModel } from '../models/notification.model';
import { UserModel } from '../models/user.model';
import { AppError } from '../utils/app-error';
import { getTodayIstCalendarDate } from '../utils/date-time';
import { escapeSearchRegex, parsePagination } from '../utils/pagination';
import { runInTransaction } from '../utils/transaction';
import { recordAuditLog } from './audit.service';
import {
  sanitizeUserForClient,
  type RequestTraceContext,
} from './auth.service';
import { getStudentAttendanceSummary } from './attendance.service';
import { listMyNotifications } from './notification.service';
import { getStudentResults } from './results.service';

async function syncParentDetailsToStudents(params: {
  readonly instituteId: string;
  readonly studentIds: readonly string[];
  readonly fatherName?: string;
  readonly motherName?: string;
  readonly address?: string;
  readonly overwriteExisting?: boolean;
  readonly session?: mongoose.ClientSession | null;
}) {
  if (params.studentIds.length === 0) return;

  if (!params.overwriteExisting) {
    if (params.fatherName?.trim()) {
      await UserModel.updateMany(
        {
          _id: { $in: params.studentIds },
          instituteId: params.instituteId,
          role: 'student',
          $or: [
            { fatherName: { $exists: false } },
            { fatherName: '' },
            { fatherName: null },
          ],
        },
        { $set: { fatherName: params.fatherName.trim() } },
        params.session ? { session: params.session } : undefined,
      );
    }
    return;
  }

  const studentPatch: Record<string, string> = {};
  if (params.fatherName?.trim()) studentPatch.fatherName = params.fatherName.trim();
  if (params.motherName?.trim()) studentPatch.motherName = params.motherName.trim();
  if (params.address?.trim()) studentPatch.address = params.address.trim();
  if (Object.keys(studentPatch).length === 0) return;

  await UserModel.updateMany(
    {
      _id: { $in: params.studentIds },
      instituteId: params.instituteId,
      role: 'student',
    },
    { $set: studentPatch },
    params.session ? { session: params.session } : undefined,
  );
}

export async function createParentAccount(
  actor: AuthenticatedActor,
  input: {
    readonly username: string;
    readonly fullName?: string;
    readonly fatherName?: string;
    readonly motherName?: string;
    readonly phone: string;
    readonly email?: string;
    readonly address?: string;
    readonly password: string;
    readonly linkedStudentIds: readonly string[];
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can create parent profiles.');
  }

  const normalizedUsername = input.username.trim().toLowerCase();
  const normalizedEmail = input.email?.trim()
    ? input.email.trim().toLowerCase()
    : undefined;
  const displayName = (input.fullName ?? input.fatherName ?? '').trim();
  if (displayName.length < 2) {
    throw AppError.validation('Parent display name must be at least 2 characters.');
  }
  const phone = input.phone.trim();
  const fatherName = input.fatherName?.trim() || undefined;
  const motherName = input.motherName?.trim() || undefined;
  const address = input.address?.trim() || undefined;
  const linkedStudentIds = Array.from(new Set(input.linkedStudentIds ?? []));
  if (linkedStudentIds.length === 0) {
    throw AppError.validation('Select at least one registered student to link.');
  }
  const isLiveDb = mongoose.connection.readyState === 1;

  if (isLiveDb) {
    const dupUser = await UserModel.findOne({
      instituteId: actor.instituteId,
      username: normalizedUsername,
    })
      .select('_id')
      .lean();
    if (dupUser) {
      throw AppError.conflict(
        `Username "${normalizedUsername}" is already in use. Please choose another username.`,
      );
    }
  }

  const validStudents = await UserModel.find({
    _id: { $in: linkedStudentIds },
    instituteId: actor.instituteId,
    role: 'student',
  })
    .select('_id')
    .lean();

  if (validStudents.length !== linkedStudentIds.length) {
    throw AppError.notFound(
      'One or more selected students were not found in this institute.',
    );
  }

  const passwordHash = await bcrypt.hash(input.password, 12);

  return runInTransaction(async (session) => {
    const parentPayload = {
      instituteId: actor.instituteId,
      username: normalizedUsername,
      fullName: displayName,
      ...(fatherName ? { fatherName } : {}),
      ...(motherName ? { motherName } : {}),
      phone,
      ...(address ? { address } : {}),
      ...(normalizedEmail ? { email: normalizedEmail } : {}),
      role: 'parent' as const,
      status: 'ACTIVE' as const,
      passwordHash,
      linkedStudentIds,
    };

    const createdParent = session
      ? (await UserModel.create([parentPayload], { session }))[0]!
      : await UserModel.create(parentPayload);

    await syncParentDetailsToStudents({
      instituteId: actor.instituteId,
      studentIds: linkedStudentIds,
      fatherName: fatherName ?? displayName,
      motherName,
      address,
      overwriteExisting: Boolean(fatherName || motherName || address),
      session,
    });

    await recordAuditLog(
      {
        instituteId: actor.instituteId,
        category: 'USER',
        action: 'PARENT_CREATED',
        actorId: actor.userId,
        actorName: actor.fullName,
        actorRole: actor.role,
        targetEntityType: 'User',
        targetEntityId: String(createdParent._id),
        nextState: {
          username: normalizedUsername,
          fullName: displayName,
          linkedStudentIds,
        },
        reason: 'Administrator created parent profile linked to registered student(s).',
        requestId: trace?.requestId,
        ipAddress: trace?.ipAddress,
      },
      session,
    );

    return sanitizeUserForClient(createdParent);
  });
}

export async function listParents(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can browse institute parent profiles.');
  }

  const { page, limit, skip } = parsePagination(query);
  const filter: Record<string, unknown> = {
    instituteId: actor.instituteId,
    role: 'parent',
  };

  if (typeof query.status === 'string' && query.status.length > 0) {
    filter.status = query.status;
  }
  if (typeof query.search === 'string' && query.search.trim().length > 0) {
    const safeRx = new RegExp(escapeSearchRegex(query.search.trim()), 'i');
    filter.$or = [
      { fullName: safeRx },
      { fatherName: safeRx },
      { motherName: safeRx },
      { username: safeRx },
      { phone: safeRx },
    ];
  }

  const [docs, totalItems] = await Promise.all([
    UserModel.find(filter)
      .sort({ createdAt: -1, fullName: 1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    UserModel.countDocuments(filter),
  ]);

  const allLinkedIds = Array.from(
    new Set(docs.flatMap((p) => p.linkedStudentIds ?? [])),
  );
  const linkedStudents =
    allLinkedIds.length > 0
      ? await UserModel.find({
          _id: { $in: allLinkedIds },
          instituteId: actor.instituteId,
          role: 'student',
        })
          .select('fullName rollNumber classId')
          .lean()
      : [];

  const studentById = new Map(
    linkedStudents.map((s) => [
      String(s._id),
      {
        id: String(s._id),
        fullName: s.fullName,
        rollNumber: s.rollNumber ?? '',
        classId: s.classId ?? null,
      },
    ]),
  );

  return {
    items: docs.map((p) => ({
      ...sanitizeUserForClient(p),
      linkedStudents: (p.linkedStudentIds ?? [])
        .map((sid) => studentById.get(sid))
        .filter((s): s is NonNullable<typeof s> => Boolean(s)),
    })),
    page,
    limit,
    totalItems,
  };
}

export async function linkParentToStudents(
  actor: AuthenticatedActor,
  input:
    | {
        readonly parentId: string;
        readonly studentIds: readonly string[];
        readonly mode: 'REPLACE' | 'APPEND' | 'REMOVE';
      }
    | {
        readonly parentUsername: string;
        readonly studentId: string;
        readonly mode?: 'REPLACE' | 'APPEND' | 'REMOVE';
      },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can manage parent-child account links.');
  }

  const mode = input.mode ?? 'APPEND';
  const parent =
    'parentId' in input
      ? await UserModel.findOne({
          _id: input.parentId,
          instituteId: actor.instituteId,
          role: 'parent',
        })
      : await UserModel.findOne({
          instituteId: actor.instituteId,
          role: 'parent',
          username: input.parentUsername.trim().toLowerCase(),
        });

  if (!parent) {
    throw AppError.notFound('Target parent account was not found.');
  }

  const parentId = String(parent._id);
  const studentIds =
    'studentIds' in input ? input.studentIds : [input.studentId];

  const validStudents = await UserModel.find({
    _id: { $in: studentIds },
    instituteId: actor.instituteId,
    role: 'student',
  })
    .select('_id')
    .lean();

  if (validStudents.length !== studentIds.length) {
    throw AppError.notFound(
      'One or more target student accounts were not found in this institute.',
    );
  }

  const currentSet = new Set(parent.linkedStudentIds ?? []);
  if (mode === 'REPLACE') {
    currentSet.clear();
    for (const sid of studentIds) currentSet.add(sid);
  } else if (mode === 'APPEND') {
    for (const sid of studentIds) currentSet.add(sid);
  } else {
    for (const sid of studentIds) currentSet.delete(sid);
  }

  const nextLinkedIds = Array.from(currentSet);
  const updated = await UserModel.findOneAndUpdate(
    { _id: parentId, instituteId: actor.instituteId },
    { $set: { linkedStudentIds: nextLinkedIds } },
    { new: true },
  ).lean();

  if (mode !== 'REMOVE') {
    await syncParentDetailsToStudents({
      instituteId: actor.instituteId,
      studentIds,
      fatherName: parent.fatherName ?? parent.fullName,
      motherName: parent.motherName,
      address: parent.address,
    });
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'PARENT_LINK',
    action: `PARENT_CHILDREN_${mode}`,
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'User',
    targetEntityId: parentId,
    previousState: { linkedStudentIds: parent.linkedStudentIds },
    nextState: { linkedStudentIds: nextLinkedIds },
    reason: 'Administrator updated secure parent-child mapping.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  if (!updated) {
    throw AppError.notFound('Parent user not found.');
  }

  return sanitizeUserForClient(updated);
}

export async function assertParentOwnsStudentLink(
  actor: AuthenticatedActor,
  studentId: string,
): Promise<void> {
  if (actor.role !== 'parent') {
    throw AppError.forbidden('Endpoint is restricted to parent accounts.');
  }

  const parent = await UserModel.findOne({
    _id: actor.userId,
    instituteId: actor.instituteId,
    role: 'parent',
  })
    .select('linkedStudentIds')
    .lean();

  if (!parent || !parent.linkedStudentIds.includes(studentId)) {
    throw AppError.forbidden(
      'Access denied: you are not linked to this student record.',
    );
  }
}

export async function getParentChildren(actor: AuthenticatedActor) {
  if (actor.role !== 'parent') {
    throw AppError.forbidden('Only parent accounts can list linked children.');
  }

  const parent = await UserModel.findOne({
    _id: actor.userId,
    instituteId: actor.instituteId,
    role: 'parent',
  })
    .select('linkedStudentIds')
    .lean();

  const childIds = parent?.linkedStudentIds ?? [];
  if (childIds.length === 0) {
    return [];
  }

  const [students, attendanceBuckets, publishedSheets, mcqAttempts, classBatches] =
    await Promise.all([
      UserModel.find({
        _id: { $in: childIds },
        instituteId: actor.instituteId,
        role: 'student',
      }).lean(),
      AttendanceRecordModel.aggregate<{
        _id: { studentId: string; status: string };
        count: number;
      }>([
        {
          $match: {
            instituteId: actor.instituteId,
            studentId: { $in: childIds },
          },
        },
        {
          $group: {
            _id: { studentId: '$studentId', status: '$status' },
            count: { $sum: 1 },
          },
        },
      ]),
      MarksSheetModel.find({
        instituteId: actor.instituteId,
        workflowStatus: 'PUBLISHED',
        'rows.studentId': { $in: childIds },
      })
        .select('examId rows.studentId')
        .lean(),
      McqAttemptModel.find({
        instituteId: actor.instituteId,
        studentId: { $in: childIds },
        status: 'SUBMITTED',
      })
        .select('studentId')
        .lean(),
      ClassBatchModel.find({ instituteId: actor.instituteId })
        .select('className batchName')
        .lean(),
    ]);

  const classById = new Map(classBatches.map((c) => [String(c._id), c]));

  const statsByChild = new Map<string, { present: number; total: number }>();
  for (const bucket of attendanceBuckets) {
    const sid = bucket._id.studentId;
    const status = bucket._id.status;
    const entry = statsByChild.get(sid) ?? { present: 0, total: 0 };
    if (status === 'PRESENT' || status === 'LATE') {
      entry.present += bucket.count;
      entry.total += bucket.count;
    } else if (status === 'ABSENT' || status === 'NOT_SUBMITTED') {
      entry.total += bucket.count;
    }
    statsByChild.set(sid, entry);
  }

  const publishedCountByChild = new Map<string, number>();
  for (const sheet of publishedSheets) {
    for (const row of sheet.rows ?? []) {
      publishedCountByChild.set(
        row.studentId,
        (publishedCountByChild.get(row.studentId) ?? 0) + 1,
      );
    }
  }

  const mcqCountByChild = new Map<string, number>();
  for (const att of mcqAttempts) {
    mcqCountByChild.set(att.studentId, (mcqCountByChild.get(att.studentId) ?? 0) + 1);
  }

  return students.map((child) => {
    const childId = String(child._id);
    const att = statsByChild.get(childId) ?? { present: 0, total: 0 };
    const attendancePercentage =
      att.total > 0 ? Math.round((att.present / att.total) * 10000) / 100 : 100;
    const cls = child.classId ? classById.get(child.classId) : undefined;

    return {
      ...sanitizeUserForClient(child),
      className: cls?.className ?? null,
      batchName: cls?.batchName ?? null,
      attendancePercentage,
      publishedResultsCount: publishedCountByChild.get(childId) ?? 0,
      completedMcqTestsCount: mcqCountByChild.get(childId) ?? 0,
    };
  });
}

export async function getParentDashboard(actor: AuthenticatedActor) {
  const children = await getParentChildren(actor);
  const childClassIds = children
    .map((c) => c.classId)
    .filter((id): id is string => Boolean(id));
  const todayIst = getTodayIstCalendarDate();

  const [
    unreadNotificationCount,
    recentNotifications,
    upcomingEvents,
    upcomingApprovedHolidays,
  ] = await Promise.all([
    NotificationModel.countDocuments({
      instituteId: actor.instituteId,
      recipientUserId: actor.userId,
      isRead: false,
    }),
    NotificationModel.find({
      instituteId: actor.instituteId,
      recipientUserId: actor.userId,
    })
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
    CalendarEventModel.find({
      instituteId: actor.instituteId,
      eventDate: { $gte: todayIst },
      $or: [{ classId: null }, { classId: { $in: childClassIds } }],
    })
      .sort({ eventDate: 1 })
      .limit(10)
      .lean(),
    HolidayRecordModel.find({
      instituteId: actor.instituteId,
      approvalStatus: 'APPROVED',
      date: { $gte: todayIst },
      $or: [
        { scope: 'INSTITUTE' },
        { classIds: { $in: childClassIds } },
      ],
    })
      .sort({ date: 1 })
      .limit(10)
      .lean(),
  ]);

  return {
    childrenCount: children.length,
    children,
    unreadNotificationCount,
    recentNotifications,
    upcomingEvents,
    upcomingApprovedHolidays,
  };
}

export async function getParentChildAttendance(
  actor: AuthenticatedActor,
  studentId: string,
  query: Record<string, unknown>,
) {
  await assertParentOwnsStudentLink(actor, studentId);
  return getStudentAttendanceSummary(actor, studentId, query);
}

export async function getParentChildTimetable(
  actor: AuthenticatedActor,
  studentId: string,
) {
  await assertParentOwnsStudentLink(actor, studentId);

  const student = await UserModel.findOne({
    _id: studentId,
    instituteId: actor.instituteId,
    role: 'student',
  })
    .select('classId batchId fullName')
    .lean();

  if (!student || !student.classId) {
    return { studentId, slots: [] };
  }

  const slots = await TimetableSlotModel.find({
    instituteId: actor.instituteId,
    classId: student.classId,
    status: 'ACTIVE',
    $or: [{ batchId: null }, { batchId: student.batchId }],
  })
    .sort({ day: 1, startTime: 1 })
    .lean();

  return {
    studentId,
    studentName: student.fullName,
    classId: student.classId,
    slots,
  };
}

export async function getParentChildResults(
  actor: AuthenticatedActor,
  studentId: string,
) {
  await assertParentOwnsStudentLink(actor, studentId);
  return getStudentResults(actor, studentId);
}

export async function getParentChildHolidays(
  actor: AuthenticatedActor,
  studentId: string,
) {
  await assertParentOwnsStudentLink(actor, studentId);

  const student = await UserModel.findOne({
    _id: studentId,
    instituteId: actor.instituteId,
    role: 'student',
  })
    .select('classId batchId fullName')
    .lean();

  if (!student) {
    throw AppError.notFound('Linked child record not found.');
  }

  const holidays = await HolidayRecordModel.find({
    instituteId: actor.instituteId,
    approvalStatus: 'APPROVED',
    $or: [
      { scope: 'INSTITUTE' },
      ...(student.classId ? [{ classIds: student.classId }] : []),
      ...(student.batchId ? [{ batchIds: student.batchId }] : []),
    ],
  })
    .sort({ date: 1 })
    .lean();

  return {
    studentId,
    studentName: student.fullName,
    holidays,
  };
}

export async function getParentNotifications(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  if (actor.role !== 'parent') {
    throw AppError.forbidden('Only parent accounts can access parent notifications.');
  }
  return listMyNotifications(actor, query);
}
