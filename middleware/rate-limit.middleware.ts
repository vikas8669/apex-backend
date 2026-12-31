import rateLimit from 'express-rate-limit';
import { env } from '../config/env';

export const globalApiRateLimiter = rateLimit({
  windowMs: env.rateLimitWindowMs,
  max: env.rateLimitMaxRequests,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.nodeEnv === 'test',
  message: {
    success: false,
    code: 'RATE_LIMITED',
    message: 'Too many API requests. Please slow down and try again shortly.',
  },
});

export const authSensitiveRateLimiter = rateLimit({
  windowMs: env.rateLimitWindowMs,
  max: env.authRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.nodeEnv === 'test',
  message: {
    success: false,
    code: 'RATE_LIMITED',
    message:
      'Too many authentication or recovery attempts. Please wait before retrying.',
  },
});

export const sensitiveActionRateLimiter = rateLimit({
  windowMs: env.rateLimitWindowMs,
  max: Math.max(20, Math.floor(env.authRateLimitMax * 2)),
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.nodeEnv === 'test',
  message: {
    success: false,
    code: 'RATE_LIMITED',
    message: 'Too many sensitive requests. Please wait before retrying.',
  },
});
