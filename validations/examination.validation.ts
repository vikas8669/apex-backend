import { z } from 'zod';
import {
  calendarDateSchema,
  nonEmptyIdSchema,
  paginationQuerySchema,
  timeOfDaySchema,
} from './common.validation';

export const examSubjectInputSchema = z.object({
  subjectId: nonEmptyIdSchema,
  subjectName: z.string().trim().min(1).max(100),
  subjectCode: z.string().trim().min(1).max(30),
  maxMarks: z.number().min(1).max(1000),
  passingMarks: z.number().min(0).max(1000),
});

export const createExamBodySchema = z.object({
  title: z.string().trim().min(2).max(160),
  examType: z.string().trim().min(2).max(40).default('UNIT_TEST'),
  sessionId: nonEmptyIdSchema,
  classId: nonEmptyIdSchema,
  batchId: nonEmptyIdSchema.nullable().optional(),
  subjects: z.array(examSubjectInputSchema).min(1).max(20),
  durationMinutes: z.number().int().min(5).max(360),
  examDate: calendarDateSchema,
  startTime: timeOfDaySchema,
  endTime: timeOfDaySchema,
  room: z.string().trim().min(1).max(80).default('Exam Hall'),
  instructions: z.string().trim().max(2000).default(''),
  applicableStudentIds: z.array(nonEmptyIdSchema).optional(),
  examinerTeacherId: nonEmptyIdSchema.optional(),
});

export const updateExamStatusBodySchema = z.object({
  status: z.enum(['DRAFT', 'SCHEDULED', 'ONGOING', 'COMPLETED', 'CANCELLED']),
  reason: z.string().trim().max(300).optional(),
});

export const listExamsQuerySchema = paginationQuerySchema.extend({
  classId: nonEmptyIdSchema.optional(),
  status: z.enum(['DRAFT', 'SCHEDULED', 'ONGOING', 'COMPLETED', 'CANCELLED']).optional(),
});

export const listMcqTestsQuerySchema = paginationQuerySchema.extend({
  classId: nonEmptyIdSchema.optional(),
  status: z.enum(['DRAFT', 'SCHEDULED', 'PUBLISHED', 'COMPLETED']).optional(),
});

export const saveMarksDraftBodySchema = z.object({
  rows: z
    .array(
      z.object({
        studentId: nonEmptyIdSchema,
        entryStatus: z.enum(['SCORED', 'ABSENT', 'WITHHELD']).default('SCORED'),
        subjectMarks: z.array(
          z.object({
            subjectId: nonEmptyIdSchema,
            obtainedMarks: z.number().min(0).max(1000).nullable(),
          }),
        ),
        remark: z.string().trim().max(300).optional(),
      }),
    )
    .min(1)
    .max(500),
});

export const reviewMarksBodySchema = z.object({
  action: z.enum(['APPROVE', 'RETURN', 'PUBLISH', 'UNPUBLISH']),
  reason: z.string().trim().max(300).optional(),
});

export const updateMarksVisibilityBodySchema = z.object({
  showRankingsToStudents: z.boolean().optional(),
  showRankingsToParents: z.boolean().optional(),
  showClassAverageToStudentsAndParents: z.boolean().optional(),
});

export const mcqOptionInputSchema = z.object({
  optionId: nonEmptyIdSchema.optional(),
  text: z.string().trim().min(1).max(500),
});

export const mcqQuestionInputSchema = z.object({
  id: nonEmptyIdSchema.optional(),
  prompt: z.string().trim().min(1).max(2000),
  marks: z.number().min(0.5).max(100).default(1),
  options: z
    .array(mcqOptionInputSchema)
    .length(4, 'Each MCQ question must have exactly 4 options (A, B, C, D).'),
  correctOptionIndex: z.number().int().min(0).max(3).optional(),
  correctOptionId: nonEmptyIdSchema.optional(),
  explanation: z.string().trim().max(1000).optional(),
});

export const createMcqTestBodySchema = z.object({
  title: z.string().trim().min(2).max(160),
  subjectId: nonEmptyIdSchema.optional(),
  subjectName: z.string().trim().min(1).max(100),
  subjectCode: z.string().trim().min(1).max(30).optional(),
  classId: nonEmptyIdSchema,
  batchId: nonEmptyIdSchema.nullable().optional(),
  instructions: z.string().trim().max(2000).default(''),
  durationMinutes: z.number().int().min(1).max(360),
  targetQuestionCount: z.number().int().min(1).max(300).optional(),
  passingMarks: z.number().min(0).max(5000),
  negativeMarkingEnabled: z.boolean().default(false),
  negativeMarksPerWrong: z.number().min(0).max(100).default(0),
  questionOrderMode: z
    .enum(['SEQUENTIAL', 'RANDOM', 'ODD_EVEN'])
    .default('SEQUENTIAL'),
  shuffleOptions: z.boolean().default(true),
  status: z.enum(['DRAFT', 'SCHEDULED', 'PUBLISHED']).default('DRAFT'),
  scheduledDate: calendarDateSchema.nullable().optional(),
  scheduledStartTime: timeOfDaySchema.nullable().optional(),
  eligibleStudentIds: z.array(nonEmptyIdSchema).optional(),
  questions: z.array(mcqQuestionInputSchema).min(1).max(300),
});

export const updateMcqTestBodySchema = createMcqTestBodySchema.partial();

export const publishMcqTestBodySchema = z.object({
  mode: z.enum(['IMMEDIATE', 'SCHEDULED']).default('IMMEDIATE'),
  scheduledDate: calendarDateSchema.nullable().optional(),
  scheduledStartTime: timeOfDaySchema.nullable().optional(),
});

export const submitMcqAttemptBodySchema = z
  .object({
    attemptId: nonEmptyIdSchema.optional(),
    answers: z.record(nonEmptyIdSchema, nonEmptyIdSchema).optional(),
    answersByQuestionId: z.record(nonEmptyIdSchema, nonEmptyIdSchema).optional(),
    hasExplicitAnswers: z.boolean().optional(),
    autoSubmitted: z.boolean().default(false),
  })
  .transform((data) => ({
    attemptId: data.attemptId,
    answers: data.answers ?? data.answersByQuestionId ?? {},
    hasExplicitAnswers:
      data.hasExplicitAnswers ??
      (data.answers !== undefined || data.answersByQuestionId !== undefined),
    autoSubmitted: data.autoSubmitted,
  }));

export const saveMcqAnswersBodySchema = z
  .object({
    answers: z.record(nonEmptyIdSchema, nonEmptyIdSchema).optional(),
    answersByQuestionId: z.record(nonEmptyIdSchema, nonEmptyIdSchema).optional(),
    replace: z.boolean().default(false),
  })
  .transform((data) => ({
    answers: data.answers ?? data.answersByQuestionId ?? {},
    replace: data.replace,
  }));

export const reorderMcqQuestionsBodySchema = z.object({
  orderedQuestionIds: z.array(nonEmptyIdSchema).min(1).max(300),
});

export const mcqReviewQuerySchema = z.object({
  attemptId: nonEmptyIdSchema.optional(),
  studentId: nonEmptyIdSchema.optional(),
});

export const mcqAttemptIdParamSchema = z.object({
  examId: nonEmptyIdSchema,
  attemptId: nonEmptyIdSchema,
});

export const correctExamResultsBodySchema = z.object({
  correctionReason: z.string().trim().min(3).max(300),
  corrections: z
    .array(
      z.object({
        studentId: nonEmptyIdSchema,
        entryStatus: z.enum(['SCORED', 'ABSENT', 'WITHHELD']).optional(),
        subjectMarks: z
          .array(
            z.object({
              subjectId: nonEmptyIdSchema,
              obtainedMarks: z.number().min(0).max(1000).nullable(),
            }),
          )
          .min(1),
        remark: z.string().trim().max(300).optional(),
      }),
    )
    .min(1)
    .max(200),
});
