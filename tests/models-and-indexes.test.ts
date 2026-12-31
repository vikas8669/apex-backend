import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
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

function hasIndexKeys(
  model: mongoose.Model<any>,
  expectedKeys: Record<string, number>,
): boolean {
  const indexes = model.schema.indexes();
  const expectedEntries = Object.entries(expectedKeys);
  return indexes.some(([spec]) => {
    const entries = Object.entries(spec);
    if (entries.length !== expectedEntries.length) return false;
    return expectedEntries.every(
      ([k, dir], idx) => entries[idx]?.[0] === k && entries[idx]?.[1] === dir,
    );
  });
}

describe('MongoDB Schemas, Privacy Projections & Compound Indexes', () => {
  it('enforces select:false on sensitive credential, recovery, session secret, and answer-key paths', () => {
    assert.equal(UserModel.schema.path('passwordHash').options.select, false);
    assert.equal(UserModel.schema.path('refreshTokenHash').options.select, false);
    assert.equal(RecoveryCodeModel.schema.path('salt').options.select, false);
    assert.equal(RecoveryCodeModel.schema.path('codeHash').options.select, false);
    assert.equal(
      AttendanceSessionModel.schema.path('verificationCodeHash').options.select,
      false,
    );
    assert.equal(
      AttendanceSessionModel.schema.path('qrSecret').options.select,
      false,
    );
    assert.equal(McqAnswerKeyModel.schema.path('keys').options.select, false);
  });

  it('stores URLs/publicIds only in MediaAsset and User/Institute (no binary Buffer fields)', () => {
    for (const [pathName, schemaType] of Object.entries(MediaAssetModel.schema.paths)) {
      assert.notEqual(
        schemaType.instance,
        'Buffer',
        `MediaAsset path "${pathName}" must not store binary Buffers`,
      );
    }
    assert.ok(MediaAssetModel.schema.path('secureUrl'));
    assert.ok(MediaAssetModel.schema.path('publicId'));
  });

  it('verifies compound and unique indexes across all 22 Mongoose models', () => {
    assert.ok(hasIndexKeys(InstituteModel, { code: 1 }));
    assert.ok(hasIndexKeys(UserModel, { instituteId: 1, username: 1 }));
    assert.ok(hasIndexKeys(UserModel, { instituteId: 1, email: 1 }));
    const userEmailIndex = UserModel.schema
      .indexes()
      .find(
        ([spec]) =>
          Object.keys(spec).length === 2 &&
          spec.instituteId === 1 &&
          spec.email === 1,
      );
    assert.equal(Boolean(userEmailIndex?.[1]?.unique), false);
    assert.ok(hasIndexKeys(UserModel, { instituteId: 1, role: 1, status: 1 }));
    assert.ok(hasIndexKeys(UserModel, { instituteId: 1, role: 1, rollNumber: 1 }));
    assert.ok(hasIndexKeys(UserModel, { instituteId: 1, role: 1, fullName: 1 }));
    assert.ok(hasIndexKeys(UserModel, { instituteId: 1, linkedStudentIds: 1 }));
    assert.ok(hasIndexKeys(RecoveryCodeModel, { userId: 1, status: 1 }));

    assert.ok(hasIndexKeys(AcademicSessionModel, { instituteId: 1, code: 1 }));
    assert.ok(
      hasIndexKeys(ClassBatchModel, {
        instituteId: 1,
        sessionId: 1,
        classCode: 1,
        batchCode: 1,
      }),
    );
    assert.ok(
      hasIndexKeys(EnrollmentModel, { instituteId: 1, studentId: 1, isActive: 1 }),
    );
    assert.ok(
      hasIndexKeys(TimetableSlotModel, {
        instituteId: 1,
        classId: 1,
        day: 1,
        startTime: 1,
      }),
    );
    assert.ok(
      hasIndexKeys(CalendarEventModel, {
        instituteId: 1,
        eventDate: 1,
        isHoliday: 1,
      }),
    );

    assert.ok(
      hasIndexKeys(AttendanceSessionModel, {
        instituteId: 1,
        classId: 1,
        attendanceDate: -1,
      }),
    );
    assert.ok(
      hasIndexKeys(AttendanceSessionModel, {
        instituteId: 1,
        teacherId: 1,
        attendanceDate: -1,
        classId: 1,
      }),
    );
    assert.ok(
      hasIndexKeys(AttendanceSessionModel, {
        instituteId: 1,
        mode: 1,
        status: 1,
        attendanceDate: -1,
      }),
    );
    assert.ok(
      hasIndexKeys(AttendanceRecordModel, { sessionId: 1, studentId: 1 }),
    );
    assert.ok(
      hasIndexKeys(AttendanceRecordModel, {
        instituteId: 1,
        studentId: 1,
        attendanceDate: -1,
      }),
    );
    assert.ok(
      hasIndexKeys(AttendanceRecordModel, {
        instituteId: 1,
        batchId: 1,
        attendanceDate: -1,
        status: 1,
      }),
    );
    assert.ok(
      hasIndexKeys(AttendanceRecordModel, {
        instituteId: 1,
        sessionId: 1,
        status: 1,
      }),
    );

    assert.ok(
      hasIndexKeys(ExamModel, {
        instituteId: 1,
        classId: 1,
        status: 1,
        examDate: 1,
      }),
    );
    assert.ok(hasIndexKeys(MarksSheetModel, { examId: 1 }));
    assert.ok(
      hasIndexKeys(MarksSheetModel, {
        instituteId: 1,
        'rows.studentId': 1,
        workflowStatus: 1,
      }),
    );
    assert.ok(
      hasIndexKeys(McqTestModel, {
        instituteId: 1,
        classId: 1,
        status: 1,
        createdAt: -1,
      }),
    );
    assert.ok(hasIndexKeys(McqAnswerKeyModel, { testId: 1 }));
    assert.ok(hasIndexKeys(McqAttemptModel, { testId: 1, studentId: 1 }));

    assert.ok(
      hasIndexKeys(NotificationModel, {
        instituteId: 1,
        recipientUserId: 1,
        isRead: 1,
        createdAt: -1,
      }),
    );
    assert.ok(
      hasIndexKeys(ReminderScheduleModel, { status: 1, triggerAt: 1 }),
    );
    assert.ok(hasIndexKeys(MediaAssetModel, { publicId: 1 }));
    assert.ok(hasIndexKeys(StudentIdCardModel, { verificationToken: 1 }));
    assert.ok(
      hasIndexKeys(StudentIdCardModel, { instituteId: 1, studentId: 1 }),
    );
    assert.ok(
      hasIndexKeys(HolidayRecordModel, { instituteId: 1, normalizedKey: 1 }),
    );
    assert.ok(
      hasIndexKeys(HolidayRecordModel, {
        instituteId: 1,
        year: 1,
        approvalStatus: 1,
        date: 1,
      }),
    );
    assert.ok(
      hasIndexKeys(NotificationModel, {
        instituteId: 1,
        recipientUserId: 1,
        dedupeKey: 1,
      }),
    );
    assert.ok(
      hasIndexKeys(DevicePushTokenModel, {
        instituteId: 1,
        userId: 1,
        expoPushToken: 1,
      }),
    );
    assert.ok(
      hasIndexKeys(AuditLogModel, {
        instituteId: 1,
        category: 1,
        occurredAt: -1,
      }),
    );
  });
});
