import mongoose, { Schema, type Document } from 'mongoose';

export interface AcademicSessionDocument extends Document {
  readonly instituteId: string;
  readonly name: string;
  readonly code: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly status: 'ACTIVE' | 'UPCOMING' | 'COMPLETED' | 'INACTIVE';
  readonly isDefaultActive: boolean;
}

const AcademicSessionSchema = new Schema<AcademicSessionDocument>(
  {
    instituteId: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    code: { type: String, required: true, trim: true, uppercase: true },
    startDate: { type: String, required: true },
    endDate: { type: String, required: true },
    status: {
      type: String,
      enum: ['ACTIVE', 'UPCOMING', 'COMPLETED', 'INACTIVE'],
      default: 'ACTIVE',
    },
    isDefaultActive: { type: Boolean, default: false },
  },
  { timestamps: true },
);

AcademicSessionSchema.index({ instituteId: 1, code: 1 }, { unique: true });
AcademicSessionSchema.index({ instituteId: 1, isDefaultActive: 1 });

export type ClassAttendanceMode =
  | 'MANUAL'
  | 'QR'
  | 'CODE'
  | 'LOCATION'
  | 'QR_LOCATION';

export interface ClassBatchDocument extends Document {
  readonly instituteId: string;
  readonly sessionId: string;
  readonly classCode: string;
  readonly className: string;
  readonly batchCode: string;
  readonly batchName: string;
  readonly subjects: string[];
  readonly teacherIds: string[];
  readonly maxCapacity: number | null;
  readonly startTime: string;
  readonly endTime: string;
  readonly enabledAttendanceModes: ClassAttendanceMode[];
  readonly defaultAttendanceMode: ClassAttendanceMode;
  readonly status: 'ACTIVE' | 'INACTIVE';
}

const ClassBatchSchema = new Schema<ClassBatchDocument>(
  {
    instituteId: { type: String, required: true },
    sessionId: { type: String, required: true },
    classCode: { type: String, required: true, trim: true, uppercase: true },
    className: { type: String, required: true, trim: true },
    batchCode: { type: String, required: true, trim: true, uppercase: true },
    batchName: { type: String, required: true, trim: true },
    subjects: { type: [String], default: [] },
    teacherIds: { type: [String], default: [] },
    maxCapacity: { type: Number, default: null },
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    enabledAttendanceModes: {
      type: [String],
      enum: ['MANUAL', 'QR', 'CODE', 'LOCATION', 'QR_LOCATION'],
      default: ['MANUAL', 'QR', 'CODE', 'LOCATION', 'QR_LOCATION'],
    },
    defaultAttendanceMode: {
      type: String,
      enum: ['MANUAL', 'QR', 'CODE', 'LOCATION', 'QR_LOCATION'],
      default: 'MANUAL',
    },
    status: { type: String, enum: ['ACTIVE', 'INACTIVE'], default: 'ACTIVE' },
  },
  { timestamps: true },
);

ClassBatchSchema.index(
  { instituteId: 1, sessionId: 1, classCode: 1, batchCode: 1 },
  { unique: true },
);
ClassBatchSchema.index({ instituteId: 1, teacherIds: 1, status: 1 });

export interface EnrollmentDocument extends Document {
  readonly instituteId: string;
  readonly sessionId: string;
  readonly studentId: string;
  readonly classId: string;
  readonly batchId: string;
  readonly isActive: boolean;
  readonly enrolledAt: Date;
  readonly endedAt: Date | null;
  readonly endReason: string | null;
}

const EnrollmentSchema = new Schema<EnrollmentDocument>(
  {
    instituteId: { type: String, required: true },
    sessionId: { type: String, required: true },
    studentId: { type: String, required: true },
    classId: { type: String, required: true },
    batchId: { type: String, required: true },
    isActive: { type: Boolean, default: true },
    enrolledAt: { type: Date, default: () => new Date() },
    endedAt: { type: Date, default: null },
    endReason: { type: String, default: null },
  },
  { timestamps: true },
);

EnrollmentSchema.index({ instituteId: 1, studentId: 1, isActive: 1 });
EnrollmentSchema.index({ instituteId: 1, classId: 1, batchId: 1, isActive: 1 });

export interface TimetableSlotDocument extends Document {
  readonly instituteId: string;
  readonly classId: string;
  readonly batchId: string | null;
  readonly teacherId: string;
  readonly teacherName: string;
  readonly day: 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN';
  readonly specificDate: string | null;
  readonly isRecurring: boolean;
  readonly effectiveFrom: string | null;
  readonly effectiveTo: string | null;
  readonly isSpecialHolidaySession: boolean;
  readonly kind: 'CLASS' | 'BREAK';
  readonly subject: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly room: string;
  readonly status: 'ACTIVE' | 'CANCELLED';
  readonly cancellationReason: string | null;
  readonly cancelledDates: string[];
  readonly cancelledById: string | null;
  readonly lastChangedReason: string | null;
}

const TimetableSlotSchema = new Schema<TimetableSlotDocument>(
  {
    instituteId: { type: String, required: true },
    classId: { type: String, required: true },
    batchId: { type: String, default: null },
    teacherId: { type: String, required: true },
    teacherName: { type: String, required: true },
    day: {
      type: String,
      enum: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'],
      required: true,
    },
    specificDate: { type: String, default: null },
    isRecurring: { type: Boolean, default: true },
    effectiveFrom: { type: String, default: null },
    effectiveTo: { type: String, default: null },
    isSpecialHolidaySession: { type: Boolean, default: false },
    kind: { type: String, enum: ['CLASS', 'BREAK'], default: 'CLASS' },
    subject: { type: String, required: true },
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    room: { type: String, required: true },
    status: { type: String, enum: ['ACTIVE', 'CANCELLED'], default: 'ACTIVE' },
    cancellationReason: { type: String, default: null },
    cancelledDates: { type: [String], default: [] },
    cancelledById: { type: String, default: null },
    lastChangedReason: { type: String, default: null },
  },
  { timestamps: true },
);

TimetableSlotSchema.index({ instituteId: 1, classId: 1, day: 1, startTime: 1 });
TimetableSlotSchema.index({ instituteId: 1, teacherId: 1, day: 1 });
TimetableSlotSchema.index({ instituteId: 1, specificDate: 1, status: 1 });

export interface CalendarEventDocument extends Document {
  readonly instituteId: string;
  readonly title: string;
  readonly category: 'HOLIDAY' | 'EXAM' | 'EVENT' | 'TIMETABLE_CHANGE';
  readonly eventDate: string;
  readonly startTime: string | null;
  readonly endTime: string | null;
  readonly classId: string | null;
  readonly batchId: string | null;
  readonly isHoliday: boolean;
  readonly description: string;
  readonly createdById: string;
}

const CalendarEventSchema = new Schema<CalendarEventDocument>(
  {
    instituteId: { type: String, required: true },
    title: { type: String, required: true, trim: true },
    category: {
      type: String,
      enum: ['HOLIDAY', 'EXAM', 'EVENT', 'TIMETABLE_CHANGE'],
      required: true,
    },
    eventDate: { type: String, required: true },
    startTime: { type: String, default: null },
    endTime: { type: String, default: null },
    classId: { type: String, default: null },
    batchId: { type: String, default: null },
    isHoliday: { type: Boolean, default: false },
    description: { type: String, default: '' },
    createdById: { type: String, required: true },
  },
  { timestamps: true },
);

CalendarEventSchema.index({ instituteId: 1, eventDate: 1, isHoliday: 1 });

export const AcademicSessionModel =
  (mongoose.models.AcademicSession as
    | mongoose.Model<AcademicSessionDocument>
    | undefined) ??
  mongoose.model<AcademicSessionDocument>(
    'AcademicSession',
    AcademicSessionSchema,
  );

export const ClassBatchModel =
  (mongoose.models.ClassBatch as
    | mongoose.Model<ClassBatchDocument>
    | undefined) ??
  mongoose.model<ClassBatchDocument>('ClassBatch', ClassBatchSchema);

export const EnrollmentModel =
  (mongoose.models.Enrollment as
    | mongoose.Model<EnrollmentDocument>
    | undefined) ??
  mongoose.model<EnrollmentDocument>('Enrollment', EnrollmentSchema);

export const TimetableSlotModel =
  (mongoose.models.TimetableSlot as
    | mongoose.Model<TimetableSlotDocument>
    | undefined) ??
  mongoose.model<TimetableSlotDocument>('TimetableSlot', TimetableSlotSchema);

export const CalendarEventModel =
  (mongoose.models.CalendarEvent as
    | mongoose.Model<CalendarEventDocument>
    | undefined) ??
  mongoose.model<CalendarEventDocument>('CalendarEvent', CalendarEventSchema);
