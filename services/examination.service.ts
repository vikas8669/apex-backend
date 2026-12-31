import type { AuthenticatedActor } from '../middleware/auth.middleware';
import { assertTeacherAssignedClassAndSubject } from '../middleware/rbac.middleware';
import { ClassBatchModel, EnrollmentModel } from '../models/academic.model';
import { ExamModel } from '../models/examination.model';
import { UserModel } from '../models/user.model';
import { AppError } from '../utils/app-error';
import { timeToMinutes } from '../utils/date-time';
import { parsePagination } from '../utils/pagination';
import { recordAuditLog } from './audit.service';
import type { RequestTraceContext } from './auth.service';

export async function createExamination(
  actor: AuthenticatedActor,
  input: {
    readonly title: string;
    readonly examType: string;
    readonly sessionId: string;
    readonly classId: string;
    readonly batchId?: string | null;
    readonly subjects: readonly {
      readonly subjectId: string;
      readonly subjectName: string;
      readonly subjectCode: string;
      readonly maxMarks: number;
      readonly passingMarks: number;
    }[];
    readonly durationMinutes: number;
    readonly examDate: string;
    readonly startTime: string;
    readonly endTime: string;
    readonly room: string;
    readonly instructions: string;
    readonly applicableStudentIds?: readonly string[];
    readonly examinerTeacherId?: string;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Only admins and teachers can create examinations.');
  }

  const startMins = timeToMinutes(input.startTime);
  const endMins = timeToMinutes(input.endTime);
  if (endMins <= startMins) {
    throw AppError.validation('Exam endTime must be after startTime.');
  }

  const classBatch = await ClassBatchModel.findOne({
    _id: input.classId,
    instituteId: actor.instituteId,
  }).lean();
  if (!classBatch) {
    throw AppError.notFound('Target class was not found.');
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds assignedSubjects')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: input.classId,
    });
    for (const sub of input.subjects) {
      assertTeacherAssignedClassAndSubject({
        assignedClassIds: teacher?.assignedClassIds ?? [],
        assignedSubjects: teacher?.assignedSubjects ?? [],
        targetClassId: input.classId,
        targetSubjectName: sub.subjectName,
      });
    }
  }

  for (const sub of input.subjects) {
    if (sub.passingMarks > sub.maxMarks) {
      throw AppError.validation(
        `Passing marks cannot exceed max marks for subject "${sub.subjectName}".`,
      );
    }
  }

  const sameDateExams = await ExamModel.find({
    instituteId: actor.instituteId,
    classId: input.classId,
    examDate: input.examDate,
    status: { $ne: 'CANCELLED' },
  })
    .select('startTime endTime batchId title')
    .lean();

  for (const existing of sameDateExams) {
    if (
      input.batchId &&
      existing.batchId &&
      input.batchId !== existing.batchId
    ) {
      continue;
    }
    const exStart = timeToMinutes(existing.startTime);
    const exEnd = timeToMinutes(existing.endTime);
    if (startMins < exEnd && exStart < endMins) {
      throw AppError.conflict(
        `Schedule conflicts with exam "${existing.title}" (${existing.startTime}-${existing.endTime}).`,
      );
    }
  }

  let examinerTeacherId = actor.userId;
  let examinerTeacherName = actor.fullName;
  if (actor.role === 'admin' && input.examinerTeacherId) {
    const examiner = await UserModel.findOne({
      _id: input.examinerTeacherId,
      instituteId: actor.instituteId,
    })
      .select('fullName')
      .lean();
    if (!examiner) {
      throw AppError.notFound('Assigned examiner teacher not found.');
    }
    examinerTeacherId = String(input.examinerTeacherId);
    examinerTeacherName = examiner.fullName;
  }

  let applicableStudentIds = input.applicableStudentIds
    ? [...input.applicableStudentIds]
    : [];
  if (applicableStudentIds.length === 0) {
    const enrollments = await EnrollmentModel.find({
      instituteId: actor.instituteId,
      classId: input.classId,
      ...(input.batchId ? { batchId: input.batchId } : {}),
      isActive: true,
    })
      .select('studentId')
      .lean();
    applicableStudentIds = enrollments.map((e) => e.studentId);
  }

  const totalMaxMarks = input.subjects.reduce((acc, s) => acc + s.maxMarks, 0);
  const totalPassingMarks = input.subjects.reduce(
    (acc, s) => acc + s.passingMarks,
    0,
  );

  const exam = await ExamModel.create({
    instituteId: actor.instituteId,
    title: input.title,
    examType: input.examType,
    sessionId: input.sessionId,
    classId: input.classId,
    classCode: classBatch.classCode,
    className: classBatch.className,
    batchId: input.batchId ?? null,
    batchName: input.batchId ? classBatch.batchName : null,
    subjects: [...input.subjects],
    totalMaxMarks,
    totalPassingMarks,
    durationMinutes: input.durationMinutes,
    examDate: input.examDate,
    startTime: input.startTime,
    endTime: input.endTime,
    room: input.room,
    instructions: input.instructions,
    applicableStudentIds,
    examinerTeacherId,
    examinerTeacherName,
    status: 'SCHEDULED',
    resultPublicationStatus: 'UNPUBLISHED',
    createdById: actor.userId,
  });

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'EXAM',
    action: 'EXAM_CREATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'Exam',
    targetEntityId: String(exam._id),
    nextState: {
      title: exam.title,
      classId: exam.classId,
      examDate: exam.examDate,
    },
    reason: 'Examination created and scheduled.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return exam;
}

export async function listExaminations(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  const { page, limit, skip } = parsePagination(query, { limit: 20 });
  const filter: Record<string, unknown> = { instituteId: actor.instituteId };

  if (typeof query.classId === 'string' && query.classId.length > 0) {
    filter.classId = query.classId;
  }
  if (typeof query.status === 'string' && query.status.length > 0) {
    filter.status = query.status;
  }

  if (actor.role === 'student') {
    const student = await UserModel.findById(actor.userId)
      .select('classId')
      .lean();
    filter.status = { $in: ['SCHEDULED', 'ONGOING', 'COMPLETED'] };
    filter.$or = [
      { applicableStudentIds: actor.userId },
      ...(student?.classId
        ? [{ classId: student.classId, applicableStudentIds: { $size: 0 } }]
        : []),
    ];
  } else if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    const childIds = parent?.linkedStudentIds ?? [];
    const children = await UserModel.find({
      _id: { $in: childIds },
      instituteId: actor.instituteId,
    })
      .select('classId')
      .lean();
    const childClassIds = children
      .map((c) => c.classId)
      .filter((id): id is string => Boolean(id));

    filter.status = { $in: ['SCHEDULED', 'ONGOING', 'COMPLETED'] };
    filter.$or = [
      { applicableStudentIds: { $in: childIds } },
      { classId: { $in: childClassIds }, applicableStudentIds: { $size: 0 } },
    ];
  } else if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    filter.$or = [
      { examinerTeacherId: actor.userId },
      { classId: { $in: teacher?.assignedClassIds ?? [] } },
    ];
  }

  const [items, totalItems] = await Promise.all([
    ExamModel.find(filter)
      .sort({ examDate: 1, startTime: 1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ExamModel.countDocuments(filter),
  ]);

  return { items, page, limit, totalItems };
}

export async function getExaminationById(
  actor: AuthenticatedActor,
  examId: string,
) {
  const exam = await ExamModel.findOne({
    _id: examId,
    instituteId: actor.instituteId,
  }).lean();

  if (!exam) {
    throw AppError.notFound('Examination not found.');
  }

  if (actor.role === 'student') {
    if (exam.status === 'DRAFT' || exam.status === 'CANCELLED') {
      throw AppError.forbidden('Unpublished examinations are not accessible.');
    }
    const student = await UserModel.findById(actor.userId)
      .select('classId')
      .lean();
    const eligible =
      exam.applicableStudentIds.includes(actor.userId) ||
      (exam.applicableStudentIds.length === 0 && student?.classId === exam.classId);
    if (!eligible) {
      throw AppError.forbidden('You are not eligible for this examination.');
    }
  } else if (actor.role === 'parent') {
    if (exam.status === 'DRAFT' || exam.status === 'CANCELLED') {
      throw AppError.forbidden('Unpublished examinations are not accessible.');
    }
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    const childIds = parent?.linkedStudentIds ?? [];
    const children = await UserModel.find({
      _id: { $in: childIds },
      instituteId: actor.instituteId,
    })
      .select('classId')
      .lean();
    const childClassIds = children
      .map((c) => c.classId)
      .filter((id): id is string => Boolean(id));
    const matchesChild =
      exam.applicableStudentIds.some((id) => childIds.includes(id)) ||
      (exam.applicableStudentIds.length === 0 && childClassIds.includes(exam.classId));
    if (!matchesChild) {
      throw AppError.forbidden('Examination does not apply to your linked children.');
    }
  } else if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    if (
      exam.examinerTeacherId !== actor.userId &&
      !(teacher?.assignedClassIds ?? []).includes(exam.classId)
    ) {
      throw AppError.forbidden('Teachers can only access exams for their assigned classes.');
    }
  }

  return exam;
}

export async function updateExaminationStatus(
  actor: AuthenticatedActor,
  examId: string,
  input: {
    readonly status: 'DRAFT' | 'SCHEDULED' | 'ONGOING' | 'COMPLETED' | 'CANCELLED';
    readonly reason?: string;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Unauthorized to change examination status.');
  }

  const existing = await ExamModel.findOne({
    _id: examId,
    instituteId: actor.instituteId,
  });
  if (!existing) {
    throw AppError.notFound('Examination not found.');
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    if (
      existing.examinerTeacherId !== actor.userId &&
      !(teacher?.assignedClassIds ?? []).includes(existing.classId)
    ) {
      throw AppError.forbidden('Teachers can only update exams for assigned classes.');
    }
  }

  const previousStatus = existing.status;
  const updated = await ExamModel.findOneAndUpdate(
    { _id: examId, instituteId: actor.instituteId },
    { $set: { status: input.status } },
    { new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'EXAM',
    action: 'EXAM_STATUS_UPDATED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'Exam',
    targetEntityId: examId,
    previousState: { status: previousStatus },
    nextState: { status: input.status },
    reason: input.reason ?? 'Examination status transitioned.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated;
}
