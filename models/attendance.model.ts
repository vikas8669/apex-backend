import mongoose, { Schema, type Document } from 'mongoose';

export type AttendanceStatus =
  | 'PRESENT'
  | 'ABSENT'
  | 'LATE'
  | 'NOT_SUBMITTED'
  | 'PENDING_REVIEW'
  | 'HOLIDAY';

export type AttendanceSessionMode = 'QR' | 'CODE' | 'LOCATION' | 'MANUAL' | 'QR_LOCATION';
export type AttendanceMethod = 'QR' | 'CODE' | 'LOCATION' | 'MANUAL' | 'QR_LOCATION' | 'SELF_ABSENT';

export interface AttendanceSessionDocument extends Document {
  readonly instituteId: string;
  readonly classId: string;
  readonly batchId: string | null;
  readonly teacherId: string;
  readonly attendanceDate: string;
  readonly mode: AttendanceSessionMode;
  readonly verificationCodeHash: string | null;
  readonly qrSecret: string | null;
  readonly qrRotationSeconds: number;
  readonly lateAfterMinutes: number | null;
  readonly qrExpiresAt: Date | null;
  readonly isSpecialHolidayClass: boolean;
  readonly holidayOverrideReason: string | null;
  readonly reopenCount: number;
  readonly lastReopenedReason: string | null;
  readonly status: 'OPEN' | 'CLOSED';
  readonly openedAt: Date;
  readonly closedAt: Date | null;
}

const AttendanceSessionSchema = new Schema<AttendanceSessionDocument>(
  {
    instituteId: { type: String, required: true },
    classId: { type: String, required: true },
    batchId: { type: String, default: null },
    teacherId: { type: String, required: true },
    attendanceDate: { type: String, required: true },
    mode: {
      type: String,
      enum: ['QR', 'CODE', 'LOCATION', 'MANUAL', 'QR_LOCATION'],
      required: true,
    },
    verificationCodeHash: { type: String, default: null, select: false },
    qrSecret: { type: String, default: null, select: false },
    qrRotationSeconds: { type: Number, default: 30 },
    lateAfterMinutes: { type: Number, default: 15 },
    qrExpiresAt: { type: Date, default: null },
    isSpecialHolidayClass: { type: Boolean, default: false },
    holidayOverrideReason: { type: String, default: null },
    reopenCount: { type: Number, default: 0 },
    lastReopenedReason: { type: String, default: null },
    status: { type: String, enum: ['OPEN', 'CLOSED'], default: 'OPEN' },
    openedAt: { type: Date, default: () => new Date() },
    closedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

AttendanceSessionSchema.index({
  instituteId: 1,
  classId: 1,
  attendanceDate: -1,
});
AttendanceSessionSchema.index({ instituteId: 1, teacherId: 1, status: 1 });
AttendanceSessionSchema.index({
  instituteId: 1,
  teacherId: 1,
  attendanceDate: -1,
  classId: 1,
});
AttendanceSessionSchema.index({
  instituteId: 1,
  mode: 1,
  status: 1,
  attendanceDate: -1,
});

export interface AttendanceRecordDocument extends Document {
  readonly instituteId: string;
  readonly sessionId: string;
  readonly studentId: string;
  readonly classId: string;
  readonly batchId: string | null;
  readonly attendanceDate: string;
  readonly status: AttendanceStatus;
  readonly method: AttendanceMethod;
  readonly markedAt: Date;
  readonly markedById: string;
  readonly distanceMeters: number | null;
  readonly accuracyMeters: number | null;
  readonly qrWindowStep: number | null;
  readonly note: string;
  readonly correctionReason: string | null;
}

const AttendanceRecordSchema = new Schema<AttendanceRecordDocument>(
  {
    instituteId: { type: String, required: true },
    sessionId: { type: String, required: true },
    studentId: { type: String, required: true },
    classId: { type: String, required: true },
    batchId: { type: String, default: null },
    attendanceDate: { type: String, required: true },
    status: {
      type: String,
      enum: [
        'PRESENT',
        'ABSENT',
        'LATE',
        'NOT_SUBMITTED',
        'PENDING_REVIEW',
        'HOLIDAY',
      ],
      required: true,
    },
    method: {
      type: String,
      enum: ['QR', 'CODE', 'LOCATION', 'MANUAL', 'QR_LOCATION', 'SELF_ABSENT'],
      required: true,
    },
    markedAt: { type: Date, default: () => new Date() },
    markedById: { type: String, required: true },
    distanceMeters: { type: Number, default: null },
    accuracyMeters: { type: Number, default: null },
    qrWindowStep: { type: Number, default: null },
    note: { type: String, default: '' },
    correctionReason: { type: String, default: null },
  },
  { timestamps: true },
);

AttendanceRecordSchema.index(
  { sessionId: 1, studentId: 1 },
  { unique: true },
);
AttendanceRecordSchema.index({
  instituteId: 1,
  studentId: 1,
  attendanceDate: -1,
});
AttendanceRecordSchema.index({
  instituteId: 1,
  classId: 1,
  attendanceDate: -1,
  status: 1,
});
AttendanceRecordSchema.index({
  instituteId: 1,
  attendanceDate: -1,
  status: 1,
});
AttendanceRecordSchema.index({
  instituteId: 1,
  batchId: 1,
  attendanceDate: -1,
  status: 1,
});
AttendanceRecordSchema.index({
  instituteId: 1,
  sessionId: 1,
  status: 1,
});

export const AttendanceSessionModel =
  (mongoose.models.AttendanceSession as
    | mongoose.Model<AttendanceSessionDocument>
    | undefined) ??
  mongoose.model<AttendanceSessionDocument>(
    'AttendanceSession',
    AttendanceSessionSchema,
  );

export const AttendanceRecordModel =
  (mongoose.models.AttendanceRecord as
    | mongoose.Model<AttendanceRecordDocument>
    | undefined) ??
  mongoose.model<AttendanceRecordDocument>(
    'AttendanceRecord',
    AttendanceRecordSchema,
  );
