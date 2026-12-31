import mongoose, { Schema, type Document } from 'mongoose';
import { USER_ROLES, type UserRole } from '../constants/roles';

export interface AttendanceGeofenceConfig {
  readonly enabled: boolean;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly allowedRadiusMeters: number;
  readonly uncertainBufferMeters: number;
  readonly attendanceWindowMinutes: number;
  readonly lateCutoffMinutes: number;
  readonly allowAllStaffLateFallback?: boolean;
  readonly allowedClassIds?: readonly string[];
}

export interface HolidayReminderSettingsConfig {
  readonly enabled: boolean;
  readonly leadDays: number[];
  readonly targetRoles: UserRole[];
  readonly targetClassIds: string[];
  readonly targetBatchIds: string[];
}

export interface InstituteDocument extends Document {
  readonly name: string;
  readonly code: string;
  readonly city: string;
  readonly countryCode: string;
  readonly stateCode: string | null;
  readonly stateName: string | null;
  readonly academicYear: string;
  readonly supportPhone: string;
  readonly timezone: string;
  readonly logoPublicId: string | null;
  readonly logoUrl: string | null;
  readonly attendanceGeofence: AttendanceGeofenceConfig;
  readonly holidayReminderSettings: HolidayReminderSettingsConfig;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const InstituteSchema = new Schema<InstituteDocument>(
  {
    name: { type: String, required: true, trim: true },
    code: { type: String, required: true, trim: true, uppercase: true },
    city: { type: String, required: true, trim: true },
    countryCode: { type: String, default: 'IN', uppercase: true, trim: true },
    stateCode: { type: String, default: null, uppercase: true, trim: true },
    stateName: { type: String, default: null, trim: true },
    academicYear: { type: String, required: true, trim: true },
    supportPhone: { type: String, default: '', trim: true },
    timezone: { type: String, default: 'Asia/Kolkata', trim: true },
    logoPublicId: { type: String, default: null },
    logoUrl: { type: String, default: null },
    attendanceGeofence: {
      enabled: { type: Boolean, default: false },
      latitude: { type: Number, default: null },
      longitude: { type: Number, default: null },
      allowedRadiusMeters: { type: Number, default: 150 },
      uncertainBufferMeters: { type: Number, default: 75 },
      attendanceWindowMinutes: { type: Number, default: 30 },
      lateCutoffMinutes: { type: Number, default: 15 },
      allowAllStaffLateFallback: { type: Boolean, default: false },
      allowedClassIds: { type: [String], default: [] },
    },
    holidayReminderSettings: {
      enabled: { type: Boolean, default: true },
      leadDays: { type: [Number], default: [7, 1] },
      targetRoles: {
        type: [String],
        enum: USER_ROLES,
        default: ['admin', 'teacher', 'student', 'parent'],
      },
      targetClassIds: { type: [String], default: [] },
      targetBatchIds: { type: [String], default: [] },
    },
  },
  { timestamps: true },
);

InstituteSchema.index({ code: 1 }, { unique: true });

export const InstituteModel =
  (mongoose.models.Institute as mongoose.Model<InstituteDocument> | undefined) ??
  mongoose.model<InstituteDocument>('Institute', InstituteSchema);
