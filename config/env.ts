import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8000),
  API_VERSION: z.string().trim().min(1).default('v1'),
  INSTITUTE_TIMEZONE: z.string().trim().min(1).default('Asia/Kolkata'),
  MONGODB_URI: z
    .string()
    .trim()
    .min(1)
    .default('mongodb://127.0.0.1:27017/apex_schooler'),
  JWT_ACCESS_SECRET: z
    .string()
    .trim()
    .min(16)
    .default('dev-access-secret-minimum-32-chars-local'),
  JWT_REFRESH_SECRET: z
    .string()
    .trim()
    .min(16)
    .default('dev-refresh-secret-minimum-32-chars-local'),
  JWT_ACCESS_EXPIRES_IN: z.string().trim().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().trim().default('7d'),
  CORS_ALLOWED_ORIGINS: z
    .string()
    .trim()
    .default('http://localhost:8081,http://localhost:19006,http://localhost:3000'),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(15 * 60 * 1000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(10).default(300),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(3).default(20),
  ADMIN_BOOTSTRAP_SECRET: z.string().trim().default(''),
  CLOUDINARY_CLOUD_NAME: z.string().trim().default(''),
  CLOUDINARY_API_KEY: z.string().trim().default(''),
  CLOUDINARY_API_SECRET: z.string().trim().default(''),
  CLOUDINARY_UPLOAD_FOLDER: z.string().trim().default('apex-schooler'),
});

export interface BackendEnv {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly port: number;
  readonly apiVersion: string;
  readonly instituteTimezone: string;
  readonly mongodbUri: string;
  readonly jwtAccessSecret: string;
  readonly jwtRefreshSecret: string;
  readonly jwtAccessExpiresIn: string;
  readonly jwtRefreshExpiresIn: string;
  readonly corsAllowedOrigins: readonly string[];
  readonly rateLimitWindowMs: number;
  readonly rateLimitMaxRequests: number;
  readonly authRateLimitMax: number;
  readonly adminBootstrapSecret: string;
  readonly cloudinaryCloudName: string;
  readonly cloudinaryApiKey: string;
  readonly cloudinaryApiSecret: string;
  readonly cloudinaryUploadFolder: string;
  readonly isCloudinaryConfigured: boolean;
  readonly isProduction: boolean;
}

export function loadEnv(raw: NodeJS.ProcessEnv = process.env): BackendEnv {
  const parsed = EnvSchema.parse(raw);
  const isProduction = parsed.NODE_ENV === 'production';

  if (isProduction) {
    const hasPlaceholder =
      parsed.JWT_ACCESS_SECRET.includes('dev-') ||
      parsed.JWT_ACCESS_SECRET.includes('change-me') ||
      parsed.JWT_REFRESH_SECRET.includes('dev-') ||
      parsed.JWT_REFRESH_SECRET.includes('change-me');
    if (hasPlaceholder || parsed.JWT_ACCESS_SECRET.length < 32 || parsed.JWT_REFRESH_SECRET.length < 32) {
      throw new Error(
        'Production requires strong >=32-char JWT_ACCESS_SECRET and JWT_REFRESH_SECRET values.',
      );
    }
  }

  const corsAllowedOrigins = parsed.CORS_ALLOWED_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && (!isProduction || s !== '*'));

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    apiVersion: parsed.API_VERSION,
    instituteTimezone: parsed.INSTITUTE_TIMEZONE,
    mongodbUri: parsed.MONGODB_URI,
    jwtAccessSecret: parsed.JWT_ACCESS_SECRET,
    jwtRefreshSecret: parsed.JWT_REFRESH_SECRET,
    jwtAccessExpiresIn: parsed.JWT_ACCESS_EXPIRES_IN,
    jwtRefreshExpiresIn: parsed.JWT_REFRESH_EXPIRES_IN,
    corsAllowedOrigins,
    rateLimitWindowMs: parsed.RATE_LIMIT_WINDOW_MS,
    rateLimitMaxRequests: parsed.RATE_LIMIT_MAX_REQUESTS,
    authRateLimitMax: parsed.AUTH_RATE_LIMIT_MAX,
    adminBootstrapSecret: parsed.ADMIN_BOOTSTRAP_SECRET,
    cloudinaryCloudName: parsed.CLOUDINARY_CLOUD_NAME,
    cloudinaryApiKey: parsed.CLOUDINARY_API_KEY,
    cloudinaryApiSecret: parsed.CLOUDINARY_API_SECRET,
    cloudinaryUploadFolder: parsed.CLOUDINARY_UPLOAD_FOLDER,
    isCloudinaryConfigured: Boolean(
      parsed.CLOUDINARY_CLOUD_NAME &&
        parsed.CLOUDINARY_API_KEY &&
        parsed.CLOUDINARY_API_SECRET,
    ),
    isProduction,
  };
}

export const env: BackendEnv = loadEnv();
