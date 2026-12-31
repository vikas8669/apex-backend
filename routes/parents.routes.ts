import { Router } from 'express';
import { deleteAccountByIdController } from '../controllers/account.controller';
import {
  getParentChildAttendanceController,
  getParentChildHolidaysController,
  getParentChildrenController,
  getParentChildReportController,
  getParentChildResultsController,
  getParentChildTimetableController,
  getParentDashboardController,
  getParentNotificationsController,
  linkParentChildrenController,
} from '../controllers/parent.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { sensitiveActionRateLimiter } from '../middleware/rate-limit.middleware';
import { requireRoles } from '../middleware/rbac.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import { linkParentChildrenBodySchema } from '../validations/academic.validation';
import { studentAttendanceQuerySchema } from '../validations/attendance.validation';
import { idParamSchema } from '../validations/common.validation';
import {
  listNotificationsQuerySchema,
  reportQuerySchema,
} from '../validations/part3.validation';

export const parentsRouter = Router();

parentsRouter.use(authenticateJwt);

parentsRouter.post(
  '/link',
  requireRoles('admin'),
  validateRequest({ body: linkParentChildrenBodySchema }),
  linkParentChildrenController,
);

parentsRouter.get('/dashboard', requireRoles('parent'), getParentDashboardController);
parentsRouter.get('/children', requireRoles('parent'), getParentChildrenController);

parentsRouter.get(
  '/children/:studentId/attendance',
  requireRoles('parent'),
  validateRequest({
    params: idParamSchema('studentId'),
    query: studentAttendanceQuerySchema,
  }),
  getParentChildAttendanceController,
);

parentsRouter.get(
  '/children/:studentId/timetable',
  requireRoles('parent'),
  validateRequest({ params: idParamSchema('studentId') }),
  getParentChildTimetableController,
);

parentsRouter.get(
  '/children/:studentId/results',
  requireRoles('parent'),
  validateRequest({ params: idParamSchema('studentId') }),
  getParentChildResultsController,
);

parentsRouter.get(
  '/children/:studentId/reports',
  requireRoles('parent'),
  validateRequest({
    params: idParamSchema('studentId'),
    query: reportQuerySchema,
  }),
  getParentChildReportController,
);

parentsRouter.get(
  '/children/:studentId/holidays',
  requireRoles('parent'),
  validateRequest({ params: idParamSchema('studentId') }),
  getParentChildHolidaysController,
);

parentsRouter.get(
  '/notifications',
  requireRoles('parent'),
  validateRequest({ query: listNotificationsQuerySchema }),
  getParentNotificationsController,
);

parentsRouter.delete(
  '/:parentId',
  requireRoles('admin'),
  sensitiveActionRateLimiter,
  validateRequest({ params: idParamSchema('parentId') }),
  deleteAccountByIdController('parent', 'parentId'),
);
