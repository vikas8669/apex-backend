import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from '../constants/roles';
import { AppError } from '../utils/app-error';

export function requireRoles(...allowedRoles: readonly UserRole[]) {
  const allowed = new Set<UserRole>(allowedRoles);
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      next(AppError.unauthorized('Authentication required.'));
      return;
    }
    if (!allowed.has(req.authUser.role)) {
      next(
        AppError.forbidden(
          `Role "${req.authUser.role}" is not authorized for this operation.`,
        ),
      );
      return;
    }
    next();
  };
}

export function assertSameInstitute(
  actorInstituteId: string,
  targetInstituteId: string,
): void {
  if (actorInstituteId !== targetInstituteId) {
    throw AppError.forbidden('Cross-institute resource access is forbidden.');
  }
}

export function assertTeacherAssignedClassAndSubject(params: {
  readonly assignedClassIds: readonly string[];
  readonly assignedSubjects?: readonly string[];
  readonly targetClassId: string;
  readonly targetSubjectName?: string;
}): void {
  if (!params.assignedClassIds.includes(params.targetClassId)) {
    throw AppError.forbidden(
      'Teachers can only access or manage their assigned classes.',
    );
  }
  if (
    params.assignedSubjects &&
    params.assignedSubjects.length > 0 &&
    params.targetSubjectName &&
    !params.assignedSubjects.includes(params.targetSubjectName)
  ) {
    throw AppError.forbidden(
      'Teachers can only access or manage their assigned subjects.',
    );
  }
}
