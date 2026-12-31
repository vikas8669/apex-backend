import {
  createExamination,
  getExaminationById,
  listExaminations,
  updateExaminationStatus,
} from '../services/examination.service';
import {
  clearMcqTestHistory,
  createMcqTest,
  deleteMcqAttemptHistory,
  deleteMcqTest,
  deleteMcqTestQuestion,
  getMcqAttemptReview,
  getMcqTestDetail,
  getMcqTestResultsDashboard,
  listMcqTests,
  publishOrCompleteMcqTest,
  reorderMcqTestQuestions,
  saveMcqAttemptAnswers,
  startMcqAttempt,
  submitMcqAttempt,
  updateMcqTest,
} from '../services/mcq.service';
import {
  correctExamResults,
  getExamResults,
  getStudentResults,
  reviewMarksSheet,
  saveMarksDraft,
  submitMarksForReview,
  updateMarksVisibility,
} from '../services/results.service';
import { sendPaginated, sendSuccess } from '../utils/api-response';
import {
  asyncHandler,
  getTraceContext,
  requireActor,
} from '../utils/async-handler';

export const createExamController = asyncHandler(async (req, res) => {
  const exam = await createExamination(
    requireActor(req),
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, exam, { statusCode: 201 });
});

export const listExamsController = asyncHandler(async (req, res) => {
  const result = await listExaminations(
    requireActor(req),
    req.query as Record<string, unknown>,
  );
  sendPaginated(res, result);
});

export const getExamByIdController = asyncHandler(async (req, res) => {
  const exam = await getExaminationById(requireActor(req), req.params.examId!);
  sendSuccess(res, exam);
});

export const updateExamStatusController = asyncHandler(async (req, res) => {
  const updated = await updateExaminationStatus(
    requireActor(req),
    req.params.examId!,
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, updated);
});

export const createMcqTestController = asyncHandler(async (req, res) => {
  const test = await createMcqTest(
    requireActor(req),
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, test, { statusCode: 201 });
});

export const updateMcqTestController = asyncHandler(async (req, res) => {
  const test = await updateMcqTest(
    requireActor(req),
    req.params.examId!,
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, test);
});

export const deleteMcqTestController = asyncHandler(async (req, res) => {
  const result = await deleteMcqTest(
    requireActor(req),
    req.params.examId!,
    getTraceContext(req),
  );
  sendSuccess(res, result);
});

export const listMcqTestsController = asyncHandler(async (req, res) => {
  const result = await listMcqTests(
    requireActor(req),
    req.query as Record<string, unknown>,
  );
  sendPaginated(res, result);
});

export const getMcqTestDetailController = asyncHandler(async (req, res) => {
  const test = await getMcqTestDetail(requireActor(req), req.params.examId!);
  sendSuccess(res, test);
});

export const publishMcqTestController = asyncHandler(async (req, res) => {
  const action = req.body.mode === 'SCHEDULED' ? 'SCHEDULE' : 'PUBLISH';
  const test = await publishOrCompleteMcqTest(
    requireActor(req),
    req.params.examId!,
    action,
    {
      scheduledDate: req.body.scheduledDate,
      scheduledStartTime: req.body.scheduledStartTime,
    },
    getTraceContext(req),
  );
  sendSuccess(res, test);
});

export const completeMcqTestController = asyncHandler(async (req, res) => {
  const test = await publishOrCompleteMcqTest(
    requireActor(req),
    req.params.examId!,
    'COMPLETE',
    undefined,
    getTraceContext(req),
  );
  sendSuccess(res, test);
});

export const startMcqAttemptController = asyncHandler(async (req, res) => {
  const started = await startMcqAttempt(requireActor(req), req.params.examId!);
  sendSuccess(res, started);
});

export const submitMcqAttemptController = asyncHandler(async (req, res) => {
  const result = await submitMcqAttempt(
    requireActor(req),
    req.params.examId!,
    req.body,
  );
  sendSuccess(res, result);
});

export const getMcqResultsController = asyncHandler(async (req, res) => {
  const result = await getMcqTestResultsDashboard(
    requireActor(req),
    req.params.examId!,
  );
  sendSuccess(res, result);
});

export const getMcqAttemptReviewController = asyncHandler(async (req, res) => {
  const query = req.query as unknown as {
    readonly attemptId?: string;
    readonly studentId?: string;
  };
  const review = await getMcqAttemptReview(
    requireActor(req),
    req.params.examId!,
    query,
  );
  sendSuccess(res, review);
});

export const deleteMcqAttemptHistoryController = asyncHandler(
  async (req, res) => {
    const result = await deleteMcqAttemptHistory(
      requireActor(req),
      req.params.examId!,
      req.params.attemptId!,
      getTraceContext(req),
    );
    sendSuccess(res, result);
  },
);

export const clearMcqTestHistoryController = asyncHandler(async (req, res) => {
  const result = await clearMcqTestHistory(
    requireActor(req),
    req.params.examId!,
    getTraceContext(req),
  );
  sendSuccess(res, result);
});

export const saveMarksDraftController = asyncHandler(async (req, res) => {
  const sheet = await saveMarksDraft(
    requireActor(req),
    req.params.examId!,
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, sheet);
});

export const submitMarksController = asyncHandler(async (req, res) => {
  const sheet = await submitMarksForReview(
    requireActor(req),
    req.params.examId!,
    getTraceContext(req),
  );
  sendSuccess(res, sheet);
});

export const reviewMarksController = asyncHandler(async (req, res) => {
  const sheet = await reviewMarksSheet(
    requireActor(req),
    req.params.examId!,
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, sheet);
});

export const updateMarksVisibilityController = asyncHandler(
  async (req, res) => {
    const sheet = await updateMarksVisibility(
      requireActor(req),
      req.params.examId!,
      req.body,
    );
    sendSuccess(res, sheet);
  },
);

export const getExamResultsController = asyncHandler(async (req, res) => {
  const results = await getExamResults(requireActor(req), req.params.examId!);
  sendSuccess(res, results);
});

export const getStudentResultsController = asyncHandler(async (req, res) => {
  const results = await getStudentResults(
    requireActor(req),
    req.params.studentId!,
  );
  sendSuccess(res, results);
});

export const saveMcqAttemptAnswersController = asyncHandler(
  async (req, res) => {
    const saved = await saveMcqAttemptAnswers(
      requireActor(req),
      req.params.examId!,
      req.body.answers,
      Boolean(req.body.replace),
    );
    sendSuccess(res, saved);
  },
);

export const reorderMcqQuestionsController = asyncHandler(
  async (req, res) => {
    const updated = await reorderMcqTestQuestions(
      requireActor(req),
      req.params.examId!,
      req.body.orderedQuestionIds,
      getTraceContext(req),
    );
    sendSuccess(res, updated);
  },
);

export const deleteMcqQuestionController = asyncHandler(async (req, res) => {
  const updated = await deleteMcqTestQuestion(
    requireActor(req),
    req.params.examId!,
    req.params.questionId!,
    getTraceContext(req),
  );
  sendSuccess(res, updated);
});

export const correctExamResultsController = asyncHandler(async (req, res) => {
  const updated = await correctExamResults(
    requireActor(req),
    req.params.examId!,
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, updated);
});
