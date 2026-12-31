import { z } from 'zod';
import { USER_ROLES } from '../constants/roles';
import {
  calendarDateSchema,
  nonEmptyIdSchema,
  paginationQuerySchema,
} from './common.validation';

export const createNotificationBodySchema = z.object({
  category: z.enum([
    'EXAM',
    'RESULT',
    'ATTENDANCE',
    'TIMETABLE',
    'HOLIDAY',
    'INSTITUTE',
    'REMINDER',
  ]),
  title: z.string().trim().min(2).max(160),
  message: z.string().trim().min(2).max(2000),
  targetScope: z.enum(['ALL', 'ROLE', 'CLASS', 'BATCH', 'USER']),
  targetRoles: z.array(z.enum(USER_ROLES)).default([]),
  targetClassIds: z.array(nonEmptyIdSchema).default([]),
  targetBatchIds: z.array(nonEmptyIdSchema).default([]),
  targetUserIds: z.array(nonEmptyIdSchema).default([]),
  relatedEntityType: z.string().trim().max(60).nullable().optional(),
  relatedEntityId: nonEmptyIdSchema.nullable().optional(),
});

export const listNotificationsQuerySchema = paginationQuerySchema.extend({
  unreadOnly: z.coerce.boolean().optional(),
  category: z
    .enum([
      'EXAM',
      'RESULT',
      'ATTENDANCE',
      'TIMETABLE',
      'HOLIDAY',
      'INSTITUTE',
      'REMINDER',
    ])
    .optional(),
});

export const createReminderBodySchema = z.object({
  category: z.enum(['EXAM', 'EVENT', 'HOLIDAY', 'ATTENDANCE']),
  title: z.string().trim().min(2).max(160),
  message: z.string().trim().min(2).max(2000),
  triggerAt: z.string().datetime({ offset: true }),
  targetScope: z.enum(['ALL', 'ROLE', 'CLASS', 'BATCH', 'USER']),
  targetRoles: z.array(z.enum(USER_ROLES)).default([]),
  targetClassIds: z.array(nonEmptyIdSchema).default([]),
  targetBatchIds: z.array(nonEmptyIdSchema).default([]),
  relatedEntityType: z.string().trim().max(60).nullable().optional(),
  relatedEntityId: nonEmptyIdSchema.nullable().optional(),
});

export const reportQuerySchema = paginationQuerySchema.extend({
  classId: nonEmptyIdSchema.optional(),
  batchId: nonEmptyIdSchema.optional(),
  examId: nonEmptyIdSchema.optional(),
  studentId: nonEmptyIdSchema.optional(),
  teacherId: nonEmptyIdSchema.optional(),
  category: z.string().trim().max(40).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'SUSPENDED']).optional(),
  search: z.string().trim().max(100).optional(),
  fromDate: calendarDateSchema.optional(),
  toDate: calendarDateSchema.optional(),
  month: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}$/, 'month must be in YYYY-MM format.')
    .optional(),
  groupBy: z
    .enum([
      'daily',
      'monthly',
      'student',
      'class',
      'teacher',
      'late-absent',
      'records',
    ])
    .default('records'),
  format: z.enum(['json', 'csv']).default('json'),
});

export const registerDevicePushTokenBodySchema = z.object({
  expoPushToken: z.string().trim().min(10).max(260),
  platform: z.enum(['ios', 'android', 'web']).default('android'),
});

export const removeDevicePushTokenBodySchema = z.object({
  expoPushToken: z.string().trim().min(10).max(260),
});

export const holidayReminderSettingsBodySchema = z.object({
  enabled: z.boolean(),
  leadDays: z.array(z.number().int().min(0).max(60)).min(1).max(10),
  targetRoles: z.array(z.enum(USER_ROLES)).min(1),
  targetClassIds: z.array(nonEmptyIdSchema).default([]),
  targetBatchIds: z.array(nonEmptyIdSchema).default([]),
});

export const processHolidayRemindersBodySchema = z.object({
  referenceDate: calendarDateSchema.optional(),
});

export const marksheetPdfParamsSchema = z.object({
  examId: nonEmptyIdSchema,
  studentId: nonEmptyIdSchema,
});

export const mediaUploadBodySchema = z.object({
  subject: z.enum(['student_photo', 'teacher_photo', 'institute_logo']),
  ownerEntityId: nonEmptyIdSchema,
});

export const mediaSignedParamsBodySchema = z.object({
  subject: z.enum(['student_photo', 'teacher_photo', 'institute_logo']),
  ownerEntityId: nonEmptyIdSchema,
});

export const auditQuerySchema = paginationQuerySchema.extend({
  category: z
    .enum([
      'AUTH',
      'ATTENDANCE',
      'MARKS',
      'EXAM',
      'NOTIFICATION',
      'MEDIA',
      'USER',
      'PARENT_LINK',
      'ID_CARD',
      'HOLIDAY',
      'TIMETABLE',
    ])
    .optional(),
  targetEntityType: z.string().trim().max(60).optional(),
  targetEntityId: nonEmptyIdSchema.optional(),
});
