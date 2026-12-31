import mongoose, { Schema, type Document } from 'mongoose';

export interface StudentIdCardDocument extends Document {
  readonly instituteId: string;
  readonly studentId: string;
  readonly cardNumber: string;
  readonly verificationToken: string;
  readonly status: 'ACTIVE' | 'REVOKED';
  readonly issuedAt: Date;
  readonly issuedById: string;
  readonly revokedAt: Date | null;
  readonly revokedReason: string | null;
}

const StudentIdCardSchema = new Schema<StudentIdCardDocument>(
  {
    instituteId: { type: String, required: true },
    studentId: { type: String, required: true },
    cardNumber: { type: String, required: true, trim: true },
    verificationToken: { type: String, required: true },
    status: { type: String, enum: ['ACTIVE', 'REVOKED'], default: 'ACTIVE' },
    issuedAt: { type: Date, default: () => new Date() },
    issuedById: { type: String, required: true },
    revokedAt: { type: Date, default: null },
    revokedReason: { type: String, default: null },
  },
  { timestamps: true },
);

StudentIdCardSchema.index({ verificationToken: 1 }, { unique: true });
StudentIdCardSchema.index({ instituteId: 1, studentId: 1 }, { unique: true });
StudentIdCardSchema.index({ instituteId: 1, cardNumber: 1 }, { unique: true });

export const StudentIdCardModel =
  (mongoose.models.StudentIdCard as
    | mongoose.Model<StudentIdCardDocument>
    | undefined) ??
  mongoose.model<StudentIdCardDocument>('StudentIdCard', StudentIdCardSchema);
