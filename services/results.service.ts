import type { AuthenticatedActor } from '../middleware/auth.middleware';
import { assertTeacherAssignedClassAndSubject } from '../middleware/rbac.middleware';
import {
  ExamModel,
  MarksSheetModel,
  type MarksSheetRowSubdoc,
} from '../models/examination.model';
import { McqAttemptModel } from '../models/mcq.model';
import { UserModel } from '../models/user.model';
import { AppError } from '../utils/app-error';
import { runInTransaction } from '../utils/transaction';
import { recordAuditLog } from './audit.service';
import type { RequestTraceContext } from './auth.service';

export function computeLetterGrade(percentage: number, passed: boolean): string {
  if (!passed) return 'F';
  if (percentage >= 90) return 'A+';
  if (percentage >= 80) return 'A';
  if (percentage >= 70) return 'B+';
  if (percentage >= 60) return 'B';
  if (percentage >= 50) return 'C';
  return 'D';
}

export interface ComputedStudentResultRow {
  readonly studentId: string;
  readonly studentName: string;
  readonly rollNumber: string;
  readonly batchId: string | null;
  readonly batchName: string | null;
  readonly entryStatus: 'SCORED' | 'ABSENT' | 'WITHHELD';
  readonly obtainedMarks: number;
  readonly totalMaxMarks: number;
  readonly totalPassingMarks: number;
  readonly percentage: number;
  readonly grade: string;
  readonly passed: boolean;
  readonly rank: number | null;
  readonly subjects: readonly {
    readonly subjectId: string;
    readonly subjectCode: string;
    readonly subjectName: string;
    readonly obtainedMarks: number;
    readonly maxMarks: number;
    readonly passingMarks: number;
    readonly passed: boolean;
  }[];
  readonly remark?: string;
}

export function computeRankedExamRows(
  rawRows: readonly MarksSheetRowSubdoc[],
): {
  readonly rows: readonly ComputedStudentResultRow[];
  readonly classAveragePercentage: number;
  readonly passCount: number;
  readonly failCount: number;
} {
  const precomputed = rawRows.map((row) => {
    const subjects = row.subjectMarks.map((s) => {
      const obtained = s.obtainedMarks ?? 0;
      return {
        subjectId: s.subjectId,
        subjectCode: s.subjectCode,
        subjectName: s.subjectName,
        obtainedMarks: obtained,
        maxMarks: s.maxMarks,
        passingMarks: s.passingMarks,
        passed: row.entryStatus === 'SCORED' && obtained >= s.passingMarks,
      };
    });

    const totalMaxMarks = subjects.reduce((acc, s) => acc + s.maxMarks, 0);
    const totalPassingMarks = subjects.reduce((acc, s) => acc + s.passingMarks, 0);
    const obtainedMarks =
      row.entryStatus === 'SCORED'
        ? subjects.reduce((acc, s) => acc + s.obtainedMarks, 0)
        : 0;
    const percentage =
      totalMaxMarks > 0
        ? Math.round((obtainedMarks / totalMaxMarks) * 10000) / 100
        : 0;
    const passed =
      row.entryStatus === 'SCORED' &&
      obtainedMarks >= totalPassingMarks &&
      subjects.every((s) => s.passed);

    return {
      studentId: row.studentId,
      studentName: row.studentName,
      rollNumber: row.rollNumber,
      batchId: row.batchId,
      batchName: row.batchName,
      entryStatus: row.entryStatus,
      obtainedMarks,
      totalMaxMarks,
      totalPassingMarks,
      percentage,
      grade: computeLetterGrade(percentage, passed),
      passed,
      subjects,
      remark: row.remark,
    };
  });

  // Sort copy for dense/competition ranking among SCORED students
  const scoredSorted = [...precomputed]
    .filter((r) => r.entryStatus === 'SCORED')
    .sort((a, b) => b.obtainedMarks - a.obtainedMarks || b.percentage - a.percentage);

  const rankByStudentId = new Map<string, number>();
  let currentRank = 0;
  let lastScore: number | null = null;
  scoredSorted.forEach((row, idx) => {
    if (lastScore === null || row.obtainedMarks < lastScore) {
      currentRank = idx + 1;
      lastScore = row.obtainedMarks;
    }
    rankByStudentId.set(row.studentId, currentRank);
  });

  const rows: ComputedStudentResultRow[] = precomputed.map((r) => ({
    ...r,
    rank: r.entryStatus === 'SCORED' ? (rankByStudentId.get(r.studentId) ?? null) : null,
  }));

  const scoredRows = rows.filter((r) => r.entryStatus === 'SCORED');
  const classAveragePercentage =
    scoredRows.length > 0
      ? Math.round(
          (scoredRows.reduce((s, r) => s + r.percentage, 0) / scoredRows.length) * 100,
        ) / 100
      : 0;
  const passCount = scoredRows.filter((r) => r.passed).length;
  const failCount = scoredRows.length - passCount;

  return {
    rows,
    classAveragePercentage,
    passCount,
    failCount,
  };
}

export async function saveMarksDraft(
  actor: AuthenticatedActor,
  examId: string,
  input: {
    readonly rows: readonly {
      readonly studentId: string;
      readonly entryStatus: 'SCORED' | 'ABSENT' | 'WITHHELD';
      readonly subjectMarks: readonly {
        readonly subjectId: string;
        readonly obtainedMarks: number | null;
      }[];
      readonly remark?: string;
    }[];
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Only admins and teachers can enter marks.');
  }

  const exam = await ExamModel.findOne({
    _id: examId,
    instituteId: actor.instituteId,
  }).lean();
  if (!exam) {
    throw AppError.notFound('Examination not found.');
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: exam.classId,
    });
  }

  const existingSheet = await MarksSheetModel.findOne({
    examId,
    instituteId: actor.instituteId,
  }).lean();
  if (
    existingSheet &&
    (existingSheet.workflowStatus === 'APPROVED' ||
      existingSheet.workflowStatus === 'PUBLISHED') &&
    actor.role !== 'admin'
  ) {
    throw AppError.conflict(
      'Approved or published marksheets are locked. Ask an administrator to return or unpublish.',
    );
  }

  const studentIds = input.rows.map((r) => r.studentId);
  const students = await UserModel.find({
    _id: { $in: studentIds },
    instituteId: actor.instituteId,
    role: 'student',
  })
    .select('fullName rollNumber batchId')
    .lean();
  const studentMap = new Map(students.map((s) => [String(s._id), s]));

  const subjectById = new Map(exam.subjects.map((s) => [s.subjectId, s]));

  const normalizedRows: MarksSheetRowSubdoc[] = input.rows.map((row) => {
    const student = studentMap.get(row.studentId);
    if (!student) {
      throw AppError.notFound(`Student "${row.studentId}" not found in institute.`);
    }

    const subjectMarks = row.subjectMarks.map((sm) => {
      const def = subjectById.get(sm.subjectId);
      if (!def) {
        throw AppError.validation(`Subject "${sm.subjectId}" does not belong to this exam.`);
      }
      if (
        sm.obtainedMarks !== null &&
        (sm.obtainedMarks < 0 || sm.obtainedMarks > def.maxMarks)
      ) {
        throw AppError.validation(
          `Obtained marks for ${def.subjectName} must be between 0 and ${def.maxMarks}.`,
        );
      }
      return {
        subjectId: def.subjectId,
        subjectName: def.subjectName,
        subjectCode: def.subjectCode,
        maxMarks: def.maxMarks,
        passingMarks: def.passingMarks,
        obtainedMarks: row.entryStatus === 'SCORED' ? sm.obtainedMarks : null,
      };
    });

    return {
      studentId: row.studentId,
      studentName: student.fullName,
      rollNumber: student.rollNumber ?? 'N/A',
      batchId: student.batchId ?? null,
      batchName: exam.batchName,
      entryStatus: row.entryStatus,
      subjectMarks,
      remark: row.remark,
    };
  });

  const updated = await MarksSheetModel.findOneAndUpdate(
    { examId, instituteId: actor.instituteId },
    {
      $set: {
        classId: exam.classId,
        batchId: exam.batchId,
        workflowStatus:
          existingSheet?.workflowStatus === 'RETURNED_FOR_CORRECTION'
            ? 'DRAFT'
            : (existingSheet?.workflowStatus ?? 'DRAFT'),
        rows: normalizedRows,
      },
    },
    { upsert: true, new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'MARKS',
    action: 'MARKS_DRAFT_SAVED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'MarksSheet',
    targetEntityId: String(updated._id),
    nextState: { examId, rowCount: normalizedRows.length },
    reason: 'Marks draft entered or updated.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated;
}

export async function submitMarksForReview(
  actor: AuthenticatedActor,
  examId: string,
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Unauthorized to submit marksheets.');
  }

  const sheet = await MarksSheetModel.findOne({
    examId,
    instituteId: actor.instituteId,
  });
  if (!sheet) {
    throw AppError.notFound('Marks sheet has not been created for this exam yet.');
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: sheet.classId,
    });
  }

  if (sheet.workflowStatus === 'PUBLISHED') {
    throw AppError.conflict('Marks sheet is already published.');
  }

  const updated = await MarksSheetModel.findOneAndUpdate(
    { _id: sheet._id, instituteId: actor.instituteId },
    {
      $set: {
        workflowStatus: 'SUBMITTED',
        submittedByTeacherId: actor.userId,
        submittedAt: new Date(),
      },
    },
    { new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'MARKS',
    action: 'MARKS_SUBMITTED_FOR_REVIEW',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'MarksSheet',
    targetEntityId: String(sheet._id),
    previousState: { workflowStatus: sheet.workflowStatus },
    nextState: { workflowStatus: 'SUBMITTED' },
    reason: 'Teacher submitted marksheet for admin verification.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated;
}

export async function reviewMarksSheet(
  actor: AuthenticatedActor,
  examId: string,
  input: {
    readonly action: 'APPROVE' | 'RETURN' | 'PUBLISH' | 'UNPUBLISH';
    readonly reason?: string;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can approve, return, or publish results.');
  }

  const sheet = await MarksSheetModel.findOne({
    examId,
    instituteId: actor.instituteId,
  });
  if (!sheet) {
    throw AppError.notFound('Marks sheet not found.');
  }

  if (
    (input.action === 'RETURN' || input.action === 'UNPUBLISH') &&
    (!input.reason || input.reason.trim().length < 3)
  ) {
    throw AppError.validation(`A reason is required to ${input.action.toLowerCase()} results.`);
  }

  const statusMap = {
    APPROVE: 'APPROVED',
    RETURN: 'RETURNED_FOR_CORRECTION',
    PUBLISH: 'PUBLISHED',
    UNPUBLISH: 'APPROVED',
  } as const;

  const examPubStatusMap = {
    APPROVE: 'DRAFT',
    RETURN: 'DRAFT',
    PUBLISH: 'PUBLISHED',
    UNPUBLISH: 'UNPUBLISHED',
  } as const;

  const nextStatus = statusMap[input.action];
  const nextExamPubStatus = examPubStatusMap[input.action];

  return runInTransaction(async (session) => {
    const updatedSheet = await MarksSheetModel.findOneAndUpdate(
      { _id: sheet._id, instituteId: actor.instituteId },
      {
        $set: {
          workflowStatus: nextStatus,
          reviewedByAdminId: actor.userId,
          reviewedAt: new Date(),
          returnReason: input.action === 'RETURN' ? (input.reason ?? null) : null,
          publishedAt: input.action === 'PUBLISH' ? new Date() : null,
        },
      },
      { new: true, ...(session ? { session } : {}) },
    ).lean();

    await ExamModel.updateOne(
      { _id: examId, instituteId: actor.instituteId },
      {
        $set: {
          resultPublicationStatus: nextExamPubStatus,
          ...(input.action === 'PUBLISH' ? { status: 'COMPLETED' } : {}),
        },
      },
      session ? { session } : undefined,
    );

    await recordAuditLog(
      {
        instituteId: actor.instituteId,
        category: 'MARKS',
        action: `MARKS_${input.action}`,
        actorId: actor.userId,
        actorName: actor.fullName,
        actorRole: actor.role,
        targetEntityType: 'MarksSheet',
        targetEntityId: String(sheet._id),
        previousState: { workflowStatus: sheet.workflowStatus },
        nextState: { workflowStatus: nextStatus },
        reason: input.reason ?? `Admin performed ${input.action} on marksheet.`,
        requestId: trace?.requestId,
        ipAddress: trace?.ipAddress,
      },
      session,
    );

    return updatedSheet;
  });
}

export async function updateMarksVisibility(
  actor: AuthenticatedActor,
  examId: string,
  visibility: {
    readonly showRankingsToStudents?: boolean;
    readonly showRankingsToParents?: boolean;
    readonly showClassAverageToStudentsAndParents?: boolean;
  },
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can change result visibility settings.');
  }

  const updateFields: Record<string, boolean> = {};
  if (visibility.showRankingsToStudents !== undefined) {
    updateFields['visibility.showRankingsToStudents'] = visibility.showRankingsToStudents;
  }
  if (visibility.showRankingsToParents !== undefined) {
    updateFields['visibility.showRankingsToParents'] = visibility.showRankingsToParents;
  }
  if (visibility.showClassAverageToStudentsAndParents !== undefined) {
    updateFields['visibility.showClassAverageToStudentsAndParents'] =
      visibility.showClassAverageToStudentsAndParents;
  }

  const updated = await MarksSheetModel.findOneAndUpdate(
    { examId, instituteId: actor.instituteId },
    { $set: updateFields },
    { new: true },
  ).lean();

  if (!updated) {
    throw AppError.notFound('Marks sheet not found.');
  }
  return updated;
}

export async function correctExamResults(
  actor: AuthenticatedActor,
  examId: string,
  input: {
    readonly correctionReason: string;
    readonly corrections: readonly {
      readonly studentId: string;
      readonly entryStatus?: 'SCORED' | 'ABSENT' | 'WITHHELD';
      readonly subjectMarks: readonly {
        readonly subjectId: string;
        readonly obtainedMarks: number | null;
      }[];
      readonly remark?: string;
    }[];
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can perform audited result corrections.');
  }

  const [exam, sheet] = await Promise.all([
    ExamModel.findOne({ _id: examId, instituteId: actor.instituteId }).lean(),
    MarksSheetModel.findOne({ examId, instituteId: actor.instituteId }).lean(),
  ]);

  if (!exam || !sheet) {
    throw AppError.notFound('Examination marksheet not found.');
  }

  const subjectById = new Map(exam.subjects.map((s) => [s.subjectId, s]));
  const correctionMap = new Map(input.corrections.map((c) => [c.studentId, c]));
  const auditDiffs: Record<string, unknown>[] = [];

  const updatedRows = sheet.rows.map((row) => {
    const corr = correctionMap.get(row.studentId);
    if (!corr) return row;

    const nextEntryStatus = corr.entryStatus ?? row.entryStatus;
    const patchBySubId = new Map(
      corr.subjectMarks.map((sm) => [sm.subjectId, sm.obtainedMarks]),
    );

    const updatedSubjectMarks = row.subjectMarks.map((sm) => {
      if (!patchBySubId.has(sm.subjectId)) return sm;
      const newVal = patchBySubId.get(sm.subjectId) ?? null;
      const def = subjectById.get(sm.subjectId);
      const maxAllowed = def?.maxMarks ?? sm.maxMarks;
      if (newVal !== null && (newVal < 0 || newVal > maxAllowed)) {
        throw AppError.validation(
          `Obtained marks for ${sm.subjectName} must be between 0 and ${maxAllowed}.`,
        );
      }
      auditDiffs.push({
        studentId: row.studentId,
        subjectId: sm.subjectId,
        previousMarks: sm.obtainedMarks,
        nextMarks: nextEntryStatus === 'SCORED' ? newVal : null,
      });
      return {
        ...sm,
        obtainedMarks: nextEntryStatus === 'SCORED' ? newVal : null,
      };
    });

    return {
      ...row,
      entryStatus: nextEntryStatus,
      subjectMarks: updatedSubjectMarks,
      remark: corr.remark ?? row.remark,
    };
  });

  if (auditDiffs.length === 0) {
    throw AppError.notFound('No matching student or subject rows were corrected.');
  }

  const updatedSheet = await MarksSheetModel.findOneAndUpdate(
    { _id: sheet._id, instituteId: actor.instituteId },
    {
      $set: {
        rows: updatedRows,
        reviewedByAdminId: actor.userId,
        reviewedAt: new Date(),
      },
    },
    { new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'MARKS',
    action: 'MARKS_RESULT_CORRECTED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'MarksSheet',
    targetEntityId: String(sheet._id),
    previousState: { diffs: auditDiffs.map((d) => ({ studentId: d.studentId, subjectId: d.subjectId, marks: d.previousMarks })) },
    nextState: { diffs: auditDiffs.map((d) => ({ studentId: d.studentId, subjectId: d.subjectId, marks: d.nextMarks })) },
    reason: input.correctionReason,
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updatedSheet;
}

export async function getExamResults(
  actor: AuthenticatedActor,
  examId: string,
) {
  const [exam, sheet] = await Promise.all([
    ExamModel.findOne({ _id: examId, instituteId: actor.instituteId }).lean(),
    MarksSheetModel.findOne({ examId, instituteId: actor.instituteId }).lean(),
  ]);

  if (!exam || !sheet) {
    throw AppError.notFound('Examination results were not found.');
  }

  const computed = computeRankedExamRows(sheet.rows);

  if (actor.role === 'student') {
    if (sheet.workflowStatus !== 'PUBLISHED') {
      throw AppError.forbidden('Results for this examination are not published yet.');
    }
    const ownRow = computed.rows.find((r) => r.studentId === actor.userId);
    if (!ownRow) {
      throw AppError.notFound('No result entry exists for your account.');
    }
    const sanitizedRow = sheet.visibility.showRankingsToStudents
      ? ownRow
      : { ...ownRow, rank: null };
    return {
      examId,
      examTitle: exam.title,
      publishedAt: sheet.publishedAt,
      classAveragePercentage: sheet.visibility.showClassAverageToStudentsAndParents
        ? computed.classAveragePercentage
        : null,
      rows: [sanitizedRow],
    };
  }

  if (actor.role === 'parent') {
    if (sheet.workflowStatus !== 'PUBLISHED') {
      throw AppError.forbidden('Results for this examination are not published yet.');
    }
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    const linkedIds = new Set(parent?.linkedStudentIds ?? []);
    const childRows = computed.rows
      .filter((r) => linkedIds.has(r.studentId))
      .map((r) =>
        sheet.visibility.showRankingsToParents ? r : { ...r, rank: null },
      );

    if (childRows.length === 0) {
      throw AppError.forbidden('No published results for your linked children in this exam.');
    }
    return {
      examId,
      examTitle: exam.title,
      publishedAt: sheet.publishedAt,
      classAveragePercentage: sheet.visibility.showClassAverageToStudentsAndParents
        ? computed.classAveragePercentage
        : null,
      rows: childRows,
    };
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: exam.classId,
    });
  }

  return {
    examId,
    examTitle: exam.title,
    workflowStatus: sheet.workflowStatus,
    publishedAt: sheet.publishedAt,
    classAveragePercentage: computed.classAveragePercentage,
    passCount: computed.passCount,
    failCount: computed.failCount,
    visibility: sheet.visibility,
    rows: computed.rows,
  };
}

export async function getStudentResults(
  actor: AuthenticatedActor,
  studentId: string,
) {
  const student = await UserModel.findOne({
    _id: studentId,
    instituteId: actor.instituteId,
    role: 'student',
  })
    .select('fullName rollNumber classId')
    .lean();

  if (!student) {
    throw AppError.notFound('Student not found.');
  }

  if (actor.role === 'student' && actor.userId !== studentId) {
    throw AppError.forbidden('Students can only view their own results.');
  }
  if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    if (!parent?.linkedStudentIds.includes(studentId)) {
      throw AppError.forbidden('Parents can only view published results for linked children.');
    }
  }
  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    if (!student.classId || !teacher?.assignedClassIds.includes(student.classId)) {
      throw AppError.forbidden('Teachers can only view results for assigned classes.');
    }
  }

  const sheetFilter: Record<string, unknown> = {
    instituteId: actor.instituteId,
    'rows.studentId': studentId,
  };
  if (actor.role === 'student' || actor.role === 'parent') {
    sheetFilter.workflowStatus = 'PUBLISHED';
  }

  const sheets = await MarksSheetModel.find(sheetFilter)
    .sort({ publishedAt: -1, createdAt: -1 })
    .lean();

  const examIds = sheets.map((s) => s.examId);
  const exams = await ExamModel.find({ _id: { $in: examIds } })
    .select('title examDate className examType')
    .lean();
  const examById = new Map(exams.map((e) => [String(e._id), e]));

  const examResults = sheets
    .map((sheet) => {
      const computed = computeRankedExamRows(sheet.rows);
      const row = computed.rows.find((r) => r.studentId === studentId);
      if (!row) return null;
      const exam = examById.get(sheet.examId);

      const showRank =
        actor.role === 'admin' || actor.role === 'teacher'
          ? true
          : actor.role === 'student'
            ? sheet.visibility.showRankingsToStudents
            : sheet.visibility.showRankingsToParents;

      return {
        examId: sheet.examId,
        examTitle: exam?.title ?? 'Examination',
        examDate: exam?.examDate ?? null,
        examType: exam?.examType ?? null,
        workflowStatus: sheet.workflowStatus,
        publishedAt: sheet.publishedAt,
        obtainedMarks: row.obtainedMarks,
        totalMaxMarks: row.totalMaxMarks,
        totalPassingMarks: row.totalPassingMarks,
        percentage: row.percentage,
        grade: row.grade,
        passed: row.passed,
        rank: showRank ? row.rank : null,
        subjects: row.subjects,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const mcqAttempts = await McqAttemptModel.find({
    instituteId: actor.instituteId,
    studentId,
    status: 'SUBMITTED',
  })
    .select('testId variantCode obtainedMarks variantMaxMarks variantPassingMarks percentage passed submittedAt')
    .sort({ submittedAt: -1 })
    .lean();

  return {
    studentId,
    studentName: student.fullName,
    rollNumber: student.rollNumber ?? null,
    examResults,
    mcqResults: mcqAttempts,
  };
}
