import { Router } from 'express';
import { deleteAccountByIdController } from '../controllers/account.controller';
import {
  cancelTimetableSlotController,
  createTeacherController,
  listClassesController,
  listTeachersController,
  listTimetableController,
  updateTeacherController,
} from '../controllers/academic.controller';
import {
  deleteEntityAvatarController,
  uploadEntityAvatarController,
} from '../controllers/media.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { sensitiveActionRateLimiter } from '../middleware/rate-limit.middleware';
import { requireRoles } from '../middleware/rbac.middleware';
import { mediaUploadMiddleware } from '../middleware/upload.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import {
  cancelTimetableSlotBodySchema,
  createTeacherBodySchema,
  listTeachersQuerySchema,
  updateTeacherBodySchema,
} from '../validations/academic.validation';
import { idParamSchema } from '../validations/common.validation';

export const teachersRouter = Router();

teachersRouter.use(authenticateJwt, requireRoles('admin', 'teacher'));

teachersRouter.get(
  '/',
  validateRequest({ query: listTeachersQuerySchema }),
  listTeachersController,
);

teachersRouter.post(
  '/',
  requireRoles('admin'),
  validateRequest({ body: createTeacherBodySchema }),
  createTeacherController,
);

teachersRouter.get('/classes', listClassesController);
teachersRouter.get('/timetable', listTimetableController);
teachersRouter.post(
  '/timetable/:slotId/cancel',
  validateRequest({
    params: idParamSchema('slotId'),
    body: cancelTimetableSlotBodySchema,
  }),
  cancelTimetableSlotController,
);

teachersRouter.patch(
  '/:teacherId',
  requireRoles('admin'),
  validateRequest({
    params: idParamSchema('teacherId'),
    body: updateTeacherBodySchema,
  }),
  updateTeacherController,
);

teachersRouter.delete(
  '/:teacherId',
  requireRoles('admin'),
  sensitiveActionRateLimiter,
  validateRequest({ params: idParamSchema('teacherId') }),
  deleteAccountByIdController('teacher', 'teacherId'),
);

teachersRouter.post(
  '/:teacherId/avatar',
  sensitiveActionRateLimiter,
  mediaUploadMiddleware.single('file'),
  validateRequest({ params: idParamSchema('teacherId') }),
  uploadEntityAvatarController('teacher_photo', 'teacherId'),
);

teachersRouter.delete(
  '/:teacherId/avatar',
  sensitiveActionRateLimiter,
  validateRequest({ params: idParamSchema('teacherId') }),
  deleteEntityAvatarController('teacher_photo', 'teacherId'),
);
