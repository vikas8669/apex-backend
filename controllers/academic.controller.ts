import {
  cancelTimetableSlot,
  createAcademicSession,
  createAdminAccount,
  createCalendarEvent,
  createClassBatch,
  createEnrollment,
  createStudent,
  createTeacher,
  createTimetableSlot,
  deleteCalendarEvent,
  deleteTimetableSlot,
  getAdminDashboardStats,
  getStudentById,
  getTimetableDaySchedule,
  listAcademicSessions,
  listCalendarEvents,
  listClassBatches,
  listStudents,
  listTeachers,
  listTimetableSlots,
  previewNextStudentRollNumber,
  seedStandardClasses1To12,
  updateCalendarEvent,
  updateStudent,
  updateTeacher,
  updateTimetableSlot,
} from '../services/academic.service';
import { sendPaginated, sendSuccess } from '../utils/api-response';
import {
  asyncHandler,
  getTraceContext,
  requireActor,
} from '../utils/async-handler';

export const getAdminDashboardController = asyncHandler(async (req, res) => {
  const stats = await getAdminDashboardStats(requireActor(req));
  sendSuccess(res, stats);
});

export const createAdminAccountController = asyncHandler(async (req, res) => {
  const created = await createAdminAccount(
    requireActor(req),
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, created, {
    statusCode: 201,
    message: 'Admin account created.',
  });
});

export const listSessionsController = asyncHandler(async (req, res) => {
  const sessions = await listAcademicSessions(requireActor(req));
  sendSuccess(res, sessions);
});

export const createSessionController = asyncHandler(async (req, res) => {
  const session = await createAcademicSession(requireActor(req), req.body);
  sendSuccess(res, session, { statusCode: 201 });
});

export const listClassesController = asyncHandler(async (req, res) => {
  const classes = await listClassBatches(
    requireActor(req),
    req.query as Record<string, unknown>,
  );
  sendSuccess(res, classes);
});

export const createClassController = asyncHandler(async (req, res) => {
  const created = await createClassBatch(requireActor(req), req.body);
  sendSuccess(res, created, { statusCode: 201 });
});

export const seedStandardClassesController = asyncHandler(async (req, res) => {
  const result = await seedStandardClasses1To12(requireActor(req));
  sendSuccess(res, result, {
    statusCode: 201,
    message:
      result.createdCount > 0
        ? `Provisioned ${result.createdCount} standard classes (Class 1–12).`
        : 'All standard classes (Class 1–12) are already configured.',
  });
});

export const listStudentsController = asyncHandler(async (req, res) => {
  const result = await listStudents(
    requireActor(req),
    req.query as Record<string, unknown>,
  );
  sendPaginated(res, result);
});

export const previewNextStudentRollController = asyncHandler(async (req, res) => {
  const query = req.query as unknown as {
    readonly classId: string;
    readonly classGrade?: number;
  };
  const preview = await previewNextStudentRollNumber(requireActor(req), query);
  sendSuccess(res, preview);
});

export const getStudentByIdController = asyncHandler(async (req, res) => {
  const student = await getStudentById(
    requireActor(req),
    req.params.studentId!,
  );
  sendSuccess(res, student);
});

export const createStudentController = asyncHandler(async (req, res) => {
  const student = await createStudent(
    requireActor(req),
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, student, { statusCode: 201 });
});

export const updateStudentController = asyncHandler(async (req, res) => {
  const updated = await updateStudent(
    requireActor(req),
    req.params.studentId!,
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, updated);
});

export const listTeachersController = asyncHandler(async (req, res) => {
  const result = await listTeachers(
    requireActor(req),
    req.query as Record<string, unknown>,
  );
  sendPaginated(res, result);
});

export const createTeacherController = asyncHandler(async (req, res) => {
  const created = await createTeacher(
    requireActor(req),
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, created, { statusCode: 201 });
});

export const updateTeacherController = asyncHandler(async (req, res) => {
  const updated = await updateTeacher(
    requireActor(req),
    req.params.teacherId!,
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, updated);
});

export const createEnrollmentController = asyncHandler(async (req, res) => {
  const enrollment = await createEnrollment(requireActor(req), req.body);
  sendSuccess(res, enrollment, { statusCode: 201 });
});

export const listTimetableController = asyncHandler(async (req, res) => {
  const slots = await listTimetableSlots(
    requireActor(req),
    req.query as Record<string, unknown>,
  );
  sendSuccess(res, slots);
});

export const createTimetableSlotController = asyncHandler(async (req, res) => {
  const slot = await createTimetableSlot(
    requireActor(req),
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, slot, { statusCode: 201 });
});

export const updateTimetableSlotController = asyncHandler(async (req, res) => {
  const updated = await updateTimetableSlot(
    requireActor(req),
    req.params.slotId!,
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, updated);
});

export const cancelTimetableSlotController = asyncHandler(async (req, res) => {
  const updated = await cancelTimetableSlot(
    requireActor(req),
    req.params.slotId!,
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, updated);
});

export const deleteTimetableSlotController = asyncHandler(async (req, res) => {
  const result = await deleteTimetableSlot(
    requireActor(req),
    req.params.slotId!,
    getTraceContext(req),
  );
  sendSuccess(res, result);
});

export const getTimetableDayController = asyncHandler(async (req, res) => {
  const schedule = await getTimetableDaySchedule(requireActor(req), {
    date: String(req.query.date ?? ''),
    classId:
      typeof req.query.classId === 'string' ? req.query.classId : undefined,
  });
  sendSuccess(res, schedule);
});

export const listCalendarEventsController = asyncHandler(async (req, res) => {
  const result = await listCalendarEvents(
    requireActor(req),
    req.query as Record<string, unknown>,
  );
  sendPaginated(res, result);
});

export const createCalendarEventController = asyncHandler(async (req, res) => {
  const event = await createCalendarEvent(requireActor(req), req.body);
  sendSuccess(res, event, { statusCode: 201 });
});

export const updateCalendarEventController = asyncHandler(async (req, res) => {
  const updated = await updateCalendarEvent(
    requireActor(req),
    req.params.eventId!,
    req.body,
  );
  sendSuccess(res, updated);
});

export const deleteCalendarEventController = asyncHandler(async (req, res) => {
  const result = await deleteCalendarEvent(
    requireActor(req),
    req.params.eventId!,
  );
  sendSuccess(res, result);
});

export const listHolidaysController = asyncHandler(async (req, res) => {
  const result = await listCalendarEvents(requireActor(req), {
    ...(req.query as Record<string, unknown>),
    category: 'HOLIDAY',
  });
  sendPaginated(res, result);
});

export const createHolidayController = asyncHandler(async (req, res) => {
  const event = await createCalendarEvent(requireActor(req), {
    ...req.body,
    category: 'HOLIDAY',
    isHoliday: true,
  });
  sendSuccess(res, event, { statusCode: 201 });
});
