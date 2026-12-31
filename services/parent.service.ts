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
import { recordAuditLog } from './audit.service';
import {
  sanitizeUserForClient,
  type RequestTraceContext,
} from './auth.service';
import { getStudentAttendanceSummary } from './attendance.service';
import { listMyNotifications } from './notification.service';
import { getStudentResults } from './results.service';

export async function linkParentToStudents(
  actor: AuthenticatedActor,
  input: {
    readonly parentId: string;
    readonly studentIds: readonly string[];
    readonly mode: 'REPLACE' | 'APPEND' | 'REMOVE';
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can manage parent-child account links.');
  }

  const parent = await UserModel.findOne({
    _id: input.parentId,
    instituteId: actor.instituteId,
    role: 'parent',
  });
  if (!parent) {
    throw AppError.notFound('Target parent account was not found.');
  }

  const validStudents = await UserModel.find({
    _id: { $in: input.studentIds },
    instituteId: actor.instituteId,
    role: 'student',
  })
    .select('_id')
    .lean();

  if (validStudents.length !== input.studentIds.length) {
    throw AppError.notFound(
      'One or more target student accounts were not found in this institute.',
    );
  }

  const currentSet = new Set(parent.linkedStudentIds ?? []);
  if (input.mode === 'REPLACE') {
    currentSet.clear();
    for (const sid of input.studentIds) currentSet.add(sid);
  } else if (input.mode === 'APPEND') {
    for (const sid of input.studentIds) currentSet.add(sid);
  } else {
    for (const sid of input.studentIds) currentSet.delete(sid);
  }

  const nextLinkedIds = Array.from(currentSet);
  const updated = await UserModel.findOneAndUpdate(
    { _id: input.parentId, instituteId: actor.instituteId },
    { $set: { linkedStudentIds: nextLinkedIds } },
    { new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'PARENT_LINK',
    action: `PARENT_CHILDREN_${input.mode}`,
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'User',
    targetEntityId: input.parentId,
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
