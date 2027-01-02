import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { env } from '../config/env';
import {
  CalendarEventModel,
  ClassBatchModel,
  TimetableSlotModel,
} from '../models/academic.model';
import {
  AttendanceRecordModel,
  AttendanceSessionModel,
} from '../models/attendance.model';
import { AuditLogModel } from '../models/audit-log.model';
import { ExamModel, MarksSheetModel } from '../models/examination.model';
import { HolidayRecordModel } from '../models/holiday.model';
import { StudentIdCardModel } from '../models/id-card.model';
import { InstituteModel } from '../models/institute.model';
import {
  McqAnswerKeyModel,
  McqAttemptModel,
  McqTestModel,
} from '../models/mcq.model';
import { NotificationModel } from '../models/notification.model';
import { UserModel } from '../models/user.model';
import { createApp } from '../server';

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

describe('Student ID Cards, Hybrid Date-Holidays, Holiday Reminders, Timetable Changes, MCQ Negative Marking & Attendance Analytics', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('issues opaque-QR student ID cards, exposes only approved public fields, and enforces RBAC on verify & read', async () => {
    const app = createApp();
    let storedCard: any = null;

    mock.method(UserModel, 'findById', (id: string) => {
      if (id === 'parent-1') {
        return makeQueryStub({
          status: 'ACTIVE',
          tokenVersion: 0,
          linkedStudentIds: ['stu-1'],
        });
      }
      if (id === 'teacher-assigned') {
        return makeQueryStub({
          status: 'ACTIVE',
          tokenVersion: 0,
          assignedClassIds: ['cls-10'],
        });
      }
      if (id === 'teacher-other') {
        return makeQueryStub({
          status: 'ACTIVE',
          tokenVersion: 0,
          assignedClassIds: ['cls-9'],
        });
      }
      return makeQueryStub({ status: 'ACTIVE', tokenVersion: 0 });
    });

    mock.method(UserModel, 'findOne', () =>
      makeQueryStub({
        _id: 'stu-1',
        instituteId: 'inst-1',
        role: 'student',
        status: 'ACTIVE',
        fullName: 'Ananya Gupta',
        fatherName: 'Rajesh Gupta',
        address: '42 Model Town, Jalandhar',
        username: 'ananya.secret.username',
        email: 'ananya@private.test',
        phone: '+919999999999',
        rollNumber: '10-042',
        classId: 'cls-10',
        avatarUrl: 'https://cdn.example/ananya.jpg',
      }),
    );

    mock.method(InstituteModel, 'findById', () =>
      makeQueryStub({
        _id: 'inst-1',
        name: 'APEX Public Academy',
        logoUrl: 'https://cdn.example/logo.png',
        code: 'APX',
      }),
    );

    mock.method(ClassBatchModel, 'findById', () =>
      makeQueryStub({
        className: 'Class 10',
        batchName: 'Morning A',
      }),
    );

    mock.method(
      StudentIdCardModel,
      'findOneAndUpdate',
      (_filter: any, update: any) => {
        storedCard = {
          _id: 'card-1',
          instituteId: 'inst-1',
          studentId: 'stu-1',
          ...update.$set,
        };
        return makeQueryStub(storedCard);
      },
    );
    mock.method(AuditLogModel, 'create', async () => ({}));

    const issueRes = await request(app)
      .post('/api/v1/id-cards/stu-1/issue')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({ reason: 'Annual issuance' });

    assert.equal(issueRes.status, 201);
    assert.ok(issueRes.body.data.qrPayload);
    assert.equal(issueRes.body.data.fatherName, 'Rajesh Gupta');
    assert.equal(issueRes.body.data.studentAddress, '42 Model Town, Jalandhar');
    // QR payload is strictly opaque identifier — never contains rollNumber or name
    assert.equal(issueRes.body.data.qrPayload.includes('Ananya'), false);
    assert.equal(issueRes.body.data.qrPayload.includes('10-042'), false);

    mock.method(StudentIdCardModel, 'findOne', () => makeQueryStub(storedCard));

    // Assigned teacher verifies QR -> gets approved public details ONLY (no email/phone/username)
    const verifyOkRes = await request(app)
      .get(`/api/v1/id-cards/verify/${issueRes.body.data.qrPayload}`)
      .set('Authorization', `Bearer ${tokenFor('teacher-assigned', 'teacher')}`);
    assert.equal(verifyOkRes.status, 200);
    assert.equal(verifyOkRes.body.data.verified, true);
    assert.equal(verifyOkRes.body.data.studentName, 'Ananya Gupta');
    assert.equal(verifyOkRes.body.data.rollNumber, '10-042');
    assert.equal(verifyOkRes.body.data.email, undefined);
    assert.equal(verifyOkRes.body.data.phone, undefined);
    assert.equal(verifyOkRes.body.data.username, undefined);

    // Unassigned teacher & other student blocked from ID card/verify data
    const otherTeacherRes = await request(app)
      .get('/api/v1/id-cards/student/stu-1')
      .set('Authorization', `Bearer ${tokenFor('teacher-other', 'teacher')}`);
    assert.equal(otherTeacherRes.status, 403);

    const otherStudentVerify = await request(app)
      .post('/api/v1/id-cards/verify')
      .set('Authorization', `Bearer ${tokenFor('stu-other', 'student')}`)
      .send({ qrToken: issueRes.body.data.qrPayload });
    assert.equal(otherStudentVerify.status, 403);

    // Linked parent allowed
    const parentCardRes = await request(app)
      .get('/api/v1/students/stu-1/id-card')
      .set('Authorization', `Bearer ${tokenFor('parent-1', 'parent')}`);
    assert.equal(parentCardRes.status, 200);
  });

  it('generates India/state suggestions via date-holidays without overwriting approved or edited holidays and avoids duplicate reminders', async () => {
    const app = createApp();
    let instituteState: string | null = 'MH';
    let holidayDocs: any[] = [];
    const notificationsCreated: any[] = [];
    const notificationDedupeKeysSeen = new Set<string>();

    mock.method(UserModel, 'findById', () =>
      makeQueryStub({ status: 'ACTIVE', tokenVersion: 0 }),
    );
    mock.method(UserModel, 'find', () =>
      makeQueryStub([{ _id: 'stu-1' }, { _id: 'par-1' }]),
    );

    mock.method(InstituteModel, 'findById', () =>
      makeQueryStub({
        _id: 'inst-1',
        countryCode: 'IN',
        stateCode: instituteState,
        stateName: 'Maharashtra',
        timezone: 'Asia/Kolkata',
        holidayReminderSettings: {
          enabled: true,
          leadDays: [7, 1],
          targetRoles: ['student', 'parent'],
          targetClassIds: [],
          targetBatchIds: [],
        },
      }),
    );

    mock.method(HolidayRecordModel, 'find', (filter: any) => {
      let filtered = [...holidayDocs];
      if (filter.approvalStatus) {
        filtered = filtered.filter((d) => d.approvalStatus === filter.approvalStatus);
      }
      if (filter.date?.$in) {
        const dateSet = new Set(filter.date.$in);
        filtered = filtered.filter((d) => dateSet.has(d.date));
      }
      return makeQueryStub(filtered);
    });
    mock.method(HolidayRecordModel, 'countDocuments', async (filter: any) => {
      if (filter.approvalStatus) {
        return holidayDocs.filter((d) => d.approvalStatus === filter.approvalStatus).length;
      }
      return holidayDocs.length;
    });
    mock.method(HolidayRecordModel, 'insertMany', async (docs: any[]) => {
      const withIds = docs.map((d, idx) => ({
        _id: `hol-${holidayDocs.length + idx + 1}`,
        ...d,
      }));
      holidayDocs.push(...withIds);
      return withIds;
    });
    mock.method(AuditLogModel, 'create', async () => ({}));

    // 1. Fails cleanly if institute has no configured state instead of hardcoding Punjab
    instituteState = null;
    const missingStateRes = await request(app)
      .post('/api/v1/calendar/holidays/suggestions/generate')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({ year: 2026 });
    assert.equal(missingStateRes.status, 400);

    // 2. Uses institute's saved state (MH) to generate India + Maharashtra suggestions
    instituteState = 'MH';
    const genRes = await request(app)
      .post('/api/v1/calendar/holidays/suggestions/generate')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({ year: 2026 });
    assert.equal(genRes.status, 201);
    assert.equal(genRes.body.data.country, 'IN');
    assert.equal(genRes.body.data.stateCode, 'MH');
    assert.ok(genRes.body.data.createdSuggestionsCount > 5);

    // Approve Republic Day (2026-01-26) and mark edited
    const repDay = holidayDocs.find((h) => h.date === '2026-01-26');
    assert.ok(repDay);
    repDay.approvalStatus = 'APPROVED';
    repDay.isAdminEdited = true;

    // 3. Students see ONLY approved holidays (not SUGGESTED ones!)
    const studentListRes = await request(app)
      .get('/api/v1/calendar/holidays?year=2026')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`);
    assert.equal(studentListRes.status, 200);
    assert.equal(studentListRes.body.data.items.length, 1);
    assert.equal(studentListRes.body.data.items[0].approvalStatus, 'APPROVED');

    // 4. Regeneration preserves approved & admin-edited records and skips duplicates
    const regenRes = await request(app)
      .post('/api/v1/calendar/holidays/suggestions/generate')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({ year: 2026 });
    assert.equal(regenRes.status, 201);
    assert.equal(regenRes.body.data.createdSuggestionsCount, 0);
    assert.ok(regenRes.body.data.preservedReviewedOrEditedCount >= 1);

    // 5. Holiday Reminders process ONLY APPROVED holidays and deduplicate across retries/edits
    mock.method(NotificationModel, 'find', (filter: any) => {
      const existing = notificationsCreated
        .filter((n) => n.dedupeKey === filter.dedupeKey)
        .map((n) => ({ recipientUserId: n.recipientUserId }));
      return makeQueryStub(existing);
    });
    mock.method(NotificationModel, 'insertMany', async (docs: any[]) => {
      for (const d of docs) {
        const key = `${d.recipientUserId}::${d.dedupeKey}`;
        assert.equal(notificationDedupeKeysSeen.has(key), false);
        notificationDedupeKeysSeen.add(key);
        notificationsCreated.push(d);
      }
      return docs;
    });

    // Reference date 2026-01-19 -> 7 days before 2026-01-26 (Republic Day, APPROVED)
    const firstRemindRes = await request(app)
      .post('/api/v1/notifications/holiday-reminders/process')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({ referenceDate: '2026-01-19' });
    assert.equal(firstRemindRes.status, 200);
    assert.equal(firstRemindRes.body.data.approvedHolidaysMatched, 1);
    assert.equal(firstRemindRes.body.data.notificationsDelivered, 2);

    // Edit holiday description + retry job -> ZERO duplicate notifications!
    repDay.description = 'Updated parade timing at 08:30 AM IST';
    const retryRemindRes = await request(app)
      .post('/api/v1/notifications/holiday-reminders/process')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({ referenceDate: '2026-01-19' });
    assert.equal(retryRemindRes.status, 200);
    assert.equal(retryRemindRes.body.data.notificationsDelivered, 0);
    assert.equal(retryRemindRes.body.data.deduplicatedSkippedCount, 2);
  });

  it('applies negative marking, incremental answer saving, audited result corrections & multi-axis attendance analytics', async () => {
    const app = createApp();
    let attemptDoc: any = {
      _id: 'att-neg-1',
      instituteId: 'inst-1',
      testId: 'mcq-neg',
      studentId: 'stu-1',
      variantCode: 'FULL',
      totalQuestions: 2,
      variantMaxMarks: 4,
      variantPassingMarks: 1,
      status: 'IN_PROGRESS',
      startedAt: new Date(Date.now() - 60_000),
      expiresAt: new Date(Date.now() + 600_000),
      selectedOptionIdsByQuestionId: {},
      presentedQuestions: [
        {
          questionId: 'q1',
          sequenceNumber: 1,
          prompt: 'Q1',
          marks: 2,
          options: [
            { optionId: 'q1-a', displayLabel: 'A', text: 'Right' },
            { optionId: 'q1-b', displayLabel: 'B', text: 'Wrong' },
            { optionId: 'q1-c', displayLabel: 'C', text: 'Wrong' },
            { optionId: 'q1-d', displayLabel: 'D', text: 'Wrong' },
          ],
        },
        {
          questionId: 'q2',
          sequenceNumber: 2,
          prompt: 'Q2',
          marks: 2,
          options: [
            { optionId: 'q2-a', displayLabel: 'A', text: 'Right' },
            { optionId: 'q2-b', displayLabel: 'B', text: 'Wrong' },
            { optionId: 'q2-c', displayLabel: 'C', text: 'Wrong' },
            { optionId: 'q2-d', displayLabel: 'D', text: 'Wrong' },
          ],
        },
      ],
    };

    mock.method(UserModel, 'findById', () =>
      makeQueryStub({
        status: 'ACTIVE',
        tokenVersion: 0,
        assignedClassIds: ['cls-1'],
      }),
    );

    mock.method(McqAttemptModel, 'findOne', () => makeQueryStub(attemptDoc));
    mock.method(McqAttemptModel, 'updateOne', async (_q: any, u: any) => {
      attemptDoc = { ...attemptDoc, ...u.$set };
      return { modifiedCount: 1 };
    });

    // Save 1st answer correct, 2nd answer wrong incrementally
    const saveAnsRes = await request(app)
      .patch('/api/v1/examinations/mcq-neg/mcq/attempt/answers')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`)
      .send({
        answersByQuestionId: {
          q1: 'q1-a',
          q2: 'q2-b',
        },
      });
    assert.equal(saveAnsRes.status, 200);
    assert.equal(saveAnsRes.body.data.answeredCount, 2);

    // Final submit uses saved answers + applies 0.5 negative marks penalty -> 2 - 0.5 = 1.5
    mock.method(McqAnswerKeyModel, 'findOne', () =>
      makeQueryStub({
        testId: 'mcq-neg',
        keys: { q1: 'q1-a', q2: 'q2-a' },
      }),
    );
    mock.method(McqTestModel, 'findById', () =>
      makeQueryStub({
        negativeMarkingEnabled: true,
        negativeMarksPerWrong: 0.5,
      }),
    );
    mock.method(McqAttemptModel, 'findOneAndUpdate', (_f: any, u: any) =>
      makeQueryStub({ ...attemptDoc, ...u.$set }),
    );

    const submitNegRes = await request(app)
      .post('/api/v1/examinations/mcq-neg/mcq/submit')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`)
      .send({ autoSubmitted: false });
    assert.equal(submitNegRes.status, 200);
    assert.equal(submitNegRes.body.data.rawMarks, 2);
    assert.equal(submitNegRes.body.data.negativeMarksDeducted, 0.5);
    assert.equal(submitNegRes.body.data.obtainedMarks, 1.5);

    // Admin audited result correction
    const auditLogs: any[] = [];
    mock.method(AuditLogModel, 'create', async (doc: any) => {
      auditLogs.push(doc);
      return doc;
    });
    mock.method(ExamModel, 'findOne', () =>
      makeQueryStub({
        _id: 'ex-1',
        instituteId: 'inst-1',
        subjects: [
          {
            subjectId: 'math',
            subjectName: 'Mathematics',
            subjectCode: 'MTH',
            maxMarks: 100,
            passingMarks: 35,
          },
        ],
      }),
    );
    mock.method(MarksSheetModel, 'findOne', () =>
      makeQueryStub({
        _id: 'ms-1',
        examId: 'ex-1',
        rows: [
          {
            studentId: 'stu-1',
            studentName: 'Student One',
            rollNumber: '01',
            batchId: null,
            batchName: null,
            entryStatus: 'SCORED',
            subjectMarks: [
              {
                subjectId: 'math',
                subjectName: 'Mathematics',
                subjectCode: 'MTH',
                maxMarks: 100,
                passingMarks: 35,
                obtainedMarks: 72,
              },
            ],
          },
        ],
      }),
    );
    mock.method(MarksSheetModel, 'findOneAndUpdate', (_q: any, u: any) =>
      makeQueryStub({ _id: 'ms-1', rows: u.$set.rows }),
    );

    const correctRes = await request(app)
      .patch('/api/v1/results/examinations/ex-1/correct')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({
        correctionReason: 'Re-totaling added missing 5-mark proof',
        corrections: [
          {
            studentId: 'stu-1',
            subjectMarks: [{ subjectId: 'math', obtainedMarks: 77 }],
          },
        ],
      });
    assert.equal(correctRes.status, 200);
    assert.ok(auditLogs.some((a) => a.action === 'MARKS_RESULT_CORRECTED'));

    // Multi-axis daily/monthly/late-absent/teacher attendance reports (aggregation pipelines)
    mock.method(AttendanceRecordModel, 'aggregate', async (pipeline: any[]) => {
      const firstGroup = pipeline.find((s) => s.$group)?.$group?._id;
      if (firstGroup === '$studentId') {
        return [
          {
            metadata: [{ totalItems: 1 }],
            rows: [
              {
                _id: 'stu-1',
                late: 1,
                absent: 1,
                totalLateAndAbsent: 2,
                latestAttendanceDate: '2026-08-03',
              },
            ],
            totals: [{ totalRecords: 2, late: 1, absent: 1 }],
          },
        ];
      }
      return [
        {
          metadata: [{ totalItems: 1 }],
          rows: [
            {
              _id: '2026-08',
              totalRecords: 3,
              present: 1,
              late: 1,
              absent: 1,
              notSubmitted: 0,
              pendingReview: 0,
              holiday: 0,
            },
          ],
          totals: [
            {
              totalRecords: 3,
              present: 1,
              late: 1,
              absent: 1,
              notSubmitted: 0,
              pendingReview: 0,
              holiday: 0,
            },
          ],
        },
      ];
    });
    const monthlyReportRes = await request(app)
      .get('/api/v1/reports/attendance?groupBy=monthly&month=2026-08')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`);
    assert.equal(monthlyReportRes.status, 200);
    assert.equal(monthlyReportRes.body.data.groupBy, 'monthly');
    assert.equal(monthlyReportRes.body.data.rows[0].groupKey, '2026-08');
    assert.equal(monthlyReportRes.body.data.rows[0].attendancePercentage, 66.67);

    mock.method(UserModel, 'find', () =>
      makeQueryStub([
        {
          _id: 'stu-1',
          fullName: 'Aarav Sharma',
          rollNumber: '10A-01',
          classId: 'cls-1',
          batchId: 'b-1',
        },
      ]),
    );
    const lateAbsentRes = await request(app)
      .get('/api/v1/reports/attendance?groupBy=late-absent&month=2026-08')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`);
    assert.equal(lateAbsentRes.status, 200);
    assert.equal(lateAbsentRes.body.data.groupBy, 'late-absent');
    assert.equal(lateAbsentRes.body.data.rows[0].totalLateAndAbsent, 2);

    mock.method(AttendanceSessionModel, 'aggregate', async () => [
      {
        metadata: [{ totalItems: 1 }],
        rows: [
          {
            _id: 'teacher-1',
            sessionsConducted: 1,
            totalRecords: 2,
            present: 1,
            late: 1,
            absent: 0,
            notSubmitted: 0,
            pendingReview: 0,
            holiday: 0,
          },
        ],
        totals: [
          {
            totalRecords: 2,
            present: 1,
            late: 1,
            absent: 0,
            notSubmitted: 0,
            pendingReview: 0,
            holiday: 0,
          },
        ],
      },
    ]);
    mock.method(UserModel, 'find', () =>
      makeQueryStub([{ _id: 'teacher-1', fullName: 'Meera Nair', employeeCode: 'EMP01' }]),
    );
    const teacherAttReportRes = await request(app)
      .get('/api/v1/reports/attendance?groupBy=teacher')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`);
    assert.equal(teacherAttReportRes.status, 200);
    assert.equal(teacherAttReportRes.body.data.groupBy, 'teacher');
    assert.equal(teacherAttReportRes.body.data.rows[0].sessionsConducted, 1);

    // Teacher blocked from querying another teacher's attendance report
    const forbiddenTeacherAtt = await request(app)
      .get('/api/v1/reports/attendance?groupBy=teacher&teacherId=other-teacher')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`);
    assert.equal(forbiddenTeacherAtt.status, 403);
  });

  it('prevents unassigned timetable assignment, conflicts, and audits timetable updates and cancellations', async () => {
    const app = createApp();
    const auditLogs: any[] = [];

    mock.method(UserModel, 'findById', () =>
      makeQueryStub({ status: 'ACTIVE', tokenVersion: 0 }),
    );
    mock.method(UserModel, 'findOne', () =>
      makeQueryStub({
        _id: 'teacher-1',
        fullName: 'Meera Nair',
        assignedClassIds: ['cls-10a'],
        assignedSubjects: ['Mathematics'],
      }),
    );
    mock.method(ClassBatchModel, 'findOne', (filter: any) =>
      makeQueryStub(
        filter?._id === 'cls-10a'
          ? { _id: 'cls-10a', teacherIds: ['teacher-1'] }
          : { _id: filter?._id ?? 'cls-unassigned', teacherIds: [] },
      ),
    );
    mock.method(HolidayRecordModel, 'find', () => makeQueryStub([]));
    mock.method(CalendarEventModel, 'find', () => makeQueryStub([]));
    mock.method(TimetableSlotModel, 'find', () => makeQueryStub([]));
    mock.method(TimetableSlotModel, 'create', async (doc: any) => ({
      _id: 'tt-1',
      ...doc,
    }));
    mock.method(AuditLogModel, 'create', async (doc: any) => {
      auditLogs.push(doc);
      return doc;
    });

    // Unassigned class blocked
    const unassignedTtRes = await request(app)
      .post('/api/v1/admin/timetable')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({
        classId: 'cls-unassigned',
        teacherId: 'teacher-1',
        day: 'MON',
        kind: 'CLASS',
        subject: 'Mathematics',
        startTime: '09:00',
        endTime: '10:00',
        room: 'R101',
      });
    assert.equal(unassignedTtRes.status, 403);

    // Valid slot + overlapping conflict check + cancel audited
    const okTtRes = await request(app)
      .post('/api/v1/admin/timetable')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({
        classId: 'cls-10a',
        teacherId: 'teacher-1',
        day: 'MON',
        kind: 'CLASS',
        subject: 'Mathematics',
        startTime: '09:00',
        endTime: '10:00',
        room: 'R101',
      });
    assert.equal(okTtRes.status, 201);

    mock.method(TimetableSlotModel, 'find', () =>
      makeQueryStub([
        {
          _id: 'tt-1',
          classId: 'cls-10a',
          batchId: null,
          teacherId: 'teacher-1',
          day: 'MON',
          startTime: '09:00',
          endTime: '10:00',
        },
      ]),
    );
    const conflictTtRes = await request(app)
      .post('/api/v1/admin/timetable')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({
        classId: 'cls-10a',
        teacherId: 'teacher-1',
        day: 'MON',
        kind: 'CLASS',
        subject: 'Mathematics',
        startTime: '09:30',
        endTime: '10:30',
        room: 'R102',
      });
    assert.equal(conflictTtRes.status, 409);

    mock.method(TimetableSlotModel, 'findOne', () =>
      makeQueryStub({
        _id: 'tt-1',
        instituteId: 'inst-1',
        classId: 'cls-10a',
        teacherId: 'teacher-1',
        day: 'MON',
        kind: 'CLASS',
        subject: 'Mathematics',
        startTime: '09:00',
        endTime: '10:00',
        room: 'R101',
      }),
    );
    mock.method(TimetableSlotModel, 'findOneAndUpdate', () =>
      makeQueryStub({
        _id: 'tt-1',
        cancelledDates: ['2026-08-24'],
        cancellationReason: 'Assembly extension',
      }),
    );

    const cancelRes = await request(app)
      .post('/api/v1/admin/timetable/tt-1/cancel')
      .set('Authorization', `Bearer ${tokenFor('admin-1', 'admin')}`)
      .send({ cancelledDate: '2026-08-24', reason: 'Assembly extension' });
    assert.equal(cancelRes.status, 200);
    assert.ok(auditLogs.some((a) => a.action === 'TIMETABLE_DATE_CANCELLED'));
  });
});
