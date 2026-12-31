import { Router } from 'express';
import {
  correctExamResultsController,
  getExamResultsController,
  getStudentResultsController,
  reviewMarksController,
  saveMarksDraftController,
  submitMarksController,
  updateMarksVisibilityController,
} from '../controllers/examination.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { requireRoles } from '../middleware/rbac.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import { idParamSchema } from '../validations/common.validation';
import {
  correctExamResultsBodySchema,
  reviewMarksBodySchema,
  saveMarksDraftBodySchema,
  updateMarksVisibilityBodySchema,
} from '../validations/examination.validation';

export const resultsRouter = Router();

resultsRouter.use(authenticateJwt);

resultsRouter.put(
  '/examinations/:examId/draft',
  requireRoles('admin', 'teacher'),
  validateRequest({
    params: idParamSchema('examId'),
    body: saveMarksDraftBodySchema,
  }),
  saveMarksDraftController,
);

resultsRouter.post(
  '/examinations/:examId/submit',
  requireRoles('admin', 'teacher'),
  validateRequest({ params: idParamSchema('examId') }),
  submitMarksController,
);

resultsRouter.post(
  '/examinations/:examId/review',
  requireRoles('admin'),
  validateRequest({
    params: idParamSchema('examId'),
    body: reviewMarksBodySchema,
  }),
  reviewMarksController,
);

resultsRouter.patch(
  '/examinations/:examId/visibility',
  requireRoles('admin'),
  validateRequest({
    params: idParamSchema('examId'),
    body: updateMarksVisibilityBodySchema,
  }),
  updateMarksVisibilityController,
);

resultsRouter.patch(
  '/examinations/:examId/correct',
  requireRoles('admin'),
  validateRequest({
    params: idParamSchema('examId'),
    body: correctExamResultsBodySchema,
  }),
  correctExamResultsController,
);

resultsRouter.get(
  '/examinations/:examId',
  validateRequest({ params: idParamSchema('examId') }),
  getExamResultsController,
);

resultsRouter.get(
  '/students/:studentId',
  validateRequest({ params: idParamSchema('studentId') }),
  getStudentResultsController,
);
