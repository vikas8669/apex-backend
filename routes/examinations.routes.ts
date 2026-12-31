import { Router } from 'express';
import {
  clearMcqTestHistoryController,
  completeMcqTestController,
  createExamController,
  createMcqTestController,
  deleteMcqAttemptHistoryController,
  deleteMcqQuestionController,
  deleteMcqTestController,
  getExamByIdController,
  getMcqAttemptReviewController,
  getMcqResultsController,
  getMcqTestDetailController,
  listExamsController,
  listMcqTestsController,
  publishMcqTestController,
  reorderMcqQuestionsController,
  saveMcqAttemptAnswersController,
  startMcqAttemptController,
  submitMcqAttemptController,
  updateExamStatusController,
  updateMcqTestController,
} from '../controllers/examination.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { requireRoles } from '../middleware/rbac.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import { idParamSchema, paginationQuerySchema } from '../validations/common.validation';
import {
  createExamBodySchema,
  createMcqTestBodySchema,
  listExamsQuerySchema,
  listMcqTestsQuerySchema,
  mcqAttemptIdParamSchema,
  mcqReviewQuerySchema,
  publishMcqTestBodySchema,
  reorderMcqQuestionsBodySchema,
  saveMcqAnswersBodySchema,
  submitMcqAttemptBodySchema,
  updateExamStatusBodySchema,
  updateMcqTestBodySchema,
} from '../validations/examination.validation';
import { z } from 'zod';

export const examinationsRouter = Router();

examinationsRouter.use(authenticateJwt);

// MCQ system endpoints (must precede /:examId parameterized routes)
examinationsRouter.get(
  '/mcq',
  validateRequest({ query: listMcqTestsQuerySchema }),
  listMcqTestsController,
);
examinationsRouter.get(
  '/mcq/available',
  requireRoles('student'),
  validateRequest({ query: listMcqTestsQuerySchema }),
  listMcqTestsController,
);
examinationsRouter.post(
  '/mcq',
  requireRoles('admin', 'teacher'),
  validateRequest({ body: createMcqTestBodySchema }),
  createMcqTestController,
);

examinationsRouter.get(
  '/:examId/mcq',
  validateRequest({ params: idParamSchema('examId') }),
  getMcqTestDetailController,
);
examinationsRouter.patch(
  '/:examId/mcq',
  requireRoles('admin', 'teacher'),
  validateRequest({
    params: idParamSchema('examId'),
    body: updateMcqTestBodySchema,
  }),
  updateMcqTestController,
);
examinationsRouter.delete(
  '/:examId/mcq',
  requireRoles('admin', 'teacher'),
  validateRequest({ params: idParamSchema('examId') }),
  deleteMcqTestController,
);
examinationsRouter.post(
  '/:examId/mcq/publish',
  requireRoles('admin', 'teacher'),
  validateRequest({
    params: idParamSchema('examId'),
    body: publishMcqTestBodySchema,
  }),
  publishMcqTestController,
);
examinationsRouter.post(
  '/:examId/mcq/complete',
  requireRoles('admin', 'teacher'),
  validateRequest({ params: idParamSchema('examId') }),
  completeMcqTestController,
);
examinationsRouter.post(
  '/:examId/mcq/start',
  requireRoles('student'),
  validateRequest({ params: idParamSchema('examId') }),
  startMcqAttemptController,
);
examinationsRouter.patch(
  '/:examId/mcq/attempt/answers',
  requireRoles('student'),
  validateRequest({
    params: idParamSchema('examId'),
    body: saveMcqAnswersBodySchema,
  }),
  saveMcqAttemptAnswersController,
);
examinationsRouter.post(
  '/:examId/mcq/submit',
  requireRoles('student'),
  validateRequest({
    params: idParamSchema('examId'),
    body: submitMcqAttemptBodySchema,
  }),
  submitMcqAttemptController,
);
examinationsRouter.patch(
  '/:examId/mcq/questions/reorder',
  requireRoles('admin', 'teacher'),
  validateRequest({
    params: idParamSchema('examId'),
    body: reorderMcqQuestionsBodySchema,
  }),
  reorderMcqQuestionsController,
);
examinationsRouter.delete(
  '/:examId/mcq/questions/:questionId',
  requireRoles('admin', 'teacher'),
  validateRequest({
    params: z.object({
      examId: z.string().trim().min(1),
      questionId: z.string().trim().min(1),
    }),
  }),
  deleteMcqQuestionController,
);
examinationsRouter.get(
  '/:examId/mcq/results',
  validateRequest({ params: idParamSchema('examId') }),
  getMcqResultsController,
);
examinationsRouter.get(
  '/:examId/mcq/review',
  validateRequest({
    params: idParamSchema('examId'),
    query: mcqReviewQuerySchema,
  }),
  getMcqAttemptReviewController,
);
examinationsRouter.delete(
  '/:examId/mcq/attempts/:attemptId',
  validateRequest({ params: mcqAttemptIdParamSchema }),
  deleteMcqAttemptHistoryController,
);
examinationsRouter.delete(
  '/:examId/mcq/history',
  requireRoles('admin', 'teacher'),
  validateRequest({ params: idParamSchema('examId') }),
  clearMcqTestHistoryController,
);

// Standard formal examinations
examinationsRouter.get(
  '/',
  validateRequest({ query: listExamsQuerySchema }),
  listExamsController,
);
examinationsRouter.post(
  '/',
  requireRoles('admin', 'teacher'),
  validateRequest({ body: createExamBodySchema }),
  createExamController,
);
examinationsRouter.get(
  '/:examId',
  validateRequest({ params: idParamSchema('examId') }),
  getExamByIdController,
);
examinationsRouter.patch(
  '/:examId/status',
  requireRoles('admin', 'teacher'),
  validateRequest({
    params: idParamSchema('examId'),
    body: updateExamStatusBodySchema,
  }),
  updateExamStatusController,
);
