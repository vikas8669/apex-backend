import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { env } from '../config/env';
import { ClassBatchModel, EnrollmentModel } from '../models/academic.model';
import { AuditLogModel } from '../models/audit-log.model';
import {
  McqAnswerKeyModel,
  McqAttemptModel,
  McqTestModel,
} from '../models/mcq.model';
import { UserModel } from '../models/user.model';
import { createApp } from '../server';
import {
  buildPresentedMcqQuestions,
  splitOddEvenBalancedSets,
} from '../services/mcq.service';

function makeQueryStub<T>(value: T) {
  const query: any = {
    select: () => query,
    sort: () => query,
    skip: () => query,
    limit: () => query,
    lean: async () => value,
    then: (onFulfilled: any, onRejected: any) =>
      Promise.resolve(value).then(onFulfilled, onRejected),
  };
  return query;
}

function tokenFor(sub: string, role: 'admin' | 'teacher' | 'student' | 'parent') {
  return jwt.sign(
    {
      sub,
      role,
      instituteId: 'inst-1',
      fullName: `Actor ${role}`,
      tokenVersion: 0,
      type: 'access',
    },
    env.jwtAccessSecret,
    { expiresIn: '15m' },
  );
}

describe('MCQ Creation, Randomization, Odd/Even Variants & Answer-Key Privacy', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('orders ALL questions into Odd-first Set A and Even-first Set B with full counts and full marks', () => {
    const sixQuestions = [1, 2, 3, 4, 5, 6].map((n) => ({
      id: `q-${n}`,
      prompt: `Question ${n}`,
      marks: 2,
      options: [
        { optionId: `q-${n}-a`, text: 'A' },
        { optionId: `q-${n}-b`, text: 'B' },
        { optionId: `q-${n}-c`, text: 'C' },
        { optionId: `q-${n}-d`, text: 'D' },
      ],
    }));

    const fullSets = splitOddEvenBalancedSets(sixQuestions);
    assert.deepEqual(
      fullSets.setA.map((q) => q.id),
      ['q-1', 'q-3', 'q-5', 'q-2', 'q-4', 'q-6'],
    );
    assert.deepEqual(
      fullSets.setB.map((q) => q.id),
      ['q-2', 'q-4', 'q-6', 'q-1', 'q-3', 'q-5'],
    );
    assert.equal(fullSets.setAMarks, 12);
    assert.equal(fullSets.setBMarks, 12);

    const eightQuestions = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({
      id: `q8-${n}`,
      prompt: `Q8 #${n}`,
      marks: 1,
      options: [
        { optionId: `q8-${n}-a`, text: 'A' },
        { optionId: `q8-${n}-b`, text: 'B' },
        { optionId: `q8-${n}-c`, text: 'C' },
        { optionId: `q8-${n}-d`, text: 'D' },
      ],
    }));
    const builtOddFirst = buildPresentedMcqQuestions({
      questions: eightQuestions,
      questionOrderMode: 'ODD_EVEN',
      shuffleOptions: false,
      preferredOddEvenSet: 'SET_A',
      seed: 123,
    });
    const builtEvenFirst = buildPresentedMcqQuestions({
      questions: eightQuestions,
      questionOrderMode: 'ODD_EVEN',
      shuffleOptions: false,
      preferredOddEvenSet: 'SET_B',
      seed: 123,
    });
    assert.equal(builtOddFirst.presentedQuestions.length, 8);
    assert.equal(builtEvenFirst.presentedQuestions.length, 8);
    assert.deepEqual(
      builtOddFirst.presentedQuestions.map((q) => q.questionId),
      ['q8-1', 'q8-3', 'q8-5', 'q8-7', 'q8-2', 'q8-4', 'q8-6', 'q8-8'],
    );
    assert.deepEqual(
      builtEvenFirst.presentedQuestions.map((q) => q.questionId),
      ['q8-2', 'q8-4', 'q8-6', 'q8-8', 'q8-1', 'q8-3', 'q8-5', 'q8-7'],
    );
    assert.deepEqual(
      builtOddFirst.presentedQuestions.map((q) => q.sequenceNumber),
      [1, 2, 3, 4, 5, 6, 7, 8],
    );
  });

  it('preserves optionId mapping after shuffling options and reassigns A/B/C/D labels', () => {
    const q = [
      {
        id: 'q-1',
        prompt: '2 + 2 = ?',
        marks: 2,
        options: [
          { optionId: 'opt-wrong-1', text: '3' },
          { optionId: 'opt-right', text: '4' },
          { optionId: 'opt-wrong-2', text: '5' },
          { optionId: 'opt-wrong-3', text: '6' },
        ],
      },
    ];

    const built = buildPresentedMcqQuestions({
      questions: q,
      questionOrderMode: 'RANDOM',
      shuffleOptions: true,
      seed: 987654,
    });

    assert.equal(built.variantCode, 'FULL');
    assert.equal(built.presentedQuestions.length, 1);
    const opts = built.presentedQuestions[0]!.options;
    assert.deepEqual(
      opts.map((o) => o.displayLabel),
      ['A', 'B', 'C', 'D'],
    );
    const rightOpt = opts.find((o) => o.optionId === 'opt-right');
    assert.equal(rightOpt?.text, '4');
  });

  it('isolates answer keys from student payloads, blocks unassigned teachers and drafts, and prevents duplicate submit', async () => {
    const app = createApp();
    let storedTest: any = null;
    let storedAnswerKey: Record<string, string> = {};
    let storedAttempt: any = null;

    mock.method(UserModel, 'findById', (id: string) => {
      if (id === 'teacher-1') {
        return makeQueryStub({
          status: 'ACTIVE',
          tokenVersion: 0,
          assignedClassIds: ['cls-10a'],
          assignedSubjects: ['Mathematics'],
        });
      }
      return makeQueryStub({
        status: 'ACTIVE',
        tokenVersion: 0,
        classId: 'cls-10a',
        fullName: 'Riya Verma',
        rollNumber: '10A-09',
      });
    });

    mock.method(UserModel, 'findOne', () =>
      makeQueryStub({
        _id: 'student-1',
        instituteId: 'inst-1',
        classId: 'cls-10a',
        fullName: 'Riya Verma',
        rollNumber: '10A-09',
      }),
    );

    mock.method(ClassBatchModel, 'findOne', () =>
      makeQueryStub({
        _id: 'cls-10a',
        instituteId: 'inst-1',
        classCode: 'CLS10',
        className: 'Class 10',
        batchName: 'Morning',
      }),
    );
    mock.method(EnrollmentModel, 'find', () =>
      makeQueryStub([{ studentId: 'student-1' }]),
    );
    mock.method(AuditLogModel, 'create', async () => ({}));

    mock.method(McqTestModel, 'create', async (payload: any) => {
      storedTest = {
        _id: 'mcq-1',
        ...payload,
      };
      return storedTest;
    });

    mock.method(McqAnswerKeyModel, 'create', async (payload: any) => {
      storedAnswerKey = payload.keys;
      return payload;
    });

    // 1. Unassigned teacher blocked (403)
    const unassignedRes = await request(app)
      .post('/api/v1/examinations/mcq')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        title: 'Unassigned Physics Quiz',
        subjectName: 'Physics',
        classId: 'cls-other',
        durationMinutes: 15,
        passingMarks: 1,
        questionOrderMode: 'SEQUENTIAL',
        status: 'DRAFT',
        questions: [
          {
            prompt: 'Unit of force?',
            marks: 2,
            options: [
              { text: 'Newton' },
              { text: 'Joule' },
              { text: 'Watt' },
              { text: 'Pascal' },
            ],
            correctOptionIndex: 0,
          },
        ],
      });
    assert.equal(unassignedRes.status, 403);

    // 2. Assigned teacher creates DRAFT MCQ test -> AnswerKey isolated!
    const createRes = await request(app)
      .post('/api/v1/examinations/mcq')
      .set('Authorization', `Bearer ${tokenFor('teacher-1', 'teacher')}`)
      .send({
        title: 'Algebra Basics',
        subjectName: 'Mathematics',
        classId: 'cls-10a',
        durationMinutes: 20,
        passingMarks: 2,
        questionOrderMode: 'ODD_EVEN',
        shuffleOptions: true,
        status: 'DRAFT',
        questions: [
          {
            id: 'q1',
            prompt: 'Solve x + 3 = 7',
            marks: 2,
            options: [
              { optionId: 'a1', text: '2' },
              { optionId: 'b1', text: '4' },
              { optionId: 'c1', text: '5' },
              { optionId: 'd1', text: '10' },
            ],
            correctOptionIndex: 1,
          },
          {
            id: 'q2',
            prompt: 'Solve 3x = 12',
            marks: 2,
            options: [
              { optionId: 'a2', text: '4' },
              { optionId: 'b2', text: '3' },
              { optionId: 'c2', text: '6' },
              { optionId: 'd2', text: '9' },
            ],
            correctOptionIndex: 0,
          },
        ],
      });
    assert.equal(createRes.status, 201);
    assert.equal(storedAnswerKey.q1, 'b1');
    assert.equal(storedAnswerKey.q2, 'a2');
    const serializedTestJson = JSON.stringify(storedTest);
    assert.equal(serializedTestJson.includes('correctOption'), false);

    // 3. Student cannot view or start a DRAFT test
    mock.method(McqTestModel, 'findOne', () => makeQueryStub(storedTest));
    const draftBlockedRes = await request(app)
      .get('/api/v1/examinations/mcq-1/mcq')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`);
    assert.equal(draftBlockedRes.status, 403);

    // Publish the test
    storedTest.status = 'PUBLISHED';

    mock.method(McqAttemptModel, 'findOne', () => makeQueryStub(storedAttempt));
    mock.method(McqAttemptModel, 'countDocuments', async () => 0);
    mock.method(McqAttemptModel, 'create', async (payload: any) => {
      storedAttempt = {
        _id: 'att-1',
        ...payload,
      };
      return storedAttempt;
    });

    // 4. Student starts attempt -> receives ALL questions in Roll-No Set A order without answer keys
    const startRes = await request(app)
      .post('/api/v1/examinations/mcq-1/mcq/start')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`);
    assert.equal(startRes.status, 200);
    assert.equal(startRes.body.data.status, 'IN_PROGRESS');
    assert.equal(startRes.body.data.variantCode, 'SET_A');
    assert.equal(startRes.body.data.totalQuestions, 2);
    assert.equal(startRes.body.data.questions.length, 2);
    assert.equal(startRes.body.data.variantMaxMarks, 4);
    assert.equal(startRes.body.data.variantPassingMarks, 2);
    assert.equal(
      JSON.stringify(startRes.body.data).includes('correctOption'),
      false,
    );

    const presentedQ = startRes.body.data.questions[0];
    const submittedAnswers = {
      [presentedQ.questionId]: storedAnswerKey[presentedQ.questionId]!,
    };

    mock.method(McqAnswerKeyModel, 'findOne', () =>
      makeQueryStub({ testId: 'mcq-1', keys: storedAnswerKey }),
    );
    mock.method(McqTestModel, 'findById', () =>
      makeQueryStub({
        negativeMarkingEnabled: false,
        negativeMarksPerWrong: 0,
      }),
    );
    mock.method(McqAttemptModel, 'findOneAndUpdate', (filter: any, update: any) => {
      if (storedAttempt?.status !== filter.status) {
        return makeQueryStub(null);
      }
      storedAttempt = { ...storedAttempt, ...update.$set };
      return makeQueryStub(storedAttempt);
    });

    // 5. Student submits answers -> evaluated against isolated key, score returned, NO keys exposed
    const submitRes = await request(app)
      .post('/api/v1/examinations/mcq-1/mcq/submit')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({ answers: submittedAnswers, autoSubmitted: false });

    assert.equal(submitRes.status, 200);
    assert.equal(submitRes.body.data.correctCount, 1);
    assert.equal(submitRes.body.data.obtainedMarks, 2);
    assert.equal(submitRes.body.data.percentage, 50);
    assert.equal(submitRes.body.data.passed, true);
    assert.equal(
      JSON.stringify(submitRes.body.data).includes(storedAnswerKey[presentedQ.questionId]!),
      false,
    );

    // 6. Duplicate submit rejected with 409 Conflict
    const dupRes = await request(app)
      .post('/api/v1/examinations/mcq-1/mcq/submit')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({ answers: submittedAnswers, autoSubmitted: false });
    assert.equal(dupRes.status, 409);

    // 7. Resuming an expired in-progress attempt auto-submits cleanly on server
    storedAttempt = {
      ...storedAttempt,
      status: 'IN_PROGRESS',
      startedAt: new Date(Date.now() - 40 * 60_000),
      expiresAt: new Date(Date.now() - 60_000),
      selectedOptionIdsByQuestionId: submittedAnswers,
    };
    const expiredRes = await request(app)
      .post('/api/v1/examinations/mcq-1/mcq/start')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`);
    assert.equal(expiredRes.status, 200);
    assert.equal(expiredRes.body.data.status, 'SUBMITTED');
    assert.equal(expiredRes.body.data.result.autoSubmitted, true);
    assert.equal(expiredRes.body.data.result.obtainedMarks, 2);

    // 8. Resuming active IN_PROGRESS attempt preserves saved answers & replace:true clears old answers
    storedAttempt = {
      ...storedAttempt,
      status: 'IN_PROGRESS',
      startedAt: new Date(),
      expiresAt: new Date(Date.now() + 10 * 60_000),
      selectedOptionIdsByQuestionId: submittedAnswers,
    };
    mock.method(McqAttemptModel, 'updateOne', async (_f: any, upd: any) => {
      storedAttempt = { ...storedAttempt, ...upd.$set };
      return { modifiedCount: 1 };
    });

    const resumeRes = await request(app)
      .post('/api/v1/examinations/mcq-1/mcq/start')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`);
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.body.data.status, 'IN_PROGRESS');
    assert.deepEqual(
      resumeRes.body.data.selectedOptionIdsByQuestionId,
      submittedAnswers,
    );

    const clearRes = await request(app)
      .patch('/api/v1/examinations/mcq-1/mcq/attempt/answers')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({ answersByQuestionId: {}, replace: true });
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.body.data.answeredCount, 0);

    const emptySubmitRes = await request(app)
      .post('/api/v1/examinations/mcq-1/mcq/submit')
      .set('Authorization', `Bearer ${tokenFor('student-1', 'student')}`)
      .send({
        answersByQuestionId: {},
        hasExplicitAnswers: true,
        autoSubmitted: false,
      });
    assert.equal(emptySubmitRes.status, 200);
    assert.equal(emptySubmitRes.body.data.obtainedMarks, 0);
    assert.equal(emptySubmitRes.body.data.unansweredCount, 2);
  });

  it('repairs stale truncated ODD_EVEN attempts on resume and preserves full 4-question bank for Roll Nos', async () => {
    const app = createApp();
    const fullQuestions = [1, 2, 3, 4].map((n) => ({
      id: `q4-${n}`,
      prompt: `Revision Question ${n}?`,
      marks: 1,
      options: [
        { optionId: `q4-${n}-a`, text: 'Opt A' },
        { optionId: `q4-${n}-b`, text: 'Opt B' },
        { optionId: `q4-${n}-c`, text: 'Opt C' },
        { optionId: `q4-${n}-d`, text: 'Opt D' },
      ],
    }));

    let staleAttempt: any = {
      _id: 'att-stale-1',
      testId: 'mcq-4',
      studentId: 'student-even',
      status: 'IN_PROGRESS',
      variantCode: 'SET_A',
      totalQuestions: 2,
      variantMaxMarks: 2,
      variantPassingMarks: 1,
      startedAt: new Date(),
      expiresAt: new Date(Date.now() + 15 * 60_000),
      presentedQuestions: [
        {
          questionId: 'q4-1',
          sequenceNumber: 1,
          prompt: 'Revision Question 1?',
          marks: 1,
          options: fullQuestions[0]!.options.map((o, i) => ({
            optionId: o.optionId,
            displayLabel: (['A', 'B', 'C', 'D'] as const)[i]!,
            text: o.text,
          })),
        },
        {
          questionId: 'q4-3',
          sequenceNumber: 2,
          prompt: 'Revision Question 3?',
          marks: 1,
          options: fullQuestions[2]!.options.map((o, i) => ({
            optionId: o.optionId,
            displayLabel: (['A', 'B', 'C', 'D'] as const)[i]!,
            text: o.text,
          })),
        },
      ],
      selectedOptionIdsByQuestionId: { 'q4-1': 'q4-1-a' },
    };

    mock.method(UserModel, 'findById', () =>
      makeQueryStub({
        status: 'ACTIVE',
        tokenVersion: 0,
        classId: 'cls-10a',
        fullName: 'Even Roll Student',
        rollNumber: '10A-02',
      }),
    );
    mock.method(UserModel, 'findOne', () =>
      makeQueryStub({
        _id: 'student-even',
        instituteId: 'inst-1',
        classId: 'cls-10a',
        fullName: 'Even Roll Student',
        rollNumber: '10A-02',
      }),
    );
    mock.method(EnrollmentModel, 'find', () =>
      makeQueryStub([{ classId: 'cls-10a' }]),
    );
    mock.method(McqTestModel, 'findOne', () =>
      makeQueryStub({
        _id: 'mcq-4',
        instituteId: 'inst-1',
        title: 'Revision Test',
        subjectName: 'Mathematics',
        classId: 'cls-10a',
        durationMinutes: 15,
        targetQuestionCount: 4,
        totalMaxMarks: 4,
        passingMarks: 2,
        questionOrderMode: 'ODD_EVEN',
        shuffleOptions: false,
        status: 'PUBLISHED',
        eligibleStudentIds: [],
        questions: fullQuestions,
      }),
    );
    mock.method(McqAttemptModel, 'findOne', () => makeQueryStub(staleAttempt));
    mock.method(McqAttemptModel, 'updateOne', async (_f: any, upd: any) => {
      staleAttempt = { ...staleAttempt, ...upd.$set };
      return { modifiedCount: 1 };
    });

    const res = await request(app)
      .post('/api/v1/examinations/mcq-4/mcq/start')
      .set('Authorization', `Bearer ${tokenFor('student-even', 'student')}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.data.variantCode, 'SET_B');
    assert.equal(res.body.data.totalQuestions, 4);
    assert.equal(res.body.data.questions.length, 4);
    assert.equal(res.body.data.variantMaxMarks, 4);
    assert.equal(res.body.data.variantPassingMarks, 2);
    assert.deepEqual(
      res.body.data.questions.map((q: any) => q.questionId),
      ['q4-2', 'q4-4', 'q4-1', 'q4-3'],
    );
    assert.deepEqual(
      res.body.data.questions.map((q: any) => q.sequenceNumber),
      [1, 2, 3, 4],
    );
    assert.deepEqual(res.body.data.selectedOptionIdsByQuestionId, {
      'q4-1': 'q4-1-a',
    });
  });

  it('allows newly enrolled students matched via EnrollmentModel to see and start class-wide published MCQ tests', async () => {
    const app = createApp();
    mock.method(UserModel, 'findById', () =>
      makeQueryStub({
        status: 'ACTIVE',
        tokenVersion: 0,
        classId: null,
        fullName: 'New Enrolled Student',
        rollNumber: '10A-99',
      }),
    );
    mock.method(UserModel, 'findOne', () =>
      makeQueryStub({
        _id: 'student-new',
        instituteId: 'inst-1',
        classId: null,
        fullName: 'New Enrolled Student',
        rollNumber: '10A-99',
      }),
    );
    mock.method(EnrollmentModel, 'find', () =>
      makeQueryStub([{ classId: 'cls-10a' }]),
    );
    mock.method(McqTestModel, 'findOne', () =>
      makeQueryStub({
        _id: 'mcq-classwide',
        instituteId: 'inst-1',
        title: 'Midterm Science Quiz',
        subjectName: 'Science',
        classId: 'cls-10a',
        batchId: null,
        instructions: 'Answer all',
        durationMinutes: 15,
        totalMaxMarks: 4,
        passingMarks: 2,
        questionOrderMode: 'SEQUENTIAL',
        shuffleOptions: false,
        status: 'PUBLISHED',
        eligibleStudentIds: [],
        questions: [
          {
            id: 'q1',
            prompt: 'H2O is?',
            marks: 4,
            options: [
              { optionId: 'o1', text: 'Water' },
              { optionId: 'o2', text: 'Salt' },
              { optionId: 'o3', text: 'Acid' },
              { optionId: 'o4', text: 'Base' },
            ],
          },
        ],
      }),
    );
    mock.method(McqAttemptModel, 'findOne', () => makeQueryStub(null));
    mock.method(McqAttemptModel, 'create', async (payload: any) => ({
      _id: 'att-new',
      ...payload,
    }));

    const startRes = await request(app)
      .post('/api/v1/examinations/mcq-classwide/mcq/start')
      .set('Authorization', `Bearer ${tokenFor('student-new', 'student')}`);
    assert.equal(startRes.status, 200);
    assert.equal(startRes.body.data.status, 'IN_PROGRESS');
    assert.equal(startRes.body.data.questions.length, 1);
  });

  it('supports completed test review (incorrect & why), blocks in-progress review, and lets student/teacher/admin delete history', async () => {
    const app = createApp();
    let activeAttempt: any = {
      _id: 'att-rev-1',
      instituteId: 'inst-1',
      testId: 'mcq-rev',
      studentId: 'stu-1',
      studentName: 'Aarav',
      rollNumber: 'C01-001',
      variantCode: 'FULL',
      status: 'IN_PROGRESS',
      totalQuestions: 2,
      variantMaxMarks: 8,
      variantPassingMarks: 4,
      obtainedMarks: 4,
      percentage: 50,
      correctCount: 1,
      incorrectCount: 1,
      unansweredCount: 0,
      passed: true,
      autoSubmitted: false,
      startedAt: new Date(Date.now() - 120_000),
      expiresAt: new Date(Date.now() + 600_000),
      submittedAt: null,
      studentHistoryDeletedAt: null,
      presentedQuestions: [
        {
          questionId: 'q1',
          sequenceNumber: 1,
          prompt: 'Capital of France?',
          marks: 4,
          options: [
            { optionId: 'q1-a', displayLabel: 'A', text: 'Paris' },
            { optionId: 'q1-b', displayLabel: 'B', text: 'Rome' },
            { optionId: 'q1-c', displayLabel: 'C', text: 'Berlin' },
            { optionId: 'q1-d', displayLabel: 'D', text: 'Madrid' },
          ],
        },
        {
          questionId: 'q2',
          sequenceNumber: 2,
          prompt: '2 * 5 = ?',
          marks: 4,
          options: [
            { optionId: 'q2-a', displayLabel: 'A', text: '8' },
            { optionId: 'q2-b', displayLabel: 'B', text: '10' },
            { optionId: 'q2-c', displayLabel: 'C', text: '12' },
            { optionId: 'q2-d', displayLabel: 'D', text: '15' },
          ],
        },
      ],
      selectedOptionIdsByQuestionId: { q1: 'q1-a', q2: 'q2-c' },
    };

    mock.method(UserModel, 'findById', (id: string) =>
      makeQueryStub({
        status: 'ACTIVE',
        tokenVersion: 0,
        assignedClassIds: id === 'teacher-assigned' ? ['cls-10a'] : [],
      }),
    );
    mock.method(McqTestModel, 'findOne', () =>
      makeQueryStub({
        _id: 'mcq-rev',
        instituteId: 'inst-1',
        title: 'Unit Review Test',
        subjectName: 'General Studies',
        classId: 'cls-10a',
        createdById: 'teacher-assigned',
        negativeMarkingEnabled: false,
        negativeMarksPerWrong: 0,
        status: 'COMPLETED',
      }),
    );
    mock.method(McqAttemptModel, 'findOne', (filter: any) => {
      if (!activeAttempt) return makeQueryStub(null);
      if (filter.studentId && filter.studentId !== activeAttempt.studentId) {
        return makeQueryStub(null);
      }
      if (filter._id && filter._id !== activeAttempt._id) {
        return makeQueryStub(null);
      }
      return makeQueryStub(activeAttempt);
    });
    mock.method(McqAnswerKeyModel, 'findOne', () =>
      makeQueryStub({
        testId: 'mcq-rev',
        keys: { q1: 'q1-a', q2: 'q2-b' },
        explanations: { q2: '2 multiplied by 5 equals 10.' },
      }),
    );

    // Active (IN_PROGRESS) student cannot review answers yet
    const blockedReviewRes = await request(app)
      .get('/api/v1/examinations/mcq-rev/mcq/review')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`);
    assert.equal(blockedReviewRes.status, 403);

    // Mark completed/submitted -> student & assigned teacher can review incorrect questions and why
    activeAttempt = {
      ...activeAttempt,
      status: 'SUBMITTED',
      submittedAt: new Date(),
    };

    const studentReviewRes = await request(app)
      .get('/api/v1/examinations/mcq-rev/mcq/review')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`);
    assert.equal(studentReviewRes.status, 200);
    assert.equal(studentReviewRes.body.data.questions.length, 2);
    assert.equal(studentReviewRes.body.data.questions[0].outcome, 'CORRECT');
    const q2Review = studentReviewRes.body.data.questions[1];
    assert.equal(q2Review.outcome, 'INCORRECT');
    assert.equal(q2Review.selectedLabel, 'C');
    assert.equal(q2Review.correctLabel, 'B');
    assert.equal(q2Review.explanation, '2 multiplied by 5 equals 10.');
    assert.ok(String(q2Review.why).includes('Incorrect'));
    assert.ok(String(q2Review.why).includes('2 multiplied by 5 equals 10.'));

    const teacherReviewRes = await request(app)
      .get('/api/v1/examinations/mcq-rev/mcq/review?attemptId=att-rev-1')
      .set('Authorization', `Bearer ${tokenFor('teacher-assigned', 'teacher')}`);
    assert.equal(teacherReviewRes.status, 200);

    // Unrelated student cannot delete stu-1 history
    const otherDeleteRes = await request(app)
      .delete('/api/v1/examinations/mcq-rev/mcq/attempts/att-rev-1')
      .set('Authorization', `Bearer ${tokenFor('stu-2', 'student')}`);
    assert.equal(otherDeleteRes.status, 403);

    // Student deletes own test history (soft-deleted for student view)
    mock.method(AuditLogModel, 'create', async () => ({}));
    mock.method(McqAttemptModel, 'updateOne', async (_f: any, u: any) => {
      activeAttempt = { ...activeAttempt, ...u.$set };
      return { modifiedCount: 1 };
    });
    const stuDeleteRes = await request(app)
      .delete('/api/v1/examinations/mcq-rev/mcq/attempts/att-rev-1')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`);
    assert.equal(stuDeleteRes.status, 200);
    assert.equal(stuDeleteRes.body.data.mode, 'STUDENT_HISTORY');

    const deletedResultsRes = await request(app)
      .get('/api/v1/examinations/mcq-rev/mcq/results')
      .set('Authorization', `Bearer ${tokenFor('stu-1', 'student')}`);
    assert.equal(deletedResultsRes.status, 404);

    // Assigned teacher & admin can delete attempt / clear test history; unassigned teacher blocked
    mock.method(McqAttemptModel, 'deleteOne', async () => {
      activeAttempt = null;
      return { deletedCount: 1 };
    });
    mock.method(McqAttemptModel, 'deleteMany', async () => ({ deletedCount: 1 }));

    const unassignedClearRes = await request(app)
      .delete('/api/v1/examinations/mcq-rev/mcq/history')
      .set('Authorization', `Bearer ${tokenFor('teacher-other', 'teacher')}`);
    assert.equal(unassignedClearRes.status, 403);

    const staffDeleteAttemptRes = await request(app)
      .delete('/api/v1/examinations/mcq-rev/mcq/attempts/att-rev-1')
      .set('Authorization', `Bearer ${tokenFor('teacher-assigned', 'teacher')}`);
    assert.equal(staffDeleteAttemptRes.status, 200);
    assert.equal(staffDeleteAttemptRes.body.data.mode, 'STAFF_ATTEMPT');

    const adminClearHistoryRes = await request(app)
      .delete('/api/v1/examinations/mcq-rev/mcq/history')
      .set('Authorization', `Bearer ${tokenFor('adm-1', 'admin')}`);
    assert.equal(adminClearHistoryRes.status, 200);
    assert.equal(adminClearHistoryRes.body.data.cleared, true);
  });
});
