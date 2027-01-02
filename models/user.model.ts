import mongoose, { Schema, type Document } from 'mongoose';
import { USER_ROLES, type AccountStatus, type UserRole } from '../constants/roles';

export interface UserDocument extends Document {
  readonly instituteId: string;
  readonly username: string;
  readonly email?: string;
  readonly phone?: string;
  readonly fullName: string;
  readonly fatherName?: string;
  readonly motherName?: string;
  readonly address?: string;
  readonly role: UserRole;
  readonly status: AccountStatus;
  readonly passwordHash: string;
  readonly refreshTokenHash?: string | null;
  readonly tokenVersion: number;
  readonly rollNumber?: string;
  readonly employeeCode?: string;
  readonly classId?: string | null;
  readonly batchId?: string | null;
  readonly assignedClassIds: string[];
  readonly assignedSubjects: string[];
  readonly linkedStudentIds: string[];
  readonly avatarPublicId: string | null;
  readonly avatarUrl: string | null;
  readonly failedLoginAttempts: number;
  readonly loginLockedUntil: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const UserSchema = new Schema<UserDocument>(
  {
    instituteId: { type: String, required: true, index: true },
    username: { type: String, required: true, trim: true, lowercase: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    fullName: { type: String, required: true, trim: true },
    fatherName: { type: String, trim: true },
    motherName: { type: String, trim: true },
    address: { type: String, trim: true },
    role: { type: String, enum: USER_ROLES, required: true },
    status: {
      type: String,
      enum: ['ACTIVE', 'INACTIVE', 'SUSPENDED'],
      default: 'ACTIVE',
    },
    passwordHash: { type: String, required: true, select: false },
    refreshTokenHash: { type: String, default: null, select: false },
    tokenVersion: { type: Number, default: 0 },
    rollNumber: { type: String, trim: true },
    employeeCode: { type: String, trim: true },
    classId: { type: String, default: null },
    batchId: { type: String, default: null },
    assignedClassIds: { type: [String], default: [] },
    assignedSubjects: { type: [String], default: [] },
    linkedStudentIds: { type: [String], default: [] },
    avatarPublicId: { type: String, default: null },
    avatarUrl: { type: String, default: null },
    failedLoginAttempts: { type: Number, default: 0 },
    loginLockedUntil: { type: Date, default: null },
  },
  { timestamps: true },
);

UserSchema.index({ instituteId: 1, username: 1 }, { unique: true });
UserSchema.index({ instituteId: 1, email: 1 });
UserSchema.index({ instituteId: 1, role: 1, status: 1 });
UserSchema.index({ instituteId: 1, role: 1, rollNumber: 1 });
UserSchema.index(
  { instituteId: 1, classId: 1, rollNumber: 1 },
  {
    unique: true,
    partialFilterExpression: {
      role: 'student',
      rollNumber: { $type: 'string' },
    },
  },
);
UserSchema.index({ instituteId: 1, role: 1, fullName: 1 });
UserSchema.index({ instituteId: 1, classId: 1, batchId: 1, role: 1 });
UserSchema.index({ instituteId: 1, linkedStudentIds: 1 });

export const UserModel = (mongoose.models.User as mongoose.Model<UserDocument> | undefined) ?? mongoose.model<UserDocument>('User', UserSchema);
