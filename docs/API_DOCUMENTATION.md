# APEX SCHOOLER API v1 Documentation

Base Prefix: `/api/v1` (Health probes at `/health` and `/ready`).

## Standard Envelopes

Success:
```json
{
  "success": true,
  "data": {},
  "message": "Optional message",
  "timestamp": "2026-12-30T10:00:00.000Z"
}
```

Error:
```json
{
  "success": false,
  "code": "UNAUTHORIZED | FORBIDDEN | NOT_FOUND | VALIDATION_ERROR | CONFLICT | RATE_LIMITED | SERVER_ERROR",
  "message": "Safe error summary",
  "errors": [{ "field": "path", "message": "detail" }],
  "requestId": "uuid"
}
```

## Endpoints Reference

### Health & Versioning
- `GET /health` — Public liveness probe.
- `GET /ready` — Public readiness probe (`200` when MongoDB connected, `503` otherwise).
- `GET /api/v1/` — Active API metadata (`apiVersion: "v1"`).

### Auth & Account Recovery (`/api/v1/auth`)
- `POST /bootstrap-admin` (Public first-time setup, rate-limited) — provisions initial institute & first `admin` account when no admin exists (blocked with `409` once an admin exists; requires `setupSecret` if `ADMIN_BOOTSTRAP_SECRET` env is set).
- `POST /login` (Public, rate-limited) — `{ username? | identifier?, password, instituteId? }` -> `{ user, tokens }`.
- `POST /refresh` (Public, rate-limited) — `{ refreshToken }` -> rotates tokens & detects token reuse.
- `POST /logout` (Authenticated) — revokes `refreshTokenHash` and increments `tokenVersion`.
- `GET /me` (Authenticated) — sanitized profile of current user.
- `GET /recovery-code/status` (Authenticated) — active status, expiry, lockout status.
- `POST /recovery-code/ensure` (Authenticated, rate-limited) — issues 16-digit recovery code if none active.
- `POST /recovery-code/regenerate` (Authenticated, rate-limited) — revokes previous code, issues fresh 16-digit code.
- `POST /recovery-code/verify` (Public, rate-limited) — `{ username | identifier, recoveryCode, instituteId? }`.
- `POST /recovery-code/reset-password` (Public, rate-limited) — `{ username | identifier, recoveryCode, newPassword, instituteId? }`.

### Admin & Academic Structure (`/api/v1/admin`) — `admin` role only
- `GET /dashboard` — aggregated student/teacher/parent/class/exam/MCQ/attendance counters.
- `POST /admins` — create an additional `admin` account within the institute (audited).
- `GET /sessions`, `POST /sessions` — list or create academic sessions (transactional default-session switch).
- `GET /classes`, `POST /classes` — list or create Class/Batch units.
- `POST /enrollments` — transactionally enroll/transfer student into class/batch with capacity enforcement.
- `GET /timetable`, `POST /timetable`, `PATCH /timetable/:slotId`, `POST /timetable/:slotId/cancel` — conflict-checked recurring/date-specific slots, changes & audited cancellations.
- `PATCH /institute/location` — configure Indian ISO state code (`PB`, `MH`, `DL`, etc.) for hybrid holidays.
- `POST /parents/link` — `{ parentId, studentIds, mode: 'REPLACE' | 'APPEND' | 'REMOVE' }`.

### Student ID Cards & QR Verification (`/api/v1/id-cards`, `/api/v1/students/:studentId/id-card`)
- `POST /id-cards/:studentId/issue` (`admin`) — issues/reissues card with opaque random `qrPayload` token.
- `POST /id-cards/:studentId/revoke` (`admin`) — revokes card with audit reason.
- `GET /id-cards/student/:studentId` & `GET /students/:studentId/id-card` (role & ownership scoped).
- `GET /id-cards/verify/:verificationToken`, `POST /id-cards/verify` (role-scoped verification returning approved public student card details only).

### Students, Teachers & Hybrid Holiday Calendar
- `GET /students` (`admin` all, `teacher` assigned classes, `parent` linked children, `student` self).
- `POST /students` (`admin`), `GET /students/:studentId` (scoped), `PATCH /students/:studentId` (`admin`).
- `GET /teachers` (`admin`, `teacher` self), `POST /teachers` (`admin`), `PATCH /teachers/:teacherId` (`admin`).
- `GET /teachers/classes`, `GET /teachers/timetable`, `POST /teachers/timetable/:slotId/cancel` (`admin`, `teacher`).
- `GET /calendar/events`, `POST /calendar/events` (`admin` create).
- `GET /calendar/timetable/day?date=YYYY-MM-DD&classId=...` — date schedule merging recurring slots, cancellations & approved holidays.
- `POST /calendar/holidays/suggestions/generate` (`admin`) — generates `date-holidays` India/state suggestions without overwriting approved/rejected/edited entries.
- `GET /calendar/holidays/suggestions` (`admin`), `GET /calendar/holidays` (`APPROVED` only for non-admins).
- `POST /calendar/holidays/custom` (`admin`), `PATCH /calendar/holidays/:holidayId/review` (`admin`), `PATCH /calendar/holidays/:holidayId` (`admin`), `DELETE /calendar/holidays/:holidayId` (`admin`).
- `POST /calendar/holidays` (`admin` legacy event creation).

### Parents (`/api/v1/parents`)
- `POST /link` (`admin`) — alias to link children to a parent account.
- `GET /dashboard` (`parent`) — linked children summary, unread notification count, recent notifications, calendar events.
- `GET /children` (`parent`) — list all linked children with attendance % and published result count.
- `GET /children/:studentId/attendance` (`parent`, linked child only).
- `GET /children/:studentId/timetable` (`parent`, linked child only).
- `GET /children/:studentId/results` (`parent`, linked child only; published results only).
- `GET /children/:studentId/reports` (`parent`, linked child only).

### Attendance (`/api/v1/attendance`)
- `GET /geofence` (`admin`, `teacher`), `PUT /geofence` (`admin`) — institute coordinates, allowed radius, uncertain review buffer, attendance window & late cutoff.
- `GET /classes/:classId/config` (`admin`, assigned `teacher`), `PATCH /classes/:classId/config` (`admin`) — configure `enabledAttendanceModes` (`MANUAL`, `QR`, `CODE`, `LOCATION`, `QR_LOCATION`) and `defaultAttendanceMode` per class/batch (audit logged).
- `POST /sessions` (`admin`, `teacher` assigned class) — opens dynamic QR (~30s rotation), CODE, LOCATION, combined `QR_LOCATION`, or MANUAL session (enforced against class `enabledAttendanceModes`); blocks approved holidays unless `isSpecialHolidayClass: true` + reason.
- `GET /sessions/:sessionId/qr-token` (`admin`, assigned `teacher`) — returns current 30s rotating HMAC QR token for `QR` and `QR_LOCATION` sessions.
- `POST /sessions/:sessionId/close` (`admin`, `teacher` assigned class) — closes session with audit log.
- `POST /sessions/:sessionId/reopen` (`admin`) — reopens closed session with audit reason.
- `POST /mark` (`student` self matching session mode: `QR` / `CODE` / `LOCATION` / combined `QR_LOCATION` requiring BOTH rotating QR + valid geofence / `SELF_ABSENT`; `admin`/`teacher` assigned class; students blocked from `MANUAL` / easier-mode bypasses; uncertain geofence marked `PENDING_REVIEW`).
- `POST /manual/bulk` (`admin`, assigned `teacher`) — `bulkWrite` (`ordered: false`) Present / Absent / Late / Not Submitted marking with remarks & audit log.
- `PATCH /records/:recordId` (`admin` anytime; `teacher` open session only) — audited attendance correction.
- `GET /batches/:batchId` (`admin`, `teacher` assigned class) — paginated attendance records.
- `GET /students/:studentId/summary` (self / linked parent / assigned teacher / admin; `?fromDate=...&toDate=...&page=...&limit=...` — DB-aggregated status counts + paginated history).

### Examinations, Simple MCQ & Results
- **MCQ (`/api/v1/examinations`)**:
  - `GET /mcq` (role-scoped), `GET /mcq/available` (`student`: `PUBLISHED` only).
  - `POST /mcq` (`admin`, assigned `teacher`) — supports `SEQUENTIAL`, `RANDOM`, `ODD_EVEN` (Set A/B), `shuffleOptions`, and optional negative marking; extracts keys into isolated `McqAnswerKey` collection.
  - `GET /:examId/mcq` (students blocked on `DRAFT`/`SCHEDULED` and never receive answer keys).
  - `PATCH /:examId/mcq`, `PATCH /:examId/mcq/questions/reorder`, `DELETE /:examId/mcq/questions/:questionId`, `POST /:examId/mcq/publish`, `POST /:examId/mcq/complete` (`admin`, assigned `teacher`).
  - `POST /:examId/mcq/start` (`student`) — assigns variant/shuffled order, starts server timer (`expiresAt`).
  - `PATCH /:examId/mcq/attempt/answers` (`student`) — incrementally persists selected answers during active attempt (or auto-submits if expired).
  - `POST /:examId/mcq/submit` (`student`) — evaluates against `McqAnswerKey` with negative marking if configured, enforces single submission (`409` on duplicate) and timer expiry (`autoSubmitted`), returns score & pass/fail without keys.
  - `GET /:examId/mcq/results` — participation, pass/fail analytics for staff; own score for student; linked child scores for parent.
- **Standard Exams & Marks (`/api/v1/examinations`, `/api/v1/results`)**:
  - `GET /examinations`, `POST /examinations` (`admin`, assigned `teacher`), `GET /examinations/:examId`, `PATCH /examinations/:examId/status`.
  - `PUT /results/examinations/:examId/draft`, `POST /results/examinations/:examId/submit` (`admin`, assigned `teacher`).
  - `POST /results/examinations/:examId/review` (`admin`: `APPROVE` | `RETURN` | `PUBLISH` | `UNPUBLISH`).
  - `PATCH /results/examinations/:examId/visibility` (`admin`), `PATCH /results/examinations/:examId/correct` (`admin` audited post-submission correction).
  - `GET /results/examinations/:examId`, `GET /results/students/:studentId` (published-only for students & parents; honors visibility flags).

### Notifications, Reports, Media & Audit
- `GET /notifications` (paginated, `?unreadOnly=true&category=...`, returns `unreadCount` and `pushReadyPayload`).
- `POST /notifications` (`admin` `ALL`/`ROLE`/`CLASS`/`BATCH`/`USER`; `teacher` strictly assigned `CLASS`/`BATCH` or individual students in assigned classes).
- `PATCH /notifications/read-all`, `PATCH /notifications/:notificationId/read` (owner-scoped).
- `GET /notifications/reminders`, `POST /notifications/reminders` (`admin`, `teacher`), `POST /notifications/reminders/dispatch-due` (`admin`).
- `GET /notifications/holiday-reminders/settings`, `PUT /notifications/holiday-reminders/settings` (`admin`), `POST /notifications/holiday-reminders/process` (`admin`: deduplicated reminders strictly for `APPROVED` holidays).
- `POST /notifications/devices`, `DELETE /notifications/devices` (any authenticated user: Expo push device token storage without paid gateway dependency).
- `GET /parents/notifications`, `GET /parents/children/:studentId/holidays` (`parent` only; linked child strictly enforced).
- `GET /reports/students` (`?classId=...&batchId=...&status=...&search=...&page=...&limit=...&format=json|csv`, role-scoped).
- `GET /reports/attendance` (`?groupBy=records|daily|monthly|student|class|teacher|late-absent&month=YYYY-MM&page=...&limit=...&format=json|csv`, role-scoped, MongoDB aggregation + backend-computed %).
- `GET /reports/examinations` & `GET /reports/results` (`?classId=...&batchId=...&examId=...&studentId=...&search=...&fromDate=...&toDate=...&page=...&limit=...&format=json|csv`, published-only for student/parent).
- `GET /reports/students/:studentId/progress` (self / linked parent / assigned teacher / admin).
- `GET /reports/students/:studentId/progress/pdf` (PDFKit streaming student progress & attendance summary).
- `GET /reports/class-summary` (`admin`, assigned `teacher`, `?format=json|csv`).
- `GET /reports/teacher-performance` (`admin` all, `teacher` self-only, `?search=...&page=...&limit=...&format=json|csv`).
- `GET /reports/activity` (`admin` only, `?category=...&search=...&fromDate=...&toDate=...&page=...&limit=...&format=json|csv`).
- `GET /reports/marksheets/:examId/students/:studentId/pdf` (PDFKit streaming marksheet; published-only for student/parent).
- `GET /media/entity/:subject/:ownerEntityId`, `POST /media/signed-params`, `POST /media/upload` (multipart field `file`, max 5 MB, JPEG/PNG/WEBP + magic-byte verified), `DELETE /media/:mediaId`.
- `POST /students/:studentId/avatar`, `DELETE /students/:studentId/avatar`, `POST /teachers/:teacherId/avatar`, `DELETE /teachers/:teacherId/avatar` (Cloudinary avatar aliases).
- `GET /audit`, `GET /admin/activities` (`admin` only, paginated audit trail); `GET /admin/batches` (`admin`, alias of `/admin/classes`).

## Request & Response Examples (Frontend Integration)

### Login (`POST /api/v1/auth/login`)
Request:
```json
{ "username": "student01", "password": "Password@123" }
```
Response (`200`):
```json
{
  "success": true,
  "data": {
    "user": { "id": "...", "role": "student", "fullName": "Aarav Sharma", "classId": "..." },
    "tokens": { "accessToken": "...", "refreshToken": "...", "expiresIn": "15m" }
  },
  "timestamp": "2026-12-30T06:00:00.000Z"
}
```

### Targeted Notification (`POST /api/v1/notifications`)
Request:
```json
{
  "category": "EXAM",
  "title": "Unit Test Schedule",
  "message": "Mathematics unit test starts tomorrow at 10:00 AM.",
  "targetScope": "CLASS",
  "targetClassIds": ["cls-10a"]
}
```
Response (`201`):
```json
{
  "success": true,
  "data": { "deliveredCount": 32, "deduplicatedSkippedCount": 0, "category": "EXAM", "targetScope": "CLASS" }
}
```
