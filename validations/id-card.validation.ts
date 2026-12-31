import { z } from 'zod';

export const qrVerificationTokenParamSchema = z.object({
  verificationToken: z.string().trim().min(12).max(160),
});

export const verifyStudentIdCardBodySchema = z.object({
  qrToken: z.string().trim().min(12).max(160),
});

export const issueStudentIdCardBodySchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

export const revokeStudentIdCardBodySchema = z.object({
  reason: z.string().trim().min(3).max(300),
});
