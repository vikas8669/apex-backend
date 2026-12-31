import Holidays, { type HolidaysTypes } from 'date-holidays';
import type { AuthenticatedActor } from '../middleware/auth.middleware';
import { CalendarEventModel } from '../models/academic.model';
import {
  HolidayRecordModel,
  type HolidayCategory,
  type HolidayDurationType,
  type HolidayScope,
} from '../models/holiday.model';
import { InstituteModel } from '../models/institute.model';
import { UserModel } from '../models/user.model';
import { AppError } from '../utils/app-error';
import { getTodayIstCalendarDate, timeToMinutes } from '../utils/date-time';
import { parsePagination } from '../utils/pagination';
import { recordAuditLog } from './audit.service';
import type { RequestTraceContext } from './auth.service';

export function normalizeHolidayKey(date: string, name: string): string {
  return `${date.trim()}::${name.trim().replace(/\s+/g, ' ').toLowerCase()}`;
}

function mapDateHolidayTypeToCategory(
  type: HolidaysTypes.HolidayType,
): HolidayCategory {
  switch (type) {
    case 'public':
      return 'PUBLIC';
    case 'bank':
      return 'BANK';
    case 'school':
      return 'SCHOOL';
    case 'optional':
      return 'OPTIONAL';
    case 'observance':
    default:
      return 'OBSERVANCE';
  }
}

function toIstHolidayDateString(rawHoliday: HolidaysTypes.Holiday): string {
  if (rawHoliday.start instanceof Date && !Number.isNaN(rawHoliday.start.getTime())) {
    return getTodayIstCalendarDate(rawHoliday.start.getTime());
  }
  return rawHoliday.date.slice(0, 10);
}

export async function updateInstituteLocationState(
  actor: AuthenticatedActor,
  input: { readonly stateCode: string; readonly stateName?: string },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can configure institute state settings.');
  }

  const hd = new Holidays('IN');
  const states = hd.getStates('IN') ?? {};
  const upperCode = input.stateCode.trim().toUpperCase();
  const resolvedStateName = states[upperCode];

  if (!resolvedStateName) {
    throw AppError.validation(
      `Unsupported Indian state code "${upperCode}". Supply a valid ISO 3166-2 IN code (e.g. PB, MH, DL).`,
    );
  }

  const updated = await InstituteModel.findByIdAndUpdate(
    actor.instituteId,
    {
      $set: {
        countryCode: 'IN',
        stateCode: upperCode,
        stateName: input.stateName ?? resolvedStateName,
      },
    },
    { new: true },
  ).lean();

  if (!updated) {
    throw AppError.notFound('Institute record not found.');
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'HOLIDAY',
    action: 'INSTITUTE_STATE_CONFIGURED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'Institute',
    targetEntityId: actor.instituteId,
    nextState: { stateCode: upperCode, stateName: updated.stateName },
    reason: 'Institute country/state configured for holiday suggestions.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return {
    instituteId: String(updated._id),
    countryCode: updated.countryCode,
    stateCode: updated.stateCode,
    stateName: updated.stateName,
  };
}

export async function generateHolidaySuggestions(
  actor: AuthenticatedActor,
  input: { readonly year: number; readonly stateCode?: string },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can generate holiday suggestions.');
  }

  const institute = await InstituteModel.findById(actor.instituteId)
    .select('countryCode stateCode stateName timezone')
    .lean();

  const resolvedState = (input.stateCode ?? institute?.stateCode ?? '').trim().toUpperCase();
  if (!resolvedState) {
    throw AppError.validation(
      'Institute state is not configured. Save the institute state or provide stateCode.',
    );
  }

  const hd = new Holidays('IN', resolvedState, {
    timezone: 'Asia/Kolkata',
    types: ['public', 'bank', 'school', 'observance', 'optional'],
  });
  const statesMap = hd.getStates('IN') ?? {};
  if (!statesMap[resolvedState]) {
    throw AppError.validation(`Invalid Indian state code "${resolvedState}".`);
  }

  const libraryHolidays = hd.getHolidays(input.year) ?? [];
  const existing = await HolidayRecordModel.find({
    instituteId: actor.instituteId,
    year: input.year,
  }).lean();
  const existingByKey = new Map(existing.map((h) => [h.normalizedKey, h]));

  let createdCount = 0;
  let preservedCount = 0;
  let skippedDuplicateCount = 0;
  const docsToInsert: Record<string, unknown>[] = [];
  const seenKeysThisRun = new Set<string>();

  for (const item of libraryHolidays) {
    const dateStr = toIstHolidayDateString(item);
    const normalizedKey = normalizeHolidayKey(dateStr, item.name);
    if (seenKeysThisRun.has(normalizedKey)) {
      skippedDuplicateCount += 1;
      continue;
    }
    seenKeysThisRun.add(normalizedKey);

    const prior = existingByKey.get(normalizedKey);
    if (prior) {
      // Never overwrite approved holidays, rejected decisions, or admin-edited records
      if (
        prior.approvalStatus === 'APPROVED' ||
        prior.approvalStatus === 'REJECTED' ||
        prior.isAdminEdited
      ) {
        preservedCount += 1;
      } else {
        skippedDuplicateCount += 1;
      }
      continue;
    }

    docsToInsert.push({
      instituteId: actor.instituteId,
      date: dateStr,
      year: input.year,
      country: 'IN',
      state: resolvedState,
      name: item.name.trim(),
      category: mapDateHolidayTypeToCategory(item.type),
      source: 'DATE_HOLIDAYS',
      approvalStatus: 'SUGGESTED',
      durationType: 'FULL_DAY',
      startTime: null,
      endTime: null,
      scope: 'INSTITUTE',
      classIds: [],
      batchIds: [],
      allowSpecialClasses: true,
      isAdminEdited: false,
      normalizedKey,
      displayTimezone: 'Asia/Kolkata',
      description:
        (item as HolidaysTypes.Holiday & { readonly note?: string }).note ?? '',
      createdById: actor.userId,
    });
  }

  if (docsToInsert.length > 0) {
    await HolidayRecordModel.insertMany(docsToInsert, { ordered: false });
    createdCount = docsToInsert.length;
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'HOLIDAY',
    action: 'HOLIDAY_SUGGESTIONS_GENERATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'HolidayRecord',
    targetEntityId: `${input.year}:${resolvedState}`,
    nextState: {
      year: input.year,
      state: resolvedState,
      createdCount,
      preservedCount,
      skippedDuplicateCount,
    },
    reason: 'Generated India/state holiday suggestions via date-holidays.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return {
    year: input.year,
    country: 'IN',
    stateCode: resolvedState,
    stateName: statesMap[resolvedState],
    createdSuggestionsCount: createdCount,
    preservedReviewedOrEditedCount: preservedCount,
    skippedDuplicatesCount: skippedDuplicateCount,
  };
}

export async function listHolidayRecords(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  const { page, limit, skip } = parsePagination(query, { limit: 30 });
  const filter: Record<string, unknown> = { instituteId: actor.instituteId };

  if (query.year !== undefined) {
    filter.year = Number(query.year);
  }
  if (typeof query.state === 'string' && query.state.length > 0) {
    filter.state = query.state.toUpperCase();
  }
  if (typeof query.category === 'string' && query.category.length > 0) {
    filter.category = query.category;
  }
  if (typeof query.fromDate === 'string' || typeof query.toDate === 'string') {
    const dateRange: Record<string, string> = {};
    if (typeof query.fromDate === 'string') dateRange.$gte = query.fromDate;
    if (typeof query.toDate === 'string') dateRange.$lte = query.toDate;
    filter.date = dateRange;
  }

  if (actor.role === 'admin') {
    if (typeof query.approvalStatus === 'string' && query.approvalStatus.length > 0) {
      filter.approvalStatus = query.approvalStatus;
    }
  } else {
    // Non-admin users ONLY see APPROVED holidays.
    filter.approvalStatus = 'APPROVED';
    if (actor.role === 'student') {
      const student = await UserModel.findById(actor.userId)
        .select('classId')
        .lean();
      filter.$or = [
        { scope: 'INSTITUTE' },
        ...(student?.classId ? [{ classIds: student.classId }] : []),
      ];
    }
  }

  const [items, totalItems] = await Promise.all([
    HolidayRecordModel.find(filter)
      .sort({ date: 1, name: 1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    HolidayRecordModel.countDocuments(filter),
  ]);

  return { items, page, limit, totalItems };
}

export async function reviewHolidayRecord(
  actor: AuthenticatedActor,
  holidayId: string,
  input: { readonly action: 'APPROVE' | 'REJECT'; readonly reason?: string },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can approve or reject holiday suggestions.');
  }

  const existing = await HolidayRecordModel.findOne({
    _id: holidayId,
    instituteId: actor.instituteId,
  }).lean();
  if (!existing) {
    throw AppError.notFound('Holiday record was not found.');
  }

  const nextStatus = input.action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  const updated = await HolidayRecordModel.findOneAndUpdate(
    { _id: holidayId, instituteId: actor.instituteId },
    {
      $set: {
        approvalStatus: nextStatus,
        reviewedById: actor.userId,
        reviewedAt: new Date(),
      },
    },
    { new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'HOLIDAY',
    action: `HOLIDAY_${nextStatus}`,
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'HolidayRecord',
    targetEntityId: holidayId,
    previousState: { approvalStatus: existing.approvalStatus },
    nextState: { approvalStatus: nextStatus },
    reason: input.reason ?? `Administrator ${nextStatus.toLowerCase()} holiday.`,
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated;
}

function validateHolidayTimingAndScope(input: {
  readonly durationType: HolidayDurationType;
  readonly startTime?: string | null;
  readonly endTime?: string | null;
  readonly scope: HolidayScope;
  readonly classIds?: readonly string[];
  readonly batchIds?: readonly string[];
}): void {
  if (input.durationType === 'PARTIAL_DAY') {
    if (!input.startTime || !input.endTime) {
      throw AppError.validation(
        'startTime and endTime are required for PARTIAL_DAY holidays.',
      );
    }
    if (timeToMinutes(input.endTime) <= timeToMinutes(input.startTime)) {
      throw AppError.validation('Holiday endTime must be after startTime.');
    }
  }
  if (
    input.scope === 'CLASS_BATCH' &&
    (!input.classIds || input.classIds.length === 0) &&
    (!input.batchIds || input.batchIds.length === 0)
  ) {
    throw AppError.validation(
      'Select at least one classId or batchId when scope is CLASS_BATCH.',
    );
  }
}

export async function createCustomHoliday(
  actor: AuthenticatedActor,
  input: {
    readonly name: string;
    readonly date: string;
    readonly category: HolidayCategory;
    readonly durationType: HolidayDurationType;
    readonly startTime?: string | null;
    readonly endTime?: string | null;
    readonly scope: HolidayScope;
    readonly classIds: readonly string[];
    readonly batchIds: readonly string[];
    readonly allowSpecialClasses: boolean;
    readonly description: string;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can create custom holidays.');
  }

  validateHolidayTimingAndScope(input);

  const institute = await InstituteModel.findById(actor.instituteId)
    .select('stateCode')
    .lean();
  const year = Number(input.date.slice(0, 4));
  const normalizedKey = normalizeHolidayKey(input.date, input.name);

  const duplicate = await HolidayRecordModel.findOne({
    instituteId: actor.instituteId,
    normalizedKey,
  })
    .select('_id')
    .lean();
  if (duplicate) {
    throw AppError.conflict(
      `A holiday named "${input.name}" on ${input.date} already exists.`,
    );
  }

  const created = await HolidayRecordModel.create({
    instituteId: actor.instituteId,
    date: input.date,
    year,
    country: 'IN',
    state: institute?.stateCode ?? 'ALL',
    name: input.name,
    category: input.category,
    source: 'MANUAL',
    approvalStatus: 'APPROVED',
    durationType: input.durationType,
    startTime: input.durationType === 'PARTIAL_DAY' ? (input.startTime ?? null) : null,
    endTime: input.durationType === 'PARTIAL_DAY' ? (input.endTime ?? null) : null,
    scope: input.scope,
    classIds: [...input.classIds],
    batchIds: [...input.batchIds],
    allowSpecialClasses: input.allowSpecialClasses,
    isAdminEdited: true,
    normalizedKey,
    displayTimezone: 'Asia/Kolkata',
    description: input.description,
    createdById: actor.userId,
    reviewedById: actor.userId,
    reviewedAt: new Date(),
  });

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'HOLIDAY',
    action: 'CUSTOM_HOLIDAY_CREATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'HolidayRecord',
    targetEntityId: String(created._id),
    nextState: {
      date: input.date,
      name: input.name,
      durationType: input.durationType,
      scope: input.scope,
    },
    reason: 'Administrator manually created approved custom holiday.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return created;
}

export async function editHolidayRecord(
  actor: AuthenticatedActor,
  holidayId: string,
  input: Partial<Parameters<typeof createCustomHoliday>[1]>,
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can edit holiday records.');
  }

  const existing = await HolidayRecordModel.findOne({
    _id: holidayId,
    instituteId: actor.instituteId,
  }).lean();
  if (!existing) {
    throw AppError.notFound('Holiday record was not found.');
  }

  const nextDurationType = input.durationType ?? existing.durationType;
  const nextStartTime =
    input.startTime !== undefined ? input.startTime : existing.startTime;
  const nextEndTime =
    input.endTime !== undefined ? input.endTime : existing.endTime;
  const nextScope = input.scope ?? existing.scope;
  const nextClassIds = input.classIds ?? existing.classIds;
  const nextBatchIds = input.batchIds ?? existing.batchIds;

  validateHolidayTimingAndScope({
    durationType: nextDurationType,
    startTime: nextStartTime,
    endTime: nextEndTime,
    scope: nextScope,
    classIds: nextClassIds,
    batchIds: nextBatchIds,
  });

  const nextDate = input.date ?? existing.date;
  const nextName = input.name ?? existing.name;
  const nextKey = normalizeHolidayKey(nextDate, nextName);

  if (nextKey !== existing.normalizedKey) {
    const dup = await HolidayRecordModel.findOne({
      instituteId: actor.instituteId,
      normalizedKey: nextKey,
      _id: { $ne: holidayId },
    })
      .select('_id')
      .lean();
    if (dup) {
      throw AppError.conflict('Another holiday with this date and name already exists.');
    }
  }

  const updated = await HolidayRecordModel.findOneAndUpdate(
    { _id: holidayId, instituteId: actor.instituteId },
    {
      $set: {
        date: nextDate,
        year: Number(nextDate.slice(0, 4)),
        name: nextName,
        normalizedKey: nextKey,
        category: input.category ?? existing.category,
        durationType: nextDurationType,
        startTime: nextDurationType === 'PARTIAL_DAY' ? nextStartTime : null,
        endTime: nextDurationType === 'PARTIAL_DAY' ? nextEndTime : null,
        scope: nextScope,
        classIds: [...nextClassIds],
        batchIds: [...nextBatchIds],
        allowSpecialClasses:
          input.allowSpecialClasses ?? existing.allowSpecialClasses,
        description: input.description ?? existing.description,
        isAdminEdited: true,
      },
    },
    { new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'HOLIDAY',
    action: 'HOLIDAY_EDITED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'HolidayRecord',
    targetEntityId: holidayId,
    previousState: { date: existing.date, name: existing.name },
    nextState: { date: nextDate, name: nextName, isAdminEdited: true },
    reason: 'Administrator edited holiday details (protected from regeneration overwrite).',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated;
}

export async function deleteHolidayRecord(
  actor: AuthenticatedActor,
  holidayId: string,
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can delete holidays.');
  }

  const deleted = await HolidayRecordModel.findOneAndDelete({
    _id: holidayId,
    instituteId: actor.instituteId,
  }).lean();
  if (!deleted) {
    throw AppError.notFound('Holiday record was not found.');
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'HOLIDAY',
    action: 'HOLIDAY_DELETED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'HolidayRecord',
    targetEntityId: holidayId,
    previousState: { date: deleted.date, name: deleted.name },
    reason: 'Administrator deleted holiday record.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return { deleted: true, holidayId };
}

/**
 * Checks APPROVED holidays only (both HolidayRecordModel and legacy
 * CalendarEventModel) for attendance and timetable integration.
 */
export async function findApprovedHolidaysForClassOnDate(params: {
  readonly instituteId: string;
  readonly date: string;
  readonly classId?: string | null;
  readonly batchId?: string | null;
}) {
  const [structuredHolidays, legacyHolidays] = await Promise.all([
    HolidayRecordModel.find({
      instituteId: params.instituteId,
      date: params.date,
      approvalStatus: 'APPROVED',
    }).lean(),
    CalendarEventModel.find({
      instituteId: params.instituteId,
      eventDate: params.date,
      isHoliday: true,
    }).lean(),
  ]);

  const matchingStructured = structuredHolidays.filter((h) => {
    if (h.scope === 'INSTITUTE') return true;
    const matchesClass = params.classId ? h.classIds.includes(params.classId) : false;
    const matchesBatch = params.batchId ? h.batchIds.includes(params.batchId) : false;
    return matchesClass || matchesBatch;
  });

  const matchingLegacy = legacyHolidays.filter((e) => {
    if (!e.classId) return true;
    return params.classId ? e.classId === params.classId : false;
  });

  return {
    structured: matchingStructured,
    legacy: matchingLegacy,
    hasAnyHoliday: matchingStructured.length > 0 || matchingLegacy.length > 0,
    hasFullDayHoliday:
      matchingStructured.some((h) => h.durationType === 'FULL_DAY') ||
      matchingLegacy.some((e) => !e.startTime || !e.endTime),
    allowsSpecialClass:
      matchingStructured.every((h) => h.allowSpecialClasses !== false),
  };
}
