import {
  createNotificationBroadcast,
  createScheduledReminder,
  dispatchDueReminders,
  getHolidayReminderSettings,
  listMyNotifications,
  listScheduledReminders,
  markAllNotificationsAsRead,
  markNotificationAsRead,
  processApprovedHolidayReminders,
  registerDevicePushToken,
  removeDevicePushToken,
  updateHolidayReminderSettings,
} from '../services/notification.service';
import { sendPaginated, sendSuccess } from '../utils/api-response';
import {
  asyncHandler,
  getTraceContext,
  requireActor,
} from '../utils/async-handler';

export const listNotificationsController = asyncHandler(async (req, res) => {
  const result = await listMyNotifications(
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
});

export const createNotificationController = asyncHandler(async (req, res) => {
  const result = await createNotificationBroadcast(
    requireActor(req),
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, result, { statusCode: 201 });
});

export const markNotificationReadController = asyncHandler(async (req, res) => {
  const updated = await markNotificationAsRead(
    requireActor(req),
    req.params.notificationId!,
  );
  sendSuccess(res, updated);
});

export const markAllNotificationsReadController = asyncHandler(
  async (req, res) => {
    const result = await markAllNotificationsAsRead(requireActor(req));
    sendSuccess(res, result);
  },
);

export const listRemindersController = asyncHandler(async (req, res) => {
  const result = await listScheduledReminders(
    requireActor(req),
    req.query as Record<string, unknown>,
  );
  sendPaginated(res, result);
});

export const createReminderController = asyncHandler(async (req, res) => {
  const reminder = await createScheduledReminder(requireActor(req), req.body);
  sendSuccess(res, reminder, { statusCode: 201 });
});

export const dispatchDueRemindersController = asyncHandler(async (req, res) => {
  const actor = requireActor(req);
  const result = await dispatchDueReminders(actor.instituteId);
  sendSuccess(res, result);
});

export const getHolidayReminderSettingsController = asyncHandler(
  async (req, res) => {
    const settings = await getHolidayReminderSettings(requireActor(req));
    sendSuccess(res, settings);
  },
);

export const updateHolidayReminderSettingsController = asyncHandler(
  async (req, res) => {
    const updated = await updateHolidayReminderSettings(
      requireActor(req),
      req.body,
      getTraceContext(req),
    );
    sendSuccess(res, updated);
  },
);

export const processHolidayRemindersController = asyncHandler(
  async (req, res) => {
    const result = await processApprovedHolidayReminders(
      requireActor(req),
      req.body,
      getTraceContext(req),
    );
    sendSuccess(res, result);
  },
);

export const registerDevicePushTokenController = asyncHandler(
  async (req, res) => {
    const registered = await registerDevicePushToken(
      requireActor(req),
      req.body,
    );
    sendSuccess(res, registered, { statusCode: 201 });
  },
);

export const removeDevicePushTokenController = asyncHandler(
  async (req, res) => {
    const result = await removeDevicePushToken(
      requireActor(req),
      req.body.expoPushToken,
    );
    sendSuccess(res, result);
  },
);
