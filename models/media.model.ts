import mongoose, { Schema, type Document } from 'mongoose';
import type { MediaAssetSubject } from '../config/cloudinary';

export interface MediaAssetDocument extends Document {
  readonly instituteId: string;
  readonly subject: MediaAssetSubject;
  readonly ownerEntityId: string;
  readonly uploadedById: string;
  readonly publicId: string;
  readonly secureUrl: string;
  readonly mimeType: string;
  readonly bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly status: 'ACTIVE' | 'DELETED';
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const MediaAssetSchema = new Schema<MediaAssetDocument>(
  {
    instituteId: { type: String, required: true },
    subject: {
      type: String,
      enum: ['student_photo', 'teacher_photo', 'institute_logo'],
      required: true,
    },
    ownerEntityId: { type: String, required: true },
    uploadedById: { type: String, required: true },
    publicId: { type: String, required: true },
    secureUrl: { type: String, required: true },
    mimeType: { type: String, required: true },
    bytes: { type: Number, required: true },
    width: { type: Number, default: null },
    height: { type: Number, default: null },
    status: { type: String, enum: ['ACTIVE', 'DELETED'], default: 'ACTIVE' },
  },
  { timestamps: true },
);

MediaAssetSchema.index({ publicId: 1 }, { unique: true });
MediaAssetSchema.index({
  instituteId: 1,
  subject: 1,
  ownerEntityId: 1,
  status: 1,
});

export const MediaAssetModel =
  (mongoose.models.MediaAsset as mongoose.Model<MediaAssetDocument> | undefined) ??
  mongoose.model<MediaAssetDocument>('MediaAsset', MediaAssetSchema);
