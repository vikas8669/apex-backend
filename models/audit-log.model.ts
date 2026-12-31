import mongoose, { Schema, type Document } from 'mongoose';
import { USER_ROLES, type UserRole } from '../constants/roles';

export type AuditCategory =
  | 'AUTH'
  | 'ATTENDANCE'
  | 'MARKS'
  | 'EXAM'
  | 'NOTIFICATION'
  | 'MEDIA'
  | 'USER'
  | 'PARENT_LINK'
  | 'ID_CARD'
  | 'HOLIDAY'
  | 'TIMETABLE';

export interface AuditLogDocument extends Document {
  readonly instituteId: string;
  readonly category: AuditCategory;
  readonly action: string;
  readonly actorId: string;
  readonly actorName: string;
  readonly actorRole: UserRole | 'system';
  readonly targetEntityType: string;
  readonly targetEntityId: string;
  readonly previousState: string | null;
  readonly nextState: string | null;
  readonly reason: string;
  readonly requestId: string | null;
  readonly ipAddress: string | null;
  readonly occurredAt: Date;
}

const AuditLogSchema = new Schema<AuditLogDocument>(
  {
    instituteId: { type: String, required: true },
    category: {
      type: String,
      enum: [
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
      ],
      required: true,
    },
    action: { type: String, required: true },
    actorId: { type: String, required: true },
    actorName: { type: String, required: true },
    actorRole: { type: String, enum: [...USER_ROLES, 'system'], required: true },
    targetEntityType: { type: String, required: true },
    targetEntityId: { type: String, required: true },
    previousState: { type: String, default: null },
    nextState: { type: String, default: null },
    reason: { type: String, required: true },
    requestId: { type: String, default: null },
    ipAddress: { type: String, default: null },
    occurredAt: { type: Date, default: () => new Date() },
  },
  { timestamps: false },
);

AuditLogSchema.index({ instituteId: 1, category: 1, occurredAt: -1 });
AuditLogSchema.index({
  instituteId: 1,
  targetEntityType: 1,
  targetEntityId: 1,
  occurredAt: -1,
});
AuditLogSchema.index({ actorId: 1, occurredAt: -1 });

export const AuditLogModel =
  (mongoose.models.AuditLog as mongoose.Model<AuditLogDocument> | undefined) ??
  mongoose.model<AuditLogDocument>('AuditLog', AuditLogSchema);
