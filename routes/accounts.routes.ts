import { Router } from 'express';
import {
  deleteAccountByIdController,
  deleteMyAccountController,
} from '../controllers/account.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { sensitiveActionRateLimiter } from '../middleware/rate-limit.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import { idParamSchema } from '../validations/common.validation';

export const accountsRouter = Router();

accountsRouter.use(authenticateJwt);

// Self-service account deletion for any signed-in role (admin, teacher, student, parent)
accountsRouter.delete(
  '/me',
  sensitiveActionRateLimiter,
  deleteMyAccountController,
);

// Centralized account deletion by ID (Admin for any role in institute, or user for self)
accountsRouter.delete(
  '/:userId',
  sensitiveActionRateLimiter,
  validateRequest({ params: idParamSchema('userId') }),
  deleteAccountByIdController(undefined, 'userId'),
);
