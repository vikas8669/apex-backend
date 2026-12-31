import {
  assertParentOwnsStudentLink,
  getParentChildAttendance,
  getParentChildHolidays,
  getParentChildResults,
  getParentChildren,
  getParentChildTimetable,
  getParentDashboard,
  getParentNotifications,
  linkParentToStudents,
} from '../services/parent.service';
import { generateStudentProgressReport } from '../services/report.service';
import { sendSuccess } from '../utils/api-response';
import {
  asyncHandler,
  getTraceContext,
  requireActor,
} from '../utils/async-handler';

export const linkParentChildrenController = asyncHandler(async (req, res) => {
  const updated = await linkParentToStudents(
    requireActor(req),
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, updated, {
    message: 'Parent-student link updated cleanly.',
  });
});

export const getParentDashboardController = asyncHandler(async (req, res) => {
  const dashboard = await getParentDashboard(requireActor(req));
  sendSuccess(res, dashboard);
});

export const getParentChildrenController = asyncHandler(async (req, res) => {
  const children = await getParentChildren(requireActor(req));
  sendSuccess(res, children);
});

export const getParentChildAttendanceController = asyncHandler(
  async (req, res) => {
    const summary = await getParentChildAttendance(
      requireActor(req),
      req.params.studentId!,
      req.query as Record<string, unknown>,
    );
    sendSuccess(res, summary);
  },
);

export const getParentChildTimetableController = asyncHandler(
  async (req, res) => {
    const timetable = await getParentChildTimetable(
      requireActor(req),
      req.params.studentId!,
    );
    sendSuccess(res, timetable);
  },
);

export const getParentChildResultsController = asyncHandler(
  async (req, res) => {
    const results = await getParentChildResults(
      requireActor(req),
      req.params.studentId!,
    );
    sendSuccess(res, results);
  },
);

export const getParentChildReportController = asyncHandler(
  async (req, res) => {
    const actor = requireActor(req);
    await assertParentOwnsStudentLink(actor, req.params.studentId!);
    const report = await generateStudentProgressReport(
      actor,
      req.params.studentId!,
      req.query as Record<string, unknown>,
    );
    sendSuccess(res, report);
  },
);

export const getParentChildHolidaysController = asyncHandler(
  async (req, res) => {
    const result = await getParentChildHolidays(
      requireActor(req),
      req.params.studentId!,
    );
    sendSuccess(res, result);
  },
);

export const getParentNotificationsController = asyncHandler(
  async (req, res) => {
    const result = await getParentNotifications(
      requireActor(req),
      req.query as Record<string, unknown>,
    );
    sendSuccess(res, {
      items: result.items,
      unreadCount: result.unreadCount,
      meta: {
        page: result.page,
        limit: result.limit,
        totalItems: result.totalItems,
        totalPages: Math.max(1, Math.ceil(result.totalItems / result.limit)),
        hasNextPage: result.page * result.limit < result.totalItems,
      },
    });
  },
);
