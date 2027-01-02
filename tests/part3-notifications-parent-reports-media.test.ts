import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { env } from '../config/env';
import { verifyImageMagicBytes } from '../middleware/upload.middleware';
import { TimetableSlotModel } from '../models/academic.model';
import { AttendanceRecordModel } from '../models/attendance.model';
import { AuditLogModel } from '../models/audit-log.model';
import { ExamModel, MarksSheetModel } from '../models/examination.model';
import { HolidayRecordModel } from '../models/holiday.model';
import { InstituteModel } from '../models/institute.model';
import { McqAttemptModel } from '../models/mcq.model';
import { MediaAssetModel } from '../models/media.model';
import {
  DevicePushTokenModel,
  NotificationModel,
  ReminderScheduleModel,
} from '../models/notification.model';
import { UserModel } from '../models/user.model';
import { createApp } from '../server';
import { dispatchDueReminders } from '../services/notification.service';
import { escapeCsvCell } from '../utils/csv';

function makeQueryStub<T>(value: T) {
  const query: any = {
    select: () => query,
    sort: () => query,
    skip: () => query,
    limit: () => query,
    lean: async () => value,
    then: (onFulfilled: any, onRejected: any) =>
      Promise.resolve(value).then(onFulfilled, onRejected),
  };
  return query;
}

function tokenFor(sub: string, role: 'admin' | 'teacher' | 'student' | 'parent') {
  return jwt.sign(
    {
      sub,
      role,
      instituteId: 'inst-1',
      fullName: `Actor ${role}`,
      tokenVersion: 0,
      type: 'access',
    },
    env.jwtAccessSecret,
    { expiresIn: '15m' },
  );
}

describe('Part 3: Notifications, Parent Access/IDOR, CSV/PDF Reports & Media Security', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('restricts teacher notification targeting to assigned classes and supports pagination, mark-read & reminders', async () => {
    const app = createApp();
    let insertedDocs: any[] = [];

    mock.method(UserModel, 'findById', (id: string) => {
      if (id === 'teacher-1') {
        return makeQueryStub({
          status: 'ACTIVE',
          tokenVersion: 0,
          assignedClassIds: ['cls-10a'],
        });
      }
      return makeQueryStub({ status: 'ACTIVE', tokenVersion: 0 });
    });

    mock.method(UserModel, 'find', (filter: any) => {
      if (filter.role === 'student') {
        return makeQueryStub([{ _id: 'stu-1' }, { _id: 'stu-2' }]);
      }
      if (filter.role === 'parent') {
        return makeQueryStub([{ _id: 'par-1' }]);
      }
      return makeQueryStub([{ _id: 'usr-all-1' }]);
    });

    mock.method(NotificationModel, 'insertMany', async (docs: any[]) => {
      insertedDocs = docs;
      return docs;
    });
    mock.method(AuditLogModel, 'create', async () => ({}));

    // 1. Teacher cannot broadcast to ALL -> 403
    const forbidAllRes = await request(app)
      .post('/api/v1/notifications')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        category: 'INSTITUTE',
        title: 'School Notice',
        message: 'Testing unauthorized scope',
        targetScope: 'ALL',
      });
    assert.equal(forbidAllRes.status, 403);

    // 2. Teacher cannot notify unassigned class -> 403
    const forbidClassRes = await request(app)
      .post('/api/v1/notifications')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        category: 'EXAM',
        title: 'Quiz Notice',
        message: 'Class 9B quiz',
        targetScope: 'CLASS',
        targetClassIds: ['cls-9b'],
      });
    assert.equal(forbidClassRes.status, 403);

    // 3. Teacher CAN notify assigned class -> delivers to students + linked parents with pushReadyPayload
    const okClassRes = await request(app)
      .post('/api/v1/notifications')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        category: 'EXAM',
        title: 'Class 10A Math Test',
        message: 'Tomorrow at 10 AM',
        targetScope: 'CLASS',
        targetClassIds: ['cls-10a'],
      });
    assert.equal(okClassRes.status, 201);
    assert.equal(okClassRes.body.data.deliveredCount, 3);
    assert.equal(insertedDocs[0].pushReadyPayload.title, 'Class 10A Math Test');

    // 4. Student list notifications with unreadCount & IDOR-safe mark-read
    mock.method(NotificationModel, 'find', () =>
      makeQueryStub([
        { _id: 'n-1', title: 'Class 10A Math Test', isRead: false },
      ]),
    );
    mock.method(NotificationModel, 'countDocuments', async () => 1);
    const listRes = await request(app)
      .get('/api/v1/notifications?unreadOnly=true&page=1&limit=10')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.unreadCount, 1);

    mock.method(NotificationModel, 'findOneAndUpdate', () => makeQueryStub(null));
    const otherMarkRes = await request(app)
      .patch('/api/v1/notifications/n-foreign/read')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`);
    assert.equal(otherMarkRes.status, 404);

    // 5. Reminder due dispatch triggers notifications & updates reminder status
    mock.method(ReminderScheduleModel, 'find', () =>
      makeQueryStub([
        {
          _id: 'rem-1',
          instituteId: 'inst-1',
          createdById: 'admin-1',
          createdByName: 'Principal',
          createdByRole: 'admin',
          category: 'EXAM',
          title: 'Final Exam Reminder',
          message: 'Starts in 24h',
          targetScope: 'ALL',
          targetRoles: [],
          targetClassIds: [],
          targetBatchIds: [],
        },
      ]),
    );
    let dispatchedFlag = false;
    mock.method(ReminderScheduleModel, 'updateOne', async () => {
      dispatchedFlag = true;
      return { modifiedCount: 1 };
    });

    const dispatched = await dispatchDueReminders('inst-1');
    assert.equal(dispatched.dispatchedReminders, 1);
    assert.equal(dispatchedFlag, true);

    // 6. Teacher targeting specific USER allowed ONLY for assigned-class student, blocked otherwise + Expo push token registration
    mock.method(UserModel, 'find', (filter: any) => {
      if (filter._id?.$in?.includes('stu-other-class')) {
        return makeQueryStub([{ _id: 'stu-other-class', role: 'student', classId: 'cls-9b' }]);
      }
      if (filter._id?.$in?.includes('stu-1')) {
        return makeQueryStub([{ _id: 'stu-1', role: 'student', classId: 'cls-10a' }]);
      }
      return makeQueryStub([]);
    });

    const forbidUserRes = await request(app)
      .post('/api/v1/notifications')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        category: 'ATTENDANCE',
        title: 'Individual Follow-up',
        message: 'Check attendance',
        targetScope: 'USER',
        targetUserIds: ['stu-other-class'],
      });
    assert.equal(forbidUserRes.status, 403);

    const okUserRes = await request(app)
      .post('/api/v1/notifications')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        category: 'ATTENDANCE',
        title: 'Individual Follow-up',
        message: 'Check attendance',
        targetScope: 'USER',
        targetUserIds: ['stu-1'],
      });
    assert.equal(okUserRes.status, 201);
    assert.equal(okUserRes.body.data.deliveredCount, 1);

    mock.method(DevicePushTokenModel, 'findOneAndUpdate', () =>
      makeQueryStub({ _id: 'dpt-1', platform: 'android', active: true }),
    );
    const pushRegRes = await request(app)
      .post('/api/v1/notifications/devices')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`)
      .send({ expoPushToken: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]', platform: 'android' });
    assert.equal(pushRegRes.status, 201);
    assert.equal(pushRegRes.body.data.active, true);
  });

  it('enforces multi-child parent scoping and blocks IDOR access to unrelated students', async () => {
    const app = createApp();

    mock.method(UserModel, 'findById', () =>
      makeQueryStub({ status: 'ACTIVE', tokenVersion: 0 }),
    );
    mock.method(UserModel, 'findOne', (filter: any) => {
      if (filter.role === 'parent') {
        return makeQueryStub({
          _id: 'par-1',
          instituteId: 'inst-1',
          role: 'parent',
          linkedStudentIds: ['child-1', 'child-2'],
        });
      }
      return makeQueryStub({
        _id: filter._id ?? 'child-1',
        fullName: 'Child One',
        classId: 'cls-10a',
        batchId: 'b-1',
        rollNumber: '01',
      });
    });

    mock.method(TimetableSlotModel, 'find', () =>
      makeQueryStub([
        { day: 'MON', subject: 'Math', startTime: '09:00', endTime: '09:45' },
      ]),
    );
    mock.method(HolidayRecordModel, 'find', () =>
      makeQueryStub([
        { _id: 'hol-1', name: 'Republic Day', date: '2026-01-26', approvalStatus: 'APPROVED', scope: 'INSTITUTE' },
      ]),
    );

    // Linked child timetable & holidays -> 200
    const linkedRes = await request(app)
      .get('/api/v1/parents/children/child-1/timetable')
      .set('Authorization', `Bearer ${tokenFor('par-1', 'parent')}`);
    assert.equal(linkedRes.status, 200);
    assert.equal(linkedRes.body.data.slots.length, 1);

    const linkedHolidaysRes = await request(app)
      .get('/api/v1/parents/children/child-1/holidays')
      .set('Authorization', `Bearer ${tokenFor('par-1', 'parent')}`);
    assert.equal(linkedHolidaysRes.status, 200);
    assert.equal(linkedHolidaysRes.body.data.holidays.length, 1);

    // Unlinked student -> 403 IDOR block across all child endpoints!
    const idorAttendance = await request(app)
      .get('/api/v1/parents/children/child-999/attendance')
      .set('Authorization', `Bearer ${tokenFor('par-1', 'parent')}`);
    assert.equal(idorAttendance.status, 403);

    const idorResults = await request(app)
      .get('/api/v1/parents/children/child-999/results')
      .set('Authorization', `Bearer ${tokenFor('par-1', 'parent')}`);
    assert.equal(idorResults.status, 403);

    const idorReport = await request(app)
      .get('/api/v1/parents/children/child-999/reports')
      .set('Authorization', `Bearer ${tokenFor('par-1', 'parent')}`);
    assert.equal(idorReport.status, 403);

    const idorHolidays = await request(app)
      .get('/api/v1/parents/children/child-999/holidays')
      .set('Authorization', `Bearer ${tokenFor('par-1', 'parent')}`);
    assert.equal(idorHolidays.status, 403);

    // Parents can never modify attendance or student records
    const parentModifyForbid = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('par-1', 'parent')}`)
      .send({ sessionId: 's1', method: 'MANUAL', status: 'PRESENT' });
    assert.equal(parentModifyForbid.status, 403);
  });

  it('neutralizes CSV formula injection, streams valid PDF marksheets, and blocks cross-teacher performance queries', async () => {
    assert.equal(escapeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"`);
    assert.equal(escapeCsvCell('+100'), "'+100");
    assert.equal(escapeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");

    const app = createApp();
    mock.method(UserModel, 'findById', () =>
      makeQueryStub({
        status: 'ACTIVE',
        tokenVersion: 0,
        assignedClassIds: ['cls-1'],
      }),
    );

    // Cross-teacher performance report blocked (403)
    const crossTeacherRes = await request(app)
      .get('/api/v1/reports/teacher-performance?teacherId=teacher-other')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`);
    assert.equal(crossTeacherRes.status, 403);

    // Streaming CSV attendance report with formula-injection payload safely escaped
    mock.method(AttendanceRecordModel, 'find', () =>
      makeQueryStub([
        {
          attendanceDate: '2026-08-10',
          studentId: 'stu-1',
          classId: 'cls-1',
          batchId: 'b-1',
          status: 'PRESENT',
          method: 'QR',
          note: '=HYPERLINK("http://bad")',
        },
      ]),
    );
    const csvRes = await request(app)
      .get('/api/v1/reports/attendance?format=csv')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers['content-type'] ?? '', /text\/csv/);
    assert.ok(csvRes.text.includes(`"'=HYPERLINK(""http://bad"")"`));

    // Streaming PDF marksheet generation for published exam
    mock.method(ExamModel, 'findOne', () =>
      makeQueryStub({
        _id: 'ex-1',
        instituteId: 'inst-1',
        title: 'Annual Examination',
        examDate: '2026-03-20',
        classId: 'cls-1',
        className: 'Class 10',
      }),
    );
    mock.method(MarksSheetModel, 'findOne', () =>
      makeQueryStub({
        _id: 'ms-1',
        examId: 'ex-1',
        workflowStatus: 'PUBLISHED',
        publishedAt: new Date('2026-03-25T10:00:00Z'),
        visibility: {
          showRankingsToStudents: true,
          showRankingsToParents: true,
          showClassAverageToStudentsAndParents: true,
        },
        rows: [
          {
            studentId: 'stu-1',
            studentName: 'Riya Verma',
            rollNumber: '10A-09',
            batchId: 'b-1',
            batchName: 'Morning',
            entryStatus: 'SCORED',
            subjectMarks: [
              {
                subjectId: 'sci',
                subjectCode: 'SCI',
                subjectName: 'Science',
                maxMarks: 100,
                passingMarks: 35,
                obtainedMarks: 88,
              },
            ],
          },
        ],
      }),
    );
    mock.method(InstituteModel, 'findById', () =>
      makeQueryStub({ name: 'APEX Public Academy' }),
    );

    const pdfRes = await request(app)
      .get('/api/v1/reports/marksheets/ex-1/students/stu-1/pdf')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });

    assert.equal(pdfRes.status, 200);
    assert.match(pdfRes.headers['content-type'] ?? '', /application\/pdf/);
    assert.equal(pdfRes.body.subarray(0, 5).toString('ascii'), '%PDF-');

    // Admin institute activity report (blocked for teacher, allowed & CSV for admin)
    const forbidActivityRes = await request(app)
      .get('/api/v1/reports/activity')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`);
    assert.equal(forbidActivityRes.status, 403);

    mock.method(AuditLogModel, 'find', () =>
      makeQueryStub([
        {
          _id: 'aud-1',
          category: 'MARKS',
          action: 'MARKS_PUBLISHED',
          actorName: 'Principal',
          actorRole: 'admin',
          targetEntityType: 'MarksSheet',
          targetEntityId: 'ms-1',
          reason: 'Published midterm results',
          occurredAt: new Date('2026-08-15T10:00:00Z'),
        },
      ]),
    );
    mock.method(AuditLogModel, 'countDocuments', async () => 1);
    const activityRes = await request(app)
      .get('/api/v1/reports/activity?category=MARKS')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`);
    assert.equal(activityRes.status, 200);
    assert.equal(activityRes.body.data.totalActivities, 1);

    // Students directory report + Teacher-assigned class scoping + Student Progress PDF
    mock.method(UserModel, 'find', () =>
      makeQueryStub([
        {
          _id: 'stu-1',
          fullName: 'Riya Verma',
          rollNumber: '10A-09',
          classId: 'cls-1',
          batchId: 'b-1',
          status: 'ACTIVE',
        },
      ]),
    );
    mock.method(UserModel, 'countDocuments', async () => 1);
    const studentsRptRes = await request(app)
      .get('/api/v1/reports/students?search=Riya')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`);
    assert.equal(studentsRptRes.status, 200);
    assert.equal(studentsRptRes.body.data.totalStudents, 1);

    const forbidTeacherClsRpt = await request(app)
      .get('/api/v1/reports/students?classId=cls-unassigned')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`);
    assert.equal(forbidTeacherClsRpt.status, 403);

    mock.method(UserModel, 'findOne', () =>
      makeQueryStub({
        _id: 'stu-1',
        instituteId: 'inst-1',
        role: 'student',
        fullName: 'Riya Verma',
        rollNumber: '10A-09',
        classId: 'cls-1',
      }),
    );
    mock.method(AttendanceRecordModel, 'aggregate', async () => [
      { _id: 'PRESENT', count: 18 },
      { _id: 'ABSENT', count: 2 },
    ]);
    mock.method(AttendanceRecordModel, 'find', () => makeQueryStub([]));
    mock.method(MarksSheetModel, 'find', () => makeQueryStub([]));
    mock.method(ExamModel, 'find', () => makeQueryStub([]));
    mock.method(McqAttemptModel, 'find', () => makeQueryStub([]));
    const progressPdfRes = await request(app)
      .get('/api/v1/reports/students/stu-1/progress/pdf')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    assert.equal(progressPdfRes.status, 200);
    assert.match(progressPdfRes.headers['content-type'] ?? '', /application\/pdf/);
    assert.equal(progressPdfRes.body.subarray(0, 5).toString('ascii'), '%PDF-');
  });

  it('validates image magic bytes and enforces media & avatar upload RBAC permissions', async () => {
    const validPngHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const spoofedExe = Buffer.from('MZFakeExecutablePayload12345');
    assert.equal(verifyImageMagicBytes(validPngHeader, 'image/png'), true);
    assert.equal(verifyImageMagicBytes(spoofedExe, 'image/png'), false);

    const app = createApp();
    mock.method(UserModel, 'findById', () =>
      makeQueryStub({ status: 'ACTIVE', tokenVersion: 0 }),
    );

    // Student cannot sign or upload institute logo
    const forbidLogoRes = await request(app)
      .post('/api/v1/media/signed-params')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`)
      .send({ subject: 'institute_logo', ownerEntityId: 'inst-1' });
    assert.equal(forbidLogoRes.status, 403);

    // Student cannot replace another student's profile photo (neither /media nor /students/:id/avatar)
    mock.method(UserModel, 'findOne', () =>
      makeQueryStub({ _id: 'stu-other', classId: 'cls-1' }),
    );
    const forbidPhotoRes = await request(app)
      .post('/api/v1/media/signed-params')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`)
      .send({ subject: 'student_photo', ownerEntityId: 'stu-other' });
    assert.equal(forbidPhotoRes.status, 403);

    const forbidAvatarAliasRes = await request(app)
      .delete('/api/v1/students/stu-other/avatar')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`);
    assert.equal(forbidAvatarAliasRes.status, 403);

    // Spoofed executable file upload rejected by multer fileFilter/magic check
    const spoofedUploadRes = await request(app)
      .post('/api/v1/students/stu-1/avatar')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`)
      .attach('file', spoofedExe, {
        filename: 'evil.exe',
        contentType: 'application/x-msdownload',
      });
    assert.equal(spoofedUploadRes.status, 400);

    // Active avatar metadata read enforces RBAC
    mock.method(MediaAssetModel, 'findOne', () =>
      makeQueryStub({
        subject: 'student_photo',
        ownerEntityId: 'stu-1',
        publicId: 'apex-schooler/students/profiles/student_photo-stu-1',
        secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/stu-1.png',
        mimeType: 'image/png',
        bytes: 12000,
      }),
    );
    const getOwnMediaRes = await request(app)
      .get('/api/v1/media/entity/student_photo/stu-1')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`);
    assert.equal(getOwnMediaRes.status, 200);
    assert.match(getOwnMediaRes.body.data.secureUrl, /cloudinary/);
  });

  it('allows Admin to create parent profile linked to registered student with display name, mobile & credentials, and enforces RBAC', async () => {
    const app = createApp();
    let createdParentDoc: any = null;
    let studentSyncUpdate: any = null;

    mock.method(UserModel, 'findById', () =>
      makeQueryStub({ status: 'ACTIVE', tokenVersion: 0 }),
    );
    mock.method(UserModel, 'findOne', (filter: any) => {
      if (filter.role === 'parent') {
        return makeQueryStub(createdParentDoc);
      }
      return makeQueryStub(null);
    });
    mock.method(UserModel, 'find', () => makeQueryStub([{ _id: 'stu-1' }]));
    mock.method(UserModel, 'create', async (doc: any) => {
      const target = Array.isArray(doc) ? doc[0] : doc;
      createdParentDoc = {
        _id: 'par-created-1',
        ...target,
      };
      return createdParentDoc;
    });
    mock.method(UserModel, 'updateMany', async (_filter: any, update: any) => {
      studentSyncUpdate = update.$set;
      return { modifiedCount: 1 };
    });
    mock.method(UserModel, 'findOneAndUpdate', (_filter: any, update: any) =>
      makeQueryStub({
        ...createdParentDoc,
        ...(update.$set ?? {}),
      }),
    );
    mock.method(AuditLogModel, 'create', async () => ({}));

    const forbidRes = await request(app)
      .post('/api/v1/admin/parents')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        username: 'rajesh.parent',
        fullName: 'Rajesh Sharma',
        phone: '9876543210',
        password: 'Password@123',
        linkedStudentIds: ['stu-1'],
      });
    assert.equal(forbidRes.status, 403);

    const missingStudentRes = await request(app)
      .post('/api/v1/admin/parents')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({
        username: 'rajesh.parent',
        fullName: 'Rajesh Sharma',
        phone: '9876543210',
        password: 'Password@123',
        linkedStudentIds: [],
      });
    assert.equal(missingStudentRes.status, 400);

    const createRes = await request(app)
      .post('/api/v1/admin/parents')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({
        username: 'rajesh.parent',
        fullName: 'Rajesh Sharma',
        phone: '9876543210',
        password: 'Password@123',
        linkedStudentIds: ['stu-1'],
      });

    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.data.role, 'parent');
    assert.equal(createRes.body.data.fullName, 'Rajesh Sharma');
    assert.equal(createRes.body.data.phone, '9876543210');
    assert.equal(createRes.body.data.passwordHash, undefined);
    assert.deepEqual(createRes.body.data.linkedStudentIds, ['stu-1']);
    assert.equal(studentSyncUpdate?.fatherName, 'Rajesh Sharma');

    const linkByUsernameRes = await request(app)
      .post('/api/v1/admin/parents/link')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({
        parentUsername: 'rajesh.parent',
        studentId: 'stu-1',
      });
    assert.equal(linkByUsernameRes.status, 200);
  });
});
