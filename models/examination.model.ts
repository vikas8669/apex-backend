import mongoose, { Schema, type Document } from 'mongoose';

export interface ExamSubjectSubdoc {
  readonly subjectId: string;
  readonly subjectName: string;
  readonly subjectCode: string;
  readonly maxMarks: number;
  readonly passingMarks: number;
}

export interface ExamDocument extends Document {
  readonly instituteId: string;
  readonly title: string;
  readonly examType: string;
  readonly sessionId: string;
  readonly classId: string;
  readonly classCode: string;
  readonly className: string;
  readonly batchId: string | null;
  readonly batchName: string | null;
  readonly subjects: ExamSubjectSubdoc[];
  readonly totalMaxMarks: number;
  readonly totalPassingMarks: number;
  readonly durationMinutes: number;
  readonly examDate: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly room: string;
  readonly instructions: string;
  readonly applicableStudentIds: string[];
  readonly examinerTeacherId: string;
  readonly examinerTeacherName: string;
  readonly status: 'DRAFT' | 'SCHEDULED' | 'ONGOING' | 'COMPLETED' | 'CANCELLED';
  readonly resultPublicationStatus: 'UNPUBLISHED' | 'DRAFT' | 'PUBLISHED';
  readonly createdById: string;
}

const ExamSchema = new Schema<ExamDocument>(
  {
    instituteId: { type: String, required: true },
    title: { type: String, required: true, trim: true },
    examType: { type: String, default: 'UNIT_TEST' },
    sessionId: { type: String, required: true },
    classId: { type: String, required: true },
    classCode: { type: String, required: true },
    className: { type: String, required: true },
    batchId: { type: String, default: null },
    batchName: { type: String, default: null },
    subjects: [
      {
        subjectId: { type: String, required: true },
        subjectName: { type: String, required: true },
        subjectCode: { type: String, required: true },
        maxMarks: { type: Number, required: true },
        passingMarks: { type: Number, required: true },
      },
    ],
    totalMaxMarks: { type: Number, required: true },
    totalPassingMarks: { type: Number, required: true },
    durationMinutes: { type: Number, required: true },
    examDate: { type: String, required: true },
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    room: { type: String, default: 'Exam Hall' },
    instructions: { type: String, default: '' },
    applicableStudentIds: { type: [String], default: [] },
    examinerTeacherId: { type: String, required: true },
    examinerTeacherName: { type: String, required: true },
    status: {
      type: String,
      enum: ['DRAFT', 'SCHEDULED', 'ONGOING', 'COMPLETED', 'CANCELLED'],
      default: 'DRAFT',
    },
    resultPublicationStatus: {
      type: String,
      enum: ['UNPUBLISHED', 'DRAFT', 'PUBLISHED'],
      default: 'UNPUBLISHED',
    },
    createdById: { type: String, required: true },
  },
  { timestamps: true },
);

ExamSchema.index({ instituteId: 1, classId: 1, status: 1, examDate: 1 });
ExamSchema.index({ instituteId: 1, examinerTeacherId: 1, status: 1 });
ExamSchema.index({ instituteId: 1, applicableStudentIds: 1, status: 1 });

export interface MarksSheetRowSubdoc {
  readonly studentId: string;
  readonly studentName: string;
  readonly rollNumber: string;
  readonly batchId: string | null;
  readonly batchName: string | null;
  readonly entryStatus: 'SCORED' | 'ABSENT' | 'WITHHELD';
  readonly subjectMarks: {
    readonly subjectId: string;
    readonly subjectName: string;
    readonly subjectCode: string;
    readonly maxMarks: number;
    readonly passingMarks: number;
    readonly obtainedMarks: number | null;
  }[];
  readonly remark?: string;
}

export interface MarksSheetDocument extends Document {
  readonly instituteId: string;
  readonly examId: string;
  readonly classId: string;
  readonly batchId: string | null;
  readonly workflowStatus:
    | 'DRAFT'
    | 'SUBMITTED'
    | 'RETURNED_FOR_CORRECTION'
    | 'APPROVED'
    | 'PUBLISHED';
  readonly visibility: {
    readonly showRankingsToStudents: boolean;
    readonly showRankingsToParents: boolean;
    readonly showClassAverageToStudentsAndParents: boolean;
  };
  readonly rows: MarksSheetRowSubdoc[];
  readonly submittedByTeacherId: string | null;
  readonly submittedAt: Date | null;
  readonly reviewedByAdminId: string | null;
  readonly reviewedAt: Date | null;
  readonly returnReason: string | null;
  readonly publishedAt: Date | null;
}

const MarksSheetSchema = new Schema<MarksSheetDocument>(
  {
    instituteId: { type: String, required: true },
    examId: { type: String, required: true },
    classId: { type: String, required: true },
    batchId: { type: String, default: null },
    workflowStatus: {
      type: String,
      enum: [
        'DRAFT',
        'SUBMITTED',
        'RETURNED_FOR_CORRECTION',
        'APPROVED',
        'PUBLISHED',
      ],
      default: 'DRAFT',
    },
    visibility: {
      showRankingsToStudents: { type: Boolean, default: true },
      showRankingsToParents: { type: Boolean, default: true },
      showClassAverageToStudentsAndParents: { type: Boolean, default: true },
    },
    rows: [
      {
        studentId: { type: String, required: true },
        studentName: { type: String, required: true },
        rollNumber: { type: String, required: true },
        batchId: { type: String, default: null },
        batchName: { type: String, default: null },
        entryStatus: {
          type: String,
          enum: ['SCORED', 'ABSENT', 'WITHHELD'],
          default: 'SCORED',
        },
        subjectMarks: [
          {
            subjectId: { type: String, required: true },
            subjectName: { type: String, required: true },
            subjectCode: { type: String, required: true },
            maxMarks: { type: Number, required: true },
            passingMarks: { type: Number, required: true },
            obtainedMarks: { type: Number, default: null },
          },
        ],
        remark: { type: String },
      },
    ],
    submittedByTeacherId: { type: String, default: null },
    submittedAt: { type: Date, default: null },
    reviewedByAdminId: { type: String, default: null },
    reviewedAt: { type: Date, default: null },
    returnReason: { type: String, default: null },
    publishedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

MarksSheetSchema.index({ examId: 1 }, { unique: true });
MarksSheetSchema.index({ instituteId: 1, workflowStatus: 1, classId: 1 });
MarksSheetSchema.index({
  instituteId: 1,
  'rows.studentId': 1,
  workflowStatus: 1,
});

export const ExamModel =
  (mongoose.models.Exam as mongoose.Model<ExamDocument> | undefined) ??
  mongoose.model<ExamDocument>('Exam', ExamSchema);

export const MarksSheetModel =
  (mongoose.models.MarksSheet as
    | mongoose.Model<MarksSheetDocument>
    | undefined) ??
  mongoose.model<MarksSheetDocument>('MarksSheet', MarksSheetSchema);
