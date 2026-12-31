import { Router } from 'express';
import { listAuditLogsController } from '../controllers/audit.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { requireRoles } from '../middleware/rbac.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import { auditQuerySchema } from '../validations/part3.validation';

export const auditRouter = Router();

auditRouter.use(authenticateJwt, requireRoles('admin'));

auditRouter.get(
  '/',
  validateRequest({ query: auditQuerySchema }),
  listAuditLogsController,
);
