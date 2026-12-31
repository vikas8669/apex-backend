import type { UserRole } from '../constants/roles';
import type { AuthenticatedActor } from '../middleware/auth.middleware';
import { ClassBatchModel } from '../models/academic.model';
import { HolidayRecordModel } from '../models/holiday.model';
import {
  InstituteModel,
  type HolidayReminderSettingsConfig,
} from '../models/institute.model';
import {
  DevicePushTokenModel,
  NotificationModel,
  ReminderScheduleModel,
  type NotificationCategory,
  type NotificationTargetScope,
} from '../models/notification.model';
import { UserModel } from '../models/user.model';
import { AppError } from '../utils/app-error';
import {
  addDaysToCalendarDate,
  getTodayIstCalendarDate,
} from '../utils/date-time';
import { parsePagination } from '../utils/pagination';
import { recordAuditLog } from './audit.service';
import type { RequestTraceContext } from './auth.service';

async function resolveTargetRecipientUserIds(params: {
  readonly instituteId: string;
  readonly actorRole: UserRole;
  readonly actorUserId: string;
  readonly targetScope: NotificationTargetScope;
  readonly targetRoles: readonly UserRole[];
  readonly targetClassIds: readonly string[];
  readonly targetBatchIds: readonly string[];
  readonly targetUserIds?: readonly string[];
}): Promise<string[]> {
  if (params.actorRole === 'student' || params.actorRole === 'parent') {
    throw AppError.forbidden('Students and parents cannot send broadcast notifications.');
  }

  if (params.actorRole === 'teacher') {
    if (
      params.targetScope !== 'CLASS' &&
      params.targetScope !== 'BATCH' &&
      params.targetScope !== 'USER'
    ) {
      throw AppError.forbidden(
        'Teachers can only target notifications to their assigned classes, batches, or students in assigned classes.',
      );
    }

    const teacher = await UserModel.findById(params.actorUserId)
      .select('assignedClassIds')
      .lean();
    const assignedSet = new Set(teacher?.assignedClassIds ?? []);

    if (params.targetScope === 'USER') {
      const explicitIds = params.targetUserIds ?? [];
      if (explicitIds.length === 0) {
        throw AppError.validation('targetUserIds is required when targetScope is USER.');
      }
      const targets = await UserModel.find({
        _id: { $in: explicitIds },
        instituteId: params.instituteId,
        status: 'ACTIVE',
      })
        .select('_id role classId')
        .lean();
      if (targets.length === 0) {
        throw AppError.notFound('Target users were not found.');
      }
      for (const target of targets) {
        if (
          target.role !== 'student' ||
          !target.classId ||
          !assignedSet.has(target.classId)
        ) {
          throw AppError.forbidden(
            'Teachers can only notify individual students enrolled in their assigned classes.',
          );
        }
      }
    }

    if (params.targetScope === 'CLASS') {
      if (params.targetClassIds.length === 0) {
        throw AppError.validation('At least one targetClassId is required.');
      }
      for (const cid of params.targetClassIds) {
        if (!assignedSet.has(cid)) {
          throw AppError.forbidden(
            'Teachers cannot send notifications to unassigned classes.',
          );
        }
      }
    }

    if (params.targetScope === 'BATCH') {
      if (params.targetBatchIds.length === 0) {
        throw AppError.validation('At least one targetBatchId is required.');
      }
      const batches = await ClassBatchModel.find({
        _id: { $in: params.targetBatchIds },
        instituteId: params.instituteId,
      })
        .select('_id teacherIds')
        .lean();

      if (batches.length === 0) {
        throw AppError.notFound('Target batches were not found.');
      }
      for (const batch of batches) {
        const batchIdStr = String(batch._id);
        if (
          !assignedSet.has(batchIdStr) &&
          !batch.teacherIds.includes(params.actorUserId)
        ) {
          throw AppError.forbidden(
            'Teachers cannot notify batches outside their assignment.',
          );
        }
      }
    }
  }

  const baseFilter = { instituteId: params.instituteId, status: 'ACTIVE' };

  if (params.targetScope === 'ALL') {
    const users = await UserModel.find(baseFilter).select('_id').lean();
    return users.map((u) => String(u._id));
  }

  if (params.targetScope === 'ROLE') {
    if (params.targetRoles.length === 0) {
      throw AppError.validation('targetRoles cannot be empty when targetScope is ROLE.');
    }
    const users = await UserModel.find({
      ...baseFilter,
      role: { $in: params.targetRoles },
    })
      .select('_id')
      .lean();
    return users.map((u) => String(u._id));
  }

  if (params.targetScope === 'USER') {
    const explicitIds = params.targetUserIds ?? [];
    if (explicitIds.length === 0) {
      throw AppError.validation('targetUserIds is required when targetScope is USER.');
    }
    const users = await UserModel.find({
      ...baseFilter,
      _id: { $in: explicitIds },
    })
      .select('_id')
      .lean();
    return users.map((u) => String(u._id));
  }

  // CLASS or BATCH scoping: resolve matching students and also linked parents unless roles explicitly restrict to students
  const studentQuery: Record<string, unknown> = {
    ...baseFilter,
    role: 'student',
  };
  if (params.targetScope === 'CLASS') {
    if (params.targetClassIds.length === 0) {
      throw AppError.validation('targetClassIds is required for CLASS notifications.');
    }
    studentQuery.classId = { $in: params.targetClassIds };
  } else {
    if (params.targetBatchIds.length === 0) {
      throw AppError.validation('targetBatchIds is required for BATCH notifications.');
    }
    studentQuery.batchId = { $in: params.targetBatchIds };
  }

  const matchingStudents = await UserModel.find(studentQuery).select('_id').lean();
  const studentIds = matchingStudents.map((s) => String(s._id));
  const includeStudents =
    params.targetRoles.length === 0 || params.targetRoles.includes('student');
  const includeParents =
    params.targetRoles.length === 0 || params.targetRoles.includes('parent');

  const recipientSet = new Set<string>();
  if (includeStudents) {
    for (const id of studentIds) recipientSet.add(id);
  }
  if (includeParents && studentIds.length > 0) {
    const linkedParents = await UserModel.find({
      ...baseFilter,
      role: 'parent',
      linkedStudentIds: { $in: studentIds },
    })
      .select('_id')
      .lean();
    for (const p of linkedParents) recipientSet.add(String(p._id));
  }

  return Array.from(recipientSet);
}

export async function createNotificationBroadcast(
  actor: AuthenticatedActor,
  input: {
    readonly category: NotificationCategory;
    readonly title: string;
    readonly message: string;
    readonly targetScope: NotificationTargetScope;
    readonly targetRoles: readonly UserRole[];
    readonly targetClassIds: readonly string[];
    readonly targetBatchIds: readonly string[];
    readonly targetUserIds?: readonly string[];
    readonly relatedEntityType?: string | null;
    readonly relatedEntityId?: string | null;
    readonly dedupeKey?: string | null;
  },
  trace?: RequestTraceContext,
) {
  let recipientIds = await resolveTargetRecipientUserIds({
    instituteId: actor.instituteId,
    actorRole: actor.role,
    actorUserId: actor.userId,
    targetScope: input.targetScope,
    targetRoles: input.targetRoles,
    targetClassIds: input.targetClassIds,
    targetBatchIds: input.targetBatchIds,
    targetUserIds: input.targetUserIds,
  });

  let deduplicatedSkippedCount = 0;
  if (recipientIds.length > 0 && input.dedupeKey) {
    const existing = await NotificationModel.find({
      instituteId: actor.instituteId,
      dedupeKey: input.dedupeKey,
      recipientUserId: { $in: recipientIds },
    })
      .select('recipientUserId')
      .lean();
    const existingSet = new Set(existing.map((e) => e.recipientUserId));
    const filtered = recipientIds.filter((id) => !existingSet.has(id));
    deduplicatedSkippedCount = recipientIds.length - filtered.length;
    recipientIds = filtered;
  }

  if (recipientIds.length > 0) {
    const docs = recipientIds.map((recipientUserId) => ({
      instituteId: actor.instituteId,
      recipientUserId,
      senderId: actor.userId,
      senderName: actor.fullName,
      senderRole: actor.role,
      category: input.category,
      title: input.title,
      message: input.message,
      targetScope: input.targetScope,
      targetRoles: [...input.targetRoles],
      targetClassIds: [...input.targetClassIds],
      targetBatchIds: [...input.targetBatchIds],
      relatedEntityType: input.relatedEntityType ?? null,
      relatedEntityId: input.relatedEntityId ?? null,
      dedupeKey: input.dedupeKey ?? null,
      isRead: false,
      readAt: null,
      pushReadyPayload: {
        title: input.title,
        body: input.message,
        data: {
          category: input.category,
          targetScope: input.targetScope,
          ...(input.relatedEntityType
            ? { relatedEntityType: input.relatedEntityType }
            : {}),
          ...(input.relatedEntityId
            ? { relatedEntityId: input.relatedEntityId }
            : {}),
        },
      },
    }));

    await NotificationModel.insertMany(docs, { ordered: false });
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'NOTIFICATION',
    action: 'NOTIFICATION_DISPATCHED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'NotificationBroadcast',
    targetEntityId: input.relatedEntityId ?? input.targetScope,
    nextState: {
      category: input.category,
      targetScope: input.targetScope,
      recipientCount: recipientIds.length,
      deduplicatedSkippedCount,
    },
    reason: 'Persistent targeted notification created.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return {
    deliveredCount: recipientIds.length,
    deduplicatedSkippedCount,
    category: input.category,
    targetScope: input.targetScope,
    title: input.title,
  };
}

export async function listMyNotifications(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const filter: Record<string, unknown> = {
    instituteId: actor.instituteId,
    recipientUserId: actor.userId,
  };

  if (query.unreadOnly === true || query.unreadOnly === 'true') {
    filter.isRead = false;
  }
  if (typeof query.category === 'string' && query.category.length > 0) {
    filter.category = query.category;
  }

  const [items, totalItems, unreadCount] = await Promise.all([
    NotificationModel.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    NotificationModel.countDocuments(filter),
    NotificationModel.countDocuments({
      instituteId: actor.instituteId,
      recipientUserId: actor.userId,
      isRead: false,
    }),
  ]);

  return {
    items,
    page,
    limit,
    totalItems,
    unreadCount,
  };
}

export async function markNotificationAsRead(
  actor: AuthenticatedActor,
  notificationId: string,
) {
  const updated = await NotificationModel.findOneAndUpdate(
    {
      _id: notificationId,
      instituteId: actor.instituteId,
      recipientUserId: actor.userId,
    },
    {
      $set: {
        isRead: true,
        readAt: new Date(),
      },
    },
    { new: true },
  ).lean();

  if (!updated) {
    throw AppError.notFound('Notification was not found for this account.');
  }
  return updated;
}

export async function markAllNotificationsAsRead(actor: AuthenticatedActor) {
  const result = await NotificationModel.updateMany(
    {
      instituteId: actor.instituteId,
      recipientUserId: actor.userId,
      isRead: false,
    },
    {
      $set: {
        isRead: true,
        readAt: new Date(),
      },
    },
  );

  return {
    markedCount: result.modifiedCount ?? 0,
  };
}

export async function createScheduledReminder(
  actor: AuthenticatedActor,
  input: {
    readonly category: 'EXAM' | 'EVENT' | 'HOLIDAY' | 'ATTENDANCE';
    readonly title: string;
    readonly message: string;
    readonly triggerAt: string;
    readonly targetScope: NotificationTargetScope;
    readonly targetRoles: readonly UserRole[];
    readonly targetClassIds: readonly string[];
    readonly targetBatchIds: readonly string[];
    readonly relatedEntityType?: string | null;
    readonly relatedEntityId?: string | null;
  },
) {
  // Validate targeting authorization immediately on schedule creation
  await resolveTargetRecipientUserIds({
    instituteId: actor.instituteId,
    actorRole: actor.role,
    actorUserId: actor.userId,
    targetScope: input.targetScope,
    targetRoles: input.targetRoles,
    targetClassIds: input.targetClassIds,
    targetBatchIds: input.targetBatchIds,
  });

  const triggerDate = new Date(input.triggerAt);
  if (Number.isNaN(triggerDate.getTime())) {
    throw AppError.validation('triggerAt must be a valid ISO-8601 date string.');
  }

  return ReminderScheduleModel.create({
    instituteId: actor.instituteId,
    createdById: actor.userId,
    createdByName: actor.fullName,
    createdByRole: actor.role,
    category: input.category,
    title: input.title,
    message: input.message,
    triggerAt: triggerDate,
    targetScope: input.targetScope,
    targetRoles: [...input.targetRoles],
    targetClassIds: [...input.targetClassIds],
    targetBatchIds: [...input.targetBatchIds],
    relatedEntityType: input.relatedEntityType ?? null,
    relatedEntityId: input.relatedEntityId ?? null,
    status: 'PENDING',
  });
}

export async function listScheduledReminders(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Only admins and teachers can inspect reminder schedules.');
  }

  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const filter: Record<string, unknown> = { instituteId: actor.instituteId };
  if (actor.role === 'teacher') {
    filter.createdById = actor.userId;
  }

  const [items, totalItems] = await Promise.all([
    ReminderScheduleModel.find(filter)
      .sort({ triggerAt: 1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ReminderScheduleModel.countDocuments(filter),
  ]);

  return { items, page, limit, totalItems };
}

export async function dispatchDueReminders(instituteId?: string) {
  const now = new Date();
  const filter: Record<string, unknown> = {
    status: 'PENDING',
    triggerAt: { $lte: now },
  };
  if (instituteId) {
    filter.instituteId = instituteId;
  }

  const due = await ReminderScheduleModel.find(filter).limit(100).lean();
  let dispatchedReminders = 0;

  for (const reminder of due) {
    const actor: AuthenticatedActor = {
      userId: reminder.createdById,
      role: reminder.createdByRole,
      instituteId: reminder.instituteId,
      fullName: reminder.createdByName,
      tokenVersion: 0,
    };

    await createNotificationBroadcast(actor, {
      category: reminder.category === 'ATTENDANCE' ? 'ATTENDANCE' : 'REMINDER',
      title: reminder.title,
      message: reminder.message,
      targetScope: reminder.targetScope,
      targetRoles: reminder.targetRoles,
      targetClassIds: reminder.targetClassIds,
      targetBatchIds: reminder.targetBatchIds,
      relatedEntityType: reminder.relatedEntityType,
      relatedEntityId: reminder.relatedEntityId,
      dedupeKey: reminder.dedupeKey ?? `reminder:${String(reminder._id)}`,
    });

    await ReminderScheduleModel.updateOne(
      { _id: reminder._id },
      { $set: { status: 'DISPATCHED', dispatchedAt: new Date() } },
    );
    dispatchedReminders += 1;
  }

  return { dispatchedReminders };
}

export async function getHolidayReminderSettings(actor: AuthenticatedActor) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden(
      'Only administrators can inspect holiday reminder configuration.',
    );
  }

  const institute = await InstituteModel.findById(actor.instituteId)
    .select('holidayReminderSettings')
    .lean();
  if (!institute) {
    throw AppError.notFound('Institute record not found.');
  }

  return institute.holidayReminderSettings;
}

export async function updateHolidayReminderSettings(
  actor: AuthenticatedActor,
  input: HolidayReminderSettingsConfig,
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden(
      'Only administrators can configure holiday reminder timing and audience.',
    );
  }

  const dedupedLeadDays = Array.from(new Set(input.leadDays)).sort((a, b) => b - a);
  const nextSettings: HolidayReminderSettingsConfig = {
    enabled: input.enabled,
    leadDays: dedupedLeadDays,
    targetRoles: [...input.targetRoles],
    targetClassIds: [...input.targetClassIds],
    targetBatchIds: [...input.targetBatchIds],
  };

  const updated = await InstituteModel.findByIdAndUpdate(
    actor.instituteId,
    { $set: { holidayReminderSettings: nextSettings } },
    { new: true },
  )
    .select('holidayReminderSettings')
    .lean();

  if (!updated) {
    throw AppError.notFound('Institute record not found.');
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'HOLIDAY',
    action: 'HOLIDAY_REMINDER_SETTINGS_UPDATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'Institute',
    targetEntityId: actor.instituteId,
    nextState: nextSettings,
    reason: 'Administrator updated holiday reminder timing and target audience.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated.holidayReminderSettings;
}

export async function processApprovedHolidayReminders(
  actor: AuthenticatedActor,
  params?: { readonly referenceDate?: string },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden(
      'Only administrators can trigger holiday reminder processing.',
    );
  }

  const institute = await InstituteModel.findById(actor.instituteId)
    .select('holidayReminderSettings')
    .lean();
  const settings = institute?.holidayReminderSettings ?? {
    enabled: true,
    leadDays: [7, 1],
    targetRoles: ['admin', 'teacher', 'student', 'parent'] as UserRole[],
    targetClassIds: [] as string[],
    targetBatchIds: [] as string[],
  };

  const referenceDate = params?.referenceDate ?? getTodayIstCalendarDate();
  if (!settings.enabled) {
    return {
      referenceDate,
      enabled: false,
      approvedHolidaysMatched: 0,
      notificationsDelivered: 0,
      deduplicatedSkippedCount: 0,
    };
  }

  const leadDaysList = Array.from(new Set(settings.leadDays));
  const targetDatesByLeadDay = new Map<string, number>();
  for (const daysBefore of leadDaysList) {
    const targetDate = addDaysToCalendarDate(referenceDate, daysBefore);
    targetDatesByLeadDay.set(targetDate, daysBefore);
  }

  // Strictly ONLY query APPROVED holidays — SUGGESTED and REJECTED are never notified!
  const approvedHolidays = await HolidayRecordModel.find({
    instituteId: actor.instituteId,
    approvalStatus: 'APPROVED',
    date: { $in: Array.from(targetDatesByLeadDay.keys()) },
  }).lean();

  let notificationsDelivered = 0;
  let deduplicatedSkippedCount = 0;

  for (const holiday of approvedHolidays) {
    const daysBefore = targetDatesByLeadDay.get(holiday.date);
    if (daysBefore === undefined) continue;

    let targetScope: NotificationTargetScope = 'ROLE';
    let targetClassIds: string[] = [];
    let targetBatchIds: string[] = [];

    if (holiday.scope === 'CLASS_BATCH') {
      if (holiday.batchIds.length > 0) {
        targetScope = 'BATCH';
        targetBatchIds = [...holiday.batchIds];
      } else {
        targetScope = 'CLASS';
        targetClassIds = [...holiday.classIds];
      }
    } else if (settings.targetBatchIds.length > 0) {
      targetScope = 'BATCH';
      targetBatchIds = [...settings.targetBatchIds];
    } else if (settings.targetClassIds.length > 0) {
      targetScope = 'CLASS';
      targetClassIds = [...settings.targetClassIds];
    }

    const timingLabel =
      daysBefore === 0
        ? 'today'
        : daysBefore === 1
          ? 'tomorrow'
          : `in ${daysBefore} days`;
    const durationDesc =
      holiday.durationType === 'PARTIAL_DAY' && holiday.startTime && holiday.endTime
        ? `Partial-day (${holiday.startTime}-${holiday.endTime} IST)`
        : 'Full-day holiday (IST)';

    const result = await createNotificationBroadcast(
      actor,
      {
        category: 'HOLIDAY',
        title: `Upcoming Holiday: ${holiday.name}`,
        message: `${holiday.name} is scheduled ${timingLabel} on ${holiday.date} (${durationDesc}).`,
        targetScope,
        targetRoles: settings.targetRoles,
        targetClassIds,
        targetBatchIds,
        relatedEntityType: 'HolidayRecord',
        relatedEntityId: String(holiday._id),
        dedupeKey: `holiday-rem:${String(holiday._id)}:${daysBefore}d`,
      },
      trace,
    );

    notificationsDelivered += result.deliveredCount;
    deduplicatedSkippedCount += result.deduplicatedSkippedCount;
  }

  return {
    referenceDate,
    enabled: true,
    approvedHolidaysMatched: approvedHolidays.length,
    notificationsDelivered,
    deduplicatedSkippedCount,
  };
}

export async function registerDevicePushToken(
  actor: AuthenticatedActor,
  input: { readonly expoPushToken: string; readonly platform: 'ios' | 'android' | 'web' },
) {
  const registered = await DevicePushTokenModel.findOneAndUpdate(
    {
      instituteId: actor.instituteId,
      userId: actor.userId,
      expoPushToken: input.expoPushToken.trim(),
    },
    {
      $set: {
        platform: input.platform,
        active: true,
        lastSeenAt: new Date(),
      },
    },
    { upsert: true, new: true },
  ).lean();

  return {
    id: String(registered._id),
    platform: registered.platform,
    active: registered.active,
  };
}

export async function removeDevicePushToken(
  actor: AuthenticatedActor,
  expoPushToken: string,
) {
  await DevicePushTokenModel.updateOne(
    {
      instituteId: actor.instituteId,
      userId: actor.userId,
      expoPushToken: expoPushToken.trim(),
    },
    { $set: { active: false } },
  );
  return { removed: true };
}
