import { Router } from 'express';
import { deleteAccountByIdController } from '../controllers/account.controller';
import {
  cancelTimetableSlotController,
  createAdminAccountController,
  createClassController,
  createEnrollmentController,
  createSessionController,
  createTimetableSlotController,
  deleteTimetableSlotController,
  getAdminDashboardController,
  listClassesController,
  listSessionsController,
  listTimetableController,
  seedStandardClassesController,
  updateTimetableSlotController,
} from '../controllers/academic.controller';
import { updateInstituteLocationController } from '../controllers/holiday.controller';
import { listAuditLogsController } from '../controllers/audit.controller';
import {
  createParentAccountController,
  linkParentChildrenController,
  listParentsController,
} from '../controllers/parent.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { sensitiveActionRateLimiter } from '../middleware/rate-limit.middleware';
import { requireRoles } from '../middleware/rbac.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import {
  cancelTimetableSlotBodySchema,
  createAdminAccountBodySchema,
  createClassBatchBodySchema,
  createEnrollmentBodySchema,
  createParentAccountBodySchema,
  createSessionBodySchema,
  createTimetableSlotBodySchema,
  linkParentChildrenBodySchema,
  listParentsQuerySchema,
  updateInstituteLocationBodySchema,
  updateTimetableSlotBodySchema,
} from '../validations/academic.validation';
import { idParamSchema } from '../validations/common.validation';
import { auditQuerySchema } from '../validations/part3.validation';

export const adminRouter = Router();

adminRouter.use(authenticateJwt, requireRoles('admin'));

adminRouter.get('/dashboard', getAdminDashboardController);

adminRouter.post(
  '/admins',
  validateRequest({ body: createAdminAccountBodySchema }),
  createAdminAccountController,
);
adminRouter.delete(
  '/admins/:adminId',
  sensitiveActionRateLimiter,
  validateRequest({ params: idParamSchema('adminId') }),
  deleteAccountByIdController('admin', 'adminId'),
);

adminRouter.get('/sessions', listSessionsController);
adminRouter.post(
  '/sessions',
  validateRequest({ body: createSessionBodySchema }),
  createSessionController,
);

adminRouter.get('/classes', listClassesController);
adminRouter.get('/batches', listClassesController);
adminRouter.post(
  '/classes',
  validateRequest({ body: createClassBatchBodySchema }),
  createClassController,
);
adminRouter.post('/classes/seed-standard', seedStandardClassesController);
adminRouter.get(
  '/activities',
  validateRequest({ query: auditQuerySchema }),
  listAuditLogsController,
);

adminRouter.post(
  '/enrollments',
  validateRequest({ body: createEnrollmentBodySchema }),
  createEnrollmentController,
);

adminRouter.get('/timetable', listTimetableController);
adminRouter.post(
  '/timetable',
  validateRequest({ body: createTimetableSlotBodySchema }),
  createTimetableSlotController,
);
adminRouter.patch(
  '/timetable/:slotId',
  validateRequest({
    params: idParamSchema('slotId'),
    body: updateTimetableSlotBodySchema,
  }),
  updateTimetableSlotController,
);
adminRouter.post(
  '/timetable/:slotId/cancel',
  validateRequest({
    params: idParamSchema('slotId'),
    body: cancelTimetableSlotBodySchema,
  }),
  cancelTimetableSlotController,
);
adminRouter.delete(
  '/timetable/:slotId',
  validateRequest({ params: idParamSchema('slotId') }),
  deleteTimetableSlotController,
);

adminRouter.patch(
  '/institute/location',
  validateRequest({ body: updateInstituteLocationBodySchema }),
  updateInstituteLocationController,
);

adminRouter.get(
  '/parents',
  validateRequest({ query: listParentsQuerySchema }),
  listParentsController,
);
adminRouter.post(
  '/parents',
  validateRequest({ body: createParentAccountBodySchema }),
  createParentAccountController,
);
adminRouter.post(
  '/parents/link',
  validateRequest({ body: linkParentChildrenBodySchema }),
  linkParentChildrenController,
);
