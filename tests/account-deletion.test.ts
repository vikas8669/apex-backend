import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { v2 as cloudinary } from 'cloudinary';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { env } from '../config/env';
import {
  AcademicSessionModel,
  CalendarEventModel,
  ClassBatchModel,
  EnrollmentModel,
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
import { MediaAssetModel } from '../models/media.model';
import {
  DevicePushTokenModel,
  NotificationModel,
  ReminderScheduleModel,
} from '../models/notification.model';
import { RecoveryCodeModel } from '../models/recovery-code.model';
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

function tokenFor(
  sub: string,
  role: 'admin' | 'teacher' | 'student' | 'parent',
) {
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

describe('Centralized Account Deletion & Cascade Cleanup (Admin, Teacher, Student, Parent)', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('deletes a student account via centralized route and removes all student-related data & parent back-links', async () => {
    const app = createApp();
    const ops: string[] = [];

    mock.method(UserModel, 'findById', () =>
      makeQueryStub({ status: 'ACTIVE', tokenVersion: 0 }),
    );
    mock.method(UserModel, 'findOne', (filter: any) => {
      if (filter._id === 'stu-1') {
        return makeQueryStub({
          _id: 'stu-1',
          instituteId: 'inst-1',
          username: 'aarav.student',
          fullName: 'Aarav Sharma',
          role: 'student',
          avatarPublicId: 'apex/students/stu-1',
        });
      }
      return makeQueryStub(null);
    });
    mock.method(MediaAssetModel, 'find', () =>
      makeQueryStub([{ publicId: 'apex/students/stu-1-extra' }]),
    );
    const destroyedPublicIds: string[] = [];
    mock.method(cloudinary.uploader, 'destroy', async (publicId: string) => {
      destroyedPublicIds.push(publicId);
      return { result: 'ok' };
    });

    mock.method(RecoveryCodeModel, 'deleteMany', async () => {
      ops.push('RecoveryCode');
      return { deletedCount: 1 };
    });
    mock.method(DevicePushTokenModel, 'deleteMany', async () => {
      ops.push('DevicePushToken');
      return { deletedCount: 2 };
    });
    mock.method(NotificationModel, 'deleteMany', async () => {
      ops.push('Notification');
      return { deletedCount: 4 };
    });
    mock.method(ReminderScheduleModel, 'deleteMany', async () => {
      ops.push('ReminderSchedule');
      return { deletedCount: 0 };
    });
    mock.method(MediaAssetModel, 'deleteMany', async () => {
      ops.push('MediaAsset');
      return { deletedCount: 1 };
    });
    mock.method(EnrollmentModel, 'deleteMany', async () => {
      ops.push('Enrollment');
      return { deletedCount: 1 };
    });
    mock.method(StudentIdCardModel, 'deleteMany', async () => {
      ops.push('StudentIdCard');
      return { deletedCount: 1 };
    });
    mock.method(AttendanceRecordModel, 'deleteMany', async () => {
      ops.push('AttendanceRecord');
      return { deletedCount: 12 };
    });
    mock.method(McqAttemptModel, 'deleteMany', async () => {
      ops.push('McqAttempt');
      return { deletedCount: 3 };
    });
    mock.method(MarksSheetModel, 'updateMany', async () => {
      ops.push('MarksSheet:$pull');
      return { modifiedCount: 2 };
    });
    mock.method(ExamModel, 'updateMany', async () => {
      ops.push('Exam:$pull');
      return { modifiedCount: 1 };
    });
    mock.method(McqTestModel, 'updateMany', async () => {
      ops.push('McqTest:$pull');
      return { modifiedCount: 1 };
    });
    mock.method(UserModel, 'updateMany', async () => {
      ops.push('ParentLink:$pull');
      return { modifiedCount: 1 };
    });
    mock.method(UserModel, 'deleteOne', async () => {
      ops.push('User');
      return { deletedCount: 1 };
    });
    mock.method(AuditLogModel, 'create', async () => ({}));

    const res = await request(app)
      .delete('/api/v1/accounts/stu-1')
      .set('Authorization', `Bearer ${tokenFor('adm-1', 'admin')}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.data.deleted, true);
    assert.equal(res.body.data.deletedRole, 'student');
    assert.equal(res.body.data.cascadeScope, 'USER_AND_RELATED');
    assert.deepEqual(destroyedPublicIds.sort(), [
      'apex/students/stu-1',
      'apex/students/stu-1-extra',
    ]);
    for (const expected of [
      'RecoveryCode',
      'DevicePushToken',
      'Notification',
      'MediaAsset',
      'Enrollment',
      'StudentIdCard',
      'AttendanceRecord',
      'McqAttempt',
      'MarksSheet:$pull',
      'Exam:$pull',
      'McqTest:$pull',
      'ParentLink:$pull',
      'User',
    ]) {
      assert.ok(ops.includes(expected), `Expected cascade op: ${expected}`);
    }
  });

  it('blocks non-admin IDOR deletion and deletes teacher account + all authored classes/sessions/exams/MCQs', async () => {
    const app = createApp();
    const ops: string[] = [];

    mock.method(UserModel, 'findById', () =>
      makeQueryStub({ status: 'ACTIVE', tokenVersion: 0 }),
    );

    // Unrelated student attempting to delete another account -> 403
    const idorRes = await request(app)
      .delete('/api/v1/accounts/t-1')
      .set('Authorization', `Bearer ${tokenFor('stu-other', 'student')}`);
    assert.equal(idorRes.status, 403);

    mock.method(UserModel, 'findOne', (filter: any) => {
      if (filter._id === 't-1') {
        return makeQueryStub({
          _id: 't-1',
          instituteId: 'inst-1',
          username: 'meera.teacher',
          fullName: 'Meera Nair',
          role: 'teacher',
          avatarPublicId: null,
        });
      }
      return makeQueryStub(null);
    });
    mock.method(MediaAssetModel, 'find', () => makeQueryStub([]));
    mock.method(RecoveryCodeModel, 'deleteMany', async () => ({ deletedCount: 1 }));
    mock.method(DevicePushTokenModel, 'deleteMany', async () => ({ deletedCount: 1 }));
    mock.method(NotificationModel, 'deleteMany', async () => ({ deletedCount: 2 }));
    mock.method(ReminderScheduleModel, 'deleteMany', async () => ({ deletedCount: 1 }));
    mock.method(MediaAssetModel, 'deleteMany', async () => ({ deletedCount: 0 }));

    mock.method(AttendanceSessionModel, 'find', () =>
      makeQueryStub([{ _id: 'att-sess-1' }]),
    );
    mock.method(ExamModel, 'find', () => makeQueryStub([{ _id: 'exam-1' }]));
    mock.method(McqTestModel, 'find', () => makeQueryStub([{ _id: 'mcq-t-1' }]));

    mock.method(ClassBatchModel, 'updateMany', async () => {
      ops.push('ClassBatch:$pull');
      return { modifiedCount: 2 };
    });
    mock.method(TimetableSlotModel, 'deleteMany', async () => {
      ops.push('TimetableSlot');
      return { deletedCount: 3 };
    });
    mock.method(CalendarEventModel, 'deleteMany', async () => {
      ops.push('CalendarEvent');
      return { deletedCount: 1 };
    });
    mock.method(AttendanceRecordModel, 'deleteMany', async () => {
      ops.push('AttendanceRecord');
      return { deletedCount: 25 };
    });
    mock.method(AttendanceSessionModel, 'deleteMany', async () => {
      ops.push('AttendanceSession');
      return { deletedCount: 1 };
    });
    mock.method(MarksSheetModel, 'deleteMany', async () => {
      ops.push('MarksSheet');
      return { deletedCount: 1 };
    });
    mock.method(ExamModel, 'deleteMany', async () => {
      ops.push('Exam');
      return { deletedCount: 1 };
    });
    mock.method(McqAnswerKeyModel, 'deleteMany', async () => {
      ops.push('McqAnswerKey');
      return { deletedCount: 1 };
    });
    mock.method(McqAttemptModel, 'deleteMany', async () => {
      ops.push('McqAttempt');
      return { deletedCount: 10 };
    });
    mock.method(McqTestModel, 'deleteMany', async () => {
      ops.push('McqTest');
      return { deletedCount: 1 };
    });
    mock.method(UserModel, 'deleteOne', async () => {
      ops.push('User');
      return { deletedCount: 1 };
    });
    mock.method(AuditLogModel, 'create', async () => ({}));

    const teacherDelRes = await request(app)
      .delete('/api/v1/teachers/t-1')
      .set('Authorization', `Bearer ${tokenFor('adm-1', 'admin')}`);

    assert.equal(teacherDelRes.status, 200);
    assert.equal(teacherDelRes.body.data.deletedRole, 'teacher');
    for (const expected of [
      'ClassBatch:$pull',
      'TimetableSlot',
      'CalendarEvent',
      'AttendanceRecord',
      'AttendanceSession',
      'MarksSheet',
      'Exam',
      'McqAnswerKey',
      'McqAttempt',
      'McqTest',
      'User',
    ]) {
      assert.ok(ops.includes(expected), `Expected cascade op: ${expected}`);
    }
  });

  it('deletes parent account without deleting students, and supports co-admin vs sole-admin deletion', async () => {
    const app = createApp();
    let otherAdminCount = 1;
    let studentDeleteCalled = false;

    mock.method(UserModel, 'findById', () =>
      makeQueryStub({ status: 'ACTIVE', tokenVersion: 0 }),
    );
    mock.method(UserModel, 'findOne', (filter: any) => {
      if (filter._id === 'par-1') {
        return makeQueryStub({
          _id: 'par-1',
          instituteId: 'inst-1',
          username: 'parent.sharma',
          fullName: 'Parent Sharma',
          role: 'parent',
          linkedStudentIds: ['stu-1'],
        });
      }
      if (filter._id === 'adm-2') {
        return makeQueryStub({
          _id: 'adm-2',
          instituteId: 'inst-1',
          username: 'coadmin',
          fullName: 'Co Admin',
          role: 'admin',
        });
      }
      if (filter._id === 'adm-1') {
        return makeQueryStub({
          _id: 'adm-1',
          instituteId: 'inst-1',
          username: 'principal',
          fullName: 'Principal',
          role: 'admin',
        });
      }
      return makeQueryStub(null);
    });
    mock.method(UserModel, 'countDocuments', async () => otherAdminCount);
    mock.method(MediaAssetModel, 'find', () => makeQueryStub([]));
    mock.method(InstituteModel, 'findById', () =>
      makeQueryStub({ _id: 'inst-1', logoPublicId: null }),
    );
    mock.method(RecoveryCodeModel, 'deleteMany', async () => ({ deletedCount: 1 }));
    mock.method(DevicePushTokenModel, 'deleteMany', async () => ({ deletedCount: 1 }));
    mock.method(NotificationModel, 'deleteMany', async () => ({ deletedCount: 1 }));
    mock.method(ReminderScheduleModel, 'deleteMany', async () => ({ deletedCount: 0 }));
    mock.method(MediaAssetModel, 'deleteMany', async () => ({ deletedCount: 0 }));
    mock.method(EnrollmentModel, 'deleteMany', async () => {
      studentDeleteCalled = true;
      return { deletedCount: 0 };
    });
    mock.method(MarksSheetModel, 'updateMany', async () => ({ modifiedCount: 1 }));
    mock.method(UserModel, 'deleteOne', async () => ({ deletedCount: 1 }));
    mock.method(AuditLogModel, 'create', async () => ({}));

    // 1. Delete parent (must NOT touch EnrollmentModel / students)
    const parentDelRes = await request(app)
      .delete('/api/v1/parents/par-1')
      .set('Authorization', `Bearer ${tokenFor('adm-1', 'admin')}`);
    assert.equal(parentDelRes.status, 200);
    assert.equal(parentDelRes.body.data.deletedRole, 'parent');
    assert.equal(studentDeleteCalled, false);

    // 2. Delete co-admin while another admin exists -> USER_AND_RELATED
    otherAdminCount = 1;
    const coAdminDelRes = await request(app)
      .delete('/api/v1/admin/admins/adm-2')
      .set('Authorization', `Bearer ${tokenFor('adm-1', 'admin')}`);
    assert.equal(coAdminDelRes.status, 200);
    assert.equal(coAdminDelRes.body.data.cascadeScope, 'USER_AND_RELATED');
    assert.equal(coAdminDelRes.body.data.instituteWiped, false);

    // 3. Delete sole remaining admin via /accounts/me -> INSTITUTE_AND_SOLE_ADMIN
    otherAdminCount = 0;
    const wipedOps: string[] = [];
    mock.method(AcademicSessionModel, 'deleteMany', async () => ({ deletedCount: 1 }));
    mock.method(ClassBatchModel, 'deleteMany', async () => ({ deletedCount: 12 }));
    mock.method(EnrollmentModel, 'deleteMany', async () => ({ deletedCount: 5 }));
    mock.method(TimetableSlotModel, 'deleteMany', async () => ({ deletedCount: 2 }));
    mock.method(CalendarEventModel, 'deleteMany', async () => ({ deletedCount: 1 }));
    mock.method(AttendanceSessionModel, 'deleteMany', async () => ({ deletedCount: 1 }));
    mock.method(AttendanceRecordModel, 'deleteMany', async () => ({ deletedCount: 4 }));
    mock.method(ExamModel, 'deleteMany', async () => ({ deletedCount: 1 }));
    mock.method(MarksSheetModel, 'deleteMany', async () => ({ deletedCount: 1 }));
    mock.method(McqTestModel, 'deleteMany', async () => ({ deletedCount: 2 }));
    mock.method(McqAnswerKeyModel, 'deleteMany', async () => ({ deletedCount: 2 }));
    mock.method(McqAttemptModel, 'deleteMany', async () => ({ deletedCount: 3 }));
    mock.method(StudentIdCardModel, 'deleteMany', async () => ({ deletedCount: 5 }));
    mock.method(HolidayRecordModel, 'deleteMany', async () => ({ deletedCount: 6 }));
    mock.method(UserModel, 'deleteMany', async () => {
      wipedOps.push('UserModel.deleteMany');
      return { deletedCount: 20 };
    });
    mock.method(AuditLogModel, 'deleteMany', async () => ({ deletedCount: 50 }));
    mock.method(InstituteModel, 'deleteOne', async () => {
      wipedOps.push('InstituteModel.deleteOne');
      return { deletedCount: 1 };
    });

    const soleAdminDelRes = await request(app)
      .delete('/api/v1/accounts/me')
      .set('Authorization', `Bearer ${tokenFor('adm-1', 'admin')}`);

    assert.equal(soleAdminDelRes.status, 200);
    assert.equal(soleAdminDelRes.body.data.deletedRole, 'admin');
    assert.equal(
      soleAdminDelRes.body.data.cascadeScope,
      'INSTITUTE_AND_SOLE_ADMIN',
    );
    assert.equal(soleAdminDelRes.body.data.instituteWiped, true);
    assert.ok(wipedOps.includes('UserModel.deleteMany'));
    assert.ok(wipedOps.includes('InstituteModel.deleteOne'));
  });
});
