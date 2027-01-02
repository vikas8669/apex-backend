import { z } from 'zod';
import {
  calendarDateSchema,
  nonEmptyIdSchema,
  paginationQuerySchema,
  timeOfDaySchema,
} from './common.validation';

export const createSessionBodySchema = z.object({
  name: z.string().trim().min(2).max(100),
  code: z.string().trim().min(2).max(40),
  startDate: calendarDateSchema,
  endDate: calendarDateSchema,
  status: z.enum(['ACTIVE', 'UPCOMING', 'COMPLETED', 'INACTIVE']).optional(),
  isDefaultActive: z.boolean().optional(),
});

const attendanceModeSchema = z.enum([
  'MANUAL',
  'QR',
  'CODE',
  'LOCATION',
  'QR_LOCATION',
]);

export const createClassBatchBodySchema = z
  .object({
    sessionId: nonEmptyIdSchema,
    classCode: z.string().trim().min(1).max(40),
    className: z.string().trim().min(1).max(120),
    batchCode: z.string().trim().min(1).max(40),
    batchName: z.string().trim().min(1).max(120),
    subjects: z.array(z.string().trim().min(1).max(80)).default([]),
    teacherIds: z.array(nonEmptyIdSchema).default([]),
    maxCapacity: z.number().int().min(1).max(500).nullable().optional(),
    startTime: timeOfDaySchema,
    endTime: timeOfDaySchema,
    enabledAttendanceModes: z
      .array(attendanceModeSchema)
      .min(1)
      .default(['MANUAL', 'QR', 'CODE', 'LOCATION', 'QR_LOCATION']),
    defaultAttendanceMode: attendanceModeSchema.default('MANUAL'),
  })
  .refine(
    (d) => d.enabledAttendanceModes.includes(d.defaultAttendanceMode),
    {
      message:
        'defaultAttendanceMode must be included in enabledAttendanceModes.',
      path: ['defaultAttendanceMode'],
    },
  );

const optionalEmailSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().email().optional(),
);

const optionalPhoneSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(7).max(20).optional(),
);

export const createStudentBodySchema = z.object({
  username: z.string().trim().min(3).max(80),
  fullName: z.string().trim().min(2).max(120),
  fatherName: z.string().trim().max(120).optional(),
  motherName: z.string().trim().max(120).optional(),
  address: z.string().trim().max(400).optional(),
  email: optionalEmailSchema,
  phone: optionalPhoneSchema,
  password: z.string().min(8).max(128),
  rollNumber: z.string().trim().max(40).optional(),
  classId: nonEmptyIdSchema,
  batchId: nonEmptyIdSchema.default('DEFAULT'),
  classGrade: z.coerce.number().int().min(1).max(12).optional(),
  sessionId: nonEmptyIdSchema.optional(),
});

export const updateStudentBodySchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  fatherName: z.string().trim().max(120).optional(),
  motherName: z.string().trim().max(120).optional(),
  address: z.string().trim().max(400).optional(),
  email: optionalEmailSchema,
  phone: optionalPhoneSchema,
  classId: nonEmptyIdSchema.optional(),
  batchId: nonEmptyIdSchema.optional(),
  rollNumber: z.string().trim().min(1).max(40).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'SUSPENDED']).optional(),
});

export const createTeacherBodySchema = z.object({
  username: z.string().trim().min(3).max(80),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().min(7).max(20).optional(),
  password: z.string().min(8).max(128),
  employeeCode: z.string().trim().min(1).max(40),
  assignedClassIds: z.array(nonEmptyIdSchema).default([]),
  assignedSubjects: z.array(z.string().trim().min(1).max(80)).default([]),
});

export const updateTeacherBodySchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().min(7).max(20).optional(),
  assignedClassIds: z.array(nonEmptyIdSchema).optional(),
  assignedSubjects: z.array(z.string().trim().min(1).max(80)).optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'SUSPENDED']).optional(),
});

export const createEnrollmentBodySchema = z.object({
  sessionId: nonEmptyIdSchema,
  studentId: nonEmptyIdSchema,
  classId: nonEmptyIdSchema,
  batchId: nonEmptyIdSchema,
});

export const createTimetableSlotBodySchema = z.object({
  classId: nonEmptyIdSchema,
  batchId: nonEmptyIdSchema.nullable().optional(),
  teacherId: nonEmptyIdSchema,
  day: z.enum(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']),
  specificDate: calendarDateSchema.nullable().optional(),
  isRecurring: z.boolean().default(true),
  effectiveFrom: calendarDateSchema.nullable().optional(),
  effectiveTo: calendarDateSchema.nullable().optional(),
  isSpecialHolidaySession: z.boolean().default(false),
  kind: z.enum(['CLASS', 'BREAK']).default('CLASS'),
  subject: z.string().trim().min(1).max(80),
  startTime: timeOfDaySchema,
  endTime: timeOfDaySchema,
  room: z.string().trim().min(1).max(60),
});

export const updateTimetableSlotBodySchema = createTimetableSlotBodySchema
  .partial()
  .extend({
    changeReason: z.string().trim().min(3).max(300),
  });

export const cancelTimetableSlotBodySchema = z.object({
  cancelledDate: calendarDateSchema.optional(),
  reason: z.string().trim().min(3).max(300),
});

export const updateInstituteLocationBodySchema = z.object({
  stateCode: z.string().trim().min(2).max(10).toUpperCase(),
  stateName: z.string().trim().min(2).max(80).optional(),
});

export const generateHolidaySuggestionsBodySchema = z.object({
  year: z.coerce.number().int().min(2020).max(2100),
  stateCode: z.string().trim().min(2).max(10).toUpperCase().optional(),
});

export const listHolidaysQuerySchema = paginationQuerySchema.extend({
  year: z.coerce.number().int().min(2020).max(2100).optional(),
  state: z.string().trim().min(2).max(10).toUpperCase().optional(),
  approvalStatus: z.enum(['SUGGESTED', 'APPROVED', 'REJECTED']).optional(),
  category: z
    .enum(['PUBLIC', 'BANK', 'SCHOOL', 'OBSERVANCE', 'OPTIONAL', 'CUSTOM'])
    .optional(),
  classId: nonEmptyIdSchema.optional(),
  fromDate: calendarDateSchema.optional(),
  toDate: calendarDateSchema.optional(),
});

export const reviewHolidayBodySchema = z.object({
  action: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().max(300).optional(),
});

export const createCustomHolidayBodySchema = z.object({
  name: z.string().trim().min(2).max(140),
  date: calendarDateSchema,
  category: z
    .enum(['PUBLIC', 'BANK', 'SCHOOL', 'OBSERVANCE', 'OPTIONAL', 'CUSTOM'])
    .default('CUSTOM'),
  durationType: z.enum(['FULL_DAY', 'PARTIAL_DAY']).default('FULL_DAY'),
  startTime: timeOfDaySchema.nullable().optional(),
  endTime: timeOfDaySchema.nullable().optional(),
  scope: z.enum(['INSTITUTE', 'CLASS_BATCH']).default('INSTITUTE'),
  classIds: z.array(nonEmptyIdSchema).default([]),
  batchIds: z.array(nonEmptyIdSchema).default([]),
  allowSpecialClasses: z.boolean().default(true),
  description: z.string().trim().max(1000).default(''),
});

export const editHolidayBodySchema = createCustomHolidayBodySchema.partial();

export const createCalendarEventBodySchema = z.object({
  title: z.string().trim().min(2).max(140),
  category: z.enum(['HOLIDAY', 'EXAM', 'EVENT', 'TIMETABLE_CHANGE']),
  eventDate: calendarDateSchema,
  startTime: timeOfDaySchema.nullable().optional(),
  endTime: timeOfDaySchema.nullable().optional(),
  classId: nonEmptyIdSchema.nullable().optional(),
  batchId: nonEmptyIdSchema.nullable().optional(),
  isHoliday: z.boolean().optional(),
  description: z.string().trim().max(1000).default(''),
});

export const listCalendarQuerySchema = paginationQuerySchema.extend({
  fromDate: calendarDateSchema.optional(),
  toDate: calendarDateSchema.optional(),
  classId: nonEmptyIdSchema.optional(),
  category: z.enum(['HOLIDAY', 'EXAM', 'EVENT', 'TIMETABLE_CHANGE']).optional(),
});

export const createParentAccountBodySchema = z
  .object({
    username: z.string().trim().min(3).max(80),
    fullName: z.string().trim().min(2).max(120).optional(),
    fatherName: z.string().trim().min(2).max(120).optional(),
    motherName: z.string().trim().max(120).optional(),
    phone: z.string().trim().min(7).max(20),
    email: optionalEmailSchema,
    address: z.string().trim().max(400).optional(),
    password: z.string().min(8).max(128),
    linkedStudentIds: z
      .array(nonEmptyIdSchema)
      .min(1, 'Select at least one registered student to link.')
      .max(20),
  })
  .refine(
    (d) =>
      Boolean(
        (d.fullName && d.fullName.trim().length >= 2) ||
          (d.fatherName && d.fatherName.trim().length >= 2),
      ),
    {
      message: 'Parent display name must be at least 2 characters.',
      path: ['fullName'],
    },
  );

export const listParentsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(['ACTIVE', 'INACTIVE', 'SUSPENDED']).optional(),
  search: z.string().trim().max(100).optional(),
});

export const linkParentChildrenBodySchema = z.union([
  z.object({
    parentId: nonEmptyIdSchema,
    studentIds: z.array(nonEmptyIdSchema).min(1).max(20),
    mode: z.enum(['REPLACE', 'APPEND', 'REMOVE']).default('APPEND'),
  }),
  z.object({
    parentUsername: z.string().trim().min(3).max(80),
    studentId: nonEmptyIdSchema,
    mode: z.enum(['REPLACE', 'APPEND', 'REMOVE']).default('APPEND'),
  }),
]);

export const listStudentsQuerySchema = paginationQuerySchema.extend({
  classId: nonEmptyIdSchema.optional(),
  batchId: nonEmptyIdSchema.optional(),
  status: z.enum(['ACTIVE', 'INACTIVE', 'SUSPENDED']).optional(),
  search: z.string().trim().max(100).optional(),
});

export const nextStudentRollQuerySchema = z.object({
  classId: nonEmptyIdSchema,
  classGrade: z.coerce.number().int().min(1).max(12).optional(),
});

export const listTeachersQuerySchema = paginationQuerySchema.extend({
  status: z.enum(['ACTIVE', 'INACTIVE', 'SUSPENDED']).optional(),
  search: z.string().trim().max(100).optional(),
});

export const createAdminAccountBodySchema = z.object({
  username: z.string().trim().min(3).max(80),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().min(7).max(20).optional(),
  password: z.string().min(8).max(128),
});
