import { Router } from 'express';
import {
  getActivityReportController,
  getAttendanceReportController,
  getClassSummaryReportController,
  getExaminationReportController,
  getResultsReportController,
  getStudentMarksheetPdfController,
  getStudentProgressPdfController,
  getStudentProgressReportController,
  getStudentsReportController,
  getTeacherPerformanceReportController,
} from '../controllers/report.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import { idParamSchema } from '../validations/common.validation';
import {
  marksheetPdfParamsSchema,
  reportQuerySchema,
} from '../validations/part3.validation';

export const reportsRouter = Router();

reportsRouter.use(authenticateJwt);

reportsRouter.get(
  '/attendance',
  validateRequest({ query: reportQuerySchema }),
  getAttendanceReportController,
);

reportsRouter.get(
  '/examinations',
  validateRequest({ query: reportQuerySchema }),
  getExaminationReportController,
);

reportsRouter.get(
  '/students/:studentId/progress',
  validateRequest({
    params: idParamSchema('studentId'),
    query: reportQuerySchema,
  }),
  getStudentProgressReportController,
);

reportsRouter.get(
  '/class-summary',
  validateRequest({ query: reportQuerySchema }),
  getClassSummaryReportController,
);

reportsRouter.get(
  '/teacher-performance',
  validateRequest({ query: reportQuerySchema }),
  getTeacherPerformanceReportController,
);

reportsRouter.get(
  '/marksheets/:examId/students/:studentId/pdf',
  validateRequest({ params: marksheetPdfParamsSchema }),
  getStudentMarksheetPdfController,
);

reportsRouter.get(
  '/students',
  validateRequest({ query: reportQuerySchema }),
  getStudentsReportController,
);

reportsRouter.get(
  '/results',
  validateRequest({ query: reportQuerySchema }),
  getResultsReportController,
);

reportsRouter.get(
  '/activity',
  validateRequest({ query: reportQuerySchema }),
  getActivityReportController,
);

reportsRouter.get(
  '/students/:studentId/progress/pdf',
  validateRequest({
    params: idParamSchema('studentId'),
    query: reportQuerySchema,
  }),
  getStudentProgressPdfController,
);
