import { Router } from 'express';
import { deleteAccountByIdController } from '../controllers/account.controller';
import {
  createStudentController,
  getStudentByIdController,
  listStudentsController,
  previewNextStudentRollController,
  updateStudentController,
} from '../controllers/academic.controller';
import { getStudentIdCardController } from '../controllers/id-card.controller';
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
  createStudentBodySchema,
  listStudentsQuerySchema,
  nextStudentRollQuerySchema,
  updateStudentBodySchema,
} from '../validations/academic.validation';
import { idParamSchema } from '../validations/common.validation';

export const studentsRouter = Router();

studentsRouter.use(authenticateJwt);

studentsRouter.get(
  '/',
  validateRequest({ query: listStudentsQuerySchema }),
  listStudentsController,
);

studentsRouter.get(
  '/next-roll',
  requireRoles('admin'),
  validateRequest({ query: nextStudentRollQuerySchema }),
  previewNextStudentRollController,
);

studentsRouter.post(
  '/',
  requireRoles('admin'),
  validateRequest({ body: createStudentBodySchema }),
  createStudentController,
);

studentsRouter.post(
  '/:studentId/avatar',
  sensitiveActionRateLimiter,
  mediaUploadMiddleware.single('file'),
  validateRequest({ params: idParamSchema('studentId') }),
  uploadEntityAvatarController('student_photo', 'studentId'),
);

studentsRouter.delete(
  '/:studentId/avatar',
  sensitiveActionRateLimiter,
  validateRequest({ params: idParamSchema('studentId') }),
  deleteEntityAvatarController('student_photo', 'studentId'),
);

studentsRouter.get(
  '/:studentId/id-card',
  validateRequest({ params: idParamSchema('studentId') }),
  getStudentIdCardController,
);

studentsRouter.get(
  '/:studentId',
  validateRequest({ params: idParamSchema('studentId') }),
  getStudentByIdController,
);

studentsRouter.patch(
  '/:studentId',
  requireRoles('admin'),
  validateRequest({
    params: idParamSchema('studentId'),
    body: updateStudentBodySchema,
  }),
  updateStudentController,
);

studentsRouter.delete(
  '/:studentId',
  requireRoles('admin'),
  sensitiveActionRateLimiter,
  validateRequest({ params: idParamSchema('studentId') }),
  deleteAccountByIdController('student', 'studentId'),
);
