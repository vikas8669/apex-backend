import type { ClientSession } from 'mongoose';
import { type UserRole } from '../constants/roles';
import { requireRoles } from '../middleware/rbac.middleware';
import {
  AuditLogModel,
  type AuditCategory,
} from '../models/audit-log.model';
import type { AuthenticatedActor } from '../middleware/auth.middleware';
import { parsePagination } from '../utils/pagination';

export interface RecordAuditInput {
  readonly instituteId: string;
  readonly category: AuditCategory;
  readonly action: string;
  readonly actorId: string;
  readonly actorName: string;
  readonly actorRole: UserRole | 'system';
  readonly targetEntityType: string;
  readonly targetEntityId: string;
  readonly previousState?: unknown;
  readonly nextState?: unknown;
  readonly reason: string;
  readonly requestId?: string | null;
  readonly ipAddress?: string | null;
}

function serializeAuditState(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === 'string') {
    return value.slice(0, 2000);
  }
  try {
    return JSON.stringify(value).slice(0, 2000);
  } catch {
    return '[unserializable]';
  }
}

export async function recordAuditLog(
  input: RecordAuditInput,
  session: ClientSession | null = null,
): Promise<void> {
  const payload = {
    instituteId: input.instituteId,
    category: input.category,
    action: input.action,
    actorId: input.actorId,
    actorName: input.actorName,
    actorRole: input.actorRole,
    targetEntityType: input.targetEntityType,
    targetEntityId: input.targetEntityId,
    previousState: serializeAuditState(input.previousState),
    nextState: serializeAuditState(input.nextState),
    reason: input.reason.trim() || 'Routine operation',
    requestId: input.requestId ?? null,
    ipAddress: input.ipAddress ?? null,
    occurredAt: new Date(),
  };

  if (session) {
    await AuditLogModel.create([payload], { session });
  } else {
    await AuditLogModel.create(payload);
  }
}

export async function listAuditLogs(
  actor: AuthenticatedActor,
  query: Record<string, unknown>,
) {
  if (actor.role !== 'admin') {
    // Defense in depth beyond route middleware
    throw new Error('Only administrators may view audit logs.');
  }

  const { page, limit, skip } = parsePagination(query, {
    page: 1,
    limit: 25,
    maxLimit: 100,
  });

  const filter: Record<string, unknown> = { instituteId: actor.instituteId };
  if (typeof query.category === 'string' && query.category.length > 0) {
    filter.category = query.category;
  }
  if (
    typeof query.targetEntityType === 'string' &&
    query.targetEntityType.length > 0
  ) {
    filter.targetEntityType = query.targetEntityType;
  }
  if (
    typeof query.targetEntityId === 'string' &&
    query.targetEntityId.length > 0
  ) {
    filter.targetEntityId = query.targetEntityId;
  }

  const [items, totalItems] = await Promise.all([
    AuditLogModel.find(filter)
      .sort({ occurredAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AuditLogModel.countDocuments(filter),
  ]);

  return {
    items,
    page,
    limit,
    totalItems,
  };
}

export const requireAuditAdmin = requireRoles('admin');
