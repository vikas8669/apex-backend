import { z } from 'zod';
import { nonEmptyIdSchema } from './common.validation';

const recoveryCodeDigitsSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/[\s-]/g, ''))
  .refine(
    (value) => /^\d{16}$/.test(value),
    'Recovery code must contain exactly 16 digits.',
  );

export const loginBodySchema = z
  .object({
    username: z.string().trim().min(2).max(100).optional(),
    identifier: z.string().trim().min(2).max(100).optional(),
    password: z.string().min(6).max(128),
    instituteId: nonEmptyIdSchema.optional(),
  })
  .refine((data) => Boolean(data.username || data.identifier), {
    message: 'username or identifier is required.',
    path: ['username'],
  });

export const bootstrapAdminBodySchema = z.object({
  username: z.string().trim().min(3).max(80),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().min(7).max(20).optional(),
  password: z.string().min(8).max(128),
  instituteName: z.string().trim().min(2).max(140).default('APEX Schooler Academy'),
  instituteCode: z.string().trim().min(2).max(40).toUpperCase().default('APEX-01'),
  city: z.string().trim().min(2).max(80).default('Chandigarh'),
  stateCode: z.string().trim().min(2).max(10).toUpperCase().default('PB'),
  academicYear: z.string().trim().min(4).max(20).default('2026-27'),
  setupSecret: z.string().trim().optional(),
});

export const updateMyProfileBodySchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().min(7).max(20).optional(),
});

export const changePasswordBodySchema = z.object({
  currentPassword: z.string().min(6).max(128),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters long.')
    .max(128),
});

export const refreshBodySchema = z.object({
  refreshToken: z.string().trim().min(10, 'refreshToken is required.'),
});

export const verifyRecoveryCodeBodySchema = z
  .object({
    username: z.string().trim().min(2).max(100).optional(),
    identifier: z.string().trim().min(2).max(100).optional(),
    instituteId: nonEmptyIdSchema.optional(),
    recoveryCode: recoveryCodeDigitsSchema,
  })
  .refine((data) => Boolean(data.username || data.identifier), {
    message: 'username or identifier is required.',
    path: ['username'],
  });

export const resetPasswordWithRecoveryBodySchema = z
  .object({
    username: z.string().trim().min(2).max(100).optional(),
    identifier: z.string().trim().min(2).max(100).optional(),
    instituteId: nonEmptyIdSchema.optional(),
    recoveryCode: recoveryCodeDigitsSchema,
    newPassword: z
      .string()
      .min(8, 'New password must be at least 8 characters long.')
      .max(128),
  })
  .refine((data) => Boolean(data.username || data.identifier), {
    message: 'username or identifier is required.',
    path: ['username'],
  });
