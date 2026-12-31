import type { Response } from 'express';
import type { AuthenticatedActor } from '../middleware/auth.middleware';
import { assertTeacherAssignedClassAndSubject } from '../middleware/rbac.middleware';
import { ClassBatchModel } from '../models/academic.model';
import { AttendanceRecordModel, AttendanceSessionModel } from '../models/attendance.model';
import { AuditLogModel } from '../models/audit-log.model';
import { ExamModel, MarksSheetModel } from '../models/examination.model';
import { InstituteModel } from '../models/institute.model';
import { McqAttemptModel, McqTestModel } from '../models/mcq.model';
import { UserModel } from '../models/user.model';
import { AppError } from '../utils/app-error';
import { streamCsvResponse } from '../utils/csv';
import { escapeSearchRegex, parsePagination } from '../utils/pagination';
import {
  renderMarksheetPdfToStream,
  renderStudentProgressPdfToStream,
} from '../utils/pdf-marksheet';
import { computeRankedExamRows } from './results.service';
import { getStudentAttendanceSummary } from './attendance.service';
import { getStudentResults } from './results.service';

export interface ReportFilterQuery {
  readonly classId?: string;
  readonly batchId?: string;
  readonly examId?: string;
  readonly studentId?: string;
  readonly teacherId?: string;
  readonly category?: string;
  readonly status?: string;
  readonly search?: string;
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly month?: string;
  readonly groupBy?:
    | 'daily'
    | 'monthly'
    | 'student'
    | 'class'
    | 'teacher'
    | 'late-absent'
    | 'records';
  readonly page?: number;
  readonly limit?: number;
  readonly format?: 'json' | 'csv';
}

interface AggregatedAttendanceCounts {
  readonly totalRecords: number;
  readonly present: number;
  readonly late: number;
  readonly absent: number;
  readonly notSubmitted: number;
  readonly pendingReview: number;
  readonly holiday: number;
}

const ATTENDANCE_GROUP_ACCUMULATORS = {
  totalRecords: { $sum: 1 },
  present: { $sum: { $cond: [{ $eq: ['$status', 'PRESENT'] }, 1, 0] } },
  late: { $sum: { $cond: [{ $eq: ['$status', 'LATE'] }, 1, 0] } },
  absent: { $sum: { $cond: [{ $eq: ['$status', 'ABSENT'] }, 1, 0] } },
  notSubmitted: {
    $sum: { $cond: [{ $eq: ['$status', 'NOT_SUBMITTED'] }, 1, 0] },
  },
  pendingReview: {
    $sum: { $cond: [{ $eq: ['$status', 'PENDING_REVIEW'] }, 1, 0] },
  },
  holiday: { $sum: { $cond: [{ $eq: ['$status', 'HOLIDAY'] }, 1, 0] } },
} as const;

const ATTENDANCE_FACET_TOTAL_SUMS = {
  _id: null,
  totalRecords: { $sum: '$totalRecords' },
  present: { $sum: '$present' },
  late: { $sum: '$late' },
  absent: { $sum: '$absent' },
  notSubmitted: { $sum: '$notSubmitted' },
  pendingReview: { $sum: '$pendingReview' },
  holiday: { $sum: '$holiday' },
} as const;

function finalizeAttendanceCounts(
  counts: Partial<AggregatedAttendanceCounts> | undefined,
) {
  const totalRecords = counts?.totalRecords ?? 0;
  const present = counts?.present ?? 0;
  const late = counts?.late ?? 0;
  const absent = counts?.absent ?? 0;
  const notSubmitted = counts?.notSubmitted ?? 0;
  const pendingReview = counts?.pendingReview ?? 0;
  const holiday = counts?.holiday ?? 0;
  const countable = present + late + absent + notSubmitted;
  const attendancePercentage =
    countable > 0
      ? Math.round(((present + late) / countable) * 10000) / 100
      : 100;

  return {
    totalRecords,
    present,
    late,
    absent,
    notSubmitted,
    pendingReview,
    holiday,
    attendancePercentage,
  };
}

function summarizeStatusBuckets(
  buckets: readonly { readonly _id: string; readonly count: number }[],
) {
  let totalRecords = 0;
  let present = 0;
  let late = 0;
  let absent = 0;
  let notSubmitted = 0;
  let pendingReview = 0;
  let holiday = 0;

  for (const b of buckets) {
    totalRecords += b.count;
    if (b._id === 'PRESENT') present = b.count;
    else if (b._id === 'LATE') late = b.count;
    else if (b._id === 'ABSENT') absent = b.count;
    else if (b._id === 'NOT_SUBMITTED') notSubmitted = b.count;
    else if (b._id === 'PENDING_REVIEW') pendingReview = b.count;
    else if (b._id === 'HOLIDAY') holiday = b.count;
  }

  return finalizeAttendanceCounts({
    totalRecords,
    present,
    late,
    absent,
    notSubmitted,
    pendingReview,
    holiday,
  });
}

function summarizeAttendanceRecords(
  records: readonly { readonly status: string }[],
) {
  let presentCount = 0;
  let lateCount = 0;
  let absentCount = 0;
  let notSubmittedCount = 0;
  let pendingReviewCount = 0;
  let holidayCount = 0;

  for (const r of records) {
    if (r.status === 'PRESENT') presentCount += 1;
    else if (r.status === 'LATE') lateCount += 1;
    else if (r.status === 'ABSENT') absentCount += 1;
    else if (r.status === 'NOT_SUBMITTED') notSubmittedCount += 1;
    else if (r.status === 'PENDING_REVIEW') pendingReviewCount += 1;
    else if (r.status === 'HOLIDAY') holidayCount += 1;
  }

  const countable = presentCount + lateCount + absentCount + notSubmittedCount;
  const attendancePercentage =
    countable > 0
      ? Math.round(((presentCount + lateCount) / countable) * 10000) / 100
      : 100;

  return {
    totalRecords: records.length,
    present: presentCount,
    late: lateCount,
    absent: absentCount,
    notSubmitted: notSubmittedCount,
    pendingReview: pendingReviewCount,
    holiday: holidayCount,
    attendancePercentage,
  };
}

async function resolveTeacherAssignedClasses(teacherId: string): Promise<string[]> {
  const teacher = await UserModel.findById(teacherId)
    .select('assignedClassIds')
    .lean();
  return teacher?.assignedClassIds ?? [];
}

export async function generateAttendanceReport(
  actor: AuthenticatedActor,
  query: ReportFilterQuery,
) {
  const filter: Record<string, unknown> = { instituteId: actor.instituteId };

  if (query.classId) filter.classId = query.classId;
  if (query.batchId) filter.batchId = query.batchId;
  if (query.studentId) filter.studentId = query.studentId;
  if (query.fromDate || query.toDate || query.month) {
    const range: Record<string, string> = {};
    if (query.month) {
      range.$gte = `${query.month}-01`;
      range.$lte = `${query.month}-31`;
    }
    if (query.fromDate) range.$gte = query.fromDate;
    if (query.toDate) range.$lte = query.toDate;
    filter.attendanceDate = range;
  }

  if (actor.role === 'student') {
    if (query.studentId && query.studentId !== actor.userId) {
      throw AppError.forbidden('Students can only export their own attendance report.');
    }
    filter.studentId = actor.userId;
  } else if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    const linked = parent?.linkedStudentIds ?? [];
    if (query.studentId && !linked.includes(query.studentId)) {
      throw AppError.forbidden('Parents can only view linked child reports.');
    }
    filter.studentId = query.studentId ? query.studentId : { $in: linked };
  } else if (actor.role === 'teacher') {
    const assigned = await resolveTeacherAssignedClasses(actor.userId);
    if (query.classId && !assigned.includes(query.classId)) {
      throw AppError.forbidden('Teachers cannot export reports for unassigned classes.');
    }
    if (query.teacherId && query.teacherId !== actor.userId) {
      throw AppError.forbidden('Teachers can only view their own attendance report.');
    }
    filter.classId = query.classId ? query.classId : { $in: assigned };
  }

  const groupBy = query.groupBy ?? 'records';
  const { page, limit, skip } = parsePagination(
    { page: query.page, limit: query.limit },
    { limit: 50, maxLimit: 200 },
  );

  // Teacher-wise summary report aggregates sessions conducted with status sub-pipelines
  if (groupBy === 'teacher') {
    if (actor.role === 'student' || actor.role === 'parent') {
      throw AppError.forbidden('Students and parents cannot access teacher-wise attendance reports.');
    }
    const sessionMatch: Record<string, unknown> = { instituteId: actor.instituteId };
    if (actor.role === 'teacher') {
      sessionMatch.teacherId = actor.userId;
    } else if (query.teacherId) {
      sessionMatch.teacherId = query.teacherId;
    }
    if (filter.attendanceDate) {
      sessionMatch.attendanceDate = filter.attendanceDate;
    }
    if (query.classId) {
      sessionMatch.classId = query.classId;
    }

    const [facetResult] = await AttendanceSessionModel.aggregate<{
      metadata: { totalItems: number }[];
      rows: (AggregatedAttendanceCounts & {
        _id: string;
        sessionsConducted: number;
      })[];
      totals: AggregatedAttendanceCounts[];
    }>([
      { $match: sessionMatch },
      {
        $lookup: {
          from: AttendanceRecordModel.collection.name,
          let: { sid: { $toString: '$_id' } },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$instituteId', actor.instituteId] },
                    { $eq: ['$sessionId', '$$sid'] },
                  ],
                },
              },
            },
            { $group: { _id: '$status', count: { $sum: 1 } } },
          ],
          as: 'statusBuckets',
        },
      },
      {
        $unwind: {
          path: '$statusBuckets',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $group: {
          _id: '$teacherId',
          sessionsSet: { $addToSet: '$_id' },
          totalRecords: { $sum: { $ifNull: ['$statusBuckets.count', 0] } },
          present: {
            $sum: {
              $cond: [
                { $eq: ['$statusBuckets._id', 'PRESENT'] },
                '$statusBuckets.count',
                0,
              ],
            },
          },
          late: {
            $sum: {
              $cond: [
                { $eq: ['$statusBuckets._id', 'LATE'] },
                '$statusBuckets.count',
                0,
              ],
            },
          },
          absent: {
            $sum: {
              $cond: [
                { $eq: ['$statusBuckets._id', 'ABSENT'] },
                '$statusBuckets.count',
                0,
              ],
            },
          },
          notSubmitted: {
            $sum: {
              $cond: [
                { $eq: ['$statusBuckets._id', 'NOT_SUBMITTED'] },
                '$statusBuckets.count',
                0,
              ],
            },
          },
          pendingReview: {
            $sum: {
              $cond: [
                { $eq: ['$statusBuckets._id', 'PENDING_REVIEW'] },
                '$statusBuckets.count',
                0,
              ],
            },
          },
          holiday: {
            $sum: {
              $cond: [
                { $eq: ['$statusBuckets._id', 'HOLIDAY'] },
                '$statusBuckets.count',
                0,
              ],
            },
          },
        },
      },
      {
        $project: {
          _id: 1,
          sessionsConducted: { $size: '$sessionsSet' },
          totalRecords: 1,
          present: 1,
          late: 1,
          absent: 1,
          notSubmitted: 1,
          pendingReview: 1,
          holiday: 1,
        },
      },
      { $sort: { sessionsConducted: -1, _id: 1 } },
      {
        $facet: {
          metadata: [{ $count: 'totalItems' }],
          rows: [{ $skip: skip }, { $limit: limit }],
          totals: [{ $group: ATTENDANCE_FACET_TOTAL_SUMS }],
        },
      },
    ]);

    const rowsRaw = facetResult?.rows ?? [];
    const totalItems = facetResult?.metadata?.[0]?.totalItems ?? rowsRaw.length;
    const teacherIds = rowsRaw.map((r) => r._id);
    const teachers =
      teacherIds.length > 0
        ? await UserModel.find({ _id: { $in: teacherIds } })
            .select('fullName employeeCode')
            .lean()
        : [];
    const teacherById = new Map(teachers.map((t) => [String(t._id), t]));

    return {
      groupBy: 'teacher' as const,
      summary: finalizeAttendanceCounts(facetResult?.totals?.[0]),
      meta: {
        page,
        limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      },
      rows: rowsRaw.map((r) => {
        const t = teacherById.get(r._id);
        return {
          teacherId: r._id,
          teacherName: t?.fullName ?? 'Teacher',
          employeeCode: t?.employeeCode ?? '',
          sessionsConducted: r.sessionsConducted,
          ...finalizeAttendanceCounts(r),
        };
      }),
    };
  }

  if (groupBy === 'late-absent') {
    const lateAbsentMatch = {
      ...filter,
      status: { $in: ['LATE', 'ABSENT'] },
    };

    const [facetResult] = await AttendanceRecordModel.aggregate<{
      metadata: { totalItems: number }[];
      rows: {
        _id: string;
        late: number;
        absent: number;
        totalLateAndAbsent: number;
        latestAttendanceDate: string;
      }[];
      totals: AggregatedAttendanceCounts[];
    }>([
      { $match: lateAbsentMatch },
      {
        $group: {
          _id: '$studentId',
          late: { $sum: { $cond: [{ $eq: ['$status', 'LATE'] }, 1, 0] } },
          absent: { $sum: { $cond: [{ $eq: ['$status', 'ABSENT'] }, 1, 0] } },
          totalLateAndAbsent: { $sum: 1 },
          latestAttendanceDate: { $max: '$attendanceDate' },
        },
      },
      { $sort: { totalLateAndAbsent: -1, absent: -1, _id: 1 } },
      {
        $facet: {
          metadata: [{ $count: 'totalItems' }],
          rows: [{ $skip: skip }, { $limit: limit }],
          totals: [
            {
              $group: {
                _id: null,
                totalRecords: { $sum: '$totalLateAndAbsent' },
                late: { $sum: '$late' },
                absent: { $sum: '$absent' },
              },
            },
          ],
        },
      },
    ]);

    const rowsRaw = facetResult?.rows ?? [];
    const totalItems = facetResult?.metadata?.[0]?.totalItems ?? rowsRaw.length;
    const studentIds = rowsRaw.map((r) => r._id);
    const students =
      studentIds.length > 0
        ? await UserModel.find({ _id: { $in: studentIds } })
            .select('fullName rollNumber classId batchId')
            .lean()
        : [];
    const studentById = new Map(students.map((s) => [String(s._id), s]));

    return {
      groupBy: 'late-absent' as const,
      summary: finalizeAttendanceCounts(facetResult?.totals?.[0]),
      meta: {
        page,
        limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      },
      rows: rowsRaw.map((r) => {
        const s = studentById.get(r._id);
        return {
          studentId: r._id,
          studentName: s?.fullName ?? 'Student',
          rollNumber: s?.rollNumber ?? null,
          classId: s?.classId ?? null,
          batchId: s?.batchId ?? null,
          late: r.late,
          absent: r.absent,
          totalLateAndAbsent: r.totalLateAndAbsent,
          latestAttendanceDate: r.latestAttendanceDate,
        };
      }),
    };
  }

  if (
    groupBy === 'daily' ||
    groupBy === 'monthly' ||
    groupBy === 'student' ||
    groupBy === 'class'
  ) {
    const groupIdExpr: string | Record<string, unknown> =
      groupBy === 'daily'
        ? '$attendanceDate'
        : groupBy === 'monthly'
          ? { $substrCP: ['$attendanceDate', 0, 7] }
          : groupBy === 'student'
            ? '$studentId'
            : '$classId';

    const sortDir = groupBy === 'daily' || groupBy === 'monthly' ? -1 : 1;

    const [facetResult] = await AttendanceRecordModel.aggregate<{
      metadata: { totalItems: number }[];
      rows: (AggregatedAttendanceCounts & { _id: string })[];
      totals: AggregatedAttendanceCounts[];
    }>([
      { $match: filter },
      {
        $group: {
          _id: groupIdExpr,
          ...ATTENDANCE_GROUP_ACCUMULATORS,
        },
      },
      { $sort: { _id: sortDir } },
      {
        $facet: {
          metadata: [{ $count: 'totalItems' }],
          rows: [{ $skip: skip }, { $limit: limit }],
          totals: [{ $group: ATTENDANCE_FACET_TOTAL_SUMS }],
        },
      },
    ]);

    const rowsRaw = facetResult?.rows ?? [];
    const totalItems = facetResult?.metadata?.[0]?.totalItems ?? rowsRaw.length;
    const pagedKeys = rowsRaw.map((r) => r._id);

    let nameMap = new Map<string, string>();
    if (groupBy === 'student' && pagedKeys.length > 0) {
      const students = await UserModel.find({ _id: { $in: pagedKeys } })
        .select('fullName rollNumber')
        .lean();
      nameMap = new Map(
        students.map((s) => [
          String(s._id),
          `${s.fullName}${s.rollNumber ? ` (${s.rollNumber})` : ''}`,
        ]),
      );
    } else if (groupBy === 'class' && pagedKeys.length > 0) {
      const classes = await ClassBatchModel.find({ _id: { $in: pagedKeys } })
        .select('className batchName')
        .lean();
      nameMap = new Map(
        classes.map((c) => [String(c._id), `${c.className} (${c.batchName})`]),
      );
    }

    return {
      groupBy,
      summary: finalizeAttendanceCounts(facetResult?.totals?.[0]),
      meta: {
        page,
        limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / limit)),
      },
      rows: rowsRaw.map((r) => ({
        groupKey: r._id,
        label: nameMap.get(r._id) ?? r._id,
        ...finalizeAttendanceCounts(r),
      })),
    };
  }

  if (query.format === 'csv') {
    const records = await AttendanceRecordModel.find(filter)
      .select('attendanceDate studentId classId batchId status method note')
      .sort({ attendanceDate: -1 })
      .limit(10000)
      .lean();

    return {
      groupBy: 'records' as const,
      summary: summarizeAttendanceRecords(records),
      meta: {
        page: 1,
        limit: records.length,
        totalItems: records.length,
        totalPages: 1,
      },
      rows: records.map((r) => ({
        date: r.attendanceDate,
        studentId: r.studentId,
        classId: r.classId,
        batchId: r.batchId ?? '',
        status: r.status,
        method: r.method,
        note: r.note,
      })),
    };
  }

  const [statusBuckets, pagedRecords] = await Promise.all([
    AttendanceRecordModel.aggregate<{ _id: string; count: number }>([
      { $match: filter },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    AttendanceRecordModel.find(filter)
      .select('attendanceDate studentId classId batchId status method note')
      .sort({ attendanceDate: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
  ]);

  const summary = summarizeStatusBuckets(statusBuckets);
  const totalItems = summary.totalRecords;

  return {
    groupBy: 'records' as const,
    summary,
    meta: {
      page,
      limit,
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / limit)),
    },
    rows: pagedRecords.map((r) => ({
      date: r.attendanceDate,
      studentId: r.studentId,
      classId: r.classId,
      batchId: r.batchId ?? '',
      status: r.status,
      method: r.method,
      note: r.note,
    })),
  };
}

export async function generateExaminationReport(
  actor: AuthenticatedActor,
  query: ReportFilterQuery,
) {
  const sheetFilter: Record<string, unknown> = { instituteId: actor.instituteId };
  if (query.examId) sheetFilter.examId = query.examId;
  if (query.classId) sheetFilter.classId = query.classId;

  let allowedStudentIds: Set<string> | null = null;
  if (actor.role === 'student') {
    sheetFilter.workflowStatus = 'PUBLISHED';
    sheetFilter['rows.studentId'] = actor.userId;
    allowedStudentIds = new Set([actor.userId]);
  } else if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    const linked = parent?.linkedStudentIds ?? [];
    if (query.studentId && !linked.includes(query.studentId)) {
      throw AppError.forbidden('Parents can only access reports for linked children.');
    }
    sheetFilter.workflowStatus = 'PUBLISHED';
    sheetFilter['rows.studentId'] = query.studentId
      ? query.studentId
      : { $in: linked };
    allowedStudentIds = new Set(query.studentId ? [query.studentId] : linked);
  } else if (actor.role === 'teacher') {
    const assigned = await resolveTeacherAssignedClasses(actor.userId);
    if (query.classId && !assigned.includes(query.classId)) {
      throw AppError.forbidden('Teachers cannot access exam reports for unassigned classes.');
    }
    sheetFilter.classId = query.classId ? query.classId : { $in: assigned };
  }

  const sheets = await MarksSheetModel.find(sheetFilter)
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();

  const examIds = sheets.map((s) => s.examId);
  const exams = await ExamModel.find({ _id: { $in: examIds } })
    .select('title examDate className')
    .lean();
  const examById = new Map(exams.map((e) => [String(e._id), e]));
  const searchLower = query.search?.trim().toLowerCase() ?? '';

  const allRows: {
    readonly examId: string;
    readonly examTitle: string;
    readonly examDate: string;
    readonly studentId: string;
    readonly studentName: string;
    readonly rollNumber: string;
    readonly obtainedMarks: number;
    readonly totalMaxMarks: number;
    readonly percentage: number;
    readonly grade: string;
    readonly passed: boolean;
    readonly rank: number | null;
  }[] = [];

  for (const sheet of sheets) {
    const exam = examById.get(sheet.examId);
    const examDate = exam?.examDate ?? '';
    if (query.fromDate && examDate && examDate < query.fromDate) continue;
    if (query.toDate && examDate && examDate > query.toDate) continue;

    const computed = computeRankedExamRows(sheet.rows);
    for (const r of computed.rows) {
      if (allowedStudentIds && !allowedStudentIds.has(r.studentId)) {
        continue;
      }
      if (query.studentId && r.studentId !== query.studentId) {
        continue;
      }
      if (query.batchId && r.batchId !== query.batchId) {
        continue;
      }
      if (searchLower) {
        const hay =
          `${r.studentName} ${r.rollNumber} ${exam?.title ?? ''}`.toLowerCase();
        if (!hay.includes(searchLower)) continue;
      }
      allRows.push({
        examId: sheet.examId,
        examTitle: exam?.title ?? 'Examination',
        examDate,
        studentId: r.studentId,
        studentName: r.studentName,
        rollNumber: r.rollNumber,
        obtainedMarks: r.obtainedMarks,
        totalMaxMarks: r.totalMaxMarks,
        percentage: r.percentage,
        grade: r.grade,
        passed: r.passed,
        rank:
          actor.role === 'student' && !sheet.visibility.showRankingsToStudents
            ? null
            : actor.role === 'parent' && !sheet.visibility.showRankingsToParents
              ? null
              : r.rank,
      });
    }
  }

  const { page, limit, skip } = parsePagination(
    { page: query.page, limit: query.limit },
    { limit: 50, maxLimit: 200 },
  );
  const totalItems = allRows.length;
  const rows =
    query.format === 'csv' ? allRows : allRows.slice(skip, skip + limit);

  return {
    totalEntries: totalItems,
    meta: {
      page,
      limit,
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / limit)),
    },
    rows,
  };
}

export async function generateStudentProgressReport(
  actor: AuthenticatedActor,
  studentId: string,
  query: ReportFilterQuery,
) {
  const [attendance, results] = await Promise.all([
    getStudentAttendanceSummary(actor, studentId, {
      fromDate: query.fromDate,
      toDate: query.toDate,
    }),
    getStudentResults(actor, studentId),
  ]);

  const examAvgPercentage =
    results.examResults.length > 0
      ? Math.round(
          (results.examResults.reduce((s, r) => s + r.percentage, 0) /
            results.examResults.length) *
            100,
        ) / 100
      : null;

  const mcqAvgPercentage =
    results.mcqResults.length > 0
      ? Math.round(
          (results.mcqResults.reduce((s, r) => s + r.percentage, 0) /
            results.mcqResults.length) *
            100,
        ) / 100
      : null;

  return {
    studentId,
    studentName: attendance.studentName,
    rollNumber: attendance.rollNumber,
    attendanceSummary: {
      attendancePercentage: attendance.attendancePercentage,
      presentCount: attendance.presentCount,
      lateCount: attendance.lateCount,
      absentCount: attendance.absentCount,
      totalMarkedSessions: attendance.totalMarkedSessions,
    },
    academicSummary: {
      publishedExamsCount: results.examResults.length,
      examAveragePercentage: examAvgPercentage,
      completedMcqTestsCount: results.mcqResults.length,
      mcqAveragePercentage: mcqAvgPercentage,
    },
    examResults: results.examResults,
    mcqResults: results.mcqResults,
  };
}

export async function generateClassBatchSummaryReport(
  actor: AuthenticatedActor,
  query: ReportFilterQuery,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Students and parents cannot access institute class summaries.');
  }

  const classFilter: Record<string, unknown> = { instituteId: actor.instituteId };
  if (query.classId) classFilter._id = query.classId;
  if (actor.role === 'teacher') {
    const assigned = await resolveTeacherAssignedClasses(actor.userId);
    if (query.classId && !assigned.includes(query.classId)) {
      throw AppError.forbidden('Teachers can only inspect assigned class summaries.');
    }
    classFilter._id = query.classId ? query.classId : { $in: assigned };
  }

  const classes = await ClassBatchModel.find(classFilter).lean();
  const classIds = classes.map((c) => String(c._id));

  const [students, attendanceRecords, publishedSheets, mcqTests] = await Promise.all([
    UserModel.find({
      instituteId: actor.instituteId,
      role: 'student',
      classId: { $in: classIds },
      status: 'ACTIVE',
    })
      .select('classId')
      .lean(),
    AttendanceRecordModel.find({
      instituteId: actor.instituteId,
      classId: { $in: classIds },
    })
      .select('classId status')
      .lean(),
    MarksSheetModel.find({
      instituteId: actor.instituteId,
      classId: { $in: classIds },
      workflowStatus: 'PUBLISHED',
    }).lean(),
    McqTestModel.find({
      instituteId: actor.instituteId,
      classId: { $in: classIds },
    })
      .select('_id classId status')
      .lean(),
  ]);

  const rows = classes.map((cls) => {
    const cid = String(cls._id);
    const studentCount = students.filter((s) => s.classId === cid).length;
    const clsAtt = attendanceRecords.filter((r) => r.classId === cid);
    const presentLike = clsAtt.filter(
      (r) => r.status === 'PRESENT' || r.status === 'LATE',
    ).length;
    const attCountable = clsAtt.filter(
      (r) =>
        r.status === 'PRESENT' || r.status === 'LATE' || r.status === 'ABSENT',
    ).length;
    const avgAttendancePercentage =
      attCountable > 0
        ? Math.round((presentLike / attCountable) * 10000) / 100
        : 100;

    const clsSheets = publishedSheets.filter((s) => s.classId === cid);
    let totalScored = 0;
    let totalPass = 0;
    for (const s of clsSheets) {
      const computed = computeRankedExamRows(s.rows);
      totalScored += computed.passCount + computed.failCount;
      totalPass += computed.passCount;
    }

    return {
      classId: cid,
      classCode: cls.classCode,
      className: cls.className,
      batchCode: cls.batchCode,
      batchName: cls.batchName,
      activeStudentCount: studentCount,
      averageAttendancePercentage: avgAttendancePercentage,
      publishedExamsCount: clsSheets.length,
      examPassRatePercentage:
        totalScored > 0
          ? Math.round((totalPass / totalScored) * 10000) / 100
          : null,
      mcqTestsCount: mcqTests.filter((m) => m.classId === cid).length,
    };
  });

  return {
    totalClasses: rows.length,
    rows,
  };
}

export async function generateTeacherPerformanceReport(
  actor: AuthenticatedActor,
  query: ReportFilterQuery,
) {
  if (actor.role !== 'admin' && actor.role !== 'teacher') {
    throw AppError.forbidden('Only administrators or self-scoped teachers can view teacher performance.');
  }

  if (actor.role === 'teacher' && query.teacherId && query.teacherId !== actor.userId) {
    throw AppError.forbidden('Teachers can only view their own performance summary.');
  }

  const { page, limit, skip } = parsePagination(
    { page: query.page, limit: query.limit },
    { limit: 30, maxLimit: 100 },
  );

  const teacherFilter: Record<string, unknown> = {
    instituteId: actor.instituteId,
    role: 'teacher',
  };
  if (actor.role === 'teacher') {
    teacherFilter._id = actor.userId;
  } else if (query.teacherId) {
    teacherFilter._id = query.teacherId;
  }
  if (query.search && query.search.trim().length > 0) {
    const safeRx = new RegExp(escapeSearchRegex(query.search.trim()), 'i');
    teacherFilter.$or = [{ fullName: safeRx }, { employeeCode: safeRx }];
  }

  const [teachers, totalTeachers] = await Promise.all([
    UserModel.find(teacherFilter)
      .select('fullName employeeCode assignedClassIds assignedSubjects')
      .sort({ fullName: 1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    UserModel.countDocuments(teacherFilter),
  ]);
  const teacherIds = teachers.map((t) => String(t._id));

  const [sessions, exams, mcqTests] = await Promise.all([
    AttendanceSessionModel.find({
      instituteId: actor.instituteId,
      teacherId: { $in: teacherIds },
    })
      .select('teacherId')
      .lean(),
    ExamModel.find({
      instituteId: actor.instituteId,
      examinerTeacherId: { $in: teacherIds },
    })
      .select('examinerTeacherId')
      .lean(),
    McqTestModel.find({
      instituteId: actor.instituteId,
      createdById: { $in: teacherIds },
    })
      .select('_id createdById status')
      .lean(),
  ]);

  const mcqTestIds = mcqTests.map((t) => String(t._id));
  const mcqAttempts = await McqAttemptModel.find({
    testId: { $in: mcqTestIds },
    status: 'SUBMITTED',
  })
    .select('testId passed percentage')
    .lean();

  const rows = teachers.map((t) => {
    const tid = String(t._id);
    const ownedTests = mcqTests.filter((m) => m.createdById === tid);
    const ownedTestIdSet = new Set(ownedTests.map((m) => String(m._id)));
    const ownedAttempts = mcqAttempts.filter((a) => ownedTestIdSet.has(a.testId));
    const mcqPassCount = ownedAttempts.filter((a) => a.passed).length;

    return {
      teacherId: tid,
      teacherName: t.fullName,
      employeeCode: t.employeeCode ?? '',
      assignedClassesCount: t.assignedClassIds.length,
      attendanceSessionsConducted: sessions.filter((s) => s.teacherId === tid).length,
      examinationsManaged: exams.filter((e) => e.examinerTeacherId === tid).length,
      mcqTestsCreated: ownedTests.length,
      mcqSubmittedAttempts: ownedAttempts.length,
      mcqPassPercentage:
        ownedAttempts.length > 0
          ? Math.round((mcqPassCount / ownedAttempts.length) * 10000) / 100
          : null,
    };
  });

  return {
    totalTeachers,
    meta: {
      page,
      limit,
      totalItems: totalTeachers,
      totalPages: Math.max(1, Math.ceil(totalTeachers / limit)),
    },
    rows,
  };
}

export async function generateStudentsDirectoryReport(
  actor: AuthenticatedActor,
  query: ReportFilterQuery,
) {
  const { page, limit, skip } = parsePagination(
    { page: query.page, limit: query.limit },
    { limit: 30, maxLimit: 200 },
  );

  const filter: Record<string, unknown> = {
    instituteId: actor.instituteId,
    role: 'student',
  };
  if (query.classId) filter.classId = query.classId;
  if (query.batchId) filter.batchId = query.batchId;
  if (query.status) filter.status = query.status;
  if (query.search && query.search.trim().length > 0) {
    const safeRx = new RegExp(escapeSearchRegex(query.search.trim()), 'i');
    filter.$or = [{ fullName: safeRx }, { rollNumber: safeRx }];
  }

  if (actor.role === 'student') {
    filter._id = actor.userId;
  } else if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    filter._id = { $in: parent?.linkedStudentIds ?? [] };
  } else if (actor.role === 'teacher') {
    const assigned = await resolveTeacherAssignedClasses(actor.userId);
    if (query.classId && !assigned.includes(query.classId)) {
      throw AppError.forbidden(
        'Teachers can only view student reports for their assigned classes.',
      );
    }
    filter.classId = query.classId ? query.classId : { $in: assigned };
  }

  const [students, totalItems] = await Promise.all([
    UserModel.find(filter)
      .select('fullName rollNumber classId batchId status createdAt')
      .sort({ rollNumber: 1, fullName: 1 })
      .skip(query.format === 'csv' ? 0 : skip)
      .limit(query.format === 'csv' ? 2000 : limit)
      .lean(),
    UserModel.countDocuments(filter),
  ]);

  const studentIds = students.map((s) => String(s._id));
  const attRecords =
    studentIds.length > 0
      ? await AttendanceRecordModel.find({
          instituteId: actor.instituteId,
          studentId: { $in: studentIds },
        })
          .select('studentId status')
          .lean()
      : [];

  const attByStudent = new Map<string, { present: number; total: number }>();
  for (const r of attRecords) {
    const b = attByStudent.get(r.studentId) ?? { present: 0, total: 0 };
    if (r.status === 'PRESENT' || r.status === 'LATE') {
      b.present += 1;
      b.total += 1;
    } else if (r.status === 'ABSENT' || r.status === 'NOT_SUBMITTED') {
      b.total += 1;
    }
    attByStudent.set(r.studentId, b);
  }

  const rows = students.map((s) => {
    const sid = String(s._id);
    const att = attByStudent.get(sid) ?? { present: 0, total: 0 };
    return {
      studentId: sid,
      fullName: s.fullName,
      rollNumber: s.rollNumber ?? '',
      classId: s.classId ?? '',
      batchId: s.batchId ?? '',
      status: s.status,
      attendancePercentage:
        att.total > 0 ? Math.round((att.present / att.total) * 10000) / 100 : 100,
    };
  });

  return {
    totalStudents: totalItems,
    meta: {
      page,
      limit,
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / limit)),
    },
    rows,
  };
}

export async function generateInstituteActivityReport(
  actor: AuthenticatedActor,
  query: ReportFilterQuery,
) {
  if (actor.role !== 'admin') {
    throw AppError.forbidden('Only administrators can view institute activity reports.');
  }

  const { page, limit, skip } = parsePagination(
    { page: query.page, limit: query.limit },
    { limit: 30, maxLimit: 200 },
  );

  const filter: Record<string, unknown> = { instituteId: actor.instituteId };
  if (query.category) filter.category = query.category;
  if (query.fromDate || query.toDate) {
    const dtRange: Record<string, Date> = {};
    if (query.fromDate) dtRange.$gte = new Date(`${query.fromDate}T00:00:00.000Z`);
    if (query.toDate) dtRange.$lte = new Date(`${query.toDate}T23:59:59.999Z`);
    filter.occurredAt = dtRange;
  }
  if (query.search && query.search.trim().length > 0) {
    const safeRx = new RegExp(escapeSearchRegex(query.search.trim()), 'i');
    filter.$or = [
      { action: safeRx },
      { actorName: safeRx },
      { reason: safeRx },
    ];
  }

  const [logs, totalItems] = await Promise.all([
    AuditLogModel.find(filter)
      .sort({ occurredAt: -1 })
      .skip(query.format === 'csv' ? 0 : skip)
      .limit(query.format === 'csv' ? 2000 : limit)
      .lean(),
    AuditLogModel.countDocuments(filter),
  ]);

  return {
    totalActivities: totalItems,
    meta: {
      page,
      limit,
      totalItems,
      totalPages: Math.max(1, Math.ceil(totalItems / limit)),
    },
    rows: logs.map((l) => ({
      id: String(l._id),
      category: l.category,
      action: l.action,
      actorName: l.actorName,
      actorRole: l.actorRole,
      targetEntityType: l.targetEntityType,
      targetEntityId: l.targetEntityId,
      reason: l.reason,
      occurredAt: l.occurredAt instanceof Date ? l.occurredAt.toISOString() : String(l.occurredAt),
    })),
  };
}

export async function exportReportAsCsv(params: {
  readonly res: Response;
  readonly reportType:
    | 'attendance'
    | 'examinations'
    | 'results'
    | 'students'
    | 'activity'
    | 'class-summary'
    | 'teacher-performance';
  readonly actor: AuthenticatedActor;
  readonly query: ReportFilterQuery;
}): Promise<void> {
  if (params.reportType === 'attendance') {
    const report = await generateAttendanceReport(params.actor, {
      ...params.query,
      groupBy: 'records',
      format: 'csv',
    });
    const recordRows = report.rows as readonly {
      date: string;
      studentId: string;
      classId: string;
      batchId: string;
      status: string;
      method: string;
      note: string;
    }[];
    await streamCsvResponse({
      res: params.res,
      filename: 'attendance-report.csv',
      headers: ['Date', 'Student ID', 'Class ID', 'Batch ID', 'Status', 'Method', 'Note'],
      rowIterable: recordRows.map((r) => [
        r.date,
        r.studentId,
        r.classId,
        r.batchId,
        r.status,
        r.method,
        r.note,
      ]),
    });
    return;
  }

  if (params.reportType === 'examinations' || params.reportType === 'results') {
    const report = await generateExaminationReport(params.actor, {
      ...params.query,
      format: 'csv',
    });
    await streamCsvResponse({
      res: params.res,
      filename: `${params.reportType}-report.csv`,
      headers: [
        'Exam ID',
        'Exam Title',
        'Exam Date',
        'Student ID',
        'Student Name',
        'Roll Number',
        'Obtained Marks',
        'Max Marks',
        'Percentage',
        'Grade',
        'Result',
        'Rank',
      ],
      rowIterable: report.rows.map((r) => [
        r.examId,
        r.examTitle,
        r.examDate,
        r.studentId,
        r.studentName,
        r.rollNumber,
        r.obtainedMarks,
        r.totalMaxMarks,
        r.percentage,
        r.grade,
        r.passed ? 'PASS' : 'FAIL',
        r.rank ?? '',
      ]),
    });
    return;
  }

  if (params.reportType === 'students') {
    const report = await generateStudentsDirectoryReport(params.actor, {
      ...params.query,
      format: 'csv',
    });
    await streamCsvResponse({
      res: params.res,
      filename: 'students-report.csv',
      headers: [
        'Student ID',
        'Full Name',
        'Roll Number',
        'Class ID',
        'Batch ID',
        'Status',
        'Attendance %',
      ],
      rowIterable: report.rows.map((r) => [
        r.studentId,
        r.fullName,
        r.rollNumber,
        r.classId,
        r.batchId,
        r.status,
        r.attendancePercentage,
      ]),
    });
    return;
  }

  if (params.reportType === 'activity') {
    const report = await generateInstituteActivityReport(params.actor, {
      ...params.query,
      format: 'csv',
    });
    await streamCsvResponse({
      res: params.res,
      filename: 'institute-activity-report.csv',
      headers: [
        'Timestamp',
        'Category',
        'Action',
        'Actor Name',
        'Actor Role',
        'Target Type',
        'Target ID',
        'Reason',
      ],
      rowIterable: report.rows.map((r) => [
        r.occurredAt,
        r.category,
        r.action,
        r.actorName,
        r.actorRole,
        r.targetEntityType,
        r.targetEntityId,
        r.reason,
      ]),
    });
    return;
  }

  if (params.reportType === 'class-summary') {
    const report = await generateClassBatchSummaryReport(params.actor, params.query);
    await streamCsvResponse({
      res: params.res,
      filename: 'class-summary-report.csv',
      headers: [
        'Class ID',
        'Class Code',
        'Class Name',
        'Batch Code',
        'Batch Name',
        'Active Students',
        'Avg Attendance %',
        'Published Exams',
        'Exam Pass Rate %',
        'MCQ Tests',
      ],
      rowIterable: report.rows.map((r) => [
        r.classId,
        r.classCode,
        r.className,
        r.batchCode,
        r.batchName,
        r.activeStudentCount,
        r.averageAttendancePercentage,
        r.publishedExamsCount,
        r.examPassRatePercentage ?? '',
        r.mcqTestsCount,
      ]),
    });
    return;
  }

  const report = await generateTeacherPerformanceReport(params.actor, params.query);
  await streamCsvResponse({
    res: params.res,
    filename: 'teacher-performance-report.csv',
    headers: [
      'Teacher ID',
      'Teacher Name',
      'Employee Code',
      'Assigned Classes',
      'Attendance Sessions',
      'Exams Managed',
      'MCQ Tests Created',
      'MCQ Submissions',
      'MCQ Pass Rate %',
    ],
    rowIterable: report.rows.map((r) => [
      r.teacherId,
      r.teacherName,
      r.employeeCode,
      r.assignedClassesCount,
      r.attendanceSessionsConducted,
      r.examinationsManaged,
      r.mcqTestsCreated,
      r.mcqSubmittedAttempts,
      r.mcqPassPercentage ?? '',
    ]),
  });
}

export async function exportStudentMarksheetPdf(params: {
  readonly actor: AuthenticatedActor;
  readonly examId: string;
  readonly studentId: string;
  readonly res: Response;
}): Promise<void> {
  const { actor, examId, studentId, res } = params;

  if (actor.role === 'student' && actor.userId !== studentId) {
    throw AppError.forbidden('Students can only download their own marksheet PDF.');
  }
  if (actor.role === 'parent') {
    const parent = await UserModel.findById(actor.userId)
      .select('linkedStudentIds')
      .lean();
    if (!parent?.linkedStudentIds.includes(studentId)) {
      throw AppError.forbidden('Parents can only download marksheets for linked children.');
    }
  }

  const [exam, sheet, institute] = await Promise.all([
    ExamModel.findOne({ _id: examId, instituteId: actor.instituteId }).lean(),
    MarksSheetModel.findOne({
      examId,
      instituteId: actor.instituteId,
    }).lean(),
    InstituteModel.findById(actor.instituteId).select('name').lean(),
  ]);

  if (!exam || !sheet) {
    throw AppError.notFound('Marks sheet was not found.');
  }

  if (actor.role === 'teacher') {
    const assigned = await resolveTeacherAssignedClasses(actor.userId);
    assertTeacherAssignedClassAndSubject({
      assignedClassIds: assigned,
      targetClassId: exam.classId,
    });
  }

  if (
    (actor.role === 'student' || actor.role === 'parent') &&
    sheet.workflowStatus !== 'PUBLISHED'
  ) {
    throw AppError.forbidden('Marksheets cannot be exported until results are published.');
  }

  const computed = computeRankedExamRows(sheet.rows);
  const row = computed.rows.find((r) => r.studentId === studentId);
  if (!row) {
    throw AppError.notFound('Student entry not found in this exam marksheet.');
  }

  const includeRank =
    actor.role === 'admin' || actor.role === 'teacher'
      ? true
      : actor.role === 'student'
        ? sheet.visibility.showRankingsToStudents
        : sheet.visibility.showRankingsToParents;

  await renderMarksheetPdfToStream(
    {
      instituteName: institute?.name ?? 'APEX SCHOOLER INSTITUTE',
      studentName: row.studentName,
      rollNumber: row.rollNumber,
      className: exam.className,
      batchName: row.batchName,
      examTitle: exam.title,
      examDate: exam.examDate,
      publishedAtUtc: sheet.publishedAt ? sheet.publishedAt.toISOString() : null,
      obtainedMarks: row.obtainedMarks,
      totalMaxMarks: row.totalMaxMarks,
      totalPassingMarks: row.totalPassingMarks,
      percentage: row.percentage,
      grade: row.grade,
      passed: row.passed,
      rank: includeRank ? row.rank : null,
      subjects: row.subjects,
    },
    res,
    `marksheet-${examId}-${studentId}.pdf`,
  );
}

export async function exportStudentProgressPdf(params: {
  readonly actor: AuthenticatedActor;
  readonly studentId: string;
  readonly query: ReportFilterQuery;
  readonly res: Response;
}): Promise<void> {
  const [progress, institute] = await Promise.all([
    generateStudentProgressReport(params.actor, params.studentId, params.query),
    InstituteModel.findById(params.actor.instituteId).select('name').lean(),
  ]);

  await renderStudentProgressPdfToStream(
    {
      instituteName: institute?.name ?? 'APEX SCHOOLER INSTITUTE',
      studentName: progress.studentName,
      rollNumber: progress.rollNumber ?? 'N/A',
      attendancePercentage: progress.attendanceSummary.attendancePercentage,
      presentCount: progress.attendanceSummary.presentCount,
      lateCount: progress.attendanceSummary.lateCount,
      absentCount: progress.attendanceSummary.absentCount,
      examAveragePercentage: progress.academicSummary.examAveragePercentage,
      mcqAveragePercentage: progress.academicSummary.mcqAveragePercentage,
      examResults: progress.examResults,
      mcqResults: progress.mcqResults,
    },
    params.res,
    `progress-report-${params.studentId}.pdf`,
  );
}
