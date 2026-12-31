import { Router } from 'express';
import {
  getStudentIdCardController,
  issueStudentIdCardController,
  listStudentIdCardsController,
  revokeStudentIdCardController,
  verifyStudentIdQrController,
} from '../controllers/id-card.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { sensitiveActionRateLimiter } from '../middleware/rate-limit.middleware';
import { requireRoles } from '../middleware/rbac.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import { idParamSchema } from '../validations/common.validation';
import {
  issueStudentIdCardBodySchema,
  qrVerificationTokenParamSchema,
  revokeStudentIdCardBodySchema,
  verifyStudentIdCardBodySchema,
} from '../validations/id-card.validation';

export const idCardRouter = Router();

idCardRouter.use(authenticateJwt);

idCardRouter.get('/', listStudentIdCardsController);

idCardRouter.get(
  '/verify/:verificationToken',
  sensitiveActionRateLimiter,
  validateRequest({ params: qrVerificationTokenParamSchema }),
  verifyStudentIdQrController,
);

idCardRouter.post(
  '/verify',
  sensitiveActionRateLimiter,
  validateRequest({ body: verifyStudentIdCardBodySchema }),
  verifyStudentIdQrController,
);

idCardRouter.get(
  '/student/:studentId',
  validateRequest({ params: idParamSchema('studentId') }),
  getStudentIdCardController,
);

idCardRouter.post(
  '/:studentId/issue',
  requireRoles('admin'),
  validateRequest({
    params: idParamSchema('studentId'),
    body: issueStudentIdCardBodySchema,
  }),
  issueStudentIdCardController,
);

idCardRouter.post(
  '/:studentId/revoke',
  requireRoles('admin'),
  validateRequest({
    params: idParamSchema('studentId'),
    body: revokeStudentIdCardBodySchema,
  }),
  revokeStudentIdCardController,
);
