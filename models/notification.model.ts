import mongoose, { Schema, type Document } from 'mongoose';
import { USER_ROLES, type UserRole } from '../constants/roles';

export type NotificationCategory =
  | 'EXAM'
  | 'RESULT'
  | 'ATTENDANCE'
  | 'TIMETABLE'
  | 'HOLIDAY'
  | 'INSTITUTE'
  | 'REMINDER';

export type NotificationTargetScope =
  | 'ALL'
  | 'ROLE'
  | 'CLASS'
  | 'BATCH'
  | 'USER';

export interface NotificationDocument extends Document {
  readonly instituteId: string;
  readonly recipientUserId: string;
  readonly senderId: string;
  readonly senderName: string;
  readonly senderRole: UserRole;
  readonly category: NotificationCategory;
  readonly title: string;
  readonly message: string;
  readonly targetScope: NotificationTargetScope;
  readonly targetRoles: UserRole[];
  readonly targetClassIds: string[];
  readonly targetBatchIds: string[];
  readonly relatedEntityType: string | null;
  readonly relatedEntityId: string | null;
  readonly dedupeKey: string | null;
  readonly isRead: boolean;
  readonly readAt: Date | null;
  readonly pushReadyPayload: {
    readonly title: string;
    readonly body: string;
    readonly data: Record<string, string>;
  };
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const NotificationSchema = new Schema<NotificationDocument>(
  {
    instituteId: { type: String, required: true },
    recipientUserId: { type: String, required: true },
    senderId: { type: String, required: true },
    senderName: { type: String, required: true },
    senderRole: { type: String, enum: USER_ROLES, required: true },
    category: {
      type: String,
      enum: [
        'EXAM',
        'RESULT',
        'ATTENDANCE',
        'TIMETABLE',
        'HOLIDAY',
        'INSTITUTE',
        'REMINDER',
      ],
      required: true,
    },
    title: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
    targetScope: {
      type: String,
      enum: ['ALL', 'ROLE', 'CLASS', 'BATCH', 'USER'],
      required: true,
    },
    targetRoles: { type: [String], default: [] },
    targetClassIds: { type: [String], default: [] },
    targetBatchIds: { type: [String], default: [] },
    relatedEntityType: { type: String, default: null },
    relatedEntityId: { type: String, default: null },
    dedupeKey: { type: String, default: null },
    isRead: { type: Boolean, default: false },
    readAt: { type: Date, default: null },
    pushReadyPayload: {
      title: { type: String, required: true },
      body: { type: String, required: true },
      data: { type: Schema.Types.Mixed, default: {} },
    },
  },
  { timestamps: true },
);

NotificationSchema.index({
  instituteId: 1,
  recipientUserId: 1,
  isRead: 1,
  createdAt: -1,
});
NotificationSchema.index({
  instituteId: 1,
  recipientUserId: 1,
  category: 1,
  createdAt: -1,
});
NotificationSchema.index(
  { instituteId: 1, recipientUserId: 1, dedupeKey: 1 },
  {
    unique: true,
    partialFilterExpression: { dedupeKey: { $type: 'string' } },
  },
);

export interface ReminderScheduleDocument extends Document {
  readonly instituteId: string;
  readonly createdById: string;
  readonly createdByName: string;
  readonly createdByRole: UserRole;
  readonly category: 'EXAM' | 'EVENT' | 'HOLIDAY' | 'ATTENDANCE';
  readonly title: string;
  readonly message: string;
  readonly triggerAt: Date;
  readonly targetScope: NotificationTargetScope;
  readonly targetRoles: UserRole[];
  readonly targetClassIds: string[];
  readonly targetBatchIds: string[];
  readonly relatedEntityType: string | null;
  readonly relatedEntityId: string | null;
  readonly dedupeKey: string | null;
  readonly status: 'PENDING' | 'DISPATCHED' | 'CANCELLED';
  readonly dispatchedAt: Date | null;
}

const ReminderScheduleSchema = new Schema<ReminderScheduleDocument>(
  {
    instituteId: { type: String, required: true },
    createdById: { type: String, required: true },
    createdByName: { type: String, required: true },
    createdByRole: { type: String, enum: USER_ROLES, required: true },
    category: {
      type: String,
      enum: ['EXAM', 'EVENT', 'HOLIDAY', 'ATTENDANCE'],
      required: true,
    },
    title: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
    triggerAt: { type: Date, required: true },
    targetScope: {
      type: String,
      enum: ['ALL', 'ROLE', 'CLASS', 'BATCH', 'USER'],
      required: true,
    },
    targetRoles: { type: [String], default: [] },
    targetClassIds: { type: [String], default: [] },
    targetBatchIds: { type: [String], default: [] },
    relatedEntityType: { type: String, default: null },
    relatedEntityId: { type: String, default: null },
    dedupeKey: { type: String, default: null },
    status: {
      type: String,
      enum: ['PENDING', 'DISPATCHED', 'CANCELLED'],
      default: 'PENDING',
    },
    dispatchedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

ReminderScheduleSchema.index({ status: 1, triggerAt: 1 });
ReminderScheduleSchema.index({ instituteId: 1, createdById: 1, status: 1 });
ReminderScheduleSchema.index(
  { instituteId: 1, dedupeKey: 1 },
  {
    unique: true,
    partialFilterExpression: { dedupeKey: { $type: 'string' } },
  },
);

export const NotificationModel =
  (mongoose.models.Notification as
    | mongoose.Model<NotificationDocument>
    | undefined) ??
  mongoose.model<NotificationDocument>('Notification', NotificationSchema);

export const ReminderScheduleModel =
  (mongoose.models.ReminderSchedule as
    | mongoose.Model<ReminderScheduleDocument>
    | undefined) ??
  mongoose.model<ReminderScheduleDocument>(
    'ReminderSchedule',
    ReminderScheduleSchema,
  );

export interface DevicePushTokenDocument extends Document {
  readonly instituteId: string;
  readonly userId: string;
  readonly expoPushToken: string;
  readonly platform: 'ios' | 'android' | 'web';
  readonly active: boolean;
  readonly lastSeenAt: Date;
}

const DevicePushTokenSchema = new Schema<DevicePushTokenDocument>(
  {
    instituteId: { type: String, required: true },
    userId: { type: String, required: true },
    expoPushToken: { type: String, required: true, trim: true },
    platform: {
      type: String,
      enum: ['ios', 'android', 'web'],
      default: 'android',
    },
    active: { type: Boolean, default: true },
    lastSeenAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);

DevicePushTokenSchema.index(
  { instituteId: 1, userId: 1, expoPushToken: 1 },
  { unique: true },
);
DevicePushTokenSchema.index({ instituteId: 1, userId: 1, active: 1 });

export const DevicePushTokenModel =
  (mongoose.models.DevicePushToken as
    | mongoose.Model<DevicePushTokenDocument>
    | undefined) ??
  mongoose.model<DevicePushTokenDocument>(
    'DevicePushToken',
    DevicePushTokenSchema,
  );
