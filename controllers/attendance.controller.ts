import {
  bulkMarkManualAttendance,
  closeOrReopenAttendanceSession,
  correctAttendanceRecord,
  getAttendanceGeofenceConfig,
  getBatchAttendanceRecords,
  getClassAttendanceConfig,
  getRotatingQrTokenForSession,
  getStudentAttendanceSummary,
  listAttendanceRecords,
  listAttendanceSessions,
  markAttendance,
  openAttendanceSession,
  updateAttendanceGeofenceConfig,
  updateClassAttendanceConfig,
} from '../services/attendance.service';
import { sendPaginated, sendSuccess } from '../utils/api-response';
import {
  asyncHandler,
  getTraceContext,
  requireActor,
} from '../utils/async-handler';

export const openAttendanceSessionController = asyncHandler(
  async (req, res) => {
    const session = await openAttendanceSession(
      requireActor(req),
      req.body,
      getTraceContext(req),
    );
    sendSuccess(res, session, { statusCode: 201 });
  },
);

export const closeAttendanceSessionController = asyncHandler(
  async (req, res) => {
    const updated = await closeOrReopenAttendanceSession(
      requireActor(req),
      req.params.sessionId!,
      'CLOSE',
      req.body.reason,
      getTraceContext(req),
    );
    sendSuccess(res, updated);
  },
);

export const reopenAttendanceSessionController = asyncHandler(
  async (req, res) => {
    const updated = await closeOrReopenAttendanceSession(
      requireActor(req),
      req.params.sessionId!,
      'REOPEN',
      req.body.reason,
      getTraceContext(req),
    );
    sendSuccess(res, updated);
  },
);

export const markAttendanceController = asyncHandler(async (req, res) => {
  const record = await markAttendance(
    requireActor(req),
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, record, { statusCode: 201 });
});

export const correctAttendanceController = asyncHandler(async (req, res) => {
  const updated = await correctAttendanceRecord(
    requireActor(req),
    req.params.recordId!,
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, updated);
});

export const getBatchAttendanceController = asyncHandler(async (req, res) => {
  const result = await getBatchAttendanceRecords(
    requireActor(req),
    req.params.batchId!,
    req.query as Record<string, unknown>,
  );
  sendPaginated(res, result);
});

export const getStudentAttendanceSummaryController = asyncHandler(
  async (req, res) => {
    const summary = await getStudentAttendanceSummary(
      requireActor(req),
      req.params.studentId!,
      req.query as Record<string, unknown>,
    );
    sendSuccess(res, summary);
  },
);

export const getAttendanceGeofenceController = asyncHandler(
  async (req, res) => {
    const config = await getAttendanceGeofenceConfig(requireActor(req));
    sendSuccess(res, config);
  },
);

export const updateAttendanceGeofenceController = asyncHandler(
  async (req, res) => {
    const updated = await updateAttendanceGeofenceConfig(
      requireActor(req),
      req.body,
      getTraceContext(req),
    );
    sendSuccess(res, updated);
  },
);

export const getSessionQrTokenController = asyncHandler(async (req, res) => {
  const tokenPayload = await getRotatingQrTokenForSession(
    requireActor(req),
    req.params.sessionId!,
  );
  sendSuccess(res, tokenPayload);
});

export const bulkMarkManualAttendanceController = asyncHandler(
  async (req, res) => {
    const result = await bulkMarkManualAttendance(
      requireActor(req),
      req.body,
      getTraceContext(req),
    );
    sendSuccess(res, result, { statusCode: 201 });
  },
);

export const getClassAttendanceConfigController = asyncHandler(
  async (req, res) => {
    const config = await getClassAttendanceConfig(
      requireActor(req),
      req.params.classId!,
    );
    sendSuccess(res, config);
  },
);

export const listAttendanceSessionsController = asyncHandler(async (req, res) => {
  const result = await listAttendanceSessions(
    requireActor(req),
    req.query as Record<string, unknown>,
  );
  sendPaginated(res, result);
});

export const listAttendanceRecordsController = asyncHandler(async (req, res) => {
  const result = await listAttendanceRecords(
    requireActor(req),
    req.query as Record<string, unknown>,
  );
  sendPaginated(res, result);
});

export const updateClassAttendanceConfigController = asyncHandler(
  async (req, res) => {
    const updated = await updateClassAttendanceConfig(
      requireActor(req),
      req.params.classId!,
      req.body,
      getTraceContext(req),
    );
    sendSuccess(res, updated);
  },
);
