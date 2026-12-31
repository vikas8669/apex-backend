import { Router } from 'express';
import {
  createNotificationController,
  createReminderController,
  dispatchDueRemindersController,
  getHolidayReminderSettingsController,
  listNotificationsController,
  listRemindersController,
  markAllNotificationsReadController,
  markNotificationReadController,
  processHolidayRemindersController,
  registerDevicePushTokenController,
  removeDevicePushTokenController,
  updateHolidayReminderSettingsController,
} from '../controllers/notification.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { requireRoles } from '../middleware/rbac.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import { idParamSchema, paginationQuerySchema } from '../validations/common.validation';
import {
  createNotificationBodySchema,
  createReminderBodySchema,
  holidayReminderSettingsBodySchema,
  listNotificationsQuerySchema,
  processHolidayRemindersBodySchema,
  registerDevicePushTokenBodySchema,
  removeDevicePushTokenBodySchema,
} from '../validations/part3.validation';

export const notificationsRouter = Router();

notificationsRouter.use(authenticateJwt);

notificationsRouter.get(
  '/',
  validateRequest({ query: listNotificationsQuerySchema }),
  listNotificationsController,
);

notificationsRouter.post(
  '/',
  requireRoles('admin', 'teacher'),
  validateRequest({ body: createNotificationBodySchema }),
  createNotificationController,
);

notificationsRouter.patch('/read-all', markAllNotificationsReadController);

notificationsRouter.get(
  '/reminders',
  requireRoles('admin', 'teacher'),
  validateRequest({ query: paginationQuerySchema }),
  listRemindersController,
);

notificationsRouter.post(
  '/reminders',
  requireRoles('admin', 'teacher'),
  validateRequest({ body: createReminderBodySchema }),
  createReminderController,
);

notificationsRouter.post(
  '/reminders/dispatch-due',
  requireRoles('admin'),
  dispatchDueRemindersController,
);

notificationsRouter.get(
  '/holiday-reminders/settings',
  requireRoles('admin'),
  getHolidayReminderSettingsController,
);

notificationsRouter.put(
  '/holiday-reminders/settings',
  requireRoles('admin'),
  validateRequest({ body: holidayReminderSettingsBodySchema }),
  updateHolidayReminderSettingsController,
);

notificationsRouter.post(
  '/holiday-reminders/process',
  requireRoles('admin'),
  validateRequest({ body: processHolidayRemindersBodySchema }),
  processHolidayRemindersController,
);

notificationsRouter.post(
  '/devices',
  validateRequest({ body: registerDevicePushTokenBodySchema }),
  registerDevicePushTokenController,
);

notificationsRouter.delete(
  '/devices',
  validateRequest({ body: removeDevicePushTokenBodySchema }),
  removeDevicePushTokenController,
);

notificationsRouter.patch(
  '/:notificationId/read',
  validateRequest({ params: idParamSchema('notificationId') }),
  markNotificationReadController,
);
