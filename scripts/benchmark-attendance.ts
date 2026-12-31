import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { env } from '../config/env';
import {
  AcademicSessionModel,
  ClassBatchModel,
  EnrollmentModel,
} from '../models/academic.model';
import {
  AttendanceRecordModel,
  AttendanceSessionModel,
  type AttendanceStatus,
} from '../models/attendance.model';
import { InstituteModel } from '../models/institute.model';
import { UserModel } from '../models/user.model';
import { createApp } from '../server';

const MONGOD_EXE =
  'C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe';
const MONGO_PORT = 27099;
const SCRATCH_DB_DIR =
  'C:\\Users\\vikay\\.gemini\\antigravity\\brain\\4701254b-b7d6-4ec8-ad24-46daf6db5fd6\\scratch\\mongo-perf';

interface ExplainMetrics {
  readonly stages: string[];
  readonly indexesUsed: string[];
  readonly hasCollScan: boolean;
  readonly hasBlockingSort: boolean;
  readonly executionTimeMillis: number;
  readonly totalDocsExamined: number;
  readonly totalKeysExamined: number;
  readonly nReturned: number;
}

function collectPlanNodes(node: unknown, stages: string[], indexes: string[]): void {
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  if (typeof obj.stage === 'string') {
    stages.push(obj.stage);
  }
  if (typeof obj.indexName === 'string') {
    indexes.push(obj.indexName);
  }
  if (obj.inputStage) collectPlanNodes(obj.inputStage, stages, indexes);
  if (Array.isArray(obj.inputStages)) {
    for (const s of obj.inputStages) collectPlanNodes(s, stages, indexes);
  }
  if (obj.queryPlan) collectPlanNodes(obj.queryPlan, stages, indexes);
}

function extractExplainMetrics(raw: any): ExplainMetrics {
  let cursorRoot = raw;
  if (Array.isArray(raw?.stages) && raw.stages.length > 0 && raw.stages[0]?.$cursor) {
    cursorRoot = raw.stages[0].$cursor;
  }

  const winningPlan =
    cursorRoot?.queryPlanner?.winningPlan ?? raw?.queryPlanner?.winningPlan;
  const stats =
    cursorRoot?.executionStats ??
    raw?.executionStats ??
    (cursorRoot?.executionStats === undefined && raw?.stages?.[0]?.$cursor?.executionStats);

  const stages: string[] = [];
  const indexes: string[] = [];
  collectPlanNodes(winningPlan, stages, indexes);

  const execStages = stats?.executionStages;
  if (stages.length === 0 && execStages) {
    collectPlanNodes(execStages, stages, indexes);
  }

  return {
    stages: stages.length > 0 ? stages : ['AGG_PIPELINE'],
    indexesUsed: Array.from(new Set(indexes)),
    hasCollScan: stages.includes('COLLSCAN'),
    hasBlockingSort: stages.includes('SORT'),
    executionTimeMillis: Number(stats?.executionTimeMillis ?? raw?.executionTimeMillis ?? 0),
    totalDocsExamined: Number(stats?.totalDocsExamined ?? 0),
    totalKeysExamined: Number(stats?.totalKeysExamined ?? 0),
    nReturned: Number(stats?.nReturned ?? 0),
  };
}

async function startEphemeralMongod(): Promise<ChildProcess> {
  if (!fs.existsSync(MONGOD_EXE)) {
    throw new Error(`mongod.exe not found at ${MONGOD_EXE}`);
  }
  fs.rmSync(SCRATCH_DB_DIR, { recursive: true, force: true });
  fs.mkdirSync(SCRATCH_DB_DIR, { recursive: true });

  const child = spawn(
    MONGOD_EXE,
    [
      '--dbpath',
      SCRATCH_DB_DIR,
      '--port',
      String(MONGO_PORT),
      '--bind_ip',
      '127.0.0.1',
      '--noauth',
      '--quiet',
      '--setParameter',
      'diagnosticDataCollectionEnabled=false',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

    child.stdout?.resume();
    child.stderr?.on('data', (chunk) => {
      const msg = String(chunk).trim();
      if (msg) console.error('[mongod stderr]', msg);
    });

    const uri = `mongodb://127.0.0.1:${MONGO_PORT}/apex_perf_audit`;
    let connected = false;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try {
        await mongoose.connect(uri, {
          serverSelectionTimeoutMS: 500,
          autoIndex: false,
        });
        connected = true;
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  if (!connected) {
    child.kill('SIGTERM');
    throw new Error('Timed out waiting for local mongod instance to start.');
  }
  return child;
}

function tokenFor(sub: string, instituteId: string, role: 'admin' | 'teacher' | 'student') {
  return jwt.sign(
    {
      sub,
      role,
      instituteId,
      fullName: `Bench ${role}`,
      tokenVersion: 0,
      type: 'access',
    },
    env.jwtAccessSecret,
    { expiresIn: '30m' },
  );
}

async function seedDataset() {
  const inst = await InstituteModel.create({
    name: 'APEX Performance Benchmark Institute',
    code: 'APEX-PERF',
    city: 'Chandigarh',
    academicYear: '2026-27',
    stateCode: 'PB',
    timezone: 'Asia/Kolkata',
    attendanceGeofence: {
      enabled: true,
      latitude: 30.7333,
      longitude: 76.7794,
      allowedRadiusMeters: 150,
      uncertainBufferMeters: 75,
      attendanceWindowMinutes: 60,
      lateCutoffMinutes: 15,
    },
  });
  const instituteId = String(inst._id);

  const academicSession = await AcademicSessionModel.create({
    instituteId,
    name: '2026-27',
    code: 'AY26',
    startDate: '2026-04-01',
    endDate: '2027-03-31',
    status: 'ACTIVE',
    isDefaultActive: true,
  });

  const admin = await UserModel.create({
    instituteId,
    role: 'admin',
    username: 'bench-admin',
    fullName: 'Bench Admin',
    passwordHash: 'bench-hash',
    status: 'ACTIVE',
  });

  const teachers = await UserModel.insertMany([
    {
      instituteId,
      role: 'teacher',
      username: 'teacher-1',
      fullName: 'Teacher One',
      employeeCode: 'T01',
      passwordHash: 'bench-hash',
      assignedClassIds: [],
      status: 'ACTIVE',
    },
    {
      instituteId,
      role: 'teacher',
      username: 'teacher-2',
      fullName: 'Teacher Two',
      employeeCode: 'T02',
      passwordHash: 'bench-hash',
      assignedClassIds: [],
      status: 'ACTIVE',
    },
    {
      instituteId,
      role: 'teacher',
      username: 'teacher-3',
      fullName: 'Teacher Three',
      employeeCode: 'T03',
      passwordHash: 'bench-hash',
      assignedClassIds: [],
      status: 'ACTIVE',
    },
  ]);

  const classDocs = [];
  for (let c = 0; c < 10; c += 1) {
    classDocs.push({
      instituteId,
      sessionId: String(academicSession._id),
      classCode: `C${c + 1}`,
      className: `Class ${c + 1}`,
      batchCode: `B${c + 1}`,
      batchName: `Batch ${c + 1}`,
      subjects: ['Mathematics', 'Science'],
      teacherIds: [String(teachers[c % teachers.length]!._id)],
      startTime: '09:00',
      endTime: '14:00',
      enabledAttendanceModes:
        c === 0
          ? ['MANUAL', 'QR_LOCATION']
          : ['MANUAL', 'QR', 'CODE', 'LOCATION', 'QR_LOCATION'],
      defaultAttendanceMode: c === 0 ? 'QR_LOCATION' : 'MANUAL',
      status: 'ACTIVE',
    });
  }
  const classes = await ClassBatchModel.insertMany(classDocs);

  // Assign classes onto teachers
  for (let t = 0; t < teachers.length; t += 1) {
    const ownedClassIds = classes
      .filter((_, idx) => idx % teachers.length === t)
      .map((c) => String(c._id));
    await UserModel.updateOne(
      { _id: teachers[t]!._id },
      { $set: { assignedClassIds: ownedClassIds } },
    );
  }

  // 300 students (30 per class)
  const studentPayloads = [];
  for (let c = 0; c < classes.length; c += 1) {
    const classId = String(classes[c]!._id);
    for (let s = 0; s < 30; s += 1) {
      const idx = c * 30 + s + 1;
      studentPayloads.push({
        instituteId,
        role: 'student',
        username: `stu-${idx}`,
        fullName: `Student ${String(idx).padStart(3, '0')}`,
        rollNumber: `R-${String(idx).padStart(3, '0')}`,
        classId,
        batchId: `batch-${c + 1}`,
        passwordHash: 'bench-hash',
        status: 'ACTIVE',
      });
    }
  }
  const students = await UserModel.insertMany(studentPayloads);

  await EnrollmentModel.insertMany(
    students.map((st) => ({
      instituteId,
      sessionId: String(academicSession._id),
      studentId: String(st._id),
      classId: st.classId!,
      batchId: st.batchId!,
      isActive: true,
    })),
  );

  // 50 days x 10 classes = 500 sessions; 500 sessions x 30 students = 15,000 records
  const dates: string[] = [];
  for (let d = 0; d < 50; d += 1) {
    const month = d < 25 ? '07' : '08';
    const day = (d % 25) + 1;
    dates.push(`2026-${month}-${String(day).padStart(2, '0')}`);
  }

  const sessionPayloads = [];
  for (const date of dates) {
    for (let c = 0; c < classes.length; c += 1) {
      sessionPayloads.push({
        instituteId,
        classId: String(classes[c]!._id),
        batchId: `batch-${c + 1}`,
        teacherId: String(teachers[c % teachers.length]!._id),
        attendanceDate: date,
        mode: c === 0 ? 'QR_LOCATION' : 'QR',
        qrRotationSeconds: 30,
        lateAfterMinutes: 15,
        status: 'CLOSED',
        openedAt: new Date(`${date}T03:30:00.000Z`),
      });
    }
  }
  const sessions = await AttendanceSessionModel.insertMany(sessionPayloads);

  const statuses: AttendanceStatus[] = [
    'PRESENT',
    'PRESENT',
    'PRESENT',
    'PRESENT',
    'PRESENT',
    'PRESENT',
    'LATE',
    'ABSENT',
    'PRESENT',
    'PENDING_REVIEW',
  ];

  const recordPayloads = [];
  for (let sIdx = 0; sIdx < sessions.length; sIdx += 1) {
    const sess = sessions[sIdx]!;
    const classIdx = classes.findIndex((c) => String(c._id) === sess.classId);
    const classStudents = students.slice(classIdx * 30, (classIdx + 1) * 30);
    for (let u = 0; u < classStudents.length; u += 1) {
      const st = classStudents[u]!;
      recordPayloads.push({
        instituteId,
        sessionId: String(sess._id),
        studentId: String(st._id),
        classId: sess.classId,
        batchId: sess.batchId,
        attendanceDate: sess.attendanceDate,
        status: statuses[(sIdx + u) % statuses.length]!,
        method: 'QR',
        markedAt: sess.openedAt,
        markedById: sess.teacherId,
        note: '',
      });
    }
  }
  await AttendanceRecordModel.collection.insertMany(recordPayloads, {
    ordered: false,
  });

  return {
    instituteId,
    adminId: String(admin._id),
    teacher0Id: String(teachers[0]!._id),
    strictClassId: String(classes[0]!._id),
    openClassId: String(classes[1]!._id),
    sampleStudentId: String(students[0]!._id),
    strictClassStudentIds: students.slice(0, 30).map((s) => String(s._id)),
    allStudentIds: students.map((s) => String(s._id)),
    recordCount: recordPayloads.length,
    sessionCount: sessionPayloads.length,
  };
}

async function explainAggregate(
  collectionName: string,
  pipeline: Record<string, unknown>[],
) {
  return mongoose.connection.db!.command({
    explain: {
      aggregate: collectionName,
      pipeline,
      cursor: {},
    },
    verbosity: 'executionStats',
  });
}

async function runExplainQueries(seed: Awaited<ReturnType<typeof seedDataset>>) {
  const { instituteId, sampleStudentId, openClassId, teacher0Id } = seed;
  const recCol = AttendanceRecordModel.collection.name;

  console.log('[bench] explain 1/6: daily aggregation...');
  const t0 = performance.now();
  const dailyExplain = await explainAggregate(recCol, [
    {
      $match: {
        instituteId,
        attendanceDate: { $gte: '2026-08-01', $lte: '2026-08-25' },
      },
    },
    {
      $group: {
        _id: '$attendanceDate',
        total: { $sum: 1 },
        present: { $sum: { $cond: [{ $eq: ['$status', 'PRESENT'] }, 1, 0] } },
      },
    },
    { $sort: { _id: -1 } },
  ]);
  const dailyMs = performance.now() - t0;

  console.log('[bench] explain 2/6: student history...');
  const t1 = performance.now();
  const studentHistExplain = await AttendanceRecordModel.find({
    instituteId,
    studentId: sampleStudentId,
  })
    .sort({ attendanceDate: -1 })
    .limit(50)
    .explain('executionStats');
  const studentHistMs = performance.now() - t1;

  console.log('[bench] explain 3/6: class aggregation...');
  const t2 = performance.now();
  const classExplain = await explainAggregate(recCol, [
    {
      $match: {
        instituteId,
        classId: openClassId,
        attendanceDate: { $gte: '2026-08-01', $lte: '2026-08-25' },
      },
    },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  const classMs = performance.now() - t2;

  console.log('[bench] explain 4/6: late-absent aggregation...');
  const t3 = performance.now();
  const lateAbsentExplain = await explainAggregate(recCol, [
    {
      $match: {
        instituteId,
        classId: openClassId,
        attendanceDate: { $gte: '2026-08-01', $lte: '2026-08-25' },
        status: { $in: ['LATE', 'ABSENT'] },
      },
    },
    {
      $group: {
        _id: '$studentId',
        count: { $sum: 1 },
      },
    },
    { $sort: { count: -1 } },
    { $limit: 50 },
  ]);
  const lateAbsentMs = performance.now() - t3;

  console.log('[bench] explain 5/6: teacher sessions...');
  const t4 = performance.now();
  const teacherSessionExplain = await AttendanceSessionModel.find({
    instituteId,
    teacherId: teacher0Id,
    attendanceDate: { $gte: '2026-08-01', $lte: '2026-08-25' },
  })
    .sort({ attendanceDate: -1 })
    .limit(50)
    .explain('executionStats');
  const teacherSessionMs = performance.now() - t4;

  console.log('[bench] explain 6/6: batch + ABSENT...');
  const t5 = performance.now();
  const batchStatusExplain = await AttendanceRecordModel.find({
    instituteId,
    batchId: 'batch-2',
    attendanceDate: { $gte: '2026-08-01', $lte: '2026-08-25' },
    status: 'ABSENT',
  })
    .limit(50)
    .explain('executionStats');
  const batchStatusMs = performance.now() - t5;

  return [
    { name: 'Daily summary aggregation (Aug range)', wallMs: dailyMs, ...extractExplainMetrics(dailyExplain) },
    { name: 'Student attendance history + sort (limit 50)', wallMs: studentHistMs, ...extractExplainMetrics(studentHistExplain) },
    { name: 'Class-wise attendance aggregation', wallMs: classMs, ...extractExplainMetrics(classExplain) },
    { name: 'Late/Absent student report aggregation', wallMs: lateAbsentMs, ...extractExplainMetrics(lateAbsentExplain) },
    { name: 'Teacher attendance sessions (sorted by date)', wallMs: teacherSessionMs, ...extractExplainMetrics(teacherSessionExplain) },
    { name: 'Batch + date + ABSENT filter lookup', wallMs: batchStatusMs, ...extractExplainMetrics(batchStatusExplain) },
  ];
}

async function runBenchmark() {
  let mongod: ChildProcess | null = null;
  try {
    console.log('[bench] spawning mongod...');
    mongod = await startEphemeralMongod();
    console.log('Started ephemeral MongoDB 8 on port', MONGO_PORT);

    const tSeed = performance.now();
    const seed = await seedDataset();
    console.log(
      `Seeded ${seed.recordCount} AttendanceRecords across ${seed.sessionCount} sessions and 300 students in ${(performance.now() - tSeed).toFixed(0)} ms.`,
    );

    console.log('[bench] dropping indexes for BEFORE baseline...');
    try {
      await AttendanceRecordModel.collection.dropIndexes();
    } catch {
      // ignore if none exist yet
    }
    try {
      await AttendanceSessionModel.collection.dropIndexes();
    } catch {
      // ignore if none exist yet
    }
    console.log('[bench] running BEFORE explain queries...');
    const beforePlans = await runExplainQueries(seed);

    // 2. Create production compound & unique indexes and measure AFTER state
    console.log('[bench] creating UserModel indexes...');
    await UserModel.createIndexes();
    console.log('[bench] creating ClassBatchModel indexes...');
    await ClassBatchModel.createIndexes();
    console.log('[bench] creating EnrollmentModel indexes...');
    await EnrollmentModel.createIndexes();
    console.log('[bench] creating AttendanceSessionModel indexes...');
    await AttendanceSessionModel.createIndexes();
    console.log('[bench] creating AttendanceRecordModel indexes...');
    await AttendanceRecordModel.createIndexes();
    console.log('[bench] running AFTER explain queries...');
    const afterPlans = await runExplainQueries(seed);

    console.log('\n=== EXPLAIN(executionStats): BEFORE vs AFTER COMPOUND INDEXES ===');
    for (let i = 0; i < beforePlans.length; i += 1) {
      const b = beforePlans[i]!;
      const a = afterPlans[i]!;
      console.log(`\n[${b.name}]`);
      console.log(
        `  BEFORE: stages=${b.stages.join(' -> ')} | collscan=${b.hasCollScan} | blockingSort=${b.hasBlockingSort} | docsExamined=${b.totalDocsExamined} | keysExamined=${b.totalKeysExamined} | nReturned=${b.nReturned} | engineMs=${b.executionTimeMillis} | wallMs=${b.wallMs.toFixed(2)}`,
      );
      console.log(
        `  AFTER : stages=${a.stages.join(' -> ')} | indexes=${a.indexesUsed.join(',') || 'none'} | collscan=${a.hasCollScan} | blockingSort=${a.hasBlockingSort} | docsExamined=${a.totalDocsExamined} | keysExamined=${a.totalKeysExamined} | nReturned=${a.nReturned} | engineMs=${a.executionTimeMillis} | wallMs=${a.wallMs.toFixed(2)}`,
      );
    }

    // 3. Measure live HTTP API latency & live security rules against MongoDB
    const app = createApp();
    const adminTok = tokenFor(seed.adminId, seed.instituteId, 'admin');
    const teacherTok = tokenFor(seed.teacher0Id, seed.instituteId, 'teacher');
    const stuTok = tokenFor(seed.sampleStudentId, seed.instituteId, 'student');

    // Enforce strict class policy (LOCATION blocked on cls-strict)
    const locBlockedRes = await request(app)
      .post('/api/v1/attendance/sessions')
      .set('Authorization', `Bearer ${teacherTok}`)
      .send({
        classId: seed.strictClassId,
        attendanceDate: '2026-09-01',
        mode: 'LOCATION',
        expiresInMinutes: 20,
      });
    assert.equal(locBlockedRes.status, 403);

    // Open QR_LOCATION session on cls-strict
    const openRes = await request(app)
      .post('/api/v1/attendance/sessions')
      .set('Authorization', `Bearer ${teacherTok}`)
      .send({
        classId: seed.strictClassId,
        attendanceDate: '2026-09-01',
        mode: 'QR_LOCATION',
        expiresInMinutes: 20,
        qrRotationSeconds: 30,
      });
    assert.equal(openRes.status, 201);
    const liveSessId = openRes.body.data.id as string;
    const liveQrToken = openRes.body.data.qr.qrToken as string;

    // Student cannot bypass QR_LOCATION with QR only (403)
    const bypassRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${stuTok}`)
      .send({ sessionId: liveSessId, method: 'QR', qrToken: liveQrToken });
    assert.equal(bypassRes.status, 403);

    // Combined QR + Location succeeds -> PRESENT
    const validMarkRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${stuTok}`)
      .send({
        sessionId: liveSessId,
        method: 'QR_LOCATION',
        qrToken: liveQrToken,
        latitude: 30.7333,
        longitude: 76.7794,
        accuracyMeters: 15,
      });
    assert.equal(validMarkRes.status, 201);
    assert.equal(validMarkRes.body.data.status, 'PRESENT');

    // Duplicate mark attempt -> 409 Conflict
    const dupRes = await request(app)
      .post('/api/v1/attendance/mark')
      .set('Authorization', `Bearer ${stuTok}`)
      .send({
        sessionId: liveSessId,
        method: 'QR_LOCATION',
        qrToken: liveQrToken,
        latitude: 30.7333,
        longitude: 76.7794,
        accuracyMeters: 15,
      });
    assert.equal(dupRes.status, 409);

    // Bulk manual attendance for 300 students via bulkWrite({ ordered: false })
    const bulkStart = performance.now();
    const bulkRes = await request(app)
      .post('/api/v1/attendance/manual/bulk')
      .set('Authorization', `Bearer ${adminTok}`)
      .send({
        classId: seed.openClassId,
        attendanceDate: '2026-09-02',
        reason: 'Benchmark 300-student bulk write',
        entries: seed.allStudentIds.map((studentId, i) => ({
          studentId,
          status: i % 10 === 0 ? 'ABSENT' : i % 7 === 0 ? 'LATE' : 'PRESENT',
          remark: '',
        })),
      });
    const bulkMs = performance.now() - bulkStart;
    assert.equal(bulkRes.status, 201);
    assert.equal(bulkRes.body.data.processedCount, 300);

    // Timed API endpoints against live 15k+ record MongoDB
    const endpoints = [
      {
        label: 'GET /reports/attendance?groupBy=daily',
        path: '/api/v1/reports/attendance?groupBy=daily&fromDate=2026-08-01&toDate=2026-08-25',
      },
      {
        label: 'GET /reports/attendance?groupBy=monthly&month=2026-08',
        path: '/api/v1/reports/attendance?groupBy=monthly&month=2026-08',
      },
      {
        label: 'GET /reports/attendance?groupBy=class',
        path: '/api/v1/reports/attendance?groupBy=class&fromDate=2026-08-01&toDate=2026-08-25',
      },
      {
        label: 'GET /reports/attendance?groupBy=student',
        path: '/api/v1/reports/attendance?groupBy=student&fromDate=2026-08-01&toDate=2026-08-25',
      },
      {
        label: 'GET /reports/attendance?groupBy=late-absent',
        path: '/api/v1/reports/attendance?groupBy=late-absent&fromDate=2026-08-01&toDate=2026-08-25',
      },
      {
        label: 'GET /reports/attendance?groupBy=teacher',
        path: '/api/v1/reports/attendance?groupBy=teacher&fromDate=2026-08-01&toDate=2026-08-25',
      },
      {
        label: `GET /attendance/students/${seed.sampleStudentId}/summary`,
        path: `/api/v1/attendance/students/${seed.sampleStudentId}/summary`,
      },
      {
        label: 'GET /admin/dashboard',
        path: '/api/v1/admin/dashboard',
      },
    ];

    console.log('\n=== LIVE API LATENCY (15,000+ AttendanceRecords on MongoDB 8) ===');
    console.log(`POST /attendance/manual/bulk (300 students bulkWrite): ${bulkMs.toFixed(2)} ms`);
    for (const ep of endpoints) {
      const start = performance.now();
      const res = await request(app)
        .get(ep.path)
        .set('Authorization', `Bearer ${adminTok}`);
      const ms = performance.now() - start;
      assert.equal(res.status, 200, `Expected 200 on ${ep.label}, got ${res.status}`);
      console.log(`${ep.label}: ${ms.toFixed(2)} ms`);
    }

    // Print final synced indexes on AttendanceSession & AttendanceRecord
    const sessIdx = await AttendanceSessionModel.collection.indexes();
    const recIdx = await AttendanceRecordModel.collection.indexes();
    console.log(
      '\nAttendanceSession indexes:',
      sessIdx.map((i) => JSON.stringify(i.key)),
    );
    console.log(
      'AttendanceRecord indexes:',
      recIdx.map((i) => JSON.stringify(i.key)),
    );
  } finally {
    if (mongoose.connection.readyState !== 0) {
      try {
        await mongoose.connection.db?.admin().command({ shutdown: 1 });
      } catch {
        // mongod closes the socket when shutdown executes
      }
      try {
        await mongoose.disconnect();
      } catch {
        // ignore
      }
    }
    if (mongod && mongod.exitCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          mongod?.kill('SIGKILL');
          resolve();
        }, 1500);
        mongod!.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        mongod!.kill('SIGTERM');
      });
    }
    try {
      fs.rmSync(SCRATCH_DB_DIR, { recursive: true, force: true });
    } catch {
      // Windows file handle cleanup best-effort
    }
  }
}

runBenchmark().catch((err) => {
  console.error(err);
  process.exit(1);
});
