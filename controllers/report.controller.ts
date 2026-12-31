import {
  exportReportAsCsv,
  exportStudentMarksheetPdf,
  exportStudentProgressPdf,
  generateAttendanceReport,
  generateClassBatchSummaryReport,
  generateExaminationReport,
  generateInstituteActivityReport,
  generateStudentProgressReport,
  generateStudentsDirectoryReport,
  generateTeacherPerformanceReport,
  type ReportFilterQuery,
} from '../services/report.service';
import { sendSuccess } from '../utils/api-response';
import { asyncHandler, requireActor } from '../utils/async-handler';

export const getAttendanceReportController = asyncHandler(async (req, res) => {
  const actor = requireActor(req);
  const query = req.query as unknown as ReportFilterQuery;
  if (query.format === 'csv') {
    await exportReportAsCsv({ res, reportType: 'attendance', actor, query });
    return;
  }
  const report = await generateAttendanceReport(actor, query);
  sendSuccess(res, report);
});

export const getExaminationReportController = asyncHandler(async (req, res) => {
  const actor = requireActor(req);
  const query = req.query as unknown as ReportFilterQuery;
  if (query.format === 'csv') {
    await exportReportAsCsv({ res, reportType: 'examinations', actor, query });
    return;
  }
  const report = await generateExaminationReport(actor, query);
  sendSuccess(res, report);
});

export const getStudentProgressReportController = asyncHandler(
  async (req, res) => {
    const report = await generateStudentProgressReport(
      requireActor(req),
      req.params.studentId!,
      req.query as unknown as ReportFilterQuery,
    );
    sendSuccess(res, report);
  },
);

export const getClassSummaryReportController = asyncHandler(async (req, res) => {
  const actor = requireActor(req);
  const query = req.query as unknown as ReportFilterQuery;
  if (query.format === 'csv') {
    await exportReportAsCsv({ res, reportType: 'class-summary', actor, query });
    return;
  }
  const report = await generateClassBatchSummaryReport(actor, query);
  sendSuccess(res, report);
});

export const getTeacherPerformanceReportController = asyncHandler(
  async (req, res) => {
    const actor = requireActor(req);
    const query = req.query as unknown as ReportFilterQuery;
    if (query.format === 'csv') {
      await exportReportAsCsv({
        res,
        reportType: 'teacher-performance',
        actor,
        query,
      });
      return;
    }
    const report = await generateTeacherPerformanceReport(actor, query);
    sendSuccess(res, report);
  },
);

export const getStudentMarksheetPdfController = asyncHandler(
  async (req, res) => {
    await exportStudentMarksheetPdf({
      actor: requireActor(req),
      examId: req.params.examId!,
      studentId: req.params.studentId!,
      res,
    });
  },
);

export const getStudentsReportController = asyncHandler(async (req, res) => {
  const actor = requireActor(req);
  const query = req.query as unknown as ReportFilterQuery;
  if (query.format === 'csv') {
    await exportReportAsCsv({ res, reportType: 'students', actor, query });
    return;
  }
  const report = await generateStudentsDirectoryReport(actor, query);
  sendSuccess(res, report);
});

export const getResultsReportController = asyncHandler(async (req, res) => {
  const actor = requireActor(req);
  const query = req.query as unknown as ReportFilterQuery;
  if (query.format === 'csv') {
    await exportReportAsCsv({ res, reportType: 'results', actor, query });
    return;
  }
  const report = await generateExaminationReport(actor, query);
  sendSuccess(res, report);
});

export const getActivityReportController = asyncHandler(async (req, res) => {
  const actor = requireActor(req);
  const query = req.query as unknown as ReportFilterQuery;
  if (query.format === 'csv') {
    await exportReportAsCsv({ res, reportType: 'activity', actor, query });
    return;
  }
  const report = await generateInstituteActivityReport(actor, query);
  sendSuccess(res, report);
});

export const getStudentProgressPdfController = asyncHandler(async (req, res) => {
  await exportStudentProgressPdf({
    actor: requireActor(req),
    studentId: req.params.studentId!,
    query: req.query as unknown as ReportFilterQuery,
    res,
  });
});
