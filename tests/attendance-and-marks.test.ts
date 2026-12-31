import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { env } from '../config/env';
import { CalendarEventModel, ClassBatchModel, EnrollmentModel } from '../models/academic.model';
import {
  AttendanceRecordModel,
  AttendanceSessionModel,
} from '../models/attendance.model';
import { AuditLogModel } from '../models/audit-log.model';
import { ExamModel, MarksSheetModel } from '../models/examination.model';
import { HolidayRecordModel } from '../models/holiday.model';
import { InstituteModel } from '../models/institute.model';
import { UserModel } from '../models/user.model';
import { createApp } from '../server';
import { computeRankedExamRows } from '../services/results.service';
import { sha256Hex } from '../utils/crypto';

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

describe('Attendance Lifecycle, Edge Cases & Marks Ranking/Visibility', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('blocks opening attendance on holidays and verifies QR code, expiry, duplicate protection, and audited correction', async () => {
    const app = createApp();
    let holidayActive = true;
    const auditLogs: any[] = [];
    let currentSession: any = null;
    let currentRecord: any = null;

    mock.method(UserModel, 'findById', (id: string) => {
      if (id === 'teacher-1' || id === 'admin-1') {
        return makeQueryStub({
          status: 'ACTIVE',
          tokenVersion: 0,
          assignedClassIds: ['cls-1'],
        });
      }
      return makeQueryStub({
        status: 'ACTIVE',
        tokenVersion: 0,
        classId: 'cls-1',
        batchId: 'batch-1',
      });
    });

    mock.method(HolidayRecordModel, 'find', () =>
      makeQueryStub(
        holidayActive
          ? [
              {
                _id: 'hol-rec-1',
                approvalStatus: 'APPROVED',
                durationType: 'FULL_DAY',
                scope: 'INSTITUTE',
                classIds: [],
                batchIds: [],
                allowSpecialClasses: true,
              },
            ]
          : [],
      ),
    );
    mock.method(CalendarEventModel, 'find', () =>
      makeQueryStub(
        holidayActive ? [{ _id: 'hol-1', isHoliday: true, classId: null }] : [],
      ),
    );
    mock.method(AuditLogModel, 'create', async (doc: any) => {
      auditLogs.push(doc);
      return doc;
    });
    mock.method(ClassBatchModel, 'findOne', () =>
      makeQueryStub({
        _id: 'cls-1',
        teacherIds: ['teacher-1'],
        enabledAttendanceModes: ['MANUAL', 'QR', 'CODE', 'LOCATION', 'QR_LOCATION'],
        defaultAttendanceMode: 'MANUAL',
      }),
    );

    // 1. Approved holiday blocks normal attendance session
    const holidayRes = await request(app)
      .post('/api/v1/attendance/sessions')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        classId: 'cls-1',
        attendanceDate: '2026-08-15',
        mode: 'CODE',
        code: '1234',
        expiresInMinutes: 10,
      });
    assert.equal(holidayRes.status, 409);

    mock.method(AttendanceSessionModel, 'create', async (payload: any) => {
      currentSession = { _id: 'att-sess-1', ...payload };
      return currentSession;
    });

    // 1b. Authorized special class on approved holiday succeeds WITHOUT removing holiday
    const specialHolidayRes = await request(app)
      .post('/api/v1/attendance/sessions')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        classId: 'cls-1',
        attendanceDate: '2026-08-15',
        mode: 'QR',
        expiresInMinutes: 30,
        isSpecialHolidayClass: true,
        holidayOverrideReason: 'Pre-board special revision class',
      });
    assert.equal(specialHolidayRes.status, 201);
    assert.equal(specialHolidayRes.body.data.isSpecialHolidayClass, true);
    assert.ok(specialHolidayRes.body.data.qr.qrToken);

    holidayActive = false;

    // 2. Teacher opens attendance session on normal day
    const openRes = await request(app)
      .post('/api/v1/attendance/sessions')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        classId: 'cls-1',
        attendanceDate: '2026-08-16',
        mode: 'CODE',
        code: '987654',
        expiresInMinutes: 10,
      });
    assert.equal(openRes.status, 201);
    assert.equal(currentSession.verificationCodeHash, sha256Hex('987654'));
    assert.equal(openRes.body.data.verificationCodeHash, undefined);

    mock.method(AttendanceSessionModel, 'findOne', () =>
      makeQueryStub(currentSession),
    );
    mock.method(UserModel, 'findOne', () =>
      makeQueryStub({ _id: 'student-1', classId: 'cls-1', batchId: 'batch-1' }),
    );
    mock.method(EnrollmentModel, 'findOne', () =>
      makeQueryStub({ _id: 'enr-1' }),
    );
    mock.method(AttendanceRecordModel, 'findOne', () =>
      makeQueryStub(currentRecord),
    );
    mock.method(AttendanceRecordModel, 'create', async (payload: any) => {
      currentRecord = { _id: 'att-rec-1', ...payload };
      return currentRecord;
    });

    // 3. Student wrong code -> 400
    const badCodeRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'att-sess-1',
        method: 'CODE',
        verificationCode: '000000',
      });
    assert.equal(badCodeRes.status, 400);

    // 4. Student valid code -> 201
    const okMarkRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'att-sess-1',
        method: 'CODE',
        verificationCode: '987654',
      });
    assert.equal(okMarkRes.status, 201);

    // 5. Duplicate attendance mark blocked (409)
    const dupMarkRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'att-sess-1',
        method: 'CODE',
        verificationCode: '987654',
      });
    assert.equal(dupMarkRes.status, 409);

    // 6. Teacher blocked from reopening closed session, Admin allowed + audited
    currentSession.status = 'CLOSED';
    const teacherReopenRes = await request(app)
      .post('/api/v1/attendance/sessions/att-sess-1/reopen')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({ reason: 'Late bus arrived' });
    assert.equal(teacherReopenRes.status, 403);

    mock.method(AttendanceSessionModel, 'findOneAndUpdate', () =>
      makeQueryStub({ ...currentSession, status: 'OPEN' }),
    );
    const adminReopenRes = await request(app)
      .post('/api/v1/attendance/sessions/att-sess-1/reopen')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({ reason: 'Late bus verified by coordinator' });
    assert.equal(adminReopenRes.status, 200);
    assert.ok(
      auditLogs.some((a) => a.action === 'ATTENDANCE_SESSION_REOPENED'),
    );

    // 7. Dynamic rotating QR validation, geofence uncertainty -> PENDING_REVIEW, and bulk manual
    mock.method(AttendanceSessionModel, 'findOne', () =>
      makeQueryStub({
        _id: 'qr-sess-1',
        instituteId: 'inst-1',
        classId: 'cls-1',
        batchId: null,
        attendanceDate: '2026-08-16',
        mode: 'QR',
        qrSecret: 'top-secret-hex-key-for-hmac',
        qrRotationSeconds: 30,
        lateAfterMinutes: 15,
        qrExpiresAt: new Date(Date.now() + 600_000),
        openedAt: new Date(),
        status: 'OPEN',
        isSpecialHolidayClass: false,
      }),
    );
    mock.method(AttendanceRecordModel, 'findOne', () => makeQueryStub(null));

    // Fetch live rotating QR token as teacher
    const qrFetchRes = await request(app)
      .get('/api/v1/attendance/sessions/qr-sess-1/qr-token')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`);
    assert.equal(qrFetchRes.status, 200);
    assert.equal(qrFetchRes.body.data.rotationSeconds, 30);

    // Student cannot fetch teacher's rotating QR token endpoint
    const studentFetchQrRes = await request(app)
      .get('/api/v1/attendance/sessions/qr-sess-1/qr-token')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`);
    assert.equal(studentFetchQrRes.status, 403);

    // Valid rotating QR token marks PRESENT
    const validQrMark = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'qr-sess-1',
        method: 'QR',
        qrToken: qrFetchRes.body.data.qrToken,
      });
    assert.equal(validQrMark.status, 201);
    assert.equal(validQrMark.body.data.status, 'PRESENT');

    // Forged / stale QR token fails validation
    const staleQrMark = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'qr-sess-1',
        method: 'QR',
        qrToken: '0000000000000000staleoldtoken1234',
      });
    assert.equal(staleQrMark.status, 400);

    // Student CANNOT mark themselves PRESENT via MANUAL method
    const manualSelfForbid = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'qr-sess-1',
        method: 'MANUAL',
        status: 'PRESENT',
      });
    assert.equal(manualSelfForbid.status, 403);

    // Location geofence: uncertain accuracy/borderline -> PENDING_REVIEW, out of range -> 400
    mock.method(AttendanceSessionModel, 'findOne', () =>
      makeQueryStub({
        _id: 'loc-sess-1',
        instituteId: 'inst-1',
        classId: 'cls-1',
        batchId: null,
        attendanceDate: '2026-08-16',
        mode: 'LOCATION',
        openedAt: new Date(),
        qrExpiresAt: new Date(Date.now() + 600_000),
        status: 'OPEN',
        isSpecialHolidayClass: false,
      }),
    );
    mock.method(InstituteModel, 'findById', () =>
      makeQueryStub({
        attendanceGeofence: {
          enabled: true,
          latitude: 30.7333,
          longitude: 76.7794,
          allowedRadiusMeters: 150,
          uncertainBufferMeters: 100,
          attendanceWindowMinutes: 30,
          lateCutoffMinutes: 15,
        },
      }),
    );

    const uncertainLocRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'loc-sess-1',
        method: 'LOCATION',
        latitude: 30.7333,
        longitude: 76.7794,
        accuracyMeters: 250,
      });
    assert.equal(uncertainLocRes.status, 201);
    assert.equal(uncertainLocRes.body.data.status, 'PENDING_REVIEW');

    const farLocRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'loc-sess-1',
        method: 'LOCATION',
        latitude: 30.9,
        longitude: 76.9,
        accuracyMeters: 10,
      });
    assert.equal(farLocRes.status, 400);

    // Bulk manual attendance
    mock.method(ClassBatchModel, 'findOne', () =>
      makeQueryStub({
        _id: 'cls-1',
        enabledAttendanceModes: ['MANUAL', 'QR', 'CODE', 'LOCATION', 'QR_LOCATION'],
      }),
    );
    mock.method(UserModel, 'find', () =>
      makeQueryStub([{ _id: 's1' }, { _id: 's2' }]),
    );
    mock.method(AttendanceRecordModel, 'bulkWrite', async () => ({
      modifiedCount: 2,
    }));
    const bulkRes = await request(app)
      .post('/api/v1/attendance/manual/bulk')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        sessionId: 'loc-sess-1',
        classId: 'cls-1',
        reason: 'Morning roll call',
        entries: [
          { studentId: 's1', status: 'PRESENT', remark: 'On time' },
          { studentId: 's2', status: 'ABSENT', remark: 'Sick leave' },
        ],
      });
    assert.equal(bulkRes.status, 201);
    assert.equal(bulkRes.body.data.processedCount, 2);
  });

  it('enforces class attendance policy, combined QR_LOCATION verification, mode-bypass blocks, and paginated summary', async () => {
    const app = createApp();
    const auditLogs: any[] = [];
    let classConfig = {
      _id: 'cls-strict',
      instituteId: 'inst-1',
      classCode: 'C10',
      className: 'Class 10',
      batchCode: 'B1',
      batchName: 'Morning',
      teacherIds: ['teacher-1'],
      enabledAttendanceModes: ['MANUAL', 'QR', 'CODE', 'LOCATION', 'QR_LOCATION'],
      defaultAttendanceMode: 'MANUAL',
    };

    mock.method(UserModel, 'findById', (id: string) => {
      if (id === 'admin-1' || id === 'teacher-1') {
        return makeQueryStub({
          status: 'ACTIVE',
          tokenVersion: 0,
          assignedClassIds: ['cls-strict'],
        });
      }
      return makeQueryStub({
        status: 'ACTIVE',
        tokenVersion: 0,
        classId: 'cls-strict',
        batchId: 'batch-1',
      });
    });
    mock.method(UserModel, 'findOne', () =>
      makeQueryStub({ _id: 'student-1', classId: 'cls-strict', batchId: 'batch-1' }),
    );
    mock.method(EnrollmentModel, 'findOne', () => makeQueryStub({ _id: 'enr-1' }));
    mock.method(HolidayRecordModel, 'find', () => makeQueryStub([]));
    mock.method(CalendarEventModel, 'find', () => makeQueryStub([]));
    mock.method(AuditLogModel, 'create', async (doc: any) => {
      auditLogs.push(doc);
      return doc;
    });
    mock.method(ClassBatchModel, 'findOne', () => makeQueryStub(classConfig));
    mock.method(ClassBatchModel, 'findOneAndUpdate', (_f: any, update: any) => {
      classConfig = {
        ...classConfig,
        enabledAttendanceModes: update.$set.enabledAttendanceModes,
        defaultAttendanceMode: update.$set.defaultAttendanceMode,
      };
      return makeQueryStub(classConfig);
    });

    // 1. Teacher cannot mutate class attendance config; Admin can
    const teacherCfgRes = await request(app)
      .patch('/api/v1/attendance/classes/cls-strict/config')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        enabledAttendanceModes: ['MANUAL', 'QR_LOCATION'],
        defaultAttendanceMode: 'QR_LOCATION',
      });
    assert.equal(teacherCfgRes.status, 403);

    const adminCfgRes = await request(app)
      .patch('/api/v1/attendance/classes/cls-strict/config')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({
        enabledAttendanceModes: ['MANUAL', 'QR_LOCATION'],
        defaultAttendanceMode: 'QR_LOCATION',
      });
    assert.equal(adminCfgRes.status, 200);
    assert.deepEqual(adminCfgRes.body.data.enabledAttendanceModes, [
      'MANUAL',
      'QR_LOCATION',
    ]);
    assert.ok(auditLogs.some((a) => a.action === 'CLASS_ATTENDANCE_CONFIG_UPDATED'));

    // 2. Disabled class mode (e.g. LOCATION alone) is blocked when opening a session
    const disabledModeRes = await request(app)
      .post('/api/v1/attendance/sessions')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        classId: 'cls-strict',
        mode: 'LOCATION',
        expiresInMinutes: 15,
      });
    assert.equal(disabledModeRes.status, 403);

    // 3. Opening QR_LOCATION succeeds and issues rotating QR secret/token
    let activeCombinedSession: any = null;
    mock.method(AttendanceSessionModel, 'create', async (payload: any) => {
      activeCombinedSession = { _id: 'comb-sess-1', ...payload };
      return activeCombinedSession;
    });
    const openCombinedRes = await request(app)
      .post('/api/v1/attendance/sessions')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        classId: 'cls-strict',
        mode: 'QR_LOCATION',
        expiresInMinutes: 20,
        qrRotationSeconds: 30,
      });
    assert.equal(openCombinedRes.status, 201);
    const liveQrToken = openCombinedRes.body.data.qr.qrToken;
    assert.ok(liveQrToken);

    mock.method(AttendanceSessionModel, 'findOne', () =>
      makeQueryStub(activeCombinedSession),
    );
    mock.method(InstituteModel, 'findById', () =>
      makeQueryStub({
        attendanceGeofence: {
          enabled: true,
          latitude: 30.7333,
          longitude: 76.7794,
          allowedRadiusMeters: 150,
          uncertainBufferMeters: 100,
          attendanceWindowMinutes: 30,
          lateCutoffMinutes: 15,
        },
      }),
    );
    let savedRecord: any = null;
    mock.method(AttendanceRecordModel, 'findOne', () => makeQueryStub(savedRecord));
    mock.method(AttendanceRecordModel, 'create', async (payload: any) => {
      savedRecord = { _id: 'att-comb-1', ...payload };
      return savedRecord;
    });

    // 4. Bypass attempts using easier modes (QR alone / LOCATION alone) fail with 403
    const qrOnlyBypass = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'comb-sess-1',
        method: 'QR',
        qrToken: liveQrToken,
      });
    assert.equal(qrOnlyBypass.status, 403);

    const locOnlyBypass = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'comb-sess-1',
        method: 'LOCATION',
        latitude: 30.7333,
        longitude: 76.7794,
      });
    assert.equal(locOnlyBypass.status, 403);

    // 5. Missing GPS in QR_LOCATION fails (never auto-PRESENT)
    const missingGpsRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'comb-sess-1',
        method: 'QR_LOCATION',
        qrToken: liveQrToken,
      });
    assert.equal(missingGpsRes.status, 400);

    // 6. Invalid QR in QR_LOCATION fails even with valid GPS
    const badQrRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'comb-sess-1',
        method: 'QR_LOCATION',
        qrToken: '0000000000badqrcode000000',
        latitude: 30.7333,
        longitude: 76.7794,
      });
    assert.equal(badQrRes.status, 400);

    // 7. Out-of-range GPS fails even with valid rotating QR
    const farCombRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'comb-sess-1',
        method: 'QR_LOCATION',
        qrToken: liveQrToken,
        latitude: 30.9,
        longitude: 76.9,
        accuracyMeters: 10,
      });
    assert.equal(farCombRes.status, 400);

    // 8. Valid QR + uncertain GPS -> PENDING_REVIEW (not auto-PRESENT)
    const uncertainCombRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'comb-sess-1',
        method: 'QR_LOCATION',
        qrToken: liveQrToken,
        latitude: 30.7333,
        longitude: 76.7794,
        accuracyMeters: 250,
      });
    assert.equal(uncertainCombRes.status, 201);
    assert.equal(uncertainCombRes.body.data.status, 'PENDING_REVIEW');

    // 9. Reset savedRecord & verify valid QR + valid in-range GPS -> PRESENT
    savedRecord = null;
    const validCombRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        sessionId: 'comb-sess-1',
        method: 'QR_LOCATION',
        qrToken: liveQrToken,
        latitude: 30.7333,
        longitude: 76.7794,
        accuracyMeters: 12,
      });
    assert.equal(validCombRes.status, 201);
    assert.equal(validCombRes.body.data.status, 'PRESENT');
    assert.equal(validCombRes.body.data.method, 'QR_LOCATION');

    // 10. Aggregated paginated student attendance summary
    mock.method(AttendanceRecordModel, 'aggregate', async () => [
      { _id: 'PRESENT', count: 3 },
      { _id: 'LATE', count: 1 },
      { _id: 'ABSENT', count: 1 },
    ]);
    mock.method(AttendanceRecordModel, 'find', () =>
      makeQueryStub([{ attendanceDate: '2026-08-16', status: 'PRESENT' }]),
    );
    const sumRes = await request(app)
      .get('/api/v1/attendance/students/student-1/summary?page=1&limit=10')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`);
    assert.equal(sumRes.status, 200);
    assert.equal(sumRes.body.data.totalMarkedSessions, 5);
    assert.equal(sumRes.body.data.attendancePercentage, 80);
  });

  it('computes competition ranks cleanly and hides unpublished/rank-masked exam results from students', async () => {
    const computed = computeRankedExamRows([
      {
        studentId: 's1',
        studentName: 'Aarav',
        rollNumber: '01',
        batchId: null,
        batchName: null,
        entryStatus: 'SCORED',
        subjectMarks: [
          {
            subjectId: 'math',
            subjectCode: 'MTH',
            subjectName: 'Math',
            maxMarks: 100,
            passingMarks: 35,
            obtainedMarks: 90,
          },
        ],
      },
      {
        studentId: 's2',
        studentName: 'Diya',
        rollNumber: '02',
        batchId: null,
        batchName: null,
        entryStatus: 'SCORED',
        subjectMarks: [
          {
            subjectId: 'math',
            subjectCode: 'MTH',
            subjectName: 'Math',
            maxMarks: 100,
            passingMarks: 35,
            obtainedMarks: 90,
          },
        ],
      },
      {
        studentId: 's3',
        studentName: 'Kabir',
        rollNumber: '03',
        batchId: null,
        batchName: null,
        entryStatus: 'SCORED',
        subjectMarks: [
          {
            subjectId: 'math',
            subjectCode: 'MTH',
            subjectName: 'Math',
            maxMarks: 100,
            passingMarks: 35,
            obtainedMarks: 25,
          },
        ],
      },
    ]);

    assert.equal(computed.rows[0]?.rank, 1);
    assert.equal(computed.rows[1]?.rank, 1);
    assert.equal(computed.rows[2]?.rank, 3);
    assert.equal(computed.rows[2]?.passed, false);
    assert.equal(computed.rows[2]?.grade, 'F');
    assert.equal(computed.passCount, 2);
    assert.equal(computed.failCount, 1);

    const app = createApp();
    let sheetStatus: 'SUBMITTED' | 'PUBLISHED' = 'SUBMITTED';

    mock.method(UserModel, 'findById', () =>
      makeQueryStub({ status: 'ACTIVE', tokenVersion: 0 }),
    );
    mock.method(ExamModel, 'findOne', () =>
      makeQueryStub({ _id: 'ex-1', instituteId: 'inst-1', title: 'Midterm', classId: 'cls-1' }),
    );
    mock.method(MarksSheetModel, 'findOne', () =>
      makeQueryStub({
        _id: 'ms-1',
        examId: 'ex-1',
        workflowStatus: sheetStatus,
        publishedAt: sheetStatus === 'PUBLISHED' ? new Date() : null,
        visibility: {
          showRankingsToStudents: false,
          showRankingsToParents: true,
          showClassAverageToStudentsAndParents: false,
        },
        rows: [
          {
            studentId: 's1',
            studentName: 'Aarav',
            rollNumber: '01',
            batchId: null,
            batchName: null,
            entryStatus: 'SCORED',
            subjectMarks: [
              {
                subjectId: 'math',
                subjectCode: 'MTH',
                subjectName: 'Math',
                maxMarks: 100,
                passingMarks: 35,
                obtainedMarks: 90,
              },
            ],
          },
          {
            studentId: 's3',
            studentName: 'Kabir',
            rollNumber: '03',
            batchId: null,
            batchName: null,
            entryStatus: 'SCORED',
            subjectMarks: [
              {
                subjectId: 'math',
                subjectCode: 'MTH',
                subjectName: 'Math',
                maxMarks: 100,
                passingMarks: 35,
                obtainedMarks: 25,
              },
            ],
          },
        ],
      }),
    );

    // Unpublished -> student gets 403
    const unpubRes = await request(app)
      .get('/api/v1/results/examinations/ex-1')
      .set('Authorization', `Bearer ${tokenFor('s1', 'student')}`);
    assert.equal(unpubRes.status, 403);

    // Published -> student sees ONLY own row, rank masked to null, class average masked to null
    sheetStatus = 'PUBLISHED';
    const pubRes = await request(app)
      .get('/api/v1/results/examinations/ex-1')
      .set('Authorization', `Bearer ${tokenFor('s1', 'student')}`);
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.body.data.rows.length, 1);
    assert.equal(pubRes.body.data.rows[0].studentId, 's1');
    assert.equal(pubRes.body.data.rows[0].rank, null);
    assert.equal(pubRes.body.data.classAveragePercentage, null);
  });

  it('allows students to read institute geofence config, accepts manual uppercased QR tokens, and supports manual PENDING_REVIEW fallback', async () => {
    const app = createApp();
    mock.method(UserModel, 'findById', () =>
      makeQueryStub({
        status: 'ACTIVE',
        tokenVersion: 0,
        classId: 'cls-geo',
        batchId: null,
        assignedClassIds: ['cls-geo'],
      }),
    );
    mock.method(InstituteModel, 'findById', () =>
      makeQueryStub({
        name: 'Apex Institute',
        attendanceGeofence: {
          enabled: true,
          latitude: 30.7333,
          longitude: 76.7794,
          allowedRadiusMeters: 200,
          uncertainBufferMeters: 75,
          attendanceWindowMinutes: 30,
          lateCutoffMinutes: 15,
          allowAllStaffLateFallback: false,
          allowedClassIds: ['cls-geo'],
        },
      }),
    );

    // 1. Student can read institute geofence status to unlock Location check-in UI
    const studentGeoRes = await request(app)
      .get('/api/v1/attendance/geofence')
      .set('Authorization', `Bearer ${tokenFor('student-geo-1', 'student')}`);
    assert.equal(studentGeoRes.status, 200);
    assert.equal(studentGeoRes.body.data.attendanceGeofence.enabled, true);
    assert.equal(studentGeoRes.body.data.attendanceGeofence.allowedRadiusMeters, 200);

    // 2. Manual entry of uppercased hex QR token succeeds case-insensitively
    mock.method(AttendanceSessionModel, 'findOne', () =>
      makeQueryStub({
        _id: 'qr-case-sess',
        instituteId: 'inst-1',
        classId: 'cls-geo',
        batchId: null,
        attendanceDate: '2026-08-16',
        mode: 'QR',
        qrSecret: 'top-secret-hex-key-for-hmac',
        qrRotationSeconds: 30,
        lateAfterMinutes: 15,
        qrExpiresAt: new Date(Date.now() + 600_000),
        openedAt: new Date(),
        status: 'OPEN',
        isSpecialHolidayClass: false,
      }),
    );
    mock.method(UserModel, 'findOne', () =>
      makeQueryStub({ _id: 'student-geo-1', classId: 'cls-geo', batchId: null }),
    );
    mock.method(EnrollmentModel, 'findOne', () => makeQueryStub({ _id: 'enr-geo' }));
    mock.method(HolidayRecordModel, 'find', () => makeQueryStub([]));
    mock.method(CalendarEventModel, 'find', () => makeQueryStub([]));
    mock.method(AttendanceRecordModel, 'findOne', () => makeQueryStub(null));
    mock.method(AttendanceRecordModel, 'create', async (payload: any) => ({
      _id: 'att-rec-case',
      ...payload,
    }));

    const qrTokenRes = await request(app)
      .get('/api/v1/attendance/sessions/qr-case-sess/qr-token')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`);
    assert.equal(qrTokenRes.status, 200);

    const upperQrRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-geo-1', 'student')}`)
      .send({
        sessionId: 'qr-case-sess',
        method: 'QR',
        qrToken: String(qrTokenRes.body.data.qrToken).toUpperCase(),
      });
    assert.equal(upperQrRes.status, 201);
    assert.equal(upperQrRes.body.data.status, 'PRESENT');

    // 3. Pending review fallback when student camera/QR fails records PENDING_REVIEW
    const pendingFallbackRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${tokenFor('student-geo-1', 'student')}`)
      .send({
        sessionId: 'qr-case-sess',
        method: 'QR',
        status: 'PENDING_REVIEW',
        note: 'Classroom camera failed to scan QR in Room 101',
      });
    assert.equal(pendingFallbackRes.status, 201);
    assert.equal(pendingFallbackRes.body.data.status, 'PENDING_REVIEW');
  });
});
