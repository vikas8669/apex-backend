import { z } from 'zod';
import {
  calendarDateSchema,
  nonEmptyIdSchema,
  paginationQuerySchema,
} from './common.validation';

export const openAttendanceSessionBodySchema = z.object({
  classId: nonEmptyIdSchema,
  batchId: nonEmptyIdSchema.nullable().optional(),
  attendanceDate: calendarDateSchema.optional(),
  mode: z.enum(['QR', 'CODE', 'LOCATION', 'QR_LOCATION', 'MANUAL']),
  code: z.string().trim().min(4).max(24).optional(),
  expiresInMinutes: z.number().int().min(1).max(180).default(15),
  qrRotationSeconds: z.number().int().min(15).max(60).default(30),
  lateAfterMinutes: z.number().int().min(0).max(180).optional(),
  isSpecialHolidayClass: z.boolean().default(false),
  holidayOverrideReason: z.string().trim().max(300).optional(),
});

export const updateClassAttendanceConfigBodySchema = z
  .object({
    enabledAttendanceModes: z
      .array(z.enum(['MANUAL', 'QR', 'CODE', 'LOCATION', 'QR_LOCATION']))
      .min(1, 'At least one attendance mode must be enabled.'),
    defaultAttendanceMode: z.enum([
      'MANUAL',
      'QR',
      'CODE',
      'LOCATION',
      'QR_LOCATION',
    ]),
  })
  .refine(
    (d) => d.enabledAttendanceModes.includes(d.defaultAttendanceMode),
    {
      message: 'defaultAttendanceMode must be included in enabledAttendanceModes.',
      path: ['defaultAttendanceMode'],
    },
  );

export const closeOrReopenSessionBodySchema = z.object({
  reason: z.string().trim().min(3).max(300),
});

export const markAttendanceBodySchema = z.object({
  sessionId: nonEmptyIdSchema,
  studentId: nonEmptyIdSchema.optional(),
  method: z.enum([
    'QR',
    'CODE',
    'LOCATION',
    'QR_LOCATION',
    'MANUAL',
    'SELF_ABSENT',
  ]),
  status: z
    .enum(['PRESENT', 'ABSENT', 'LATE', 'NOT_SUBMITTED', 'PENDING_REVIEW'])
    .default('PRESENT'),
  verificationCode: z.string().trim().max(128).optional(),
  qrToken: z.string().trim().max(128).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  accuracyMeters: z.number().min(0).max(10000).optional(),
  note: z.string().trim().max(300).default(''),
});

export const bulkManualAttendanceBodySchema = z.object({
  sessionId: nonEmptyIdSchema.optional(),
  classId: nonEmptyIdSchema,
  batchId: nonEmptyIdSchema.nullable().optional(),
  attendanceDate: calendarDateSchema.optional(),
  isSpecialHolidayClass: z.boolean().default(false),
  holidayOverrideReason: z.string().trim().max(300).optional(),
  reason: z.string().trim().max(300).default('Staff bulk attendance update'),
  entries: z
    .array(
      z.object({
        studentId: nonEmptyIdSchema,
        status: z.enum(['PRESENT', 'ABSENT', 'LATE', 'NOT_SUBMITTED']),
        remark: z.string().trim().max(300).default(''),
      }),
    )
    .min(1)
    .max(300),
});

export const updateAttendanceGeofenceBodySchema = z.object({
  enabled: z.boolean(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  allowedRadiusMeters: z.number().int().min(20).max(5000).default(150),
  uncertainBufferMeters: z.number().int().min(0).max(2000).default(75),
  attendanceWindowMinutes: z.number().int().min(5).max(240).default(30),
  lateCutoffMinutes: z.number().int().min(1).max(180).default(15),
  allowAllStaffLateFallback: z.boolean().default(false),
  allowedClassIds: z.array(nonEmptyIdSchema).max(200).default([]),
});

export const correctAttendanceRecordBodySchema = z.object({
  status: z.enum([
    'PRESENT',
    'ABSENT',
    'LATE',
    'NOT_SUBMITTED',
    'PENDING_REVIEW',
    'HOLIDAY',
  ]),
  reason: z.string().trim().min(3).max(300),
  remark: z.string().trim().max(300).optional(),
});

export const batchAttendanceQuerySchema = paginationQuerySchema.extend({
  classId: nonEmptyIdSchema.optional(),
  attendanceDate: calendarDateSchema.optional(),
});

export const studentAttendanceQuerySchema = paginationQuerySchema.extend({
  fromDate: calendarDateSchema.optional(),
  toDate: calendarDateSchema.optional(),
});

export const listAttendanceSessionsQuerySchema = paginationQuerySchema.extend({
  classId: nonEmptyIdSchema.optional(),
  attendanceDate: calendarDateSchema.optional(),
  status: z.enum(['OPEN', 'CLOSED']).optional(),
});

export const listAttendanceRecordsQuerySchema = paginationQuerySchema.extend({
  classId: nonEmptyIdSchema.optional(),
  batchId: nonEmptyIdSchema.optional(),
  sessionId: nonEmptyIdSchema.optional(),
  studentId: nonEmptyIdSchema.optional(),
  attendanceDate: calendarDateSchema.optional(),
  status: z
    .enum([
      'PRESENT',
      'ABSENT',
      'LATE',
      'NOT_SUBMITTED',
      'PENDING_REVIEW',
      'HOLIDAY',
    ])
    .optional(),
});
