export const USER_ROLES = ['admin', 'teacher', 'student', 'parent'] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const STAFF_ROLES: readonly UserRole[] = ['admin', 'teacher'] as const;

export type AccountStatus = 'ACTIVE' | 'INACTIVE' | 'SUSPENDED';
