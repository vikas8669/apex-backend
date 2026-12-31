import mongoose, { Schema, type Document } from 'mongoose';
import { USER_ROLES, type UserRole } from '../constants/roles';

export interface RecoveryCodeDocument extends Document {
  readonly userId: string;
  readonly instituteId: string;
  readonly role: UserRole;
  readonly salt: string;
  readonly codeHash: string;
  readonly status: 'ACTIVE' | 'USED' | 'REVOKED';
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly failedAttempts: number;
  readonly lockedUntil: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const RecoveryCodeSchema = new Schema<RecoveryCodeDocument>(
  {
    userId: { type: String, required: true },
    instituteId: { type: String, required: true },
    role: { type: String, enum: USER_ROLES, required: true },
    salt: { type: String, required: true, select: false },
    codeHash: { type: String, required: true, select: false },
    status: {
      type: String,
      enum: ['ACTIVE', 'USED', 'REVOKED'],
      default: 'ACTIVE',
    },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    failedAttempts: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },
  },
  { timestamps: true },
);

RecoveryCodeSchema.index({ userId: 1, status: 1 });
RecoveryCodeSchema.index({ instituteId: 1, userId: 1, createdAt: -1 });

export const RecoveryCodeModel =
  (mongoose.models.RecoveryCode as
    | mongoose.Model<RecoveryCodeDocument>
    | undefined) ??
  mongoose.model<RecoveryCodeDocument>('RecoveryCode', RecoveryCodeSchema);
