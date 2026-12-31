import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { env } from '../config/env';
import { sanitizeValue } from '../middleware/sanitize.middleware';
import {
  AcademicSessionModel,
  EnrollmentModel,
} from '../models/academic.model';
import { AuditLogModel } from '../models/audit-log.model';
import { InstituteModel } from '../models/institute.model';
import { RecoveryCodeModel } from '../models/recovery-code.model';
import { UserModel } from '../models/user.model';
import { createApp } from '../server';
import {
  generateRandomSaltHex,
  hashSecretWithSalt,
  sha256Hex,
} from '../utils/crypto';

function signAccessToken(claims: {
  sub: string;
  role: 'admin' | 'teacher' | 'student' | 'parent';
  instituteId?: string;
  tokenVersion?: number;
}) {
  return jwt.sign(
    {
      sub: claims.sub,
      role: claims.role,
      instituteId: claims.instituteId ?? 'inst-1',
      fullName: 'Test Actor',
      tokenVersion: claims.tokenVersion ?? 0,
      type: 'access',
    },
    env.jwtAccessSecret,
    { expiresIn: '15m' },
  );
}

describe('Security Headers, Input Sanitization, Auth & Recovery Codes', () => {
  afterEach(() => {
    mock.restoreAll();
  });

  it('strips MongoDB $ operators, dotted keys, and prototype-pollution keys cleanly', () => {
    const dirty = JSON.parse(
      '{"username":"alice","filter":{"$ne":null,"user.role":"admin"},"__proto__":{"polluted":true}}',
    );
    const cleaned = sanitizeValue(dirty) as Record<string, unknown>;
    assert.equal(cleaned.username, 'alice');
    assert.deepEqual(cleaned.filter, {});
    assert.equal(Object.hasOwn(cleaned, '__proto__'), false);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it('serves /health, /ready, and Helmet security headers without x-powered-by', async () => {
    const app = createApp();
    const healthRes = await request(app).get('/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.body.success, true);
    assert.equal(healthRes.body.data.status, 'ok');
    assert.equal(healthRes.headers['x-powered-by'], undefined);
    assert.equal(healthRes.headers['x-content-type-options'], 'nosniff');

    const readyRes = await request(app).get('/ready');
    assert.equal(readyRes.status, 503);
    assert.equal(readyRes.body.data.ready, false);
  });

  it('authenticates user, omits secret hashes from response, and locks out after 5 wrong passwords', async () => {
    const passwordHash = await bcrypt.hash('StrongPass123!', 10);
    let storedFailures = 0;
    let lockedUntil: Date | null = null;

    mock.method(UserModel, 'findOne', () => ({
      select: async () => ({
        _id: 'usr-st-1',
        instituteId: 'inst-1',
        username: 'student1',
        fullName: 'Aarav Sharma',
        role: 'student',
        status: 'ACTIVE',
        passwordHash,
        refreshTokenHash: null,
        tokenVersion: 1,
        assignedClassIds: [],
        assignedSubjects: [],
        linkedStudentIds: [],
        avatarUrl: null,
        failedLoginAttempts: storedFailures,
        loginLockedUntil: lockedUntil,
      }),
    }));
    mock.method(UserModel, 'updateOne', async (_filter: unknown, update: any) => {
      if (update?.$set?.failedLoginAttempts !== undefined) {
        storedFailures = update.$set.failedLoginAttempts;
      }
      if (update?.$set?.loginLockedUntil !== undefined) {
        lockedUntil = update.$set.loginLockedUntil;
      }
      return { modifiedCount: 1 };
    });
    mock.method(AuditLogModel, 'create', async () => ({}));

    const app = createApp();

    // Valid login
    const okRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: 'student1', password: 'StrongPass123!' });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.body.success, true);
    assert.ok(okRes.body.data.tokens.accessToken);
    assert.ok(okRes.body.data.tokens.refreshToken);
    assert.equal(okRes.body.data.user.passwordHash, undefined);
    assert.equal(okRes.body.data.user.refreshTokenHash, undefined);

    // 4 wrong attempts -> 401; 5th attempt -> 429 lockout
    for (let i = 1; i <= 4; i += 1) {
      const badRes = await request(app)
        .post('/api/v1/auth/login')
        .send({ username: 'student1', password: 'WrongPassword!' });
      assert.equal(badRes.status, 401);
    }
    const fifthRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: 'student1', password: 'WrongPassword!' });
    assert.equal(fifthRes.status, 429);

    // Locked account rejects even correct password until cooldown
    const lockedRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: 'student1', password: 'StrongPass123!' });
    assert.equal(lockedRes.status, 429);
  });

  it('rejects revoked tokenVersion JWTs immediately after logout', async () => {
    const app = createApp();
    mock.method(UserModel, 'findById', () => ({
      select: () => ({
        lean: async () => ({ status: 'ACTIVE', tokenVersion: 5 }),
      }),
    }));

    const staleToken = signAccessToken({
      sub: 'usr-1',
      role: 'student',
      tokenVersion: 4,
    });
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${staleToken}`);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'UNAUTHORIZED');
  });

  it('verifies 16-digit salted recovery code and resets password while revoking active tokens', async () => {
    const app = createApp();
    const rawCode = '1234567890123456';
    const salt = generateRandomSaltHex(16);
    const codeHash = hashSecretWithSalt(rawCode, salt);
    let updatedPasswordHash = '';
    let tokenVersionBumped = false;
    let codeStatus = 'ACTIVE';

    mock.method(UserModel, 'findOne', async () => ({
      _id: 'usr-t-1',
      instituteId: 'inst-1',
      username: 'teacher1',
      fullName: 'Meera Nair',
      role: 'teacher',
      status: 'ACTIVE',
    }));
    mock.method(RecoveryCodeModel, 'findOne', () => ({
      select: () => ({
        sort: async () => ({
          _id: 'rec-1',
          userId: 'usr-t-1',
          salt,
          codeHash,
          status: codeStatus,
          expiresAt: new Date(Date.now() + 3600_000),
          failedAttempts: 0,
          lockedUntil: null,
        }),
      }),
    }));
    mock.method(UserModel, 'updateOne', async (_q: unknown, u: any) => {
      if (u?.$set?.passwordHash) updatedPasswordHash = u.$set.passwordHash;
      if (u?.$inc?.tokenVersion) tokenVersionBumped = true;
      return { modifiedCount: 1 };
    });
    mock.method(RecoveryCodeModel, 'updateOne', async (_q: unknown, u: any) => {
      if (u?.$set?.status) codeStatus = u.$set.status;
      return { modifiedCount: 1 };
    });
    mock.method(AuditLogModel, 'create', async () => ({}));

    const verifyRes = await request(app)
      .post('/api/v1/auth/recovery-code/verify')
      .send({ username: 'teacher1', recoveryCode: '1234-5678-9012-3456' });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.data.valid, true);

    const resetRes = await request(app)
      .post('/api/v1/auth/recovery-code/reset-password')
      .send({
        username: 'teacher1',
        recoveryCode: rawCode,
        newPassword: 'BrandNewPassword9!',
      });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.body.data.passwordReset, true);
    assert.equal(tokenVersionBumped, true);
    assert.equal(codeStatus, 'USED');
    assert.equal(
      await bcrypt.compare('BrandNewPassword9!', updatedPasswordHash),
      true,
    );
  });

  it('detects refresh token reuse and revokes active session hash', async () => {
    const app = createApp();
    const validRefresh = jwt.sign(
      {
        sub: 'usr-1',
        role: 'student',
        instituteId: 'inst-1',
        tokenVersion: 1,
        type: 'refresh',
      },
      env.jwtRefreshSecret,
      { expiresIn: '30d' },
    );
    const otherTokenHash = sha256Hex('newer-already-rotated-token');
    let clearedHash = false;

    mock.method(UserModel, 'findById', () => ({
      select: async () => ({
        _id: 'usr-1',
        instituteId: 'inst-1',
        role: 'student',
        status: 'ACTIVE',
        tokenVersion: 1,
        refreshTokenHash: otherTokenHash,
      }),
    }));
    mock.method(UserModel, 'updateOne', async (_q: unknown, u: any) => {
      if (u?.$set?.refreshTokenHash === null && u?.$inc?.tokenVersion === 1) {
        clearedHash = true;
      }
      return { modifiedCount: 1 };
    });

    const res = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: validRefresh });
    assert.equal(res.status, 401);
    assert.equal(clearedHash, true);
  });

  it('bootstraps initial admin once, blocks duplicate public bootstrap, and allows admin to create co-admins', async () => {
    const app = createApp();
    let adminExists = false;

    mock.method(InstituteModel, 'findOne', () => ({
      lean: async () =>
        adminExists
          ? {
              _id: 'inst-new',
              name: 'APEX Schooler Academy',
              code: 'APEX-01',
              city: 'Chandigarh',
              stateCode: 'PB',
              academicYear: '2026-27',
            }
          : null,
    }));
    mock.method(InstituteModel, 'create', async (doc: any) => ({
      _id: 'inst-new',
      ...doc,
    }));
    mock.method(UserModel, 'countDocuments', async () => (adminExists ? 1 : 0));
    mock.method(UserModel, 'create', async (doc: any) => ({
      _id: adminExists ? 'adm-2' : 'adm-1',
      ...doc,
      assignedClassIds: [],
      assignedSubjects: [],
      linkedStudentIds: [],
      avatarUrl: null,
    }));
    mock.method(UserModel, 'updateOne', async () => ({ modifiedCount: 1 }));
    mock.method(AuditLogModel, 'create', async () => ({}));
    mock.method(UserModel, 'findById', () => ({
      select: () => ({
        lean: async () => ({ status: 'ACTIVE', tokenVersion: 0 }),
      }),
    }));

    const bootRes = await request(app)
      .post('/api/v1/auth/bootstrap-admin')
      .send({
        username: 'admin.apex',
        fullName: 'Dr. Arvind Deshmukh',
        email: 'admin@apexschooler.dev',
        password: 'ApexAdmin@123',
        instituteName: 'APEX Schooler Academy',
        instituteCode: 'APEX-01',
        city: 'Chandigarh',
        stateCode: 'PB',
        academicYear: '2026-27',
      });
    assert.equal(bootRes.status, 201);
    assert.equal(bootRes.body.data.user.role, 'admin');
    assert.equal(bootRes.body.data.user.passwordHash, undefined);
    assert.ok(bootRes.body.data.tokens.accessToken);

    adminExists = true;

    // Duplicate unauthenticated bootstrap blocked with 409 Conflict
    const dupBootRes = await request(app)
      .post('/api/v1/auth/bootstrap-admin')
      .send({
        username: 'attacker.admin',
        fullName: 'Intruder',
        password: 'Password@123',
        instituteCode: 'APEX-01',
      });
    assert.equal(dupBootRes.status, 409);

    // Teacher cannot create co-admin; authenticated admin can
    const teacherRes = await request(app)
      .post('/api/v1/admin/admins')
      .set('Authorization', `Bearer ${signAccessToken({ sub: 'tch-1', role: 'teacher', instituteId: 'inst-new' })}`)
      .send({
        username: 'coadmin',
        fullName: 'Co Admin',
        password: 'CoAdmin@123',
      });
    assert.equal(teacherRes.status, 403);

    const coAdminRes = await request(app)
      .post('/api/v1/admin/admins')
      .set('Authorization', `Bearer ${signAccessToken({ sub: 'adm-1', role: 'admin', instituteId: 'inst-new' })}`)
      .send({
        username: 'coadmin.apex',
        fullName: 'Co Admin',
        email: 'coadmin@apexschooler.dev',
        password: 'CoAdmin@123',
      });
    assert.equal(coAdminRes.status, 201);
    assert.equal(coAdminRes.body.data.role, 'admin');
    assert.equal(coAdminRes.body.data.passwordHash, undefined);
  });

  it('allows admin to create and list teachers and students with valid pagination limits', async () => {
    const app = createApp();
    const createdDocs: any[] = [];
    const adminToken = signAccessToken({
      sub: 'adm-1',
      role: 'admin',
      instituteId: 'inst-1',
    });

    mock.method(UserModel, 'findById', () => ({
      select: () => ({
        lean: async () => ({ status: 'ACTIVE', tokenVersion: 0 }),
      }),
    }));
    mock.method(UserModel, 'create', async (docOrArr: any) => {
      const payload = Array.isArray(docOrArr) ? docOrArr[0] : docOrArr;
      const saved = {
        _id: `${payload.role}-${createdDocs.length + 1}`,
        assignedClassIds: [],
        assignedSubjects: [],
        linkedStudentIds: [],
        avatarPublicId: null,
        avatarUrl: null,
        ...payload,
      };
      createdDocs.push(saved);
      return Array.isArray(docOrArr) ? [saved] : saved;
    });
    mock.method(AcademicSessionModel, 'findOne', () => ({
      select: () => ({
        lean: async () => ({ _id: 'sess-1' }),
      }),
    }));
    mock.method(EnrollmentModel, 'create', async (docOrArr: any) =>
      Array.isArray(docOrArr) ? docOrArr : docOrArr,
    );
    mock.method(AuditLogModel, 'create', async () => ({}));
    mock.method(UserModel, 'find', (filter: any) => {
      const matching = createdDocs.filter((d) => {
        if (filter.role && d.role !== filter.role) return false;
        if (filter.classId && d.classId !== filter.classId) return false;
        return true;
      });
      const chain: any = {
        sort: () => chain,
        skip: () => chain,
        limit: () => chain,
        select: () => chain,
        lean: async () => matching,
      };
      return chain;
    });
    mock.method(UserModel, 'countDocuments', async (filter: any) =>
      createdDocs.filter((d) => {
        if (filter.role && d.role !== filter.role) return false;
        if (filter.classId && d.classId !== filter.classId) return false;
        return true;
      }).length,
    );

    const createTeacherRes = await request(app)
      .post('/api/v1/teachers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'anjali.faculty',
        fullName: 'Prof. Anjali Deshpande',
        password: 'Faculty@1234',
        employeeCode: 'FAC-105',
        assignedClassIds: [],
        assignedSubjects: ['Physics — Electrostatics'],
      });
    assert.equal(createTeacherRes.status, 201);
    assert.equal(createTeacherRes.body.data.role, 'teacher');
    assert.equal(createTeacherRes.body.data.passwordHash, undefined);

    const createStudentRes = await request(app)
      .post('/api/v1/students')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'aarav.student',
        fullName: 'Aarav Sharma',
        password: 'Student@1234',
        rollNumber: 'GEN-01',
        classId: 'GENERAL',
        batchId: 'DEFAULT',
      });
    assert.equal(createStudentRes.status, 201);
    assert.equal(createStudentRes.body.data.role, 'student');
    assert.equal(createStudentRes.body.data.classId, 'GENERAL');
    assert.equal(createStudentRes.body.data.passwordHash, undefined);

    // Dynamic system-generated class-wise roll numbers for Class 1..12
    const c1s1 = await request(app)
      .post('/api/v1/students')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'c1.student1',
        fullName: 'Diya Patel',
        password: 'Student@1234',
        classId: 'CLASS-1',
        classGrade: 1,
      });
    assert.equal(c1s1.status, 201);
    assert.equal(c1s1.body.data.rollNumber, 'C01-001');

    const c1s2 = await request(app)
      .post('/api/v1/students')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'c1.student2',
        fullName: 'Kabir Verma',
        password: 'Student@1234',
        classId: 'CLASS-1',
        classGrade: 1,
      });
    assert.equal(c1s2.status, 201);
    assert.equal(c1s2.body.data.rollNumber, 'C01-002');

    // Roll number preview endpoint returns next class-wise roll dynamically
    const nextC1RollRes = await request(app)
      .get('/api/v1/students/next-roll?classId=CLASS-1&classGrade=1')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(nextC1RollRes.status, 200);
    assert.equal(nextC1RollRes.body.data.rollNumber, 'C01-003');
    assert.equal(nextC1RollRes.body.data.prefix, 'C01');

    // Multiple students may share fullName, phone, and email (only username must be unique)
    const sibling1 = await request(app)
      .post('/api/v1/students')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'sharma.kid1',
        fullName: 'Rohan Sharma',
        email: 'parent.sharma@example.com',
        phone: '9876543210',
        password: 'Student@1234',
        classId: 'CLASS-1',
        classGrade: 1,
      });
    assert.equal(sibling1.status, 201);
    assert.equal(sibling1.body.data.rollNumber, 'C01-003');

    const sibling2 = await request(app)
      .post('/api/v1/students')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'sharma.kid2',
        fullName: 'Rohan Sharma',
        email: 'parent.sharma@example.com',
        phone: '9876543210',
        password: 'Student@1234',
        classId: 'CLASS-1',
        classGrade: 1,
      });
    assert.equal(sibling2.status, 201);
    assert.equal(sibling2.body.data.rollNumber, 'C01-004');
    assert.equal(sibling2.body.data.email, 'parent.sharma@example.com');
    assert.equal(sibling2.body.data.phone, '9876543210');

    const c12s1 = await request(app)
      .post('/api/v1/students')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'c12.student1',
        fullName: 'Riya Kapoor',
        password: 'Student@1234',
        classId: 'CLASS-12',
        classGrade: 12,
      });
    assert.equal(c12s1.status, 201);
    assert.equal(c12s1.body.data.rollNumber, 'C12-001');

    const listTeachersOk = await request(app)
      .get('/api/v1/teachers?limit=100')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(listTeachersOk.status, 200);
    assert.equal(listTeachersOk.body.data.items.length, 1);
    assert.equal(listTeachersOk.body.data.meta.totalItems, 1);

    const listStudentsOk = await request(app)
      .get('/api/v1/students?limit=100')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(listStudentsOk.status, 200);
    assert.equal(listStudentsOk.body.data.items.length, 6);
    assert.equal(listStudentsOk.body.data.meta.totalItems, 6);

    const invalidLimitRes = await request(app)
      .get('/api/v1/teachers?limit=200')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(invalidLimitRes.status, 400);
  });
});
