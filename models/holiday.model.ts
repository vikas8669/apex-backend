import mongoose, { Schema, type Document } from 'mongoose';

export type HolidayCategory =
  | 'PUBLIC'
  | 'BANK'
  | 'SCHOOL'
  | 'OBSERVANCE'
  | 'OPTIONAL'
  | 'CUSTOM';

export type HolidaySource = 'DATE_HOLIDAYS' | 'MANUAL';
export type HolidayApprovalStatus = 'SUGGESTED' | 'APPROVED' | 'REJECTED';
export type HolidayDurationType = 'FULL_DAY' | 'PARTIAL_DAY';
export type HolidayScope = 'INSTITUTE' | 'CLASS_BATCH';

export interface HolidayRecordDocument extends Document {
  readonly instituteId: string;
  readonly date: string;
  readonly year: number;
  readonly country: string;
  readonly state: string;
  readonly name: string;
  readonly category: HolidayCategory;
  readonly source: HolidaySource;
  readonly approvalStatus: HolidayApprovalStatus;
  readonly durationType: HolidayDurationType;
  readonly startTime: string | null;
  readonly endTime: string | null;
  readonly scope: HolidayScope;
  readonly classIds: string[];
  readonly batchIds: string[];
  readonly allowSpecialClasses: boolean;
  readonly isAdminEdited: boolean;
  readonly normalizedKey: string;
  readonly displayTimezone: string;
  readonly description: string;
  readonly createdById: string | null;
  readonly reviewedById: string | null;
  readonly reviewedAt: Date | null;
}

const HolidayRecordSchema = new Schema<HolidayRecordDocument>(
  {
    instituteId: { type: String, required: true },
    date: { type: String, required: true },
    year: { type: Number, required: true },
    country: { type: String, default: 'IN', uppercase: true },
    state: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    category: {
      type: String,
      enum: ['PUBLIC', 'BANK', 'SCHOOL', 'OBSERVANCE', 'OPTIONAL', 'CUSTOM'],
      default: 'PUBLIC',
    },
    source: {
      type: String,
      enum: ['DATE_HOLIDAYS', 'MANUAL'],
      required: true,
    },
    approvalStatus: {
      type: String,
      enum: ['SUGGESTED', 'APPROVED', 'REJECTED'],
      default: 'SUGGESTED',
    },
    durationType: {
      type: String,
      enum: ['FULL_DAY', 'PARTIAL_DAY'],
      default: 'FULL_DAY',
    },
    startTime: { type: String, default: null },
    endTime: { type: String, default: null },
    scope: {
      type: String,
      enum: ['INSTITUTE', 'CLASS_BATCH'],
      default: 'INSTITUTE',
    },
    classIds: { type: [String], default: [] },
    batchIds: { type: [String], default: [] },
    allowSpecialClasses: { type: Boolean, default: true },
    isAdminEdited: { type: Boolean, default: false },
    normalizedKey: { type: String, required: true },
    displayTimezone: { type: String, default: 'Asia/Kolkata' },
    description: { type: String, default: '' },
    createdById: { type: String, default: null },
    reviewedById: { type: String, default: null },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

HolidayRecordSchema.index(
  { instituteId: 1, normalizedKey: 1 },
  { unique: true },
);
HolidayRecordSchema.index({
  instituteId: 1,
  year: 1,
  approvalStatus: 1,
  date: 1,
});
HolidayRecordSchema.index({ instituteId: 1, date: 1, approvalStatus: 1 });

export const HolidayRecordModel =
  (mongoose.models.HolidayRecord as
    | mongoose.Model<HolidayRecordDocument>
    | undefined) ??
  mongoose.model<HolidayRecordDocument>('HolidayRecord', HolidayRecordSchema);
