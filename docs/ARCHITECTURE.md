# APEX SCHOOLER Backend Architecture (Parts 1-3)

## Directory Layout (Root-Level MVC)

```text
backend/
|-- server.ts                     # Single server & Express app entry point (no backend/src/)
|-- package.json
|-- tsconfig.json
|-- types.d.ts
|-- .env.example
|-- config/
|   |-- env.ts                    # Validated runtime configuration & secrets guard
|   |-- db.ts                     # MongoDB pooled connection & readiness check
|   |-- cors.ts                   # Explicit origin allowlist + CORS headers
|   +-- cloudinary.ts             # Cloudinary SDK config, upload folders, signed upload helper
|-- constants/
|   |-- api-version.ts            # Centralized /api/v1 route prefix & mount points
|   |-- http.ts                   # HTTP status constants
|   +-- roles.ts                  # UserRole ('admin' | 'teacher' | 'student' | 'parent') & statuses
|-- models/
|   |-- institute.model.ts        # Institute metadata, state, geofence & reminder settings
|   |-- user.model.ts             # Multi-role users, linkedStudentIds, assignments, auth state
|   |-- recovery-code.model.ts    # Salted 16-digit scrypt recovery hashes + lockout counters
|   |-- id-card.model.ts          # StudentIdCard opaque QR verification tokens & card state
|   |-- holiday.model.ts          # HolidayRecord (date-holidays suggestions, approvals, custom)
|   |-- academic.model.ts         # Sessions, ClassBatch, Enrollment, TimetableSlot, CalendarEvent
|   |-- attendance.model.ts       # AttendanceSession (qrSecret) + AttendanceRecord
|   |-- examination.model.ts      # Exam + MarksSheet (moderation & visibility flags)
|   |-- mcq.model.ts              # McqTest + isolated McqAnswerKey + McqAttempt
|   |-- notification.model.ts     # Notification (pushReadyPayload) + ReminderSchedule
|   |-- media.model.ts            # MediaAsset (URL & Cloudinary publicId metadata only)
|   +-- audit-log.model.ts        # Append-only AuditLog for sensitive operations
|-- middleware/
|   |-- request-id.middleware.ts  # X-Request-Id trace propagation
|   |-- sanitize.middleware.ts    # Strips $, dotted keys, and prototype-pollution keys
|   |-- validate.middleware.ts    # Centralized Zod validation (params, query, body)
|   |-- auth.middleware.ts        # JWT Bearer verification & revoked-session tokenVersion check
|   |-- rbac.middleware.ts        # Role guards, institute check, teacher class/subject assertions
|   |-- rate-limit.middleware.ts  # Global, auth/recovery, and sensitive action limiters
|   |-- upload.middleware.ts      # Memory-bounded Multer upload + magic-byte signature verification
|   +-- error.middleware.ts       # Safe normalized JSON error responses
|-- validations/                  # Zod schemas grouped per domain
|-- services/                     # All business logic, transactions, and RBAC/IDOR enforcement
|-- controllers/                  # Thin HTTP adapters forwarding validated requests to services
|-- routes/                       # Express v1 route modules mounted via routes/index.ts
|-- utils/                        # Errors, response envelopes, crypto, CSV streaming, PDF generator
|-- docs/                         # Architecture, API v1 reference, and deployment guide
+-- tests/                        # Unit & Supertest HTTP integration tests
```

## Key Architectural Guarantees

1. **Single Server Entry Point**: `backend/server.ts` exports `createApp()` for testing and bootstraps HTTP + MongoDB lifecycle when executed as the main module. No `src/` directory or duplicate server exists.
2. **Strict Privacy & Key Separation**:
   - `UserModel` hides `passwordHash` and `refreshTokenHash` (`select: false`) and strips them via `sanitizeUserForClient()`.
   - `RecoveryCodeModel` hides `salt` and `codeHash` (`select: false`). Plaintext 16-digit codes are returned only at generation/regeneration time.
   - `McqAnswerKeyModel` is stored in a dedicated MongoDB collection with `keys` marked `select: false`; `McqTestModel` and `McqAttemptModel` never store or return correct option IDs.
3. **ACID Transactions & Performance**:
   - `utils/transaction.ts` wraps critical multi-document operations (`createAcademicSession`, `createStudent`, `createEnrollment`, `regenerateRecoveryCode`, `resetPasswordWithRecoveryCode`, `createMcqTest`, `updateMcqTest`, `reviewMarksSheet`, `uploadMediaAsset`, `deleteMediaAsset`).
   - All hot queries use `.lean()`, field projections, batch `$in` lookups (no N+1 loops), and paginated result envelopes.
   - Fee/revenue reports are intentionally omitted because fee management does not exist in the application.
