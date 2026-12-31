import { Router } from 'express';
import {
  bulkMarkManualAttendanceController,
  closeAttendanceSessionController,
  correctAttendanceController,
  getAttendanceGeofenceController,
  getBatchAttendanceController,
  getClassAttendanceConfigController,
  getSessionQrTokenController,
  getStudentAttendanceSummaryController,
  listAttendanceRecordsController,
  listAttendanceSessionsController,
  markAttendanceController,
  openAttendanceSessionController,
  reopenAttendanceSessionController,
  updateAttendanceGeofenceController,
  updateClassAttendanceConfigController,
} from '../controllers/attendance.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { requireRoles } from '../middleware/rbac.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import {
  batchAttendanceQuerySchema,
  bulkManualAttendanceBodySchema,
  closeOrReopenSessionBodySchema,
  correctAttendanceRecordBodySchema,
  listAttendanceRecordsQuerySchema,
  listAttendanceSessionsQuerySchema,
  markAttendanceBodySchema,
  openAttendanceSessionBodySchema,
  studentAttendanceQuerySchema,
  updateAttendanceGeofenceBodySchema,
  updateClassAttendanceConfigBodySchema,
} from '../validations/attendance.validation';
import { idParamSchema } from '../validations/common.validation';

export const attendanceRouter = Router();

attendanceRouter.use(authenticateJwt);

attendanceRouter.get(
  '/geofence',
  requireRoles('admin', 'teacher', 'student', 'parent'),
  getAttendanceGeofenceController,
);

attendanceRouter.put(
  '/geofence',
  requireRoles('admin'),
  validateRequest({ body: updateAttendanceGeofenceBodySchema }),
  updateAttendanceGeofenceController,
);

attendanceRouter.get(
  '/classes/:classId/config',
  requireRoles('admin', 'teacher'),
  validateRequest({ params: idParamSchema('classId') }),
  getClassAttendanceConfigController,
);

attendanceRouter.patch(
  '/classes/:classId/config',
  requireRoles('admin'),
  validateRequest({
    params: idParamSchema('classId'),
    body: updateClassAttendanceConfigBodySchema,
  }),
  updateClassAttendanceConfigController,
);

attendanceRouter.get(
  '/sessions',
  validateRequest({ query: listAttendanceSessionsQuerySchema }),
  listAttendanceSessionsController,
);

attendanceRouter.get(
  '/records',
  validateRequest({ query: listAttendanceRecordsQuerySchema }),
  listAttendanceRecordsController,
);

attendanceRouter.post(
  '/sessions',
  requireRoles('admin', 'teacher'),
  validateRequest({ body: openAttendanceSessionBodySchema }),
  openAttendanceSessionController,
);

attendanceRouter.get(
  '/sessions/:sessionId/qr-token',
  requireRoles('admin', 'teacher'),
  validateRequest({ params: idParamSchema('sessionId') }),
  getSessionQrTokenController,
);

attendanceRouter.post(
  '/manual/bulk',
  requireRoles('admin', 'teacher'),
  validateRequest({ body: bulkManualAttendanceBodySchema }),
  bulkMarkManualAttendanceController,
);

attendanceRouter.post(
  '/sessions/:sessionId/close',
  requireRoles('admin', 'teacher'),
  validateRequest({
    params: idParamSchema('sessionId'),
    body: closeOrReopenSessionBodySchema,
  }),
  closeAttendanceSessionController,
);

attendanceRouter.post(
  '/sessions/:sessionId/reopen',
  requireRoles('admin'),
  validateRequest({
    params: idParamSchema('sessionId'),
    body: closeOrReopenSessionBodySchema,
  }),
  reopenAttendanceSessionController,
);

attendanceRouter.post(
  '/mark',
  validateRequest({ body: markAttendanceBodySchema }),
  markAttendanceController,
);

attendanceRouter.patch(
  '/records/:recordId',
  requireRoles('admin', 'teacher'),
  validateRequest({
    params: idParamSchema('recordId'),
    body: correctAttendanceRecordBodySchema,
  }),
  correctAttendanceController,
);

attendanceRouter.get(
  '/batches/:batchId',
  requireRoles('admin', 'teacher'),
  validateRequest({
    params: idParamSchema('batchId'),
    query: batchAttendanceQuerySchema,
  }),
  getBatchAttendanceController,
);

attendanceRouter.get(
  '/students/:studentId/summary',
  validateRequest({
    params: idParamSchema('studentId'),
    query: studentAttendanceQuerySchema,
  }),
  getStudentAttendanceSummaryController,
);
