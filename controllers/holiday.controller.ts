import {
  createCustomHoliday,
  deleteHolidayRecord,
  editHolidayRecord,
  generateHolidaySuggestions,
  listHolidayRecords,
  reviewHolidayRecord,
  updateInstituteLocationState,
} from '../services/holiday.service';
import { sendPaginated, sendSuccess } from '../utils/api-response';
import {
  asyncHandler,
  getTraceContext,
  requireActor,
} from '../utils/async-handler';

export const updateInstituteLocationController = asyncHandler(
  async (req, res) => {
    const updated = await updateInstituteLocationState(
      requireActor(req),
      req.body,
      getTraceContext(req),
    );
    sendSuccess(res, updated);
  },
);

export const generateHolidaySuggestionsController = asyncHandler(
  async (req, res) => {
    const result = await generateHolidaySuggestions(
      requireActor(req),
      req.body,
      getTraceContext(req),
    );
    sendSuccess(res, result, { statusCode: 201 });
  },
);

export const listHolidayRecordsController = asyncHandler(async (req, res) => {
  const result = await listHolidayRecords(
    requireActor(req),
    req.query as Record<string, unknown>,
  );
  sendPaginated(res, result);
});

export const reviewHolidayController = asyncHandler(async (req, res) => {
  const updated = await reviewHolidayRecord(
    requireActor(req),
    req.params.holidayId!,
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, updated);
});

export const createCustomHolidayController = asyncHandler(async (req, res) => {
  const created = await createCustomHoliday(
    requireActor(req),
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, created, { statusCode: 201 });
});

export const editHolidayController = asyncHandler(async (req, res) => {
  const updated = await editHolidayRecord(
    requireActor(req),
    req.params.holidayId!,
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, updated);
});

export const deleteHolidayController = asyncHandler(async (req, res) => {
  const result = await deleteHolidayRecord(
    requireActor(req),
    req.params.holidayId!,
    getTraceContext(req),
  );
  sendSuccess(res, result);
});
