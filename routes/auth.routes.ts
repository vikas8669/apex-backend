import { Router } from 'express';
import { deleteMyAccountController } from '../controllers/account.controller';
import {
  bootstrapAdminController,
  changePasswordController,
  ensureRecoveryCodeController,
  getMeController,
  getRecoveryStatusController,
  loginController,
  logoutController,
  refreshController,
  regenerateRecoveryCodeController,
  resetPasswordWithRecoveryController,
  updateMeController,
  verifyRecoveryCodeController,
} from '../controllers/auth.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import {
  authSensitiveRateLimiter,
  sensitiveActionRateLimiter,
} from '../middleware/rate-limit.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import {
  bootstrapAdminBodySchema,
  changePasswordBodySchema,
  loginBodySchema,
  refreshBodySchema,
  resetPasswordWithRecoveryBodySchema,
  updateMyProfileBodySchema,
  verifyRecoveryCodeBodySchema,
} from '../validations/auth.validation';

export const authRouter = Router();

authRouter.post(
  '/bootstrap-admin',
  authSensitiveRateLimiter,
  validateRequest({ body: bootstrapAdminBodySchema }),
  bootstrapAdminController,
);

authRouter.post(
  '/login',
  authSensitiveRateLimiter,
  validateRequest({ body: loginBodySchema }),
  loginController,
);

authRouter.post(
  '/refresh',
  authSensitiveRateLimiter,
  validateRequest({ body: refreshBodySchema }),
  refreshController,
);

authRouter.post('/logout', authenticateJwt, logoutController);
authRouter.get('/me', authenticateJwt, getMeController);
authRouter.patch(
  '/me',
  authenticateJwt,
  validateRequest({ body: updateMyProfileBodySchema }),
  updateMeController,
);
authRouter.delete(
  '/me',
  authenticateJwt,
  sensitiveActionRateLimiter,
  deleteMyAccountController,
);
authRouter.post(
  '/change-password',
  authenticateJwt,
  sensitiveActionRateLimiter,
  validateRequest({ body: changePasswordBodySchema }),
  changePasswordController,
);

authRouter.get(
  '/recovery-code/status',
  authenticateJwt,
  getRecoveryStatusController,
);
authRouter.post(
  '/recovery-code/ensure',
  authenticateJwt,
  sensitiveActionRateLimiter,
  ensureRecoveryCodeController,
);
authRouter.post(
  '/recovery-code/regenerate',
  authenticateJwt,
  sensitiveActionRateLimiter,
  regenerateRecoveryCodeController,
);
authRouter.post(
  '/recovery-code/verify',
  authSensitiveRateLimiter,
  validateRequest({ body: verifyRecoveryCodeBodySchema }),
  verifyRecoveryCodeController,
);
authRouter.post(
  '/recovery-code/reset-password',
  authSensitiveRateLimiter,
  validateRequest({ body: resetPasswordWithRecoveryBodySchema }),
  resetPasswordWithRecoveryController,
);
