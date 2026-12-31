import { Router } from 'express';
import { API_VERSION } from '../constants/api-version';
import { accountsRouter } from './accounts.routes';
import { adminRouter } from './admin.routes';
import { attendanceRouter } from './attendance.routes';
import { auditRouter } from './audit.routes';
import { authRouter } from './auth.routes';
import { calendarRouter } from './calendar.routes';
import { examinationsRouter } from './examinations.routes';
import { idCardRouter } from './id-card.routes';
import { mediaRouter } from './media.routes';
import { notificationsRouter } from './notifications.routes';
import { parentsRouter } from './parents.routes';
import { reportsRouter } from './reports.routes';
import { resultsRouter } from './results.routes';
import { studentsRouter } from './students.routes';
import { teachersRouter } from './teachers.routes';

export const v1Router = Router();

v1Router.get('/', (_req, res) => {
  res.json({
    success: true,
    data: {
      service: 'apex-schooler-backend',
      apiVersion: API_VERSION,
      status: 'active',
    },
  });
});

v1Router.use('/auth', authRouter);
v1Router.use('/accounts', accountsRouter);
v1Router.use('/admin', adminRouter);
v1Router.use('/students', studentsRouter);
v1Router.use('/teachers', teachersRouter);
v1Router.use('/parents', parentsRouter);
v1Router.use('/id-cards', idCardRouter);
v1Router.use('/attendance', attendanceRouter);
v1Router.use('/examinations', examinationsRouter);
v1Router.use('/results', resultsRouter);
v1Router.use('/calendar', calendarRouter);
v1Router.use('/notifications', notificationsRouter);
v1Router.use('/reports', reportsRouter);
v1Router.use('/media', mediaRouter);
v1Router.use('/audit', auditRouter);
