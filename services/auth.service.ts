import bcrypt from 'bcryptjs';
import jwt, { type SignOptions } from 'jsonwebtoken';
import mongoose from 'mongoose';
import { env } from '../config/env';
import type { UserRole } from '../constants/roles';
import {
  registerActiveUserVerifier,
  type AuthenticatedActor,
} from '../middleware/auth.middleware';
import { ClassBatchModel } from '../models/academic.model';
import { InstituteModel } from '../models/institute.model';
import { UserModel, type UserDocument } from '../models/user.model';
import { AppError } from '../utils/app-error';
import { sha256Hex, timingSafeEqualHex } from '../utils/crypto';
import { runInTransaction } from '../utils/transaction';
import { recordAuditLog } from './audit.service';

const MAX_FAILED_LOGIN_ATTEMPTS = 5;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;

export interface SafeUserProfile {
  readonly id: string;
  readonly instituteId: string;
  readonly username: string;
  readonly fullName: string;
  readonly fatherName?: string;
  readonly motherName?: string;
  readonly address?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly role: UserRole;
  readonly status: string;
  readonly rollNumber?: string;
  readonly employeeCode?: string;
  readonly classId?: string | null;
  readonly batchId?: string | null;
  readonly assignedClassIds: readonly string[];
  readonly assignedSubjects: readonly string[];
  readonly linkedStudentIds: readonly string[];
  readonly avatarUrl: string | null;
  readonly className?: string | null;
  readonly batchName?: string | null;
  readonly institute?: {
    readonly id: string;
    readonly name: string;
    readonly code: string;
    readonly city: string;
    readonly stateCode: string | null;
    readonly academicYear: string;
    readonly supportPhone: string;
  } | null;
}

export interface RequestTraceContext {
  readonly requestId?: string | null;
  readonly ipAddress?: string | null;
}

interface RefreshTokenPayload {
  readonly sub: string;
  readonly instituteId: string;
  readonly role: UserRole;
  readonly tokenVersion: number;
  readonly type: 'refresh';
}

export function sanitizeUserForClient(
  doc: Pick<
    UserDocument,
    | '_id'
    | 'instituteId'
    | 'username'
    | 'fullName'
    | 'fatherName'
    | 'motherName'
    | 'address'
    | 'email'
    | 'phone'
    | 'role'
    | 'status'
    | 'rollNumber'
    | 'employeeCode'
    | 'classId'
    | 'batchId'
    | 'assignedClassIds'
    | 'assignedSubjects'
    | 'linkedStudentIds'
    | 'avatarUrl'
  >,
): SafeUserProfile {
  return {
    id: String(doc._id),
    instituteId: doc.instituteId,
    username: doc.username,
    fullName: doc.fullName,
    ...(doc.fatherName ? { fatherName: doc.fatherName } : {}),
    ...(doc.motherName ? { motherName: doc.motherName } : {}),
    ...(doc.address ? { address: doc.address } : {}),
    ...(doc.email ? { email: doc.email } : {}),
    ...(doc.phone ? { phone: doc.phone } : {}),
    role: doc.role,
    status: doc.status,
    ...(doc.rollNumber ? { rollNumber: doc.rollNumber } : {}),
    ...(doc.employeeCode ? { employeeCode: doc.employeeCode } : {}),
    classId: doc.classId ?? null,
    batchId: doc.batchId ?? null,
    assignedClassIds: [...(doc.assignedClassIds ?? [])],
    assignedSubjects: [...(doc.assignedSubjects ?? [])],
    linkedStudentIds: [...(doc.linkedStudentIds ?? [])],
    avatarUrl: doc.avatarUrl ?? null,
  };
}

function issueTokenPair(user: {
  readonly id: string;
  readonly role: UserRole;
  readonly instituteId: string;
  readonly fullName: string;
  readonly tokenVersion: number;
}) {
  const accessOptions: SignOptions = {
    expiresIn: env.jwtAccessExpiresIn as SignOptions['expiresIn'],
  };
  const refreshOptions: SignOptions = {
    expiresIn: env.jwtRefreshExpiresIn as SignOptions['expiresIn'],
  };

  const accessToken = jwt.sign(
    {
      sub: user.id,
      role: user.role,
      instituteId: user.instituteId,
      fullName: user.fullName,
      tokenVersion: user.tokenVersion,
      type: 'access',
    },
    env.jwtAccessSecret,
    accessOptions,
  );

  const refreshToken = jwt.sign(
    {
      sub: user.id,
      role: user.role,
      instituteId: user.instituteId,
      tokenVersion: user.tokenVersion,
      type: 'refresh',
    },
    env.jwtRefreshSecret,
    refreshOptions,
  );

  return {
    accessToken,
    refreshToken,
    expiresIn: env.jwtAccessExpiresIn,
  };
}

export function registerDefaultAuthVerifier(): void {
  registerActiveUserVerifier(async (userId: string) => {
    const user = await UserModel.findById(userId)
      .select('status tokenVersion')
      .lean();
    if (!user) return null;
    return {
      active: user.status === 'ACTIVE',
      tokenVersion: user.tokenVersion ?? 0,
    };
  });
}

export async function assertSingleUserForEmailIdentifier(params: {
  readonly rawIdentifier: string;
  readonly matchedUsername: string;
  readonly instituteId?: string;
  readonly errorMessage: string;
}): Promise<void> {
  if (
    params.matchedUsername === params.rawIdentifier ||
    mongoose.connection.readyState !== 1
  ) {
    return;
  }

  const emailFilter: Record<string, unknown> = {
    email: params.rawIdentifier,
  };
  if (params.instituteId) {
    emailFilter.instituteId = params.instituteId;
  }

  const matchCount = await UserModel.countDocuments(emailFilter);
  if (matchCount > 1) {
    throw AppError.validation(params.errorMessage);
  }
}

export async function loginWithPassword(params: {
  readonly username?: string;
  readonly identifier?: string;
  readonly password: string;
  readonly instituteId?: string;
  readonly trace?: RequestTraceContext;
}) {
  const rawIdentifier = (params.username ?? params.identifier ?? '')
    .trim()
    .toLowerCase();

  const queryFilter: Record<string, unknown> = {
    $or: [{ username: rawIdentifier }, { email: rawIdentifier }],
  };
  if (params.instituteId) {
    queryFilter.instituteId = params.instituteId;
  }

  const user = await UserModel.findOne(queryFilter).select(
    '+passwordHash +refreshTokenHash',
  );

  if (!user) {
    throw AppError.unauthorized('Invalid username or password.');
  }

  await assertSingleUserForEmailIdentifier({
    rawIdentifier,
    matchedUsername: user.username,
    instituteId: params.instituteId,
    errorMessage:
      'Multiple accounts share this email address. Please sign in using your unique username.',
  });

  if (user.status !== 'ACTIVE') {
    throw AppError.forbidden(
      'This account is inactive or suspended. Contact the institute administrator.',
    );
  }

  const now = new Date();
  if (user.loginLockedUntil && user.loginLockedUntil.getTime() > now.getTime()) {
    throw AppError.rateLimited(
      'Account temporarily locked after repeated failed login attempts. Try again later.',
    );
  }

  const passwordValid = await bcrypt.compare(params.password, user.passwordHash);
  if (!passwordValid) {
    const nextFailedCount = (user.failedLoginAttempts ?? 0) + 1;
    const shouldLock = nextFailedCount >= MAX_FAILED_LOGIN_ATTEMPTS;

    await UserModel.updateOne(
      { _id: user._id },
      {
        $set: {
          failedLoginAttempts: shouldLock ? 0 : nextFailedCount,
          loginLockedUntil: shouldLock
            ? new Date(now.getTime() + LOGIN_LOCKOUT_MS)
            : null,
        },
      },
    );

    await recordAuditLog({
      instituteId: user.instituteId,
      category: 'AUTH',
      action: shouldLock ? 'LOGIN_LOCKED' : 'LOGIN_FAILED',
      actorId: String(user._id),
      actorName: user.fullName,
      actorRole: user.role,
      targetEntityType: 'User',
      targetEntityId: String(user._id),
      reason: shouldLock
        ? 'Maximum failed login attempts reached; temporary lockout applied.'
        : 'Invalid password supplied.',
      requestId: params.trace?.requestId,
      ipAddress: params.trace?.ipAddress,
    });

    if (shouldLock) {
      throw AppError.rateLimited(
        'Too many failed login attempts. Account locked for 15 minutes.',
      );
    }
    throw AppError.unauthorized('Invalid username or password.');
  }

  const tokenVersion = user.tokenVersion ?? 0;
  const tokens = issueTokenPair({
    id: String(user._id),
    role: user.role,
    instituteId: user.instituteId,
    fullName: user.fullName,
    tokenVersion,
  });

  await UserModel.updateOne(
    { _id: user._id },
    {
      $set: {
        failedLoginAttempts: 0,
        loginLockedUntil: null,
        refreshTokenHash: sha256Hex(tokens.refreshToken),
      },
    },
  );

  await recordAuditLog({
    instituteId: user.instituteId,
    category: 'AUTH',
    action: 'LOGIN_SUCCESS',
    actorId: String(user._id),
    actorName: user.fullName,
    actorRole: user.role,
    targetEntityType: 'User',
    targetEntityId: String(user._id),
    reason: 'Authenticated via username and password.',
    requestId: params.trace?.requestId,
    ipAddress: params.trace?.ipAddress,
  });

  return {
    user: sanitizeUserForClient(user),
    tokens,
  };
}

export async function refreshAuthTokens(params: {
  readonly refreshToken: string;
}) {
  let decoded: Partial<RefreshTokenPayload>;
  try {
    decoded = jwt.verify(
      params.refreshToken,
      env.jwtRefreshSecret,
    ) as Partial<RefreshTokenPayload>;
  } catch {
    throw AppError.unauthorized('Refresh token is invalid or expired.');
  }

  if (
    decoded.type !== 'refresh' ||
    !decoded.sub ||
    !decoded.instituteId ||
    !decoded.role
  ) {
    throw AppError.unauthorized('Invalid refresh token claims.');
  }

  const user = await UserModel.findById(decoded.sub).select('+refreshTokenHash');
  if (!user || user.status !== 'ACTIVE') {
    throw AppError.unauthorized('Account is inactive or unavailable.');
  }

  const presentedHash = sha256Hex(params.refreshToken);
  if (
    !user.refreshTokenHash ||
    user.tokenVersion !== (decoded.tokenVersion ?? 0) ||
    !timingSafeEqualHex(user.refreshTokenHash, presentedHash)
  ) {
    // Token reuse or revoked version: revoke all sessions immediately.
    await UserModel.updateOne(
      { _id: user._id },
      {
        $set: { refreshTokenHash: null },
        $inc: { tokenVersion: 1 },
      },
    );
    throw AppError.unauthorized('Refresh token was revoked or already used.');
  }

  const tokens = issueTokenPair({
    id: String(user._id),
    role: user.role,
    instituteId: user.instituteId,
    fullName: user.fullName,
    tokenVersion: user.tokenVersion,
  });

  await UserModel.updateOne(
    { _id: user._id },
    { $set: { refreshTokenHash: sha256Hex(tokens.refreshToken) } },
  );

  return {
    user: sanitizeUserForClient(user),
    tokens,
  };
}

export async function logoutUser(
  actor: AuthenticatedActor,
  trace?: RequestTraceContext,
): Promise<void> {
  await UserModel.updateOne(
    { _id: actor.userId, instituteId: actor.instituteId },
    {
      $set: { refreshTokenHash: null },
      $inc: { tokenVersion: 1 },
    },
  );

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'AUTH',
    action: 'LOGOUT',
    actorId: actor.userId,
    actorName: actor.fullName,
    actorRole: actor.role,
    targetEntityType: 'User',
    targetEntityId: actor.userId,
    reason: 'User logged out and active session tokens were revoked.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });
}

export async function getMyProfile(
  actor: AuthenticatedActor,
): Promise<SafeUserProfile> {
  const [user, institute] = await Promise.all([
    UserModel.findOne({
      _id: actor.userId,
      instituteId: actor.instituteId,
    }).lean(),
    InstituteModel.findById(actor.instituteId)
      .select('name code city stateCode academicYear supportPhone')
      .lean(),
  ]);

  if (!user) {
    throw AppError.notFound('Authenticated user profile was not found.');
  }

  const classBatch = user.classId
    ? await ClassBatchModel.findById(user.classId)
        .select('className batchName')
        .lean()
    : null;

  return {
    ...sanitizeUserForClient(user),
    className: classBatch?.className ?? null,
    batchName: classBatch?.batchName ?? null,
    institute: institute
      ? {
          id: String(institute._id),
          name: institute.name,
          code: institute.code,
          city: institute.city,
          stateCode: institute.stateCode ?? null,
          academicYear: institute.academicYear,
          supportPhone: institute.supportPhone ?? '',
        }
      : null,
  };
}

export async function updateMyProfile(
  actor: AuthenticatedActor,
  input: {
    readonly fullName?: string;
    readonly email?: string;
    readonly phone?: string;
  },
  trace?: RequestTraceContext,
): Promise<SafeUserProfile> {
  const existing = await UserModel.findOne({
    _id: actor.userId,
    instituteId: actor.instituteId,
  }).lean();
  if (!existing) {
    throw AppError.notFound('Authenticated user profile was not found.');
  }

  const updates: Record<string, unknown> = {};
  if (input.fullName !== undefined) updates.fullName = input.fullName;
  if (input.phone !== undefined) updates.phone = input.phone;
  if (input.email !== undefined) updates.email = input.email.toLowerCase();

  const updated =
    Object.keys(updates).length > 0
      ? await UserModel.findOneAndUpdate(
          { _id: actor.userId, instituteId: actor.instituteId },
          { $set: updates },
          { new: true },
        ).lean()
      : existing;

  if (!updated) {
    throw AppError.notFound('Authenticated user profile was not found.');
  }

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'USER',
    action: 'PROFILE_UPDATED',
    actorId: actor.userId,
    actorName: updated.fullName,
    actorRole: actor.role,
    targetEntityType: 'User',
    targetEntityId: actor.userId,
    previousState: {
      fullName: existing.fullName,
      email: existing.email ?? null,
      phone: existing.phone ?? null,
    },
    nextState: updates,
    reason: 'Authenticated user updated own contact profile.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return sanitizeUserForClient(updated);
}

export async function changeOwnPassword(
  actor: AuthenticatedActor,
  input: {
    readonly currentPassword: string;
    readonly newPassword: string;
  },
  trace?: RequestTraceContext,
) {
  const user = await UserModel.findOne({
    _id: actor.userId,
    instituteId: actor.instituteId,
  }).select('+passwordHash');

  if (!user) {
    throw AppError.notFound('Authenticated user profile was not found.');
  }

  const matches = await bcrypt.compare(input.currentPassword, user.passwordHash);
  if (!matches) {
    throw AppError.unauthorized('Current password is incorrect.');
  }

  const nextHash = await bcrypt.hash(input.newPassword, 12);
  const nextTokenVersion = (user.tokenVersion ?? 0) + 1;
  const tokens = issueTokenPair({
    id: String(user._id),
    role: user.role,
    instituteId: user.instituteId,
    fullName: user.fullName,
    tokenVersion: nextTokenVersion,
  });

  await UserModel.updateOne(
    { _id: user._id },
    {
      $set: {
        passwordHash: nextHash,
        refreshTokenHash: sha256Hex(tokens.refreshToken),
        tokenVersion: nextTokenVersion,
      },
    },
  );

  await recordAuditLog({
    instituteId: actor.instituteId,
    category: 'AUTH',
    action: 'PASSWORD_CHANGED',
    actorId: actor.userId,
    actorName: user.fullName,
    actorRole: actor.role,
    targetEntityType: 'User',
    targetEntityId: actor.userId,
    reason: 'User changed account password and rotated active session tokens.',
    requestId: trace?.requestId,
    ipAddress: trace?.ipAddress,
  });

  return {
    user: sanitizeUserForClient(user),
    tokens,
  };
}

export async function bootstrapFirstAdmin(params: {
  readonly username: string;
  readonly fullName: string;
  readonly fatherName?: string;
  readonly motherName?: string;
  readonly address?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly password: string;
  readonly instituteName: string;
  readonly instituteCode: string;
  readonly city: string;
  readonly stateCode: string;
  readonly academicYear: string;
  readonly setupSecret?: string;
  readonly trace?: RequestTraceContext;
}) {
  if (env.adminBootstrapSecret) {
    const provided = params.setupSecret?.trim() ?? '';
    if (
      !provided ||
      !timingSafeEqualHex(
        sha256Hex(provided),
        sha256Hex(env.adminBootstrapSecret),
      )
    ) {
      throw AppError.forbidden('Invalid setupSecret for admin bootstrap.');
    }
  }

  const normalizedCode = params.instituteCode.trim().toUpperCase();
  const existingInstitute = await InstituteModel.findOne({
    code: normalizedCode,
  }).lean();

  if (existingInstitute) {
    const existingAdminCount = await UserModel.countDocuments({
      instituteId: String(existingInstitute._id),
      role: 'admin',
    });
    if (existingAdminCount > 0) {
      throw AppError.conflict(
        'An admin account already exists for this institute. Sign in and use POST /api/v1/admin/admins to add another admin.',
      );
    }
  } else if (!env.adminBootstrapSecret) {
    const totalAdmins = await UserModel.countDocuments({ role: 'admin' });
    if (totalAdmins > 0) {
      throw AppError.conflict(
        'Initial admin is already provisioned. Sign in and use POST /api/v1/admin/admins or configure ADMIN_BOOTSTRAP_SECRET.',
      );
    }
  }

  const passwordHash = await bcrypt.hash(params.password, 12);

  return runInTransaction(async (session) => {
    const resolvedInstitute = existingInstitute
      ? {
          id: String(existingInstitute._id),
          name: existingInstitute.name,
          code: existingInstitute.code,
          city: existingInstitute.city,
          stateCode: existingInstitute.stateCode,
          academicYear: existingInstitute.academicYear,
        }
      : await (async () => {
          const institutePayload = {
            name: params.instituteName,
            code: normalizedCode,
            city: params.city,
            countryCode: 'IN',
            stateCode: params.stateCode.toUpperCase(),
            academicYear: params.academicYear,
            timezone: env.instituteTimezone,
          };
          const createdInst = session
            ? (await InstituteModel.create([institutePayload], { session }))[0]!
            : await InstituteModel.create(institutePayload);
          return {
            id: String(createdInst._id),
            name: createdInst.name,
            code: createdInst.code,
            city: createdInst.city,
            stateCode: createdInst.stateCode,
            academicYear: createdInst.academicYear,
          };
        })();

    const instituteId = resolvedInstitute.id;
    const adminPayload = {
      instituteId,
      username: params.username.trim().toLowerCase(),
      fullName: params.fullName,
      email: params.email?.trim().toLowerCase(),
      phone: params.phone,
      role: 'admin' as const,
      status: 'ACTIVE' as const,
      passwordHash,
      tokenVersion: 0,
    };

    const createdAdmin = session
      ? (await UserModel.create([adminPayload], { session }))[0]!
      : await UserModel.create(adminPayload);

    const tokens = issueTokenPair({
      id: String(createdAdmin._id),
      role: 'admin',
      instituteId,
      fullName: createdAdmin.fullName,
      tokenVersion: 0,
    });

    await UserModel.updateOne(
      { _id: createdAdmin._id },
      { $set: { refreshTokenHash: sha256Hex(tokens.refreshToken) } },
      session ? { session } : undefined,
    );

    await recordAuditLog(
      {
        instituteId,
        category: 'AUTH',
        action: 'ADMIN_BOOTSTRAPPED',
        actorId: String(createdAdmin._id),
        actorName: createdAdmin.fullName,
        actorRole: 'admin',
        targetEntityType: 'User',
        targetEntityId: String(createdAdmin._id),
        nextState: {
          instituteId,
          instituteCode: resolvedInstitute.code,
          username: createdAdmin.username,
        },
        reason: 'Initial institute administrator provisioned via bootstrap endpoint.',
        requestId: params.trace?.requestId,
        ipAddress: params.trace?.ipAddress,
      },
      session,
    );

    return {
      institute: resolvedInstitute,
      user: sanitizeUserForClient(createdAdmin),
      tokens,
    };
  });
}
