import bcrypt from 'bcryptjs';
import type { AuthenticatedActor } from '../middleware/auth.middleware';
import { RecoveryCodeModel } from '../models/recovery-code.model';
import { UserModel } from '../models/user.model';
import { AppError } from '../utils/app-error';
import {
  generate16DigitRecoveryCode,
  generateRandomSaltHex,
  hashSecretWithSalt,
  verifySecretWithSalt,
} from '../utils/crypto';
import { runInTransaction } from '../utils/transaction';
import { recordAuditLog } from './audit.service';
import {
  assertSingleUserForEmailIdentifier,
  type RequestTraceContext,
} from './auth.service';

const RECOVERY_MAX_FAILED_ATTEMPTS = 5;
const RECOVERY_LOCKOUT_MS = 15 * 60 * 1000;
const RECOVERY_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export async function getRecoveryCodeStatus(actor: AuthenticatedActor) {
  const existing = await RecoveryCodeModel.findOne({
    userId: actor.userId,
    instituteId: actor.instituteId,
    status: 'ACTIVE',
  })
    .sort({ createdAt: -1 })
    .lean();

  if (!existing) {
    return {
      hasActiveCode: false,
      expiresAt: null,
      isLocked: false,
      lockedUntil: null,
    };
  }

  const nowMs = Date.now();
  const isExpired = existing.expiresAt.getTime() <= nowMs;
  const isLocked =
    existing.lockedUntil !== null && existing.lockedUntil.getTime() > nowMs;

  return {
    hasActiveCode: !isExpired,
    expiresAt: existing.expiresAt.toISOString(),
    isLocked,
    lockedUntil: existing.lockedUntil
      ? existing.lockedUntil.toISOString()
      : null,
  };
}

export async function ensureRecoveryCode(
  actor: AuthenticatedActor,
  trace?: RequestTraceContext,
) {
  const existing = await RecoveryCodeModel.findOne({
    userId: actor.userId,
    instituteId: actor.instituteId,
    status: 'ACTIVE',
    expiresAt: { $gt: new Date() },
  }).lean();

  if (existing) {
    return {
      created: false,
      recoveryCode: null,
      expiresAt: existing.expiresAt.toISOString(),
      message:
        'An active 16-digit recovery code already exists. Plaintext codes cannot be recovered after issuance; regenerate a new code if lost.',
    };
  }

  return regenerateRecoveryCode(actor, trace);
}

export async function regenerateRecoveryCode(
  actor: AuthenticatedActor,
  trace?: RequestTraceContext,
) {
  const recoveryCode = generate16DigitRecoveryCode();
  const salt = generateRandomSaltHex(16);
  const codeHash = hashSecretWithSalt(recoveryCode, salt);
  const expiresAt = new Date(Date.now() + RECOVERY_TTL_MS);

  await runInTransaction(async (session) => {
    await RecoveryCodeModel.updateMany(
      {
        userId: actor.userId,
        instituteId: actor.instituteId,
        status: 'ACTIVE',
      },
      {
        $set: {
          status: 'REVOKED',
          revokedAt: new Date(),
        },
      },
      session ? { session } : undefined,
    );

    const payload = {
      userId: actor.userId,
      instituteId: actor.instituteId,
      role: actor.role,
      salt,
      codeHash,
      status: 'ACTIVE' as const,
      expiresAt,
      failedAttempts: 0,
      lockedUntil: null,
    };

    if (session) {
      await RecoveryCodeModel.create([payload], { session });
    } else {
      await RecoveryCodeModel.create(payload);
    }

    await recordAuditLog(
      {
        instituteId: actor.instituteId,
        category: 'AUTH',
        action: 'RECOVERY_CODE_REGENERATED',
        actorId: actor.userId,
        actorName: actor.fullName,
        actorRole: actor.role,
        targetEntityType: 'RecoveryCode',
        targetEntityId: actor.userId,
        reason: '16-digit salted recovery code generated for account recovery.',
        requestId: trace?.requestId,
        ipAddress: trace?.ipAddress,
      },
      session,
    );
  });

  return {
    created: true,
    recoveryCode,
    expiresAt: expiresAt.toISOString(),
  };
}

async function resolveAndValidateRecoveryCode(params: {
  readonly username?: string;
  readonly identifier?: string;
  readonly instituteId?: string;
  readonly recoveryCode: string;
  readonly trace?: RequestTraceContext;
}) {
  const rawIdentifier = (params.username ?? params.identifier ?? '')
    .trim()
    .toLowerCase();

  const userFilter: Record<string, unknown> = {
    $or: [{ username: rawIdentifier }, { email: rawIdentifier }],
  };
  if (params.instituteId) {
    userFilter.instituteId = params.instituteId;
  }

  const user = await UserModel.findOne(userFilter);
  if (!user || user.status !== 'ACTIVE') {
    throw AppError.unauthorized('Invalid recovery credentials.');
  }

  await assertSingleUserForEmailIdentifier({
    rawIdentifier,
    matchedUsername: user.username,
    instituteId: params.instituteId,
    errorMessage:
      'Multiple accounts share this email address. Please enter your unique username to recover access.',
  });

  const codeDoc = await RecoveryCodeModel.findOne({
    userId: String(user._id),
    instituteId: user.instituteId,
    status: 'ACTIVE',
  })
    .select('+salt +codeHash')
    .sort({ createdAt: -1 });

  if (!codeDoc) {
    throw AppError.unauthorized('No active recovery code is available for this account.');
  }

  const now = new Date();
  if (codeDoc.lockedUntil && codeDoc.lockedUntil.getTime() > now.getTime()) {
    throw AppError.rateLimited(
      'Recovery verification is temporarily locked due to repeated invalid codes.',
    );
  }

  if (codeDoc.expiresAt.getTime() <= now.getTime()) {
    throw AppError.unauthorized('Recovery code has expired. Ask your admin or generate a new one.');
  }

  const valid = verifySecretWithSalt(
    params.recoveryCode,
    codeDoc.salt,
    codeDoc.codeHash,
  );

  if (!valid) {
    const nextAttempts = (codeDoc.failedAttempts ?? 0) + 1;
    const shouldLock = nextAttempts >= RECOVERY_MAX_FAILED_ATTEMPTS;

    await RecoveryCodeModel.updateOne(
      { _id: codeDoc._id },
      {
        $set: {
          failedAttempts: shouldLock ? 0 : nextAttempts,
          lockedUntil: shouldLock
            ? new Date(now.getTime() + RECOVERY_LOCKOUT_MS)
            : null,
        },
      },
    );

    await recordAuditLog({
      instituteId: user.instituteId,
      category: 'AUTH',
      action: shouldLock ? 'RECOVERY_LOCKED' : 'RECOVERY_VERIFY_FAILED',
      actorId: String(user._id),
      actorName: user.fullName,
      actorRole: user.role,
      targetEntityType: 'RecoveryCode',
      targetEntityId: String(codeDoc._id),
      reason: shouldLock
        ? 'Repeated failed 16-digit recovery code attempts triggered temporary lockout.'
        : 'Invalid recovery code supplied.',
      requestId: params.trace?.requestId,
      ipAddress: params.trace?.ipAddress,
    });

    if (shouldLock) {
      throw AppError.rateLimited(
        'Too many invalid recovery attempts. Verification locked for 15 minutes.',
      );
    }
    throw AppError.unauthorized('Invalid recovery code.');
  }

  return { user, codeDoc };
}

export async function verifyRecoveryCode(params: {
  readonly username?: string;
  readonly identifier?: string;
  readonly instituteId?: string;
  readonly recoveryCode: string;
  readonly trace?: RequestTraceContext;
}) {
  const { codeDoc } = await resolveAndValidateRecoveryCode(params);
  return {
    valid: true,
    expiresAt: codeDoc.expiresAt.toISOString(),
  };
}

export async function resetPasswordWithRecoveryCode(params: {
  readonly username?: string;
  readonly identifier?: string;
  readonly instituteId?: string;
  readonly recoveryCode: string;
  readonly newPassword: string;
  readonly trace?: RequestTraceContext;
}) {
  const { user, codeDoc } = await resolveAndValidateRecoveryCode(params);
  const newPasswordHash = await bcrypt.hash(params.newPassword, 12);

  await runInTransaction(async (session) => {
    await UserModel.updateOne(
      { _id: user._id },
      {
        $set: {
          passwordHash: newPasswordHash,
          refreshTokenHash: null,
          failedLoginAttempts: 0,
          loginLockedUntil: null,
        },
        $inc: { tokenVersion: 1 },
      },
      session ? { session } : undefined,
    );

    await RecoveryCodeModel.updateOne(
      { _id: codeDoc._id },
      {
        $set: {
          status: 'USED',
          usedAt: new Date(),
          failedAttempts: 0,
          lockedUntil: null,
        },
      },
      session ? { session } : undefined,
    );

    await recordAuditLog(
      {
        instituteId: user.instituteId,
        category: 'AUTH',
        action: 'PASSWORD_RESET_BY_RECOVERY_CODE',
        actorId: String(user._id),
        actorName: user.fullName,
        actorRole: user.role,
        targetEntityType: 'User',
        targetEntityId: String(user._id),
        reason: 'Password reset using valid 16-digit recovery code; active tokens revoked.',
        requestId: params.trace?.requestId,
        ipAddress: params.trace?.ipAddress,
      },
      session,
    );
  });

  return {
    passwordReset: true,
    sessionsRevoked: true,
  };
}
