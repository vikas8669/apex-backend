import mongoose, { Schema, type Document } from 'mongoose';

export interface McqOptionSubdoc {
  readonly optionId: string;
  readonly text: string;
}

export interface McqQuestionPromptSubdoc {
  readonly id: string;
  readonly prompt: string;
  readonly marks: number;
  readonly options: McqOptionSubdoc[];
}

export interface McqTestDocument extends Document {
  readonly instituteId: string;
  readonly title: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly subjectCode: string;
  readonly classId: string;
  readonly classCode: string;
  readonly className: string;
  readonly batchId: string | null;
  readonly batchName: string | null;
  readonly instructions: string;
  readonly durationMinutes: number;
  readonly targetQuestionCount: number;
  readonly totalMaxMarks: number;
  readonly passingMarks: number;
  readonly negativeMarkingEnabled: boolean;
  readonly negativeMarksPerWrong: number;
  readonly questionOrderMode: 'SEQUENTIAL' | 'RANDOM' | 'ODD_EVEN';
  readonly shuffleOptions: boolean;
  readonly status: 'DRAFT' | 'SCHEDULED' | 'PUBLISHED' | 'COMPLETED';
  readonly scheduledDate: string | null;
  readonly scheduledStartTime: string | null;
  readonly publishedAt: Date | null;
  readonly eligibleStudentIds: string[];
  readonly createdById: string;
  readonly createdByName: string;
  readonly createdByRole: 'admin' | 'teacher';
  readonly questions: McqQuestionPromptSubdoc[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const McqTestSchema = new Schema<McqTestDocument>(
  {
    instituteId: { type: String, required: true },
    title: { type: String, required: true, trim: true },
    subjectId: { type: String, required: true },
    subjectName: { type: String, required: true },
    subjectCode: { type: String, required: true },
    classId: { type: String, required: true },
    classCode: { type: String, required: true },
    className: { type: String, required: true },
    batchId: { type: String, default: null },
    batchName: { type: String, default: null },
    instructions: { type: String, default: '' },
    durationMinutes: { type: Number, required: true },
    targetQuestionCount: { type: Number, required: true },
    totalMaxMarks: { type: Number, required: true },
    passingMarks: { type: Number, required: true },
    negativeMarkingEnabled: { type: Boolean, default: false },
    negativeMarksPerWrong: { type: Number, default: 0 },
    questionOrderMode: {
      type: String,
      enum: ['SEQUENTIAL', 'RANDOM', 'ODD_EVEN'],
      default: 'SEQUENTIAL',
    },
    shuffleOptions: { type: Boolean, default: true },
    status: {
      type: String,
      enum: ['DRAFT', 'SCHEDULED', 'PUBLISHED', 'COMPLETED'],
      default: 'DRAFT',
    },
    scheduledDate: { type: String, default: null },
    scheduledStartTime: { type: String, default: null },
    publishedAt: { type: Date, default: null },
    eligibleStudentIds: { type: [String], default: [] },
    createdById: { type: String, required: true },
    createdByName: { type: String, required: true },
    createdByRole: { type: String, enum: ['admin', 'teacher'], required: true },
    questions: [
      {
        id: { type: String, required: true },
        prompt: { type: String, required: true },
        marks: { type: Number, required: true },
        options: [
          {
            optionId: { type: String, required: true },
            text: { type: String, required: true },
          },
        ],
      },
    ],
  },
  { timestamps: true },
);

McqTestSchema.index({ instituteId: 1, classId: 1, status: 1, createdAt: -1 });
McqTestSchema.index({ instituteId: 1, createdById: 1, status: 1 });

/**
 * Strictly isolated answer-key collection: NEVER embedded in McqTest or student payloads.
 */
export interface McqAnswerKeyDocument extends Document {
  readonly instituteId: string;
  readonly testId: string;
  readonly keys: Record<string, string>;
  readonly explanations?: Record<string, string>;
  readonly updatedById: string;
}

const McqAnswerKeySchema = new Schema<McqAnswerKeyDocument>(
  {
    instituteId: { type: String, required: true },
    testId: { type: String, required: true },
    keys: { type: Schema.Types.Mixed, required: true, select: false },
    explanations: { type: Schema.Types.Mixed, default: {}, select: false },
    updatedById: { type: String, required: true },
  },
  { timestamps: true },
);

McqAnswerKeySchema.index({ testId: 1 }, { unique: true });

export interface McqAttemptDocument extends Document {
  readonly instituteId: string;
  readonly testId: string;
  readonly studentId: string;
  readonly studentName: string;
  readonly rollNumber: string;
  readonly variantCode: 'FULL' | 'SET_A' | 'SET_B';
  readonly presentedQuestions: {
    readonly questionId: string;
    readonly sequenceNumber: number;
    readonly prompt: string;
    readonly marks: number;
    readonly options: {
      readonly optionId: string;
      readonly displayLabel: 'A' | 'B' | 'C' | 'D';
      readonly text: string;
    }[];
  }[];
  readonly selectedOptionIdsByQuestionId: Record<string, string>;
  readonly totalQuestions: number;
  readonly variantMaxMarks: number;
  readonly variantPassingMarks: number;
  readonly rawMarks: number;
  readonly negativeMarksDeducted: number;
  readonly obtainedMarks: number;
  readonly percentage: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly passed: boolean;
  readonly autoSubmitted: boolean;
  readonly status: 'IN_PROGRESS' | 'SUBMITTED';
  readonly startedAt: Date;
  readonly expiresAt: Date;
  readonly lastSavedAt: Date | null;
  readonly submittedAt: Date | null;
  readonly durationSecondsTaken: number;
  readonly studentHistoryDeletedAt?: Date | null;
}

const McqAttemptSchema = new Schema<McqAttemptDocument>(
  {
    instituteId: { type: String, required: true },
    testId: { type: String, required: true },
    studentId: { type: String, required: true },
    studentName: { type: String, required: true },
    rollNumber: { type: String, required: true },
    variantCode: {
      type: String,
      enum: ['FULL', 'SET_A', 'SET_B'],
      default: 'FULL',
    },
    presentedQuestions: { type: Schema.Types.Mixed, default: [] },
    selectedOptionIdsByQuestionId: { type: Schema.Types.Mixed, default: {} },
    totalQuestions: { type: Number, required: true },
    variantMaxMarks: { type: Number, required: true },
    variantPassingMarks: { type: Number, required: true },
    rawMarks: { type: Number, default: 0 },
    negativeMarksDeducted: { type: Number, default: 0 },
    obtainedMarks: { type: Number, default: 0 },
    percentage: { type: Number, default: 0 },
    correctCount: { type: Number, default: 0 },
    incorrectCount: { type: Number, default: 0 },
    unansweredCount: { type: Number, default: 0 },
    passed: { type: Boolean, default: false },
    autoSubmitted: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ['IN_PROGRESS', 'SUBMITTED'],
      default: 'IN_PROGRESS',
    },
    startedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    lastSavedAt: { type: Date, default: null },
    submittedAt: { type: Date, default: null },
    durationSecondsTaken: { type: Number, default: 0 },
    studentHistoryDeletedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

McqAttemptSchema.index({ testId: 1, studentId: 1 }, { unique: true });
McqAttemptSchema.index({ instituteId: 1, studentId: 1, submittedAt: -1 });
McqAttemptSchema.index({ testId: 1, status: 1, passed: 1 });

export const McqTestModel =
  (mongoose.models.McqTest as mongoose.Model<McqTestDocument> | undefined) ??
  mongoose.model<McqTestDocument>('McqTest', McqTestSchema);

export const McqAnswerKeyModel =
  (mongoose.models.McqAnswerKey as
    | mongoose.Model<McqAnswerKeyDocument>
    | undefined) ??
  mongoose.model<McqAnswerKeyDocument>('McqAnswerKey', McqAnswerKeySchema);

export const McqAttemptModel =
  (mongoose.models.McqAttempt as
    | mongoose.Model<McqAttemptDocument>
    | undefined) ??
  mongoose.model<McqAttemptDocument>('McqAttempt', McqAttemptSchema);
