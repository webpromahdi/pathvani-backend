# AGENTS.md — Pathvani Backend

Backend for Pathvani, a single-tenant tech-career readiness platform where Pathvani itself operates as a centralized online career preparation and training institution. Source of truth for domain rules: `pathvani-project-document.md` (sections cited below as "Doc §").

## 1. Tech Stack & Core Rules

- Node.js + Express 5 (REST), TypeScript 7 (`strict`, `noUncheckedIndexedAccess`), ESM (`"type": "module"`).
- PostgreSQL via `pg` + **Drizzle ORM** (`drizzle-kit` for migrations). Validation: **Zod 4**.
- Auth: `passport` (local + JWT), `jsonwebtoken`, `argon2` for password hashing. Security: `helmet`, `cors`, `express-rate-limit`.
- Source lives in `src/` (`app.ts` builds the app, `server.ts` boots it). Folders: `db/` (Drizzle schemas, relations, client, seeds), `modules/` (feature modules), `middleware/`, `lib/`, `utils/`, `templates/`.
- Group application code by feature module under `src/modules/<feature>/` (e.g. `auth`, `batch`, `enrollment`, `career-track`, `quest-mission`, `scoring`), not by file type. Keep Drizzle table definitions and DB wiring under `src/db/`.
- **ESM + NodeNext**: relative imports MUST include the `.js` extension (`import x from "./foo.js"`), even for `.ts` files. `isolatedModules` is on: use `import type` for types.
- `tsc` emits to `dist/` (`rootDir: "."`), so the entry is `dist/src/server.js`. Never commit `dist/`.

### Architectural boundaries (from the project doc)
- **Backend enforces all access control.** Never rely on the UI to hide features (Doc §5.1). Gate paid features, Mock Interview unlocks and Verified Jobs in the server.
- **User-level data isolation (Doc §12.1):** Learners can access only their own private preparation and assessment data. Mentors see only booked/assigned learners. Recruiters see only applications for their own company's job posts.
- **Roles & onboarding:** Learner, Mentor, Platform Admin, Recruiter. Passport viewers are public, with no account. Only Learners self-register (verified via email or phone at registration). Mentors do not self-register—Platform Admin creates their accounts and sends an email access link so they can log in and change their password later.
- **No interview recordings:** Peer and professional interviews are live only; never store audio/video recordings or Passport video highlights. Uploaded CVs (e.g. Cloudinary) must have an expiry timestamp for automatic cleanup.
- **Score Ledger is append-only.** Never `UPDATE` or `DELETE` ledger rows. Corrections are new auditable entries (Scorecard Corrections, Doc §7.15). Readiness Score = 45 Career Quest Practice + 15 Peer + 40 Professional (60/0/40 when peer interviews are unavailable). Configurations are versioned. Thresholds: 51/60 Pre-Mentor to unlock Mock Interviews, 95 for Verified Jobs, 90 to keep access. Read them from score configuration, never hardcode them.
- **Only eligible independent assessments contribute to Mastery.** Hints, worked examples and reviews must not. Retries must not enable XP farming. XP and Readiness Score are separate systems.
- **AI output goes through an AI Gateway** (usage limits, prompt templates, RAG over Role Knowledge Packs). AI results MUST conform to Zod schemas and pass server-side validation before any Score Ledger entry is written. Store the Role Knowledge Pack ID and version with each generated mission or assessment.
- Learner data must never be sent to AI providers in a way that allows model training (Doc §12.7).
- One **Quest Mission engine** serves missions, Chapter Checkpoints, Daily Quests and review. Do not build separate game-mode engines.
- Config changes (scoring weights, thresholds, Role Knowledge Packs) are **versioned**. Historical attempts keep the version they were made under.
- Passports and credentials are revoked, never deleted. Peer and mentor assessment corrections must be audit-logged.
- Candidates never pay for Verified Jobs or job applications. Recruiters cannot pay to bypass verification or approval.
- Use the glossary terms from Doc §16 verbatim in code and APIs (e.g. `career_track`, `quest_mission`, `score_ledger`, `readiness_passport`, `sprint`, `squad`, `scorecard`). Do not invent synonyms such as "game level" or "boss battle".
- Prototype scope (Doc §14): 1–2 complete Career Tracks. Third-party integrations (payment, video, email, credential signing) may be sandbox or stub implementations behind an interface.

## 2. Verification Commands

Run from the repo root (`pathvani-backend`). After **every** code change, run in this order, and fix failures before finishing:

```powershell
npm run lint:check      # Biome lint on ./src
npm run format:check    # Biome format on ./src
npx tsc --noEmit        # type-check without emitting dist/
npm run build           # tsc -> dist/ (final gate; also used by Vercel)
```

Auto-fix (review the diff afterwards):

```powershell
npm run format:fix
npm run lint:fix
```

Other commands:

```powershell
npm run dev             # tsx watch src/server.ts (long-running; run as a daemon)
npm start               # node dist/src/server.js (requires a prior build)
```

Database (Drizzle):

```powershell
npm run db:generate     # create a migration from schema changes
npm run db:check        # validate migrations
npm run db:migrate      # apply migrations
```

- **Tests:** `npm test` runs `tsx --test src/__tests__/*.test.ts` using isolated test environment defaults (`src/__tests__/helpers/test-env.ts`, never reading `.env`). DB-backed integration tests execute only when `TEST_DATABASE_URL` points to a database whose name ends with `_test` and skip cleanly when local PostgreSQL is unavailable.
- Biome config: tabs for indentation, double quotes, organize-imports on. `noExplicitAny` is a warning, so avoid `any` and prefer `unknown` plus Zod. Do not hand-format. Use `format:fix`.
- Biome lint and format are scripted for `./src` only. Do not lint `dist/` or `node_modules/`.

## 3. Negative Constraints

- **NEVER read, edit, print or commit `.env` / `.env.*`.** Only `.env.example` is tracked. Do not hardcode secrets, tokens or connection strings. Read config through a single validated (Zod) config module.
- **Do not add, remove or upgrade dependencies** (`package.json`, `package-lock.json`) without explicit user approval. Check whether an existing package already does the job (e.g. Zod for validation, Drizzle for SQL).
- Do not use `drizzle-kit push` or `db:pull` against a shared database. Use `generate` + `migrate`. Never hand-edit generated migration files or the `drizzle/` meta folder. Never run destructive SQL (`DROP`, `TRUNCATE`, broad `DELETE`) without explicit consent.
- Do not weaken `tsconfig.json` (`strict`, `noUncheckedIndexedAccess`) or `biome.json` rules to make errors disappear. No `@ts-ignore`, `@ts-expect-error` or `biome-ignore` unless the user approves it.
- **Do not break response schemas.** Existing response shapes are a contract with the frontend. Changes must be additive. Renaming or removing a field needs user approval.
- Do not write raw SQL string-concatenation. Use Drizzle's query builder or parameterized queries.
- Never return password hashes, tokens or other users' private data in any response. Never log secrets, JWTs or PII.
- Do not trust client-supplied `role` or `userId`. Derive them from the authenticated session.
- Do not bypass `helmet`, CORS or rate-limit middleware, and do not weaken auth middleware.
- Do not use emotion recognition, facial analysis or personality inference in any assessment logic (Doc §12.4).
- Do not create files outside `src/` (except config or migrations that the tooling requires). Do not edit `pathvani-project-document.md`. Do not commit `dist/`, `node_modules/` or logs.
- Do not refactor unrelated code. Keep diffs minimal and scoped to the request.

## 4. Concrete Patterns

### API response envelope
The existing health route (`src/app.ts`) uses `{ success, message }`. Extend that envelope. Do not invent new top-level shapes.

```ts
// Success
res.status(200).json({ success: true, message: "Career track fetched", data: track });

// Success with pagination
res.status(200).json({
  success: true,
  message: "Missions fetched",
  data: missions,
  meta: { page: 1, limit: 20, total: 134 },
});

// Error (all errors, same shape)
res.status(422).json({
  success: false,
  message: "Validation failed",
  error: {
    code: "VALIDATION_ERROR",
    details: [{ path: "email", message: "Invalid email" }], // optional
  },
});
```

- Use correct HTTP status codes: 400 or 422 (validation), 401 (unauthenticated), 403 (forbidden or gate not met, e.g. `ELIGIBILITY_GATE_NOT_MET`), 404, 409 (conflict), 429 (rate limit).
- Error `code` values are `UPPER_SNAKE_CASE` and stable. The frontend branches on them, never on `message`.
- Throw typed errors from services and handle them in one central Express error middleware (`src/middleware/`). Controllers do not hand-build error JSON. Express 5 forwards rejected async handlers automatically, so no `try/catch` boilerplate.
- Validate `req.body`, `req.query` and `req.params` with Zod at the route boundary, before reaching services.

### Layering and naming
- Route → controller (HTTP only) → service (business rules) → Drizzle queries. Controllers never touch the DB directly.
- Files: `kebab-case` with role suffix in `src/modules/<feature>/`: `quest-mission.controller.ts`, `quest-mission.service.ts`, `quest-mission.routes.ts`, `quest-mission.validation.ts` (Zod HTTP schemas). Drizzle table definitions live in `src/db/schema/<domain>.ts` (re-exported via `src/db/schema/index.ts`).
- Identifiers: `camelCase` variables and functions, `PascalCase` types and Zod-inferred types (`CreateMissionInput`), `UPPER_SNAKE_CASE` constants.
- DB: `snake_case`, plural table names (`quest_missions`), TS columns in `camelCase` mapped to `snake_case`. Each table has `id`, `created_at`, `updated_at`. Ownership-scoped tables carry `user_id`, `enrollment_id`, or `recruiter_company_id` as appropriate.
- REST routes: `/api/v1/<plural-kebab-resource>`, such as `/api/v1/career-tracks/:id/quest-missions`. Use nouns, not verbs.
- Prefix unused parameters with `_` (as in `_req`).

## 5. Platform Admin Dashboard API Inventory

All Platform Admin Dashboard endpoints enforce `requireAuth("platform_admin")` and strict Zod validation. Cross-cutting admin routes live in `src/modules/admin/` mounted at `/api/v1/admin`, while existing domain admin routes remain mounted under their respective feature modules.

- **Screen 1 — Overview (`/api/v1/admin/overview/*`):**
  - `GET /api/v1/admin/overview/summary` — Dashboard KPIs (learners, active passes, batches, calibrated mentors, today's interviews, open reviews, active passports, 30-day revenue)
  - `GET /api/v1/admin/overview/active-learners-by-track` — Learner counts & mean scores per Career Track
  - `GET /api/v1/admin/overview/enrollment-trends` — Asia/Dhaka daily/weekly enrollment, diagnostic, and pass conversion series
  - `GET /api/v1/admin/overview/todays-interviews` — Today's Peer Interview Rooms & Professional Mock Interviews
  - `GET /api/v1/admin/overview/pending-reviews` — Open/in-review queue totals by `requestType` and oldest tickets
  - `GET /api/v1/admin/overview/attention-items` — Actionable operational alerts (near-full batches, expiring mentor calibrations, risk-held payments, open technical issues, failed AI jobs)
- **Screen 2 — Users & Mentors (`/api/v1/users/*`, `/api/v1/interviews/admin/mentors/*`, `/api/v1/admin/users/*`, `/api/v1/admin/mentors/*`, `/api/v1/admin/admins`):**
  - Reused: `GET /api/v1/users`, `POST /api/v1/users`, `PATCH /api/v1/users/:id/status`, `PUT /api/v1/interviews/admin/mentors/:userId/profile`, `POST /api/v1/interviews/admin/mentors/:userId/calibration`
  - New: `GET /api/v1/admin/users/:userId`, `GET /api/v1/admin/users/:userId/learner-progress`, `POST /api/v1/admin/users/:userId/resend-invite`, `POST /api/v1/admin/users/:userId/revoke-sessions`, `GET /api/v1/admin/mentors`, `GET /api/v1/admin/mentors/:userId`, `GET /api/v1/admin/mentors/:userId/calibrations`, `PATCH /api/v1/admin/mentors/:userId/screening`, `POST /api/v1/admin/mentors/:userId/calibration-assessments`, `GET /api/v1/admin/admins`
- **Screen 3 — Batches (`/api/v1/batches/*`, `/api/v1/enrollments/:id/batch`, `/api/v1/admin/batches/*`):**
  - Reused: `GET /api/v1/batches`, `POST /api/v1/batches`, `GET /api/v1/batches/:id`, `PATCH /api/v1/batches/:id`, `PATCH /api/v1/enrollments/:id/batch`
  - New: `GET /api/v1/admin/batches/:batchId/members`, `GET /api/v1/admin/batches/:batchId/analytics/progress`, `GET /api/v1/admin/batches/:batchId/analytics/skill-gap-heatmap`, `GET /api/v1/admin/batches/:batchId/analytics/career-quest`, `GET /api/v1/admin/batches/:batchId/analytics/readiness-distribution`, `GET /api/v1/admin/batches/:batchId/learners-requiring-support`
- **Screen 4 — Interviews & Squads (`/api/v1/interviews/admin/*`, `/api/v1/admin/interviews/*`):**
  - Reused: `POST /api/v1/interviews/admin/rooms`, `POST /api/v1/interviews/admin/interviews/:interviewId/issue-redo`
  - New: `GET /api/v1/admin/interviews/squads`, `POST /api/v1/admin/interviews/squads`, `GET /api/v1/admin/interviews/squads/:squadId`, `PATCH /api/v1/admin/interviews/squads/:squadId`, `GET /api/v1/admin/interviews/peer-rooms`, `POST /api/v1/admin/interviews/peer-rooms/bulk-schedule`, `PATCH /api/v1/admin/interviews/peer-rooms/:roomId`, `GET /api/v1/admin/interviews/peer-rooms/:roomId/participants`, `GET /api/v1/admin/interviews/peer-rooms/:roomId/turns`, `GET /api/v1/admin/interviews/peer-monitoring`, `GET /api/v1/admin/interviews/professional`, `GET /api/v1/admin/interviews/professional/:interviewId`, `POST /api/v1/admin/interviews/professional/:interviewId/no-show`, `POST /api/v1/admin/interviews/technical-issues/:issueReportId/redo`, `GET /api/v1/admin/interviews/analytics/peer-participation`, `GET /api/v1/admin/interviews/analytics/mentor-capacity`
- **Screen 5 — Tracks & Content (`/api/v1/career-tracks/*`, `/api/v1/career-quest/admin/*`, `/api/v1/admin/content/*`):**
  - Reused: `GET/POST/PATCH /api/v1/career-tracks`, `POST/PATCH/DELETE /api/v1/career-tracks/:trackId/skill-nodes*`, `GET/POST/PATCH /api/v1/career-tracks/:trackId/packs*`, `GET/POST/PATCH /api/v1/career-quest/admin/missions*`
  - New: `GET /api/v1/admin/content/tracks/:trackId/chapters`, `PATCH /api/v1/admin/content/tracks/:trackId/chapters/:topicNodeId/checkpoint`, `GET /api/v1/admin/content/packs/:packId`, `POST /api/v1/admin/content/packs/validate`, `POST /api/v1/admin/content/packs/import`, `GET /api/v1/admin/content/questions`, `POST /api/v1/admin/content/packs/:packId/questions`, `PATCH /api/v1/admin/content/packs/:packId/questions/:chunkId`, `GET /api/v1/admin/content/tracks/:trackId/scoring-guide`, `PUT /api/v1/admin/content/packs/:packId/scoring-guide`, `GET /api/v1/admin/content/missions/:missionId`, `GET /api/v1/admin/content/mission-generations`
- **Screen 6 — Reviews & Credentials (`/api/v1/interviews/admin/disputes/*`, `/api/v1/sprints/admin/extended-pauses*`, `/api/v1/admin/reviews/*`, `/api/v1/admin/passports/*`):**
  - Reused: `POST /api/v1/interviews/admin/disputes/:reviewRequestId/resolve`, `GET /api/v1/sprints/admin/extended-pauses`, `POST /api/v1/sprints/admin/extended-pauses/:reviewRequestId/review`, `POST /api/v1/payments/:id/risk-review`
  - New: `GET /api/v1/admin/reviews`, `GET /api/v1/admin/reviews/:reviewRequestId`, `PATCH /api/v1/admin/reviews/:reviewRequestId/assign`, `GET /api/v1/admin/reviews/technical-issues`, `POST /api/v1/admin/reviews/technical-issues/:issueReportId/resolve`, `POST /api/v1/admin/reviews/content-moderation`, `POST /api/v1/admin/reviews/content-moderation/:reviewRequestId/resolve`, `GET /api/v1/admin/reviews/fraud-alerts`, `POST /api/v1/admin/reviews/fraud-investigations`, `POST /api/v1/admin/reviews/fraud-investigations/:reviewRequestId/resolve`, `GET /api/v1/admin/passports`, `POST /api/v1/admin/passports/:passportId/revoke`
- **Screen 7 — Payments & Passes (`/api/v1/payments/*`, `/api/v1/admin/payments/*`):**
  - Reused: `GET /api/v1/payments`, `GET /api/v1/payments/:id`, `POST /api/v1/payments/:id/verify`, `POST /api/v1/payments/admin/reconcile-pending`, `POST /api/v1/payments/:id/risk-review`, `POST /api/v1/payments/:id/refund`, `POST /api/v1/payments/enrollments/:enrollmentId/extend`, `POST /api/v1/payments/admin/sync-expired-passes`
  - New: `GET /api/v1/admin/payments/financial-summary`, `GET /api/v1/admin/payments/revenue-analytics`, `GET /api/v1/admin/payments/subscriptions`, `GET /api/v1/admin/payments/refunds`, `GET /api/v1/admin/payments/subscription-pricing`, `PUT /api/v1/admin/payments/subscription-pricing`, `GET /api/v1/admin/payments/mentor-payouts/summary`, `GET /api/v1/admin/payments/mentor-payouts`, `POST /api/v1/admin/payments/mentor-payouts`
- **Screen 8 — Settings & Notifications (`/api/v1/configurations/*`, `/api/v1/audit-logs`, `/api/v1/admin/settings/*`):**
  - Reused: `GET /api/v1/configurations/active`, `GET /api/v1/configurations`, `POST /api/v1/configurations`, `GET /api/v1/audit-logs`
  - New: `GET /api/v1/admin/settings/scoring`, `PUT /api/v1/admin/settings/scoring`, `GET /api/v1/admin/settings/thresholds`, `PUT /api/v1/admin/settings/thresholds`, `GET /api/v1/admin/settings/rules`, `PUT /api/v1/admin/settings/rules`, `GET /api/v1/admin/settings/version-history`, `GET /api/v1/admin/settings/roles-permissions`, `GET /api/v1/admin/settings/audit-logs/summary`, `GET /api/v1/admin/settings/notifications`, `POST /api/v1/admin/settings/notifications/sync`, `PATCH /api/v1/admin/settings/notifications/:notificationId/read`, `POST /api/v1/admin/settings/notifications/read-all`

## 6. Mentor Dashboard API Inventory

All Mentor Dashboard endpoints enforce `requireAuth("mentor")`, strict mentor ownership & assigned-candidate data isolation, and strict Zod validation. Cross-cutting mentor routes live in `src/modules/mentor/` mounted at `/api/v1/mentor`, while legacy mentor endpoints under `/api/v1/interviews/mentor/*` remain preserved.

- **Screen 1 — My Interviews & Notifications (`/api/v1/mentor/dashboard/*`, `/api/v1/mentor/interviews/*`, `/api/v1/mentor/disputes/*`, `/api/v1/mentor/notifications/*`):**
  - Reused: `GET /api/v1/interviews/mentor/interviews`
  - New: `GET /api/v1/mentor/dashboard/summary`, `GET /api/v1/mentor/interviews/next`, `GET /api/v1/mentor/interviews`, `GET /api/v1/mentor/interviews/action-required`, `GET /api/v1/mentor/interviews/:interviewId`, `GET /api/v1/mentor/interviews/:interviewId/candidate`, `GET /api/v1/mentor/interviews/:interviewId/scoring-guide`, `POST /api/v1/mentor/interviews/:interviewId/cancel`, `POST /api/v1/mentor/interviews/:interviewId/no-show`, `GET /api/v1/mentor/disputes`, `POST /api/v1/mentor/disputes/:reviewRequestId/respond`, `GET /api/v1/mentor/notifications`, `POST /api/v1/mentor/notifications/sync`, `PATCH /api/v1/mentor/notifications/:notificationId/read`, `POST /api/v1/mentor/notifications/read-all`
- **Screen 2 — My Availability (`/api/v1/mentor/availability/*`):**
  - Reused: `GET /api/v1/interviews/mentor/slots`, `POST /api/v1/interviews/mentor/slots`, `DELETE /api/v1/interviews/mentor/slots/:slotId`
  - New: `GET /api/v1/mentor/availability/calendar`, `GET /api/v1/mentor/availability/daily`, `GET /api/v1/mentor/availability/slots`, `GET /api/v1/mentor/availability/slots/:slotId`, `POST /api/v1/mentor/availability/slots/preview`, `POST /api/v1/mentor/availability/slots`, `POST /api/v1/mentor/availability/slots/bulk`, `PATCH /api/v1/mentor/availability/slots/:slotId`, `DELETE /api/v1/mentor/availability/slots/:slotId`, `GET /api/v1/mentor/availability/capacity`
- **Screen 3 — My Earnings (`/api/v1/mentor/earnings/*`):**
  - New: `GET /api/v1/mentor/earnings/summary`, `GET /api/v1/mentor/earnings/monthly`, `GET /api/v1/mentor/earnings/interviews`, `GET /api/v1/mentor/earnings/adjustments`, `GET /api/v1/mentor/earnings/payments`, `GET /api/v1/mentor/earnings/payments/:paymentId`
- **Workflow 4 — Professional Interview Room (`/api/v1/mentor/interviews/:interviewId/room/*`):**
  - Reused/Extended: `POST /api/v1/interviews/professional/enrollments/:enrollmentId/bookings/:interviewId/join`
  - New: `GET /api/v1/mentor/interviews/:interviewId/room/state`, `POST /api/v1/mentor/interviews/:interviewId/room/join`, `GET /api/v1/mentor/interviews/:interviewId/room/guide`, `POST /api/v1/mentor/interviews/:interviewId/room/questions/generate`, `POST /api/v1/mentor/interviews/:interviewId/room/questions/next`, `POST /api/v1/mentor/interviews/:interviewId/room/complete`, `POST /api/v1/mentor/interviews/:interviewId/room/report-issue`
- **Workflow 5 — Mentor Scorecard (`/api/v1/mentor/interviews/:interviewId/scorecard/*`, `/api/v1/mentor/scorecards/*`):**
  - Reused/Extended: `POST /api/v1/interviews/mentor/interviews/:interviewId/scorecard`
  - New: `GET /api/v1/mentor/interviews/:interviewId/scorecard/init`, `PUT /api/v1/mentor/interviews/:interviewId/scorecard/draft`, `POST /api/v1/mentor/interviews/:interviewId/scorecard/ai-draft-note`, `POST /api/v1/mentor/interviews/:interviewId/scorecard/validate`, `POST /api/v1/mentor/interviews/:interviewId/scorecard`, `GET /api/v1/mentor/scorecards/:scorecardId`, `POST /api/v1/mentor/scorecards/:scorecardId/correction-requests`
- **Workflow 6 — Profile, Verification & Calibration (`/api/v1/mentor/profile`, `/api/v1/mentor/preferences`, `/api/v1/mentor/calibration/*`):**
  - Reused: `GET /api/v1/auth/me`, `POST /api/v1/auth/change-password`, `PATCH /api/v1/users/me`
  - New: `GET /api/v1/mentor/profile`, `PATCH /api/v1/mentor/profile`, `PATCH /api/v1/mentor/preferences`, `GET /api/v1/mentor/calibration/status`, `GET /api/v1/mentor/calibration/assessments`, `GET /api/v1/mentor/calibration/assessments/:assessmentId`, `POST /api/v1/mentor/calibration/assessments/:assessmentId/submit`
