import { Router } from 'express';
import { z } from 'zod';
import {
  createCalendarEventController,
  createHolidayController,
  deleteCalendarEventController,
  getTimetableDayController,
  listCalendarEventsController,
  listTimetableController,
  updateCalendarEventController,
} from '../controllers/academic.controller';
import {
  createCustomHolidayController,
  deleteHolidayController,
  editHolidayController,
  generateHolidaySuggestionsController,
  listHolidayRecordsController,
  reviewHolidayController,
} from '../controllers/holiday.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { requireRoles } from '../middleware/rbac.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import {
  createCalendarEventBodySchema,
  createCustomHolidayBodySchema,
  editHolidayBodySchema,
  generateHolidaySuggestionsBodySchema,
  listCalendarQuerySchema,
  listHolidaysQuerySchema,
  reviewHolidayBodySchema,
} from '../validations/academic.validation';
import {
  calendarDateSchema,
  idParamSchema,
  nonEmptyIdSchema,
} from '../validations/common.validation';

export const calendarRouter = Router();

calendarRouter.use(authenticateJwt);

calendarRouter.get(
  '/events',
  validateRequest({ query: listCalendarQuerySchema }),
  listCalendarEventsController,
);
calendarRouter.post(
  '/events',
  requireRoles('admin'),
  validateRequest({ body: createCalendarEventBodySchema }),
  createCalendarEventController,
);
calendarRouter.patch(
  '/events/:eventId',
  requireRoles('admin'),
  validateRequest({
    params: idParamSchema('eventId'),
    body: createCalendarEventBodySchema.partial(),
  }),
  updateCalendarEventController,
);
calendarRouter.delete(
  '/events/:eventId',
  requireRoles('admin'),
  validateRequest({ params: idParamSchema('eventId') }),
  deleteCalendarEventController,
);

calendarRouter.get('/timetable', listTimetableController);

calendarRouter.get(
  '/timetable/day',
  validateRequest({
    query: z.object({
      date: calendarDateSchema,
      classId: nonEmptyIdSchema.optional(),
    }),
  }),
  getTimetableDayController,
);

// Hybrid holiday workflow routes
calendarRouter.post(
  '/holidays/suggestions/generate',
  requireRoles('admin'),
  validateRequest({ body: generateHolidaySuggestionsBodySchema }),
  generateHolidaySuggestionsController,
);

calendarRouter.get(
  '/holidays/suggestions',
  requireRoles('admin'),
  validateRequest({ query: listHolidaysQuerySchema }),
  listHolidayRecordsController,
);

calendarRouter.post(
  '/holidays/custom',
  requireRoles('admin'),
  validateRequest({ body: createCustomHolidayBodySchema }),
  createCustomHolidayController,
);

calendarRouter.get(
  '/holidays',
  validateRequest({ query: listHolidaysQuerySchema }),
  listHolidayRecordsController,
);

calendarRouter.post(
  '/holidays',
  requireRoles('admin'),
  validateRequest({ body: createCalendarEventBodySchema }),
  createHolidayController,
);

calendarRouter.patch(
  '/holidays/:holidayId/review',
  requireRoles('admin'),
  validateRequest({
    params: idParamSchema('holidayId'),
    body: reviewHolidayBodySchema,
  }),
  reviewHolidayController,
);

calendarRouter.patch(
  '/holidays/:holidayId',
  requireRoles('admin'),
  validateRequest({
    params: idParamSchema('holidayId'),
    body: editHolidayBodySchema,
  }),
  editHolidayController,
);

calendarRouter.delete(
  '/holidays/:holidayId',
  requireRoles('admin'),
  validateRequest({ params: idParamSchema('holidayId') }),
  deleteHolidayController,
);
