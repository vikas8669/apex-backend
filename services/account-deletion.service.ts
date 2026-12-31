import type { ClientSession } from 'mongoose';
import { getCloudinaryClient } from '../config/cloudinary';
import { env } from '../config/env';
import type { UserRole } from '../constants/roles';
import type { AuthenticatedActor } from '../middleware/auth.middleware';
import {
  AcademicSessionModel,
  CalendarEventModel,
  ClassBatchModel,
  EnrollmentModel,
  TimetableSlotModel,
} from '../models/academic.model';
import {
  AttendanceRecordModel,
  AttendanceSessionModel,
} from '../models/attendance.model';
import { AuditLogModel } from '../models/audit-log.model';
import { ExamModel, MarksSheetModel } from '../models/examination.model';
import { HolidayRecordModel } from '../models/holiday.model';
import { StudentIdCardModel } from '../models/id-card.model';
import { InstituteModel } from '../models/institute.model';
import {
  McqAnswerKeyModel,
  McqAttemptModel,
  McqTestModel,
} from '../models/mcq.model';
import { MediaAssetModel } from '../models/media.model';
import {
  DevicePushTokenModel,
  NotificationModel,
  ReminderScheduleModel,
} from '../models/notification.model';
import { RecoveryCodeModel } from '../models/recovery-code.model';
import { UserModel, type UserDocument } from '../models/user.model';
import { AppError } from '../utils/app-error';
import { logger } from '../utils/logger';
import { runInTransaction } from '../utils/transaction';
import { recordAuditLog } from './audit.service';
import type { RequestTraceContext } from './auth.service';

export interface AccountDeletionSummary {
  readonly deleted: true;
  readonly deletedUserId: string;
  readonly deletedUsername: string;
  readonly deletedRole: UserRole;
  readonly cascadeScope: 'USER_AND_RELATED' | 'INSTITUTE_AND_SOLE_ADMIN';
  readonly instituteWiped: boolean;
  readonly cloudinaryAssetsRemoved: number;
  readonly deletedCounts: Readonly<Record<string, number>>;
}

function sessionOpts(session: ClientSession | null) {
  return session ? { session } : undefined;
}

function addCount(
  counts: Record<string, number>,
  key: string,
  result: { readonly deletedCount?: number; readonly modifiedCount?: number } | null | undefined,
): void {
  const n = result?.deletedCount ?? result?.modifiedCount ?? 0;
  if (n > 0) {
    counts[key] = (counts[key] ?? 0) + n;
  }
}

async function collectCloudinaryPublicIds(params: {
  readonly instituteId: string;
  readonly targetUser: Pick<UserDocument, '_id' | 'avatarPublicId'>;
  readonly wipeEntireInstitute: boolean;
}): Promise<string[]> {
  const publicIds = new Set<string>();
  const targetId = String(params.targetUser._id);

  if (params.targetUser.avatarPublicId) {
    publicIds.add(params.targetUser.avatarPublicId);
  }

  const assetFilter = params.wipeEntireInstitute
    ? { instituteId: params.instituteId, status: 'ACTIVE' }
    : {
        instituteId: params.instituteId,
        ownerEntityId: targetId,
        status: 'ACTIVE',
      };

  const assets = await MediaAssetModel.find(assetFilter)
    .select('publicId')
    .lean();
  for (const asset of assets) {
    if (asset.publicId) {
      publicIds.add(asset.publicId);
    }
  }

  if (params.wipeEntireInstitute) {
    const institute = await InstituteModel.findById(params.instituteId)
      .select('logoPublicId')
      .lean();
    if (institute?.logoPublicId) {
      publicIds.add(institute.logoPublicId);
    }
  }

  return Array.from(publicIds);
}

async function destroyCloudinaryPublicIds(
  publicIds: readonly string[],
): Promise<number> {
  if (!env.isCloudinaryConfigured || publicIds.length === 0) {
    return 0;
  }

  const cloudinary = getCloudinaryClient();
  let removed = 0;

  for (const publicId of publicIds) {
    try {
      await cloudinary.uploader.destroy(publicId, { resource_type: 'image' });
      removed += 1;
    } catch (error) {
      const errorDetails =
        error instanceof Error
          ? error.message
          : typeof error === 'object' && error !== null
            ? JSON.stringify(error)
            : String(error);
      logger.warn('MEDIA', 'Cloudinary cleanup failed during account deletion', {
        publicId,
        error: errorDetails,
      });
    }
  }

  return removed;
}

async function deleteCommonUserRelatedData(params: {
  readonly instituteId: string;
  readonly userId: string;
  readonly session: ClientSession | null;
  readonly counts: Record<string, number>;
}): Promise<void> {
  const opts = sessionOpts(params.session);
  const [recovery, tokens, notifications, reminders, media] = await Promise.all([
    RecoveryCodeModel.deleteMany(
      { instituteId: params.instituteId, userId: params.userId },
      opts,
    ),
    DevicePushTokenModel.deleteMany(
      { instituteId: params.instituteId, userId: params.userId },
      opts,
    ),
    NotificationModel.deleteMany(
      {
        instituteId: params.instituteId,
        $or: [{ recipientUserId: params.userId }, { senderId: params.userId }],
      },
      opts,
    ),
    ReminderScheduleModel.deleteMany(
      { instituteId: params.instituteId, createdById: params.userId },
      opts,
    ),
    MediaAssetModel.deleteMany(
      { instituteId: params.instituteId, ownerEntityId: params.userId },
      opts,
    ),
  ]);

  addCount(params.counts, 'recoveryCodes', recovery);
  addCount(params.counts, 'devicePushTokens', tokens);
  addCount(params.counts, 'notifications', notifications);
  addCount(params.counts, 'reminderSchedules', reminders);
  addCount(params.counts, 'mediaAssets', media);
}

async function cascadeDeleteStudentRelatedData(params: {
  readonly instituteId: string;
  readonly studentId: string;
  readonly session: ClientSession | null;
  readonly counts: Record<string, number>;
}): Promise<void> {
  const opts = sessionOpts(params.session);
  const [
    enrollments,
    idCards,
    attendanceRecords,
    mcqAttempts,
    marksPull,
    examsPull,
    mcqTestsPull,
    parentLinksPull,
  ] = await Promise.all([
    EnrollmentModel.deleteMany(
      { instituteId: params.instituteId, studentId: params.studentId },
      opts,
    ),
    StudentIdCardModel.deleteMany(
      { instituteId: params.instituteId, studentId: params.studentId },
      opts,
    ),
    AttendanceRecordModel.deleteMany(
      { instituteId: params.instituteId, studentId: params.studentId },
      opts,
    ),
    McqAttemptModel.deleteMany(
      { instituteId: params.instituteId, studentId: params.studentId },
      opts,
    ),
    MarksSheetModel.updateMany(
      { instituteId: params.instituteId, 'rows.studentId': params.studentId },
      { $pull: { rows: { studentId: params.studentId } } },
      opts,
    ),
    ExamModel.updateMany(
      {
        instituteId: params.instituteId,
        applicableStudentIds: params.studentId,
      },
      { $pull: { applicableStudentIds: params.studentId } },
      opts,
    ),
    McqTestModel.updateMany(
      { instituteId: params.instituteId, eligibleStudentIds: params.studentId },
      { $pull: { eligibleStudentIds: params.studentId } },
      opts,
    ),
    UserModel.updateMany(
      {
        instituteId: params.instituteId,
        role: 'parent',
        linkedStudentIds: params.studentId,
      },
      { $pull: { linkedStudentIds: params.studentId } },
      opts,
    ),
  ]);

  addCount(params.counts, 'enrollments', enrollments);
  addCount(params.counts, 'studentIdCards', idCards);
  addCount(params.counts, 'attendanceRecords', attendanceRecords);
  addCount(params.counts, 'mcqAttempts', mcqAttempts);
  addCount(params.counts, 'marksSheetsUpdated', marksPull);
  addCount(params.counts, 'examsUpdated', examsPull);
  addCount(params.counts, 'mcqTestsUpdated', mcqTestsPull);
  addCount(params.counts, 'parentLinksUpdated', parentLinksPull);
}

async function cascadeDeleteTeacherRelatedData(params: {
  readonly instituteId: string;
  readonly teacherId: string;
  readonly session: ClientSession | null;
  readonly counts: Record<string, number>;
}): Promise<void> {
  const opts = sessionOpts(params.session);

  const [attendanceSessions, exams, mcqTests] = await Promise.all([
    AttendanceSessionModel.find({
      instituteId: params.instituteId,
      teacherId: params.teacherId,
    })
      .select('_id')
      .lean(),
    ExamModel.find({
      instituteId: params.instituteId,
      $or: [
        { examinerTeacherId: params.teacherId },
        { createdById: params.teacherId },
      ],
    })
      .select('_id')
      .lean(),
    McqTestModel.find({
      instituteId: params.instituteId,
      createdById: params.teacherId,
    })
      .select('_id')
      .lean(),
  ]);

  const sessionIds = attendanceSessions.map((s) => String(s._id));
  const examIds = exams.map((e) => String(e._id));
  const mcqTestIds = mcqTests.map((t) => String(t._id));

  const [
    classPull,
    timetableDeleted,
    calendarDeleted,
    attRecordsDeleted,
    attSessionsDeleted,
    marksSheetsDeleted,
    examsDeleted,
    mcqKeysDeleted,
    mcqAttemptsDeleted,
    mcqTestsDeleted,
  ] = await Promise.all([
    ClassBatchModel.updateMany(
      { instituteId: params.instituteId, teacherIds: params.teacherId },
      { $pull: { teacherIds: params.teacherId } },
      opts,
    ),
    TimetableSlotModel.deleteMany(
      { instituteId: params.instituteId, teacherId: params.teacherId },
      opts,
    ),
    CalendarEventModel.deleteMany(
      { instituteId: params.instituteId, createdById: params.teacherId },
      opts,
    ),
    AttendanceRecordModel.deleteMany(
      {
        instituteId: params.instituteId,
        $or: [
          ...(sessionIds.length > 0 ? [{ sessionId: { $in: sessionIds } }] : []),
          { markedById: params.teacherId },
        ],
      },
      opts,
    ),
    AttendanceSessionModel.deleteMany(
      { instituteId: params.instituteId, teacherId: params.teacherId },
      opts,
    ),
    MarksSheetModel.deleteMany(
      {
        instituteId: params.instituteId,
        $or: [
          ...(examIds.length > 0 ? [{ examId: { $in: examIds } }] : []),
          { submittedByTeacherId: params.teacherId },
        ],
      },
      opts,
    ),
    ExamModel.deleteMany(
      {
        instituteId: params.instituteId,
        $or: [
          { examinerTeacherId: params.teacherId },
          { createdById: params.teacherId },
        ],
      },
      opts,
    ),
    mcqTestIds.length > 0
      ? McqAnswerKeyModel.deleteMany(
          { instituteId: params.instituteId, testId: { $in: mcqTestIds } },
          opts,
        )
      : Promise.resolve({ deletedCount: 0 }),
    mcqTestIds.length > 0
      ? McqAttemptModel.deleteMany(
          { instituteId: params.instituteId, testId: { $in: mcqTestIds } },
          opts,
        )
      : Promise.resolve({ deletedCount: 0 }),
    McqTestModel.deleteMany(
      { instituteId: params.instituteId, createdById: params.teacherId },
      opts,
    ),
  ]);

  addCount(params.counts, 'classesUnassigned', classPull);
  addCount(params.counts, 'timetableSlots', timetableDeleted);
  addCount(params.counts, 'calendarEvents', calendarDeleted);
  addCount(params.counts, 'attendanceRecords', attRecordsDeleted);
  addCount(params.counts, 'attendanceSessions', attSessionsDeleted);
  addCount(params.counts, 'marksSheets', marksSheetsDeleted);
  addCount(params.counts, 'examinations', examsDeleted);
  addCount(params.counts, 'mcqAnswerKeys', mcqKeysDeleted);
  addCount(params.counts, 'mcqAttempts', mcqAttemptsDeleted);
  addCount(params.counts, 'mcqTests', mcqTestsDeleted);
}

async function cascadeDeleteCoAdminPersonalData(params: {
  readonly instituteId: string;
  readonly adminId: string;
  readonly session: ClientSession | null;
  readonly counts: Record<string, number>;
}): Promise<void> {
  const opts = sessionOpts(params.session);
  const marksCleared = await MarksSheetModel.updateMany(
    { instituteId: params.instituteId, reviewedByAdminId: params.adminId },
    { $set: { reviewedByAdminId: null } },
    opts,
  );
  addCount(params.counts, 'marksSheetsUnlinked', marksCleared);
}

async function cascadeDeleteEntireInstituteData(params: {
  readonly instituteId: string;
  readonly session: ClientSession | null;
  readonly counts: Record<string, number>;
}): Promise<void> {
  const opts = sessionOpts(params.session);
  const filter = { instituteId: params.instituteId };

  const [
    sessions,
    classes,
    enrollments,
    timetable,
    calendar,
    attSessions,
    attRecords,
    exams,
    marksSheets,
    mcqTests,
    mcqKeys,
    mcqAttempts,
    idCards,
    holidays,
    notifications,
    reminders,
    pushTokens,
    recoveryCodes,
    mediaAssets,
    users,
    auditLogs,
    institute,
  ] = await Promise.all([
    AcademicSessionModel.deleteMany(filter, opts),
    ClassBatchModel.deleteMany(filter, opts),
    EnrollmentModel.deleteMany(filter, opts),
    TimetableSlotModel.deleteMany(filter, opts),
    CalendarEventModel.deleteMany(filter, opts),
    AttendanceSessionModel.deleteMany(filter, opts),
    AttendanceRecordModel.deleteMany(filter, opts),
    ExamModel.deleteMany(filter, opts),
    MarksSheetModel.deleteMany(filter, opts),
    McqTestModel.deleteMany(filter, opts),
    McqAnswerKeyModel.deleteMany(filter, opts),
    McqAttemptModel.deleteMany(filter, opts),
    StudentIdCardModel.deleteMany(filter, opts),
    HolidayRecordModel.deleteMany(filter, opts),
    NotificationModel.deleteMany(filter, opts),
    ReminderScheduleModel.deleteMany(filter, opts),
    DevicePushTokenModel.deleteMany(filter, opts),
    RecoveryCodeModel.deleteMany(filter, opts),
    MediaAssetModel.deleteMany(filter, opts),
    UserModel.deleteMany(filter, opts),
    AuditLogModel.deleteMany(filter, opts),
    InstituteModel.deleteOne({ _id: params.instituteId }, opts),
  ]);

  addCount(params.counts, 'academicSessions', sessions);
  addCount(params.counts, 'classBatches', classes);
  addCount(params.counts, 'enrollments', enrollments);
  addCount(params.counts, 'timetableSlots', timetable);
  addCount(params.counts, 'calendarEvents', calendar);
  addCount(params.counts, 'attendanceSessions', attSessions);
  addCount(params.counts, 'attendanceRecords', attRecords);
  addCount(params.counts, 'examinations', exams);
  addCount(params.counts, 'marksSheets', marksSheets);
  addCount(params.counts, 'mcqTests', mcqTests);
  addCount(params.counts, 'mcqAnswerKeys', mcqKeys);
  addCount(params.counts, 'mcqAttempts', mcqAttempts);
  addCount(params.counts, 'studentIdCards', idCards);
  addCount(params.counts, 'holidays', holidays);
  addCount(params.counts, 'notifications', notifications);
  addCount(params.counts, 'reminderSchedules', reminders);
  addCount(params.counts, 'devicePushTokens', pushTokens);
  addCount(params.counts, 'recoveryCodes', recoveryCodes);
  addCount(params.counts, 'mediaAssets', mediaAssets);
  addCount(params.counts, 'users', users);
  addCount(params.counts, 'auditLogs', auditLogs);
  addCount(params.counts, 'institutes', institute);
}

/**
 * Centralized backend account deletion engine for all roles (admin, teacher, student, parent).
 * Deletes the account and cascades removal/cleanup across all related collections & media assets.
 */
export async function deleteAccountAndRelatedData(params: {
  readonly actor: AuthenticatedActor;
  readonly targetUserId: string;
  readonly expectedRole?: UserRole;
  readonly trace?: RequestTraceContext;
}): Promise<AccountDeletionSummary> {
  const { actor, targetUserId, expectedRole, trace } = params;

  const isSelfDelete = actor.userId === targetUserId;
  if (actor.role !== 'admin' && !isSelfDelete) {
    throw AppError.forbidden(
      'You can only delete your own account. Administrators can delete institute accounts.',
    );
  }

  const targetUser = await UserModel.findOne({
    _id: targetUserId,
    instituteId: actor.instituteId,
  }).lean();

  if (!targetUser) {
    throw AppError.notFound('Account not found in your institute.');
  }

  if (expectedRole && targetUser.role !== expectedRole) {
    throw AppError.notFound(`Target ${expectedRole} account was not found.`);
  }

  let wipeEntireInstitute = false;
  if (targetUser.role === 'admin') {
    const otherAdminCount = await UserModel.countDocuments({
      instituteId: actor.instituteId,
      role: 'admin',
      _id: { $ne: String(targetUser._id) },
    });
    wipeEntireInstitute = otherAdminCount === 0;
  }

  const cloudinaryPublicIds = await collectCloudinaryPublicIds({
    instituteId: actor.instituteId,
    targetUser,
    wipeEntireInstitute,
  });

  const counts: Record<string, number> = {};

  await runInTransaction(async (session) => {
    if (wipeEntireInstitute) {
      await cascadeDeleteEntireInstituteData({
        instituteId: actor.instituteId,
        session,
        counts,
      });
      return;
    }

    await deleteCommonUserRelatedData({
      instituteId: actor.instituteId,
      userId: String(targetUser._id),
      session,
      counts,
    });

    if (targetUser.role === 'student') {
      await cascadeDeleteStudentRelatedData({
        instituteId: actor.instituteId,
        studentId: String(targetUser._id),
        session,
        counts,
      });
    } else if (targetUser.role === 'teacher') {
      await cascadeDeleteTeacherRelatedData({
        instituteId: actor.instituteId,
        teacherId: String(targetUser._id),
        session,
        counts,
      });
    } else if (targetUser.role === 'admin') {
      await cascadeDeleteCoAdminPersonalData({
        instituteId: actor.instituteId,
        adminId: String(targetUser._id),
        session,
        counts,
      });
    }
    // Parent deletion intentionally cleans parent-specific links, tokens, codes & notifications
    // while keeping enrolled student academic/attendance history intact.

    const deletedUserRes = await UserModel.deleteOne(
      { _id: String(targetUser._id), instituteId: actor.instituteId },
      sessionOpts(session),
    );
    addCount(counts, 'users', deletedUserRes);

    await recordAuditLog(
      {
        instituteId: actor.instituteId,
        category: 'USER',
        action: 'ACCOUNT_DELETED',
        actorId: actor.userId,
        actorName: actor.fullName,
        actorRole: actor.role,
        targetEntityType: 'User',
        targetEntityId: String(targetUser._id),
        previousState: {
          username: targetUser.username,
          role: targetUser.role,
          fullName: targetUser.fullName,
        },
        nextState: { deletedCounts: counts },
        reason: isSelfDelete
          ? `User deleted own ${targetUser.role} account and related data.`
          : `Administrator deleted ${targetUser.role} account "${targetUser.username}" and related data.`,
        requestId: trace?.requestId,
        ipAddress: trace?.ipAddress,
      },
      session,
    );
  });

  const cloudinaryAssetsRemoved =
    await destroyCloudinaryPublicIds(cloudinaryPublicIds);

  return {
    deleted: true,
    deletedUserId: String(targetUser._id),
    deletedUsername: targetUser.username,
    deletedRole: targetUser.role,
    cascadeScope: wipeEntireInstitute
      ? 'INSTITUTE_AND_SOLE_ADMIN'
      : 'USER_AND_RELATED',
    instituteWiped: wipeEntireInstitute,
    cloudinaryAssetsRemoved,
    deletedCounts: counts,
  };
}
