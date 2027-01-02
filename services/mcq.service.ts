import mongoose from 'mongoose';
import type { AuthenticatedActor } from '../middleware/auth.middleware';
import { assertTeacherAssignedClassAndSubject } from '../middleware/rbac.middleware';
import { ClassBatchModel, EnrollmentModel } from '../models/academic.model';
import {
  McqAnswerKeyModel,
  McqAttemptModel,
  McqTestModel,
  type McqQuestionPromptSubdoc,
} from '../models/mcq.model';
import { UserModel } from '../models/user.model';
import { AppError } from '../utils/app-error';
import { generateCryptoSeed } from '../utils/crypto';
import { parsePagination } from '../utils/pagination';
import { runInTransaction } from '../utils/transaction';
import { recordAuditLog } from './audit.service';
import type { RequestTraceContext } from './auth.service';

export interface McqQuestionInput {
  readonly id?: string;
  readonly prompt: string;
  readonly marks: number;
  readonly options: readonly {
    readonly optionId?: string;
    readonly text: string;
  }[];
  readonly correctOptionIndex?: number;
  readonly correctOptionId?: string;
  readonly explanation?: string;
}

export interface PresentedMcqQuestion {
  readonly questionId: string;
  readonly sequenceNumber: number;
  readonly prompt: string;
  readonly marks: number;
  readonly options: readonly {
    readonly optionId: string;
    readonly displayLabel: 'A' | 'B' | 'C' | 'D';
    readonly text: string;
  }[];
}

const OPTION_LABELS: readonly ('A' | 'B' | 'C' | 'D')[] = ['A', 'B', 'C', 'D'];
const TIMER_NETWORK_GRACE_MS = 15_000;

export function createSeededPrng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleWithSeed<T>(items: readonly T[], seed: number): T[] {
  const result = [...items];
  const nextRand = createSeededPrng(seed);
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = result[i]!;
    result[i] = result[j]!;
    result[j] = tmp;
  }
  return result;
}

export function parseRollNumberParity(
  rollNumber?: string | null,
): 'ODD' | 'EVEN' | null {
  if (!rollNumber) return null;
  const trimmed = rollNumber.trim();
  if (!trimmed) return null;
  const match = /(\d+)\D*$/.exec(trimmed);
  if (!match?.[1]) return null;
  const numeric = Number.parseInt(match[1], 10);
  if (!Number.isFinite(numeric)) return null;
  return numeric % 2 === 1 ? 'ODD' : 'EVEN';
}

/**
 * Generates Roll-Number-wise Set A (Odd Roll Nos) & Set B (Even Roll Nos)
 * ordering using ALL questions in the test (never removes or halves questions):
 * - Set A (Odd Roll): Odd-positioned questions (Q1, Q3, Q5...) followed by Even-positioned (Q2, Q4, Q6...).
 * - Set B (Even Roll): Even-positioned questions (Q2, Q4, Q6...) followed by Odd-positioned (Q1, Q3, Q5...).
 */
export function splitOddEvenBalancedSets(
  questions: readonly McqQuestionPromptSubdoc[],
): {
  readonly setA: readonly McqQuestionPromptSubdoc[];
  readonly setB: readonly McqQuestionPromptSubdoc[];
  readonly setAMarks: number;
  readonly setBMarks: number;
} {
  const oddIndexed: McqQuestionPromptSubdoc[] = [];
  const evenIndexed: McqQuestionPromptSubdoc[] = [];

  questions.forEach((q, idx) => {
    if (idx % 2 === 0) {
      oddIndexed.push(q);
    } else {
      evenIndexed.push(q);
    }
  });

  const setA = [...oddIndexed, ...evenIndexed];
  const setB = [...evenIndexed, ...oddIndexed];
  const fullMarks = questions.reduce((s, q) => s + q.marks, 0);

  return {
    setA,
    setB,
    setAMarks: fullMarks,
    setBMarks: fullMarks,
  };
}

export function buildPresentedMcqQuestions(params: {
  readonly questions: readonly McqQuestionPromptSubdoc[];
  readonly questionOrderMode: 'SEQUENTIAL' | 'RANDOM' | 'ODD_EVEN';
  readonly shuffleOptions: boolean;
  readonly preferredOddEvenSet?: 'SET_A' | 'SET_B';
  readonly seed: number;
}): {
  readonly variantCode: 'FULL' | 'SET_A' | 'SET_B';
  readonly presentedQuestions: readonly PresentedMcqQuestion[];
  readonly variantMaxMarks: number;
} {
  let variantCode: 'FULL' | 'SET_A' | 'SET_B' = 'FULL';
  let chosen: readonly McqQuestionPromptSubdoc[] = params.questions;

  if (params.questionOrderMode === 'RANDOM') {
    chosen = shuffleWithSeed(params.questions, params.seed);
  } else if (params.questionOrderMode === 'ODD_EVEN' && params.questions.length > 1) {
    const { setA, setB } = splitOddEvenBalancedSets(params.questions);
    const chosenVariant = params.preferredOddEvenSet ?? 'SET_A';
    variantCode = chosenVariant;
    chosen = chosenVariant === 'SET_A' ? setA : setB;
  }

  const presentedQuestions: PresentedMcqQuestion[] = chosen.map((q, qIdx) => {
    const orderedOptions = params.shuffleOptions
      ? shuffleWithSeed(q.options, params.seed + qIdx + 17)
      : [...q.options];

    return {
      questionId: q.id,
      sequenceNumber: qIdx + 1,
      prompt: q.prompt,
      marks: q.marks,
      options: orderedOptions.map((opt, optIdx) => ({
        optionId: opt.optionId,
        displayLabel: OPTION_LABELS[optIdx] ?? 'A',
        text: opt.text,
      })),
    };
  });

  const variantMaxMarks = presentedQuestions.reduce((acc, q) => acc + q.marks, 0);

  return {
    variantCode,
    presentedQuestions,
    variantMaxMarks,
  };
}

function normalizeQuestionsAndKeys(
  rawQuestions: readonly McqQuestionInput[],
): {
  readonly prompts: McqQuestionPromptSubdoc[];
  readonly keys: Record<string, string>;
  readonly explanations: Record<string, string>;
  readonly totalMaxMarks: number;
} {
  const prompts: McqQuestionPromptSubdoc[] = [];
  const keys: Record<string, string> = {};
  const explanations: Record<string, string> = {};
  let totalMaxMarks = 0;

  rawQuestions.forEach((rawQ, idx) => {
    const questionId = rawQ.id?.trim() || `q-${idx + 1}`;
    const normalizedOptions = rawQ.options.map((opt, optIdx) => ({
      optionId: opt.optionId?.trim() || `${questionId}-opt-${optIdx + 1}`,
      text: opt.text,
    }));

    let correctOptionId: string | undefined;
    if (rawQ.correctOptionId) {
      const matched = normalizedOptions.find(
        (o) => o.optionId === rawQ.correctOptionId,
      );
      if (!matched) {
        throw AppError.validation(
          `correctOptionId does not match any option in question ${idx + 1}.`,
        );
      }
      correctOptionId = matched.optionId;
    } else if (
      rawQ.correctOptionIndex !== undefined &&
      normalizedOptions[rawQ.correctOptionIndex]
    ) {
      correctOptionId = normalizedOptions[rawQ.correctOptionIndex]!.optionId;
    }

    if (!correctOptionId) {
      throw AppError.validation(
        `Question ${idx + 1} must select one valid correct option (A, B, C, or D).`,
      );
    }

    prompts.push({
      id: questionId,
      prompt: rawQ.prompt,
      marks: rawQ.marks,
      options: normalizedOptions,
    });
    keys[questionId] = correctOptionId;
    const trimmedExplanation = rawQ.explanation?.trim();
    if (trimmedExplanation) {
      explanations[questionId] = trimmedExplanation;
    }
    totalMaxMarks += rawQ.marks;
  });

  return { prompts, keys, explanations, totalMaxMarks };
}

export async function createMcqTest(
  actor: AuthenticatedActor,
  input: {
    readonly title: string;
    readonly subjectId?: string;
    readonly subjectName: string;
    readonly subjectCode?: string;
    readonly classId: string;
    readonly batchId?: string | null;
    readonly instructions: string;
    readonly durationMinutes: number;
    readonly targetQuestionCount?: number;
    readonly passingMarks: number;
    readonly negativeMarkingEnabled?: boolean;
    readonly negativeMarksPerWrong?: number;
    readonly questionOrderMode: 'SEQUENTIAL' | 'RANDOM' | 'ODD_EVEN';
    readonly shuffleOptions: boolean;
    readonly status: 'DRAFT' | 'SCHEDULED' | 'PUBLISHED';
    readonly scheduledDate?: string | null;
    readonly scheduledStartTime?: string | null;
    readonly eligibleStudentIds?: readonly string[];
    readonly questions: readonly McqQuestionInput[];
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Only admins and authorized teachers can create MCQ tests.');
  }

  const classBatch = await ClassBatchModel.findOne({
    _id: input.classId,
    instituteId: actor.instituteId,
  }).lean();
  if (!classBatch) {
    throw AppError.notFound('Class was not found.');
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds assignedSubjects')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      assignedSubjects: teacher?.assignedSubjects ?? [],
      targetClassId: input.classId,
      targetSubjectName: input.subjectName,
    });
  }

  const { prompts, keys, explanations, totalMaxMarks } = normalizeQuestionsAndKeys(
    input.questions,
  );
  if (input.passingMarks > totalMaxMarks) {
    throw AppError.validation('passingMarks cannot exceed total test marks.');
  }

  const eligibleStudentIds =
    input.eligibleStudentIds && input.eligibleStudentIds.length > 0
      ? [...input.eligibleStudentIds]
      : input.batchId
        ? (
            await EnrollmentModel.find({
              instituteId: actor.instituteId,
              classId: input.classId,
              batchId: input.batchId,
              isActive: true,
            })
              .select('studentId')
              .lean()
          ).map((e) => e.studentId)
        : [];

  const created = await runInTransaction(async (session) => {
    const testPayload = {
      instituteId: actor.instituteId,
      title: input.title,
      subjectId: input.subjectId ?? input.subjectName.toUpperCase(),
      subjectName: input.subjectName,
      subjectCode: (input.subjectCode ?? input.subjectName.slice(0, 6)).toUpperCase(),
      classId: input.classId,
      classCode: classBatch.classCode,
      className: classBatch.className,
      batchId: input.batchId ?? null,
      batchName: input.batchId ? classBatch.batchName : null,
      instructions: input.instructions,
      durationMinutes: input.durationMinutes,
      targetQuestionCount: input.targetQuestionCount ?? prompts.length,
      totalMaxMarks,
      passingMarks: input.passingMarks,
      negativeMarkingEnabled: Boolean(input.negativeMarkingEnabled),
      negativeMarksPerWrong: input.negativeMarkingEnabled
        ? (input.negativeMarksPerWrong ?? 0)
        : 0,
      questionOrderMode: input.questionOrderMode,
      shuffleOptions: input.shuffleOptions,
      status: input.status,
      scheduledDate: input.scheduledDate ?? null,
      scheduledStartTime: input.scheduledStartTime ?? null,
      publishedAt: input.status === 'PUBLISHED' ? new Date() : null,
      eligibleStudentIds,
      createdById: actor.userId,
      createdByName: actor.fullName,
      createdByRole: actor.role === 'admin' ? ('admin' as const) : ('teacher' as const),
      questions: prompts,
    };

    const testDoc = session
      ? (await McqTestModel.create([testPayload], { session }))[0]!
      : await McqTestModel.create(testPayload);

    const keyPayload = {
      instituteId: actor.instituteId,
      testId: String(testDoc._id),
      keys,
      explanations,
      updatedById: actor.userId,
    };

    if (session) {
      await McqAnswerKeyModel.create([keyPayload], { session });
    } else {
      await McqAnswerKeyModel.create(keyPayload);
    }

    await recordAuditLog(
      {
        instituteId: actor.instituteId,
        category: 'EXAM',
        action: 'MCQ_TEST_CREATED',
        actorId: actor.userId,
        actorName: actor.fullName,
        actorRole: actor.role,
        targetEntityType: 'McqTest',
        targetEntityId: String(testDoc._id),
        nextState: {
          title: testDoc.title,
          status: testDoc.status,
          questionOrderMode: testDoc.questionOrderMode,
        },
        reason: 'Objective MCQ test created with separated answer key.',
        requestId: trace?.requestId,
        ipAddress: trace?.ipAddress,
      },
      session,
    );

    return testDoc;
  });

  // Never include answer keys in response
  return created;
}

export async function updateMcqTest(
  actor: AuthenticatedActor,
  testId: string,
  input: Partial<Parameters<typeof createMcqTest>[1]>,
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Only authorized staff can update MCQ tests.');
  }

  const existing = await McqTestModel.findOne({
    _id: testId,
    instituteId: actor.instituteId,
  });
  if (!existing) {
    throw AppError.notFound('MCQ test was not found.');
  }
  if (actor.role === 'teacher' && existing.createdById !== actor.userId) {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: existing.classId,
    });
  }
  if (existing.status === 'COMPLETED') {
    throw AppError.conflict('Completed MCQ tests cannot be edited.');
  }

  const updateFields: Record<string, unknown> = {};
  if (input.title !== undefined) updateFields.title = input.title;
  if (input.instructions !== undefined) updateFields.instructions = input.instructions;
  if (input.durationMinutes !== undefined) {
    updateFields.durationMinutes = input.durationMinutes;
  }
  if (input.questionOrderMode !== undefined) {
    updateFields.questionOrderMode = input.questionOrderMode;
  }
  if (input.shuffleOptions !== undefined) {
    updateFields.shuffleOptions = input.shuffleOptions;
  }
  if (input.passingMarks !== undefined) {
    updateFields.passingMarks = input.passingMarks;
  }
  if (input.scheduledDate !== undefined) {
    updateFields.scheduledDate = input.scheduledDate;
  }
  if (input.scheduledStartTime !== undefined) {
    updateFields.scheduledStartTime = input.scheduledStartTime;
  }
  if (input.subjectName !== undefined) {
    updateFields.subjectName = input.subjectName;
    updateFields.subjectId =
      input.subjectId ?? input.subjectName.toUpperCase();
    updateFields.subjectCode = (
      input.subjectCode ?? input.subjectName.slice(0, 6)
    ).toUpperCase();
  } else {
    if (input.subjectId !== undefined) updateFields.subjectId = input.subjectId;
    if (input.subjectCode !== undefined) updateFields.subjectCode = input.subjectCode;
  }
  if (input.classId !== undefined && input.classId !== existing.classId) {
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
        assignedSubjects: teacher?.assignedSubjects ?? [],
        targetClassId: input.classId,
        targetSubjectName: input.subjectName ?? existing.subjectName,
      });
    }
    updateFields.classId = input.classId;
    updateFields.classCode = classBatch.classCode;
    updateFields.className = classBatch.className;
    if (input.batchId !== undefined) {
      updateFields.batchId = input.batchId ?? null;
      updateFields.batchName = input.batchId ? classBatch.batchName : null;
    }
  } else if (input.batchId !== undefined) {
    updateFields.batchId = input.batchId ?? null;
  }
  if (input.status !== undefined && input.status !== existing.status) {
    if (input.status === 'DRAFT' && existing.status !== 'DRAFT') {
      const submittedCount = await McqAttemptModel.countDocuments({
        testId,
        instituteId: actor.instituteId,
        status: 'SUBMITTED',
      });
      if (submittedCount > 0) {
        throw AppError.conflict(
          'Cannot move MCQ test back to Draft once students have submitted attempts.',
        );
      }
      updateFields.status = 'DRAFT';
    }
  }
  if (input.negativeMarkingEnabled !== undefined) {
    updateFields.negativeMarkingEnabled = input.negativeMarkingEnabled;
  }
  if (input.negativeMarksPerWrong !== undefined) {
    updateFields.negativeMarksPerWrong = input.negativeMarksPerWrong;
  }

  let normalized: ReturnType<typeof normalizeQuestionsAndKeys> | null = null;
  if (input.questions && input.questions.length > 0) {
    normalized = normalizeQuestionsAndKeys(input.questions);
    updateFields.questions = normalized.prompts;
    updateFields.totalMaxMarks = normalized.totalMaxMarks;
    updateFields.targetQuestionCount =
      input.targetQuestionCount ?? normalized.prompts.length;
  }

  const nextTotalMax =
    (updateFields.totalMaxMarks as number | undefined) ?? existing.totalMaxMarks;
  const nextPassing =
    (updateFields.passingMarks as number | undefined) ?? existing.passingMarks;
  if (nextPassing > nextTotalMax) {
    throw AppError.validation('passingMarks cannot exceed total test marks.');
  }

  return runInTransaction(async (session) => {
    const updated = await McqTestModel.findOneAndUpdate(
      { _id: testId, instituteId: actor.instituteId },
      { $set: updateFields },
      { new: true, ...(session ? { session } : {}) },
    ).lean();

    if (normalized) {
      await McqAnswerKeyModel.findOneAndUpdate(
        { testId, instituteId: actor.instituteId },
        {
          $set: {
            keys: normalized.keys,
            explanations: normalized.explanations,
            updatedById: actor.userId,
          },
        },
        { upsert: true, ...(session ? { session } : {}) },
      );
    }

    await recordAuditLog(
      {
        instituteId: actor.instituteId,
        category: 'EXAM',
        action: 'MCQ_TEST_UPDATED',
        actorId: actor.userId,
        actorName: actor.fullName,
        actorRole: actor.role,
        targetEntityType: 'McqTest',
        targetEntityId: testId,
        reason: 'MCQ test metadata or questions updated.',
        requestId: trace?.requestId,
        ipAddress: trace?.ipAddress,
      },
      session,
    );

    return updated;
  });
}

export async function publishOrCompleteMcqTest(
  actor: AuthenticatedActor,
  testId: string,
  action: 'PUBLISH' | 'SCHEDULE' | 'COMPLETE',
  params?: {
    readonly scheduledDate?: string | null;
    readonly scheduledStartTime?: string | null;
  },
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Only authorized staff can change test publication status.');
  }

  const existing = await McqTestModel.findOne({
    _id: testId,
    instituteId: actor.instituteId,
  });
  if (!existing) {
    throw AppError.notFound('MCQ test was not found.');
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: existing.classId,
    });
  }

  if (existing.questions.length === 0) {
    throw AppError.validation('Cannot publish a test with zero MCQ questions.');
  }

  const nextStatus =
    action === 'COMPLETE'
      ? 'COMPLETED'
      : action === 'SCHEDULE'
        ? 'SCHEDULED'
        : 'PUBLISHED';

  const updated = await McqTestModel.findOneAndUpdate(
    { _id: testId, instituteId: actor.instituteId },
    {
      $set: {
        status: nextStatus,
        ...(nextStatus === 'PUBLISHED' ? { publishedAt: new Date() } : {}),
        ...(params?.scheduledDate !== undefined
          ? { scheduledDate: params.scheduledDate }
          : {}),
        ...(params?.scheduledStartTime !== undefined
          ? { scheduledStartTime: params.scheduledStartTime }
          : {}),
      },
    },
    { new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'EXAM',
    action: `MCQ_TEST_${action}`,
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'McqTest',
    targetEntityId: testId,
    previousState: { status: existing.status },
    nextState: { status: nextStatus },
    reason: `MCQ test transitioned to ${nextStatus}.`,
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated;
}

export async function listMcqTests(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  const { page, limit, skip } = parsePagination(query);
  const filter: Record<string, unknown> = { instituteId: actor.instituteId };

  if (typeof query.classId === 'string' && query.classId.length > 0) {
    filter.classId = query.classId;
  }

  if (actor.role === 'student') {
    const [student, activeEnrollments, submittedAttempts] = await Promise.all([
      UserModel.findById(actor.userId).select('classId batchId').lean(),
      EnrollmentModel.find({
        instituteId: actor.instituteId,
        studentId: actor.userId,
        isActive: true,
      })
        .select('classId batchId')
        .lean(),
      mongoose.connection.readyState === 1
        ? McqAttemptModel.find({
            instituteId: actor.instituteId,
            studentId: actor.userId,
            status: 'SUBMITTED',
            studentHistoryDeletedAt: null,
          })
            .select('testId')
            .lean()
        : Promise.resolve([]),
    ]);
    const classSet = new Set<string>(
      activeEnrollments.map((e) => e.classId).filter(Boolean),
    );
    if (student?.classId) classSet.add(student.classId);
    const classIds = Array.from(classSet);
    const submittedCompletedTestIds = submittedAttempts
      .map((a) => a.testId)
      .filter(Boolean);

    // Students NEVER see DRAFT, SCHEDULED, or unsubmitted COMPLETED tests!
    const eligibilityClauses = [
      { eligibleStudentIds: actor.userId },
      ...(classIds.length > 0
        ? [{ classId: { $in: classIds }, eligibleStudentIds: { $size: 0 } }]
        : []),
    ];

    filter.$or = [
      {
        status: 'PUBLISHED',
        $or: eligibilityClauses,
      },
      ...(submittedCompletedTestIds.length > 0
        ? [{ _id: { $in: submittedCompletedTestIds }, status: 'COMPLETED' }]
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

    filter.status = { $in: ['PUBLISHED', 'COMPLETED'] };
    filter.$or = [
      { eligibleStudentIds: { $in: childIds } },
      { classId: { $in: childClassIds }, eligibleStudentIds: { $size: 0 } },
    ];
  } else {
    if (typeof query.status === 'string' && query.status.length > 0) {
      filter.status = query.status;
    }
    if (actor.role === 'teacher') {
      const teacher = await UserModel.findById(actor.userId)
        .select('assignedClassIds')
        .lean();
      filter.$or = [
        { createdById: actor.userId },
        { classId: { $in: teacher?.assignedClassIds ?? [] } },
      ];
    }
  }

  const [items, totalItems] = await Promise.all([
    McqTestModel.find(filter)
      .select('-questions')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    McqTestModel.countDocuments(filter),
  ]);

  if (actor.role === 'student' && items.length > 0) {
    const attempts = await McqAttemptModel.find({
      instituteId: actor.instituteId,
      studentId: actor.userId,
      testId: { $in: items.map((t) => String(t._id)) },
    })
      .select(
        'testId status variantCode obtainedMarks variantMaxMarks variantPassingMarks percentage passed submittedAt studentHistoryDeletedAt',
      )
      .lean();

    const byTestId = new Map(attempts.map((a) => [a.testId, a]));
    const enriched = items.map((t) => {
      const attempt = byTestId.get(String(t._id));
      return {
        ...t,
        myAttempt: attempt
          ? {
              ...attempt,
              historyDeletedByStudent: Boolean(attempt.studentHistoryDeletedAt),
            }
          : null,
      };
    });
    return { items: enriched, page, limit, totalItems };
  }

  return { items, page, limit, totalItems };
}

export async function getMcqTestDetail(
  actor: AuthenticatedActor,
  testId: string,
) {
  const test = await McqTestModel.findOne({
    _id: testId,
    instituteId: actor.instituteId,
  }).lean();

  if (!test) {
    throw AppError.notFound('MCQ test was not found.');
  }

  if (actor.role === 'student') {
    if (test.status !== 'PUBLISHED') {
      throw AppError.forbidden('Only published MCQ tests are accessible to students.');
    }
    const [student, activeEnrollments] = await Promise.all([
      UserModel.findById(actor.userId).select('classId').lean(),
      EnrollmentModel.find({
        instituteId: actor.instituteId,
        studentId: actor.userId,
        classId: test.classId,
        isActive: true,
      })
        .select('classId')
        .lean(),
    ]);
    const inTargetClass =
      student?.classId === test.classId || activeEnrollments.length > 0;
    const eligible =
      test.eligibleStudentIds.includes(actor.userId) ||
      (test.eligibleStudentIds.length === 0 && inTargetClass);
    if (!eligible) {
      throw AppError.forbidden('You are not eligible for this MCQ test.');
    }
    // Return metadata summary without exposing raw question pool before starting attempt
    const { questions: _omitted, ...summary } = test;
    return {
      ...summary,
      questionCount: test.questions.length,
    };
  }

  if (actor.role === 'parent') {
    if (test.status !== 'PUBLISHED' && test.status !== 'COMPLETED') {
      throw AppError.forbidden('Unpublished tests are not accessible.');
    }
    const { questions: _omitted, ...summary } = test;
    return {
      ...summary,
      questionCount: test.questions.length,
    };
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    if (
      test.createdById !== actor.userId &&
      !(teacher?.assignedClassIds ?? []).includes(test.classId)
    ) {
      throw AppError.forbidden('Teachers can only inspect tests for assigned classes.');
    }
  }

  const answerKeyDoc = await McqAnswerKeyModel.findOne({
    testId,
    instituteId: actor.instituteId,
  })
    .select('+keys +explanations')
    .lean();

  return {
    ...test,
    answerKeys: answerKeyDoc?.keys ?? {},
    explanations: answerKeyDoc?.explanations ?? {},
  };
}

async function finalizeMcqEvaluation(params: {
  readonly instituteId: string;
  readonly testId: string;
  readonly attemptId: string;
  readonly studentId: string;
  readonly answers: Readonly<Record<string, string>>;
  readonly autoSubmitted: boolean;
  readonly startedAt: Date;
  readonly expiresAt: Date;
  readonly variantPassingMarks: number;
  readonly variantMaxMarks: number;
  readonly negativeMarkingEnabled?: boolean;
  readonly negativeMarksPerWrong?: number;
  readonly presentedQuestions: readonly PresentedMcqQuestion[];
}) {
  const [answerKeyDoc, testMeta] = await Promise.all([
    McqAnswerKeyModel.findOne({
      testId: params.testId,
      instituteId: params.instituteId,
    })
      .select('+keys')
      .lean(),
    params.negativeMarkingEnabled === undefined
      ? McqTestModel.findById(params.testId)
          .select('negativeMarkingEnabled negativeMarksPerWrong')
          .lean()
      : Promise.resolve(null),
  ]);

  if (!answerKeyDoc) {
    throw new Error('MCQ answer key record is missing for evaluation.');
  }

  const negativeEnabled =
    params.negativeMarkingEnabled ?? Boolean(testMeta?.negativeMarkingEnabled);
  const negativePenalty =
    params.negativeMarksPerWrong ?? testMeta?.negativeMarksPerWrong ?? 0;

  let correctCount = 0;
  let incorrectCount = 0;
  let unansweredCount = 0;
  let rawMarks = 0;

  for (const question of params.presentedQuestions) {
    const selectedOptionId = params.answers[question.questionId];
    if (!selectedOptionId) {
      unansweredCount += 1;
      continue;
    }
    const expectedOptionId = answerKeyDoc.keys[question.questionId];
    if (expectedOptionId && selectedOptionId === expectedOptionId) {
      correctCount += 1;
      rawMarks += question.marks;
    } else {
      incorrectCount += 1;
    }
  }

  const negativeMarksDeducted =
    negativeEnabled && negativePenalty > 0
      ? Math.round(incorrectCount * negativePenalty * 100) / 100
      : 0;
  const obtainedMarks = Math.max(
    0,
    Math.round((rawMarks - negativeMarksDeducted) * 100) / 100,
  );

  const submittedAt = new Date();
  const isTimedOut =
    submittedAt.getTime() > params.expiresAt.getTime() + TIMER_NETWORK_GRACE_MS;
  const effectiveAutoSubmitted = params.autoSubmitted || isTimedOut;
  const percentage =
    params.variantMaxMarks > 0
      ? Math.round((obtainedMarks / params.variantMaxMarks) * 10000) / 100
      : 0;
  const passed = obtainedMarks >= params.variantPassingMarks;
  const durationSecondsTaken = Math.max(
    0,
    Math.round(
      (Math.min(submittedAt.getTime(), params.expiresAt.getTime()) -
        params.startedAt.getTime()) /
        1000,
    ),
  );

  const updated = await McqAttemptModel.findOneAndUpdate(
    {
      _id: params.attemptId,
      testId: params.testId,
      studentId: params.studentId,
      status: 'IN_PROGRESS',
    },
    {
      $set: {
        selectedOptionIdsByQuestionId: { ...params.answers },
        rawMarks,
        negativeMarksDeducted,
        obtainedMarks,
        percentage,
        correctCount,
        incorrectCount,
        unansweredCount,
        passed,
        autoSubmitted: effectiveAutoSubmitted,
        status: 'SUBMITTED',
        submittedAt,
        durationSecondsTaken,
      },
    },
    { new: true },
  ).lean();

  if (!updated) {
    throw AppError.conflict('Duplicate submission blocked: attempt already submitted.');
  }

  return {
    attemptId: String(updated._id),
    testId: updated.testId,
    variantCode: updated.variantCode,
    status: updated.status,
    rawMarks: updated.rawMarks ?? rawMarks,
    negativeMarksDeducted: updated.negativeMarksDeducted ?? negativeMarksDeducted,
    obtainedMarks: updated.obtainedMarks,
    totalMaxMarks: updated.variantMaxMarks,
    passingMarks: updated.variantPassingMarks,
    percentage: updated.percentage,
    correctCount: updated.correctCount,
    incorrectCount: updated.incorrectCount,
    unansweredCount: updated.unansweredCount,
    totalQuestions: updated.totalQuestions,
    passed: updated.passed,
    autoSubmitted: updated.autoSubmitted,
    submittedAt: updated.submittedAt ? updated.submittedAt.toISOString() : null,
    durationSecondsTaken: updated.durationSecondsTaken,
  };
}

export async function startMcqAttempt(
  actor: AuthenticatedActor,
  testId: string,
) {
  if (actor.role !== 'student') {
    throw AppError.forbidden('Only students can start MCQ test attempts.');
  }

  const test = await McqTestModel.findOne({
    _id: testId,
    instituteId: actor.instituteId,
  }).lean();
  if (!test) {
    throw AppError.notFound('MCQ test not found.');
  }
  if (test.status !== 'PUBLISHED') {
    throw AppError.forbidden('Only published MCQ tests can be started.');
  }

  const [student, activeEnrollments] = await Promise.all([
    UserModel.findOne({
      _id: actor.userId,
      instituteId: actor.instituteId,
    })
      .select('classId fullName rollNumber')
      .lean(),
    EnrollmentModel.find({
      instituteId: actor.instituteId,
      studentId: actor.userId,
      classId: test.classId,
      isActive: true,
    })
      .select('classId')
      .lean(),
  ]);
  if (!student) {
    throw AppError.notFound('Student profile not found.');
  }

  const inTargetClass =
    student.classId === test.classId || activeEnrollments.length > 0;
  const eligible =
    test.eligibleStudentIds.includes(actor.userId) ||
    (test.eligibleStudentIds.length === 0 && inTargetClass);
  if (!eligible) {
    throw AppError.forbidden('You are not eligible to take this test.');
  }

  const existing = await McqAttemptModel.findOne({
    testId,
    studentId: actor.userId,
  }).lean();

  if (existing) {
    if (existing.status === 'SUBMITTED') {
      throw AppError.conflict('You have already submitted this MCQ test.');
    }

    const remainingMs = existing.expiresAt.getTime() - Date.now();
    if (remainingMs <= 0) {
      const autoResult = await finalizeMcqEvaluation({
        instituteId: actor.instituteId,
        testId,
        attemptId: String(existing._id),
        studentId: actor.userId,
        answers: existing.selectedOptionIdsByQuestionId ?? {},
        autoSubmitted: true,
        startedAt: existing.startedAt,
        expiresAt: existing.expiresAt,
        variantPassingMarks: existing.variantPassingMarks,
        variantMaxMarks: existing.variantMaxMarks,
        presentedQuestions: existing.presentedQuestions,
      });
      return {
        status: 'SUBMITTED' as const,
        result: autoResult,
      };
    }

    let activeVariantCode = existing.variantCode;
    let activeQuestions = existing.presentedQuestions;
    let activeTotalQuestions = existing.totalQuestions;
    let activeMaxMarks = existing.variantMaxMarks;
    let activePassingMarks = existing.variantPassingMarks;

    // Repair any earlier truncated IN_PROGRESS attempt created under legacy half-split ODD_EVEN
    if (
      test.questionOrderMode === 'ODD_EVEN' &&
      existing.presentedQuestions.length < test.questions.length
    ) {
      const parity = parseRollNumberParity(student.rollNumber);
      const preferredSet: 'SET_A' | 'SET_B' =
        parity === 'ODD'
          ? 'SET_A'
          : parity === 'EVEN'
            ? 'SET_B'
            : existing.variantCode === 'SET_B'
              ? 'SET_B'
              : 'SET_A';
      const rebuilt = buildPresentedMcqQuestions({
        questions: test.questions,
        questionOrderMode: test.questionOrderMode,
        shuffleOptions: test.shuffleOptions,
        preferredOddEvenSet: preferredSet,
        seed: generateCryptoSeed(),
      });
      const existingByQId = new Map(
        existing.presentedQuestions.map((pq) => [pq.questionId, pq]),
      );
      const upgradedQuestions = rebuilt.presentedQuestions.map((pq, idx) => ({
        ...pq,
        sequenceNumber: idx + 1,
        options: (existingByQId.get(pq.questionId)?.options ?? pq.options).map(
          (o) => ({ ...o }),
        ),
      }));
      const repairedPassingMarks =
        test.totalMaxMarks > 0 && rebuilt.variantMaxMarks >= test.totalMaxMarks
          ? test.passingMarks
          : existing.variantPassingMarks;

      await McqAttemptModel.updateOne(
        { _id: existing._id },
        {
          $set: {
            variantCode: rebuilt.variantCode,
            presentedQuestions: upgradedQuestions,
            totalQuestions: upgradedQuestions.length,
            variantMaxMarks: rebuilt.variantMaxMarks,
            variantPassingMarks: repairedPassingMarks,
          },
        },
      );

      activeVariantCode = rebuilt.variantCode;
      activeQuestions = upgradedQuestions;
      activeTotalQuestions = upgradedQuestions.length;
      activeMaxMarks = rebuilt.variantMaxMarks;
      activePassingMarks = repairedPassingMarks;
    }

    return {
      status: 'IN_PROGRESS' as const,
      attemptId: String(existing._id),
      testId,
      title: test.title,
      subjectName: test.subjectName,
      instructions: test.instructions,
      variantCode: activeVariantCode,
      durationMinutes: test.durationMinutes,
      totalQuestions: activeTotalQuestions,
      variantMaxMarks: activeMaxMarks,
      variantPassingMarks: activePassingMarks,
      startedAt: existing.startedAt.toISOString(),
      expiresAt: existing.expiresAt.toISOString(),
      remainingSeconds: Math.max(0, Math.floor(remainingMs / 1000)),
      questions: activeQuestions,
      selectedOptionIdsByQuestionId:
        existing.selectedOptionIdsByQuestionId ?? {},
    };
  }

  let preferredOddEvenSet: 'SET_A' | 'SET_B' = 'SET_A';
  if (test.questionOrderMode === 'ODD_EVEN') {
    const parity = parseRollNumberParity(student.rollNumber);
    if (parity === 'ODD') {
      preferredOddEvenSet = 'SET_A';
    } else if (parity === 'EVEN') {
      preferredOddEvenSet = 'SET_B';
    } else {
      const [countA, countB] = await Promise.all([
        McqAttemptModel.countDocuments({ testId, variantCode: 'SET_A' }),
        McqAttemptModel.countDocuments({ testId, variantCode: 'SET_B' }),
      ]);
      preferredOddEvenSet = countA <= countB ? 'SET_A' : 'SET_B';
    }
  }

  const built = buildPresentedMcqQuestions({
    questions: test.questions,
    questionOrderMode: test.questionOrderMode,
    shuffleOptions: test.shuffleOptions,
    preferredOddEvenSet,
    seed: generateCryptoSeed(),
  });

  const variantPassingMarks =
    test.totalMaxMarks > 0
      ? built.variantMaxMarks >= test.totalMaxMarks
        ? test.passingMarks
        : Math.round(
            ((test.passingMarks * built.variantMaxMarks) / test.totalMaxMarks) *
              100,
          ) / 100
      : 0;

  const startedAt = new Date();
  const expiresAt = new Date(startedAt.getTime() + test.durationMinutes * 60_000);

  const attempt = await McqAttemptModel.create({
    instituteId: actor.instituteId,
    testId,
    studentId: actor.userId,
    studentName: student.fullName,
    rollNumber: student.rollNumber ?? 'N/A',
    variantCode: built.variantCode,
    presentedQuestions: built.presentedQuestions,
    selectedOptionIdsByQuestionId: {},
    totalQuestions: built.presentedQuestions.length,
    variantMaxMarks: built.variantMaxMarks,
    variantPassingMarks,
    status: 'IN_PROGRESS',
    startedAt,
    expiresAt,
  });

  return {
    status: 'IN_PROGRESS' as const,
    attemptId: String(attempt._id),
    testId,
    title: test.title,
    subjectName: test.subjectName,
    instructions: test.instructions,
    variantCode: built.variantCode,
    durationMinutes: test.durationMinutes,
    totalQuestions: built.presentedQuestions.length,
    variantMaxMarks: built.variantMaxMarks,
    variantPassingMarks,
    startedAt: startedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    remainingSeconds: test.durationMinutes * 60,
    questions: built.presentedQuestions,
  };
}

export async function saveMcqAttemptAnswers(
  actor: AuthenticatedActor,
  testId: string,
  answers: Readonly<Record<string, string>>,
  replace = false,
) {
  if (actor.role !== 'student') {
    throw AppError.forbidden('Only students can save answers for active MCQ attempts.');
  }

  const attempt = await McqAttemptModel.findOne({
    testId,
    studentId: actor.userId,
    instituteId: actor.instituteId,
  }).lean();

  if (!attempt) {
    throw AppError.notFound('Active MCQ attempt was not found. Start the test first.');
  }
  if (attempt.status === 'SUBMITTED') {
    throw AppError.conflict('Attempt has already been submitted.');
  }

  const mergedAnswers = replace
    ? { ...answers }
    : {
        ...(attempt.selectedOptionIdsByQuestionId ?? {}),
        ...answers,
      };

  if (Date.now() > attempt.expiresAt.getTime() + TIMER_NETWORK_GRACE_MS) {
    const autoResult = await finalizeMcqEvaluation({
      instituteId: actor.instituteId,
      testId,
      attemptId: String(attempt._id),
      studentId: actor.userId,
      answers: mergedAnswers,
      autoSubmitted: true,
      startedAt: attempt.startedAt,
      expiresAt: attempt.expiresAt,
      variantPassingMarks: attempt.variantPassingMarks,
      variantMaxMarks: attempt.variantMaxMarks,
      presentedQuestions: attempt.presentedQuestions,
    });
    return {
      status: 'SUBMITTED' as const,
      result: autoResult,
    };
  }

  const validOptionIdsByQ = new Map(
    attempt.presentedQuestions.map((q) => [
      q.questionId,
      new Set(q.options.map((o) => o.optionId)),
    ]),
  );

  for (const [qId, optId] of Object.entries(answers)) {
    const allowedOpts = validOptionIdsByQ.get(qId);
    if (!allowedOpts) {
      throw AppError.validation(`Question "${qId}" is not part of this attempt.`);
    }
    if (!allowedOpts.has(optId)) {
      throw AppError.validation(`Option "${optId}" does not belong to question "${qId}".`);
    }
  }

  const savedAt = new Date();
  await McqAttemptModel.updateOne(
    { _id: attempt._id, status: 'IN_PROGRESS' },
    {
      $set: {
        selectedOptionIdsByQuestionId: mergedAnswers,
        lastSavedAt: savedAt,
      },
    },
  );

  return {
    status: 'IN_PROGRESS' as const,
    attemptId: String(attempt._id),
    answeredCount: Object.keys(mergedAnswers).length,
    totalQuestions: attempt.totalQuestions,
    remainingSeconds: Math.max(
      0,
      Math.floor((attempt.expiresAt.getTime() - Date.now()) / 1000),
    ),
    lastSavedAt: savedAt.toISOString(),
  };
}

export async function reorderMcqTestQuestions(
  actor: AuthenticatedActor,
  testId: string,
  orderedQuestionIds: readonly string[],
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Only authorized staff can reorder MCQ questions.');
  }

  const existing = await McqTestModel.findOne({
    _id: testId,
    instituteId: actor.instituteId,
  }).lean();
  if (!existing) {
    throw AppError.notFound('MCQ test not found.');
  }
  if (existing.status === 'COMPLETED') {
    throw AppError.conflict('Cannot reorder questions on a completed test.');
  }
  if (actor.role === 'teacher' && existing.createdById !== actor.userId) {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: existing.classId,
    });
  }

  if (orderedQuestionIds.length !== existing.questions.length) {
    throw AppError.validation('orderedQuestionIds must contain every question once.');
  }

  const byId = new Map(existing.questions.map((q) => [q.id, q]));
  const reordered = orderedQuestionIds.map((qId) => {
    const found = byId.get(qId);
    if (!found) {
      throw AppError.validation(`Unknown question ID "${qId}".`);
    }
    return found;
  });

  const updated = await McqTestModel.findOneAndUpdate(
    { _id: testId, instituteId: actor.instituteId },
    { $set: { questions: reordered } },
    { new: true },
  ).lean();

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'EXAM',
    action: 'MCQ_QUESTIONS_REORDERED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'McqTest',
    targetEntityId: testId,
    reason: 'MCQ question display order updated.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return updated;
}

export async function deleteMcqTestQuestion(
  actor: AuthenticatedActor,
  testId: string,
  questionId: string,
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Only authorized staff can delete MCQ questions.');
  }

  const existing = await McqTestModel.findOne({
    _id: testId,
    instituteId: actor.instituteId,
  }).lean();
  if (!existing) {
    throw AppError.notFound('MCQ test not found.');
  }
  if (existing.status !== 'DRAFT') {
    throw AppError.conflict('Questions can only be deleted while test is in DRAFT status.');
  }
  if (actor.role === 'teacher' && existing.createdById !== actor.userId) {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: existing.classId,
    });
  }

  const remaining = existing.questions.filter((q) => q.id !== questionId);
  if (remaining.length === existing.questions.length) {
    throw AppError.notFound(`Question "${questionId}" not found in this test.`);
  }
  if (remaining.length === 0) {
    throw AppError.validation('A test must retain at least 1 question.');
  }

  const newTotalMax = remaining.reduce((s, q) => s + q.marks, 0);
  if (existing.passingMarks > newTotalMax) {
    throw AppError.validation(
      `Cannot delete question because existing passingMarks (${existing.passingMarks}) would exceed remaining total marks (${newTotalMax}). Lower passingMarks first.`,
    );
  }

  return runInTransaction(async (session) => {
    const updated = await McqTestModel.findOneAndUpdate(
      { _id: testId, instituteId: actor.instituteId },
      {
        $set: {
          questions: remaining,
          totalMaxMarks: newTotalMax,
          targetQuestionCount: remaining.length,
        },
      },
      { new: true, ...(session ? { session } : {}) },
    ).lean();

    await McqAnswerKeyModel.updateOne(
      { testId, instituteId: actor.instituteId },
      { $unset: { [`keys.${questionId}`]: '' }, $set: { updatedById: actor.userId } },
      session ? { session } : undefined,
    );

    await recordAuditLog(
      {
        instituteId: actor.instituteId,
        category: 'EXAM',
        action: 'MCQ_QUESTION_DELETED',
        actorId: actor.userId,
        actorName: actor.fullName,
        actorRole: actor.role,
        targetEntityType: 'McqTest',
        targetEntityId: testId,
        reason: `Question ${questionId} deleted from draft MCQ test.`,
        requestId: trace?.requestId,
        ipAddress: trace?.ipAddress,
      },
      session,
    );

    return updated;
  });
}

export async function submitMcqAttempt(
  actor: AuthenticatedActor,
  testId: string,
  input: {
    readonly attemptId?: string;
    readonly answers: Readonly<Record<string, string>>;
    readonly hasExplicitAnswers?: boolean;
    readonly autoSubmitted: boolean;
  },
) {
  if (actor.role !== 'student') {
    throw AppError.forbidden('Only students can submit MCQ attempts.');
  }

  const attempt = await McqAttemptModel.findOne({
    testId,
    studentId: actor.userId,
    instituteId: actor.instituteId,
  }).lean();

  if (!attempt) {
    throw AppError.notFound('Active MCQ attempt was not found. Start the test first.');
  }
  if (attempt.status === 'SUBMITTED') {
    throw AppError.conflict('Test has already been submitted. Duplicate submissions are blocked.');
  }

  const effectiveAnswers =
    input.hasExplicitAnswers || Object.keys(input.answers).length > 0
      ? input.answers
      : (attempt.selectedOptionIdsByQuestionId ?? {});

  return finalizeMcqEvaluation({
    instituteId: actor.instituteId,
    testId,
    attemptId: String(attempt._id),
    studentId: actor.userId,
    answers: effectiveAnswers,
    autoSubmitted: input.autoSubmitted,
    startedAt: attempt.startedAt,
    expiresAt: attempt.expiresAt,
    variantPassingMarks: attempt.variantPassingMarks,
    variantMaxMarks: attempt.variantMaxMarks,
    presentedQuestions: attempt.presentedQuestions,
  });
}

export async function getMcqTestResultsDashboard(
  actor: AuthenticatedActor,
  testId: string,
) {
  const test = await McqTestModel.findOne({
    _id: testId,
    instituteId: actor.instituteId,
  })
    .select('-questions')
    .lean();

  if (!test) {
    throw AppError.notFound('MCQ test not found.');
  }

  if (actor.role === 'student') {
    const attempt = await McqAttemptModel.findOne({
      testId,
      studentId: actor.userId,
      instituteId: actor.instituteId,
    }).lean();
    if (!attempt || attempt.status !== 'SUBMITTED' || attempt.studentHistoryDeletedAt) {
      throw AppError.notFound('No submitted result available yet.');
    }
    return {
      testId,
      title: test.title,
      subjectName: test.subjectName,
      myResult: {
        attemptId: String(attempt._id),
        variantCode: attempt.variantCode,
        totalQuestions: attempt.totalQuestions,
        obtainedMarks: attempt.obtainedMarks,
        totalMaxMarks: attempt.variantMaxMarks,
        passingMarks: attempt.variantPassingMarks,
        percentage: attempt.percentage,
        correctCount: attempt.correctCount,
        incorrectCount: attempt.incorrectCount,
        unansweredCount: attempt.unansweredCount,
        passed: attempt.passed,
        autoSubmitted: attempt.autoSubmitted,
        submittedAt: attempt.submittedAt,
        durationSecondsTaken: attempt.durationSecondsTaken ?? 0,
      },
    };
  }

  if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    const attempts = await McqAttemptModel.find({
      testId,
      instituteId: actor.instituteId,
      studentId: { $in: parent?.linkedStudentIds ?? [] },
      status: 'SUBMITTED',
    }).lean();
    return {
      testId,
      title: test.title,
      subjectName: test.subjectName,
      childrenResults: attempts.map((a) => ({
        studentId: a.studentId,
        studentName: a.studentName,
        rollNumber: a.rollNumber,
        obtainedMarks: a.obtainedMarks,
        totalMaxMarks: a.variantMaxMarks,
        percentage: a.percentage,
        passed: a.passed,
        submittedAt: a.submittedAt,
      })),
    };
  }

  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: test.classId,
    });
  }

  const attempts = await McqAttemptModel.find({
    testId,
    instituteId: actor.instituteId,
  })
    .sort({ obtainedMarks: -1 })
    .lean();

  const submitted = attempts.filter((a) => a.status === 'SUBMITTED');
  const passCount = submitted.filter((a) => a.passed).length;
  const failCount = submitted.length - passCount;
  const passPercentage =
    submitted.length > 0
      ? Math.round((passCount / submitted.length) * 10000) / 100
      : 0;
  const averagePercentage =
    submitted.length > 0
      ? Math.round(
          (submitted.reduce((s, a) => s + a.percentage, 0) / submitted.length) * 100,
        ) / 100
      : 0;

  const eligibleStudentsCount =
    test.eligibleStudentIds.length > 0
      ? test.eligibleStudentIds.length
      : mongoose.connection.readyState === 1
        ? await UserModel.countDocuments({
            instituteId: actor.instituteId,
            role: 'student',
            classId: test.classId,
            status: 'ACTIVE',
          })
        : 0;

  return {
    testId,
    title: test.title,
    subjectName: test.subjectName,
    className: test.className,
    eligibleStudentsCount,
    startedAttemptsCount: attempts.length,
    submittedAttemptsCount: submitted.length,
    passCount,
    failCount,
    passPercentage,
    averagePercentage,
    attempts: submitted.map((a) => ({
      attemptId: String(a._id),
      studentId: a.studentId,
      studentName: a.studentName,
      rollNumber: a.rollNumber,
      variantCode: a.variantCode,
      obtainedMarks: a.obtainedMarks,
      totalMaxMarks: a.variantMaxMarks,
      percentage: a.percentage,
      correctCount: a.correctCount,
      incorrectCount: a.incorrectCount,
      unansweredCount: a.unansweredCount,
      passed: a.passed,
      autoSubmitted: a.autoSubmitted,
      submittedAt: a.submittedAt,
    })),
  };
}

export async function deleteMcqTest(
  actor: AuthenticatedActor,
  testId: string,
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Only authorized staff can delete draft MCQ tests.');
  }

  const existing = await McqTestModel.findOne({
    _id: testId,
    instituteId: actor.instituteId,
  }).lean();
  if (!existing) {
    throw AppError.notFound('MCQ test was not found.');
  }
  if (actor.role === 'teacher' && existing.createdById !== actor.userId) {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: existing.classId,
    });
  }
  if (existing.status !== 'DRAFT') {
    throw AppError.conflict('Only Draft MCQ tests can be deleted.');
  }

  const submittedCount = await McqAttemptModel.countDocuments({
    testId,
    instituteId: actor.instituteId,
    status: 'SUBMITTED',
  });
  if (submittedCount > 0) {
    throw AppError.conflict(
      'Cannot delete MCQ test with existing submitted student attempts.',
    );
  }

  return runInTransaction(async (session) => {
    await Promise.all([
      McqTestModel.deleteOne(
        { _id: testId, instituteId: actor.instituteId },
        session ? { session } : undefined,
      ),
      McqAnswerKeyModel.deleteOne(
        { testId, instituteId: actor.instituteId },
        session ? { session } : undefined,
      ),
      McqAttemptModel.deleteMany(
        { testId, instituteId: actor.instituteId },
        session ? { session } : undefined,
      ),
    ]);

    await recordAuditLog(
      {
        instituteId: actor.instituteId,
        category: 'EXAM',
        action: 'MCQ_TEST_DELETED',
        actorId: actor.userId,
        actorName: actor.fullName,
        actorRole: actor.role,
        targetEntityType: 'McqTest',
        targetEntityId: testId,
        reason: `Deleted draft MCQ test "${existing.title}".`,
        requestId: trace?.requestId,
        ipAddress: trace?.ipAddress,
      },
      session,
    );

    return { deleted: true, testId };
  });
}

function buildQuestionReviewReason(params: {
  readonly outcome: 'CORRECT' | 'INCORRECT' | 'UNANSWERED';
  readonly marksAwarded: number;
  readonly selectedLabel: string | null;
  readonly selectedText: string | null;
  readonly correctLabel: string | null;
  readonly correctText: string | null;
  readonly negativePenalty: number;
  readonly explanation: string | null;
}): string {
  const explanationSuffix = params.explanation
    ? ` Explanation: ${params.explanation}`
    : '';
  const correctDisplay = params.correctLabel
    ? `Option ${params.correctLabel} ("${params.correctText ?? ''}")`
    : 'the answer key option';

  if (params.outcome === 'CORRECT') {
    return `Correct (+${params.marksAwarded} marks): You chose ${correctDisplay}, which matches the verified answer key.${explanationSuffix}`;
  }
  if (params.outcome === 'INCORRECT') {
    const selectedDisplay = params.selectedLabel
      ? `Option ${params.selectedLabel} ("${params.selectedText ?? ''}")`
      : 'an invalid option';
    const penaltyNote =
      params.negativePenalty > 0
        ? ` (-${params.negativePenalty} negative mark applied).`
        : ' (0 marks awarded).';
    return `Incorrect: You selected ${selectedDisplay}, which is wrong because the correct answer is ${correctDisplay}${penaltyNote}${explanationSuffix}`;
  }
  return `Unanswered (0 marks): No option was selected. The correct answer is ${correctDisplay}.${explanationSuffix}`;
}

export async function getMcqAttemptReview(
  actor: AuthenticatedActor,
  testId: string,
  query: {
    readonly attemptId?: string;
    readonly studentId?: string;
  },
) {
  const test = await McqTestModel.findOne({
    _id: testId,
    instituteId: actor.instituteId,
  })
    .select('-questions')
    .lean();

  if (!test) {
    throw AppError.notFound('MCQ test was not found.');
  }

  let attemptFilter: Record<string, unknown> = {
    testId,
    instituteId: actor.instituteId,
  };

  if (actor.role === 'student') {
    attemptFilter = {
      ...attemptFilter,
      studentId: actor.userId,
    };
  } else if (actor.role === 'teacher') {
    if (test.createdById !== actor.userId) {
      const teacher = await UserModel.findById(actor.userId)
        .select('assignedClassIds')
        .lean();
      assertTeacherAssignedClassAndSubject({
        assignedClassIds: teacher?.assignedClassIds ?? [],
        targetClassId: test.classId,
      });
    }
    if (query.attemptId) {
      attemptFilter._id = query.attemptId;
    } else if (query.studentId) {
      attemptFilter.studentId = query.studentId;
    }
  } else if (actor.role === 'admin') {
    if (query.attemptId) {
      attemptFilter._id = query.attemptId;
    } else if (query.studentId) {
      attemptFilter.studentId = query.studentId;
    }
  } else if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    const linked = parent?.linkedStudentIds ?? [];
    const targetStudentId = query.studentId ?? linked[0];
    if (!targetStudentId || !linked.includes(targetStudentId)) {
      throw AppError.forbidden('Parents can only review their linked child attempts.');
    }
    attemptFilter.studentId = targetStudentId;
  }

  const attempt = await McqAttemptModel.findOne(attemptFilter).lean();
  if (!attempt) {
    throw AppError.notFound('No completed MCQ attempt found to review.');
  }
  if (attempt.status !== 'SUBMITTED') {
    throw AppError.forbidden(
      'Answer review is only available after the test is submitted and completed.',
    );
  }
  if (actor.role === 'student' && attempt.studentHistoryDeletedAt) {
    throw AppError.notFound('Test history entry was deleted.');
  }

  const answerKeyDoc = await McqAnswerKeyModel.findOne({
    testId,
    instituteId: actor.instituteId,
  })
    .select('+keys +explanations')
    .lean();

  if (!answerKeyDoc) {
    throw AppError.notFound('Answer key record was not found for this test.');
  }

  const negativeEnabled = Boolean(test.negativeMarkingEnabled);
  const negativePenalty =
    negativeEnabled && (test.negativeMarksPerWrong ?? 0) > 0
      ? test.negativeMarksPerWrong
      : 0;
  const explanationsMap = answerKeyDoc.explanations ?? {};
  const selectedMap = attempt.selectedOptionIdsByQuestionId ?? {};

  const questions = attempt.presentedQuestions.map((q) => {
    const selectedOptionId = selectedMap[q.questionId] ?? null;
    const correctOptionId = answerKeyDoc.keys[q.questionId] ?? '';
    const selectedOption = selectedOptionId
      ? q.options.find((o) => o.optionId === selectedOptionId) ?? null
      : null;
    const correctOption = correctOptionId
      ? q.options.find((o) => o.optionId === correctOptionId) ?? null
      : null;

    let outcome: 'CORRECT' | 'INCORRECT' | 'UNANSWERED';
    let marksAwarded = 0;
    if (!selectedOptionId) {
      outcome = 'UNANSWERED';
    } else if (correctOptionId && selectedOptionId === correctOptionId) {
      outcome = 'CORRECT';
      marksAwarded = q.marks;
    } else {
      outcome = 'INCORRECT';
      marksAwarded = negativePenalty > 0 ? -negativePenalty : 0;
    }

    const explanation = explanationsMap[q.questionId]?.trim() || null;

    return {
      questionId: q.questionId,
      sequenceNumber: q.sequenceNumber,
      prompt: q.prompt,
      marks: q.marks,
      options: q.options,
      selectedOptionId,
      selectedLabel: selectedOption?.displayLabel ?? null,
      selectedText: selectedOption?.text ?? null,
      correctOptionId,
      correctLabel: correctOption?.displayLabel ?? null,
      correctText: correctOption?.text ?? null,
      outcome,
      marksAwarded,
      explanation,
      why: buildQuestionReviewReason({
        outcome,
        marksAwarded,
        selectedLabel: selectedOption?.displayLabel ?? null,
        selectedText: selectedOption?.text ?? null,
        correctLabel: correctOption?.displayLabel ?? null,
        correctText: correctOption?.text ?? null,
        negativePenalty,
        explanation,
      }),
    };
  });

  return {
    attemptId: String(attempt._id),
    testId: String(test._id),
    testTitle: test.title,
    subjectName: test.subjectName,
    studentId: attempt.studentId,
    studentName: attempt.studentName,
    rollNumber: attempt.rollNumber,
    variantCode: attempt.variantCode,
    totalQuestions: attempt.totalQuestions,
    obtainedMarks: attempt.obtainedMarks,
    totalMaxMarks: attempt.variantMaxMarks,
    passingMarks: attempt.variantPassingMarks,
    percentage: attempt.percentage,
    correctCount: attempt.correctCount,
    incorrectCount: attempt.incorrectCount,
    unansweredCount: attempt.unansweredCount,
    negativeMarkingEnabled: negativeEnabled,
    negativeMarksPerWrong: negativePenalty,
    passed: attempt.passed,
    autoSubmitted: attempt.autoSubmitted,
    submittedAt: attempt.submittedAt ? attempt.submittedAt.toISOString() : null,
    questions,
  };
}

export async function deleteMcqAttemptHistory(
  actor: AuthenticatedActor,
  testId: string,
  attemptId: string,
  trace?: RequestTraceContext,
) {
  const test = await McqTestModel.findOne({
    _id: testId,
    instituteId: actor.instituteId,
  })
    .select('_id title classId createdById')
    .lean();

  if (!test) {
    throw AppError.notFound('MCQ test was not found.');
  }

  const attempt = await McqAttemptModel.findOne({
    _id: attemptId,
    testId,
    instituteId: actor.instituteId,
  }).lean();

  if (!attempt) {
    throw AppError.notFound('MCQ attempt history entry was not found.');
  }

  if (actor.role === 'student') {
    if (attempt.studentId !== actor.userId) {
      throw AppError.forbidden('Students can only delete their own test history.');
    }
    if (attempt.status !== 'SUBMITTED') {
      throw AppError.conflict('Only completed test attempts can be deleted from history.');
    }
    const deletedAt = new Date();
    await McqAttemptModel.updateOne(
      { _id: attemptId, testId, studentId: actor.userId, instituteId: actor.instituteId },
      { $set: { studentHistoryDeletedAt: deletedAt } },
    );

    await recordAuditLog({
      instituteId: actor.instituteId,
      category: 'EXAM',
      action: 'MCQ_STUDENT_HISTORY_DELETED',
      actorId: actor.userId,
      actorName: actor.fullName,
      actorRole: actor.role,
      targetEntityType: 'McqAttempt',
      targetEntityId: attemptId,
      reason: `Student removed completed test "${test.title}" from personal history.`,
      requestId: trace?.requestId,
      ipAddress: trace?.ipAddress,
    });

    return { deleted: true, attemptId, testId, mode: 'STUDENT_HISTORY' as const };
  }

  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Unauthorized to delete test history.');
  }

  if (actor.role === 'teacher' && test.createdById !== actor.userId) {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: test.classId,
    });
  }

  await McqAttemptModel.deleteOne({
    _id: attemptId,
    testId,
    instituteId: actor.instituteId,
  });

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'EXAM',
    action: 'MCQ_ATTEMPT_HISTORY_DELETED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'McqAttempt',
    targetEntityId: attemptId,
    reason: `Staff deleted attempt history for "${attempt.studentName}" on "${test.title}".`,
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return { deleted: true, attemptId, testId, mode: 'STAFF_ATTEMPT' as const };
}

export async function clearMcqTestHistory(
  actor: AuthenticatedActor,
  testId: string,
  trace?: RequestTraceContext,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Only administrators and assigned teachers can clear test history.');
  }

  const test = await McqTestModel.findOne({
    _id: testId,
    instituteId: actor.instituteId,
  })
    .select('_id title classId createdById')
    .lean();

  if (!test) {
    throw AppError.notFound('MCQ test was not found.');
  }

  if (actor.role === 'teacher' && test.createdById !== actor.userId) {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: teacher?.assignedClassIds ?? [],
      targetClassId: test.classId,
    });
  }

  const result = await McqAttemptModel.deleteMany({
    testId,
    instituteId: actor.instituteId,
  });

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'EXAM',
    action: 'MCQ_TEST_HISTORY_CLEARED',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'McqTest',
    targetEntityId: testId,
    reason: `Cleared all attempt history (${result.deletedCount ?? 0} records) for "${test.title}".`,
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return {
    cleared: true,
    testId,
    deletedCount: result.deletedCount ?? 0,
  };
}
