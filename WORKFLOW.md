# Pathvani — Backend Development & API Readiness Workflow

# My Career Track Completed State to Personalized Weekly Sprint

> **Document Status:** Authoritative Backend Implementation Roadmap (Audit-Verified — Scope Corrected to Backend-Only)
> **Target Repository (Write Scope):** `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`
> **Read-Only Reference Repository (DO NOT MODIFY):** `C:\Projects\pathvani-university-se-lab-project\pathvani-frontend`
> **Domain Source of Truth:** `pathvani-backend/pathvani-project-document.md` (single-tenant centralized architecture, updated 2026-12-20)
> **Milestone Scope:** **Backend Development & API Readiness ONLY** — covering `My Career Track — Skill Test Completed State` → `Dynamic Diagnostic Result Summaries` → `Subscription & SSLCommerz Hosted Checkout` → `Automatic Batch Assignment` → `Personalized Weekly Sprint (Setup, Generation, Weekly View, Schedule Editing, Pause & Resume, Automatic Weekly Rollover, Background Jobs)` + Automated Backend Tests & API Readiness Certification.
> **Explicit Exclusions:** Frontend code modifications, frontend API integration, and frontend/development mock data removal are **strictly excluded** from this milestone and will be handled separately by the frontend team/agent after backend API readiness is complete.

---

## 1. Execution Rules for Coding Agents

Every coding agent executing any phase from this document MUST obey the following rules strictly and without exception.

### 1.1 Mandatory Pre-Execution & Execution Protocol

Before writing or editing a single line of code for any phase:

1. **Read `pathvani-backend/AGENTS.md` completely** and follow every architectural boundary, verification rule, and negative constraint.
2. **Read the requested implementation phase** in Section 19 along with all referenced specifications in Sections 5–17 (Database, API Contracts, SSLCommerz, Subscription & Batch, Personalized Sprint, AI Gateway, Background Jobs, and Authorization).
3. **Inspect existing backend implementations** listed under `Backend Files to Inspect` before modifying any file. Never rely on assumptions or memory.
4. **Inspect relevant frontend files exclusively in read-only mode** (listed under `Frontend Reference`) to understand finalized UI expectations and response needs. NEVER edit, create, or delete anything in `pathvani-frontend`.
5. **Implement only the requested backend phase.** When prompted `"Implement Phase XX from WORKFLOW.md"`, execute strictly Phase XX and stop. Verify prerequisite phase checkboxes before starting.
6. **Do not modify the frontend repository** (`C:\Projects\pathvani-university-se-lab-project\pathvani-frontend`) under any circumstances (see Section 1.2).
7. **Do not remove existing mock data** in either repository (preserve all frontend mocks, mock handlers, `/dev/scenarios`, mock stores, backend development fixtures, automated test mocks, and seed data).
8. **Do not implement frontend API integration** or connect frontend components/clients to backend endpoints during this milestone.
9. **Preserve unrelated backend functionality** (existing authentication, Career Track discovery, Candidate Profile setup, CV upload, Skill Test execution/autosave/submission, Diagnostic analysis/reports, and unrelated scoring/governance routes must remain intact and backward-compatible).
10. **Run all applicable backend validation commands** (Section 1.3) after completing code changes. Do not require frontend lint, typecheck, test, or build commands for backend phase completion.
11. **Resolve all backend regressions** introduced by the current implementation across existing and newly added tests before finishing.
12. **Update completed task checkboxes (`- [x]`)** inside this `WORKFLOW.md` only after each task and its backend acceptance criteria are verified.
13. **Record actual verification results** (exact backend commands run and observed pass/fail output) in your handoff report. Never mark a phase completed if acceptance criteria remain unsatisfied.
14. **Document remaining external dependencies** (e.g., missing SSLCommerz Sandbox store credentials, live LLM keys, or offline local PostgreSQL/Redis) cleanly without marking unverified external integrations as verified.

### 1.2 Strict Frontend Read-Only Policy

Throughout this entire milestone and every phase in this document, `C:\Projects\pathvani-university-se-lab-project\pathvani-frontend` is **strictly read-only**.

**DO NOT:**

- Create, modify, or delete any frontend files.
- Modify frontend components, pages, routes, layouts, hooks, API clients, state management, TypeScript interfaces, or validation schemas.
- Modify frontend environment files (`.env*`), `package.json`, dependencies, styling, or navigation.
- Connect frontend components or API clients to backend APIs.
- Replace or remove frontend mock data, mock services, mock providers, `/dev/scenarios`, `localStorage` implementations, `sessionStorage` implementations, frontend development utilities, or frontend test fixtures.

### 1.3 Backend Architectural & Security Constraints

- **Stack & Style (`pathvani-backend`):** Node.js + Express 5 (REST), TypeScript 7 (`strict`, `noUncheckedIndexedAccess`), ESM + NodeNext (all relative imports MUST include `.js` extensions; use `import type` for type-only imports), PostgreSQL via `pg` + Drizzle ORM (`generate` + `migrate` only; NEVER `drizzle-kit push`, NEVER hand-edit generated SQL or `drizzle/meta/`), Zod 4 `.strict()` validation at route boundaries, Biome tabs + double quotes.
- **Response Envelope & Errors:** Standard `{ success, message, data?, meta?, error? }` envelope; throw `AppError` with stable `UPPER_SNAKE_CASE` error codes from services and handle centrally in `src/middleware/error-handler.ts`.
- **Hard Negative Constraints:**
  - **NEVER** read, edit, print, or commit `.env` or `.env.*` (only `.env.example` may be updated).
  - **NEVER** add, remove, or upgrade packages in `package.json` / `package-lock.json` without explicit user approval.
  - **NEVER** run destructive SQL (`DROP`, `TRUNCATE`, broad `DELETE`) without explicit user consent.
  - **NEVER** weaken `tsconfig.json` or `biome.json` rules or add `@ts-ignore` / `@ts-expect-error` / `biome-ignore` without user approval.
  - **NEVER** trust client-supplied `userId`, `role`, `amountPoisha`, `accessTier`, or payment redirect query parameters.
  - **NEVER** return fake successful business responses or silently fall back to mock business data inside production backend APIs (all backend APIs must execute real persisted PostgreSQL logic; sandbox adapters are strictly for external third-party boundaries like SSLCommerz/AI when configured for local development/testing).
  - **NEVER** initiate real financial transactions; use SSLCommerz Sandbox only.

### 1.4 Verified Backend Verification Commands

All commands below were verified directly against `pathvani-backend/package.json`. Do not invent unlisted scripts (note: there is no `db:seed` npm script; startup seeding runs via `src/utils/seed.ts`).

| Purpose                  | Exact Command          | Underlying Script (`pathvani-backend/package.json`) |
| ------------------------ | ---------------------- | --------------------------------------------------- |
| Lint check               | `npm run lint:check`   | `npx @biomejs/biome lint ./src`                     |
| Lint auto-fix            | `npm run lint:fix`     | `npx @biomejs/biome lint --write ./src`             |
| Format check             | `npm run format:check` | `npx @biomejs/biome format ./src`                   |
| Format auto-fix          | `npm run format:fix`   | `npx @biomejs/biome format --write ./src`           |
| Type check               | `npx tsc --noEmit`     | Strict TypeScript 7 check without emitting `dist/`  |
| Automated backend tests  | `npm test`             | `tsx --test src/__tests__/*.test.ts`                |
| Production build         | `npm run build`        | `tsc` → `dist/` (`dist/src/server.js`)              |
| Dev server (daemon)      | `npm run dev`          | `tsx watch src/server.ts`                           |
| Generate DB migration    | `npm run db:generate`  | `drizzle-kit generate`                              |
| Validate DB migrations   | `npm run db:check`     | `drizzle-kit check`                                 |
| Apply DB migrations      | `npm run db:migrate`   | `drizzle-kit migrate`                               |

> **Mandatory Backend Verification Sequence (after every backend code change):**
> `npm run lint:check` → `npm run format:check` → `npx tsc --noEmit` → `npm test` → `npm run build` (plus `npm run db:check` whenever Drizzle schemas or migrations change).

---

## 2. Project Context and Milestone Objectives

Pathvani is a single-tenant, centralized AI-powered technology career preparation, skill assessment, professional verification, and employment readiness platform operating in Bangladeshi Taka (`BDT`, stored in integer `poisha` where `1 BDT = 100 poisha`) and using the `Asia/Dhaka` (`UTC+06:00`, no DST) calendar for all Sprint weeks, Daily Quests, pauses, and 3-calendar-month subscription periods.

### 2.1 Audit State Before This Milestone

- **Completed Backend Foundations:** Authentication & users (`auth`, `user`), Career Tracks & Role Knowledge Packs (`career-track`), Enrollment & Learner Journey baseline (`enrollment`), Diagnostic Skill Test & persisted reports (`diagnose`), Append-only Score Ledger & Scoring services (`scoring`), LangChain AI Gateway with Pack RAG & quotas (`ai-gateway`), Versioned Configurations (`configuration`), Audit Logs & Review Requests (`audit-log`), Admin Batch management (`batch`), Payment/SSLCommerz base (`payment`), and partial Sprint services (`sprint`) already exist with 3 Drizzle migrations (`0000`, `0001`, `0002`) and 3 backend test suites (`src/__tests__/`).
- **Finalized Frontend UI (Read-Only Reference):** `pathvani-frontend` already contains finalized UI screens for `My Career Track`, `Diagnostic Report`, `Subscription & Checkout (SSLCommerz)`, `Payment History`, `My Batch`, and `Personalized Weekly Sprint` (all 5 states), currently running against its isolated mock layer. Those screens define the exact functional requirements and data needs that `pathvani-backend` must satisfy.

### 2.2 Milestone Objectives (Backend Development & API Readiness)

1. **Dynamic My Career Track Completed-State APIs:** Deliver persisted, evidence-backed diagnostic summaries (Skill-Gap Report strongest skill, Initial Skill Map coverage, ranked Preparation Priorities), completion counts, subscription/pending-payment status, batch summary, Sprint status, and server-derived next preparation actions in `GET /api/v1/enrollments/:enrollmentId/career-track-overview` and `GET /api/v1/learner/journey` without fabricating strengths or weaknesses.
2. **Authoritative Subscription & SSLCommerz Hosted Checkout Backend:** Enforce backend-controlled pricing from `configurations` (`subscription_plans`), hosted SSLCommerz v4 checkout without local channel pre-locking, strict server-to-server Order Validation API checks (`validationserverAPI.php` & `merchantTransIDvalidationAPI.php`), strict IPN `verify_sign` MD5 validation (`400` + security audit), mandatory `risk_level >= 1` fraud holds with Platform Admin review, exact **3-calendar-month `Asia/Dhaka`** activation/expiry math, pending payment recovery, receipt history, refund requests, and post-expiry repurchase.
3. **Concurrency-Safe Automatic Batch Assignment & Learner Batch API:** Protect concurrent post-payment batch placement with a per-track PostgreSQL advisory lock (`pg_advisory_xact_lock`), persist `enrollments.batch_joined_at`, align batch cycle dates to 3 calendar months, and expose privacy-preserving learner Batch retrieval (`GET /api/v1/batches/enrollments/:enrollmentId` and `GET /api/v1/batches/me`) with zero peer PII.
4. **Complete Personalized Weekly Sprint Engine & Lifecycle APIs:** Deliver persisted Sprint Setup preferences (`preferredStudyDays`, `dailyMinutes`, `dailyMinuteOverrides`, `preferredPace`, `preparationGoal`, `upcomingInterviewDate`), Hybrid AI Gateway (`sprint_plan_recommendations` with Role Knowledge Pack RAG) + deterministic time-budgeted Sprint generation (`sprint_generations` lifecycle & idempotency), rich `SprintWeekResponse` assembly with honest deferred-module contracts, Schedule Editing (`Rest of this week` rebalancing vs `Next week` `pending_schedule_change` with confirmed mock-interview `conflicts[]`), Range-Based Pause/Approval/Early Resumption (`sprint_pauses`), and automated Monday–Sunday `Asia/Dhaka` weekly rollover & scheduled background jobs (`src/jobs/` + `background_job_runs`).
5. **Backend Automated Test Coverage & Integration-Ready API Contracts:** Certify every backend endpoint, business invariant, security boundary, concurrency guard, and migration/seed flow through deterministic `tsx --test` suites and verified API documentation so the separate future frontend milestone can integrate seamlessly without backend blockers.

---

## 3. Implementation Scope and Boundaries

### 3.1 Complete In-Scope Backend Capability Flow

```mermaid
flowchart LR
    A["My Career Track Completed State API (Overview & Journey)"] --> B["Persisted Diagnostic Summaries (Report / Skill Map / Priorities)"]
    A --> C["Subscription Eligibility & Server-Driven Next Action"]
    C --> D["Dynamic Subscription Plan API (Backend-Controlled Pricing)"]
    D --> E["SSLCommerz v4 Hosted Checkout Init (GatewayPageURL)"]
    E --> F["Callback / IPN / Verify API (validationserverAPI + risk_level Hold)"]
    F --> G["3-Month Pass Activation (+3 Calendar Months Asia/Dhaka)"]
    G --> H["Concurrency-Safe Auto Batch Placement & Learner Batch API"]
    G --> I["Payment History, Receipt & Refund Request APIs"]
    G --> J["Subscription Expiry Sync & Repurchase APIs"]
    G --> K["Sprint Setup Preferences & Validation APIs"]
    K --> L["Hybrid AI + Deterministic Sprint Generation & Status Recovery APIs"]
    L --> M["My Weekly Sprint & Daily Activity Retrieval APIs"]
    M --> N["Schedule Modification API (Rest of Week / Pending Next Week)"]
    M --> O["Range-Based Pause, Admin Approval & Early Resume APIs"]
    M --> P["Background Jobs: Monday Rollover, Auto-Resume, Expiry & Payment Reconcile"]
```

### 3.2 Exact 32 In-Scope Backend Capabilities

1. My Career Track completed-state data
2. Dynamic diagnostic result summaries
3. Skill-Gap Report summary retrieval
4. Initial Skill Map summary retrieval
5. Recommended Preparation Priorities retrieval
6. Subscription eligibility
7. Subscription plan retrieval
8. Backend-controlled pricing
9. Checkout initialization
10. SSLCommerz Hosted Checkout
11. Payment status verification
12. Payment recovery
13. Subscription activation
14. Payment receipt retrieval
15. Automatic batch assignment
16. Active subscription management
17. Subscription expiration
18. Subscription repurchase
19. Sprint Setup preferences
20. Preparation availability
21. Personalized Sprint generation
22. Weekly Sprint retrieval
23. Daily activity retrieval
24. Weekly progress calculation
25. Schedule modification
26. Future schedule changes (`pending_schedule_change`)
27. Preparation pause
28. Pause approval
29. Early resumption
30. Automatic resumption
31. Automatic weekly rollover
32. Background job execution

### 3.3 Starting Point Alignment (Read-Only Frontend Reference)

The starting screen `My Career Track — Skill Test Completed State` (`/learner/career-track`, verified read-only in `pathvani-frontend/src/features/career-tracks/screens/MyCareerTrackScreen.tsx`, `SkillTestCompletedSection.tsx`, and `lib/completed-results.ts`) requires backend data for:

- Selected Career Track name/title, category, and role-specific icon identifier
- Profile completion, CV upload, and Skill Test completion indicators
- Persisted `answeredCount` and `totalQuestions` counts
- Three learner-specific persisted diagnostic result summaries linking to existing report tabs (`?tab=report`, `?tab=skill-map`, `?tab=priorities`):
  1. **Skill-Gap Report** (e.g., _"Your strongest area is HTTP and API design."_)
  2. **Initial Skill Map** (e.g., _"See your skill levels across six backend areas."_)
  3. **Preparation Priorities** (e.g., _"Start with database transactions, then review access control."_)
- Subscription status, remaining free diagnostic entitlement, and state-driven `nextPreparationAction` for all 6 post-diagnostic states (free learner, pending payment, active pass without Sprint, active pass with Sprint, expired pass, failed diagnostic analysis).

### 3.4 Explicit Scope Boundaries

| Category | Scope Status in This Milestone |
| --- | --- |
| Auth, Registration, Career Track Discovery/Selection, Profile Setup, CV Upload, Skill Test Player/Autosave/Submission, Diagnostic Analysis, Full Diagnostic Report Tabs (`GET .../report`, `/skill-map`, `/priorities`, `POST .../retry-analysis`) | **PRE-EXISTING BACKEND (REUSE — DO NOT REBUILD).** Inspect only for integration compatibility and backward-compatible additive extensions. |
| All 32 backend capabilities in Section 3.2 (Database schema & migration `0003_*`, REST APIs, business logic, SSLCommerz v4 Sandbox, AI Gateway workflow, background jobs, authorization, automated backend tests, API documentation) | **FULLY IN SCOPE (BACKEND REPOSITORY ONLY).** |
| **All Frontend Implementation, Frontend API Integration & Mock Data Removal** (`pathvani-frontend` code changes, client wiring, DTO mappers, UI updates, mock removal, `/dev/scenarios` changes) | **EXPLICITLY EXCLUDED (SEPARATE FUTURE FRONTEND MILESTONE).** `pathvani-frontend` MUST remain 100% untouched and all existing mock data MUST remain preserved. |
| **Deferred Future Domain Modules** (Career Quest mission execution, Daily Quest execution, Chapter Checkpoint execution, Peer Mock Interviews, Squad Rooms, Professional Mock Interviews, full Readiness Score dashboard, AI Coach chat UI, Readiness Passport, CV Studio, Verified Jobs, Recruiter/Mentor/Full Admin dashboards) | **EXPLICITLY DEFERRED.** Do not implement these modules or simulate completed activities for them. Provide forward-compatible Sprint activity contracts (`referenceId`, `destinationRef`, `availableInCurrentPhase`, `availabilityNote`, internal `recordCompletedActivityInternal` hook). |

---

## 4. Repository Architecture and Audit Findings

### 4.1 Backend Architecture & Read-Only Frontend Contract Boundary

```mermaid
flowchart LR
    subgraph Ref["Read-Only Frontend Reference (pathvani-frontend — UNCHANGED)"]
        Screens["Finalized UI Specs: MyCareerTrack, Diagnose Report, Subscription, PaymentHistory, MyBatch, Sprint (5 States)"]
        Note["Contract Reference Only: Zero Edits & All Mocks Preserved in This Milestone"]
        Screens --- Note
    end

    subgraph BE["Active Milestone Scope: Express 5 Backend (pathvani-backend)"]
        MW["requireAuth + validateRequest (Zod 4) + requireEnrollment + rateLimiter"]
        Modules["Feature Services: enrollment, diagnose, payment, batch, sprint, configuration, scoring, audit-log"]
        AI["AI Gateway (LangChain + Role Knowledge Pack RAG + PII Sanitizer + Zod)"]
        Jobs["Background Jobs (src/jobs/: Rollover, Expiry Sync, Pause Auto-Resume, Payment Reconcile)"]
        Tests["Automated Backend Tests (tsx --test src/__tests__/*.test.ts)"]
        MW --> Modules
        Modules --> AI
        Jobs --> Modules
        Tests -. "Verifies Contracts & Invariants" .-> Modules
    end

    subgraph Data["Persistence & External Services"]
        PG[("PostgreSQL + Drizzle ORM (Migrations 0000-0003)")]
        Redis[("Redis (Rate Limits, AI Quotas, Job Locks)")]
        SSLC["SSLCommerz Sandbox v4 (Hosted Checkout, Validation API, Tx Query, IPN)"]
    end

    Screens -. "Future Integration via REST /api/v1/*" .-> MW
    Modules --> PG
    Modules --> Redis
    Modules -- "Server-to-Server" --> SSLC
    SSLC -- "Callback Redirect + Server IPN" --> MW
```

### 4.2 Verified Backend Audit Findings

1. **My Career Track Completed State (`enrollment` & `diagnose`):**
   - `GET /api/v1/enrollments/:enrollmentId/career-track-overview` and `GET /api/v1/learner/journey` return onboarding & diagnostic counts, but lack persisted `diagnosticSummary` (strongest assessed skill, Skill Map coverage, top 2 priorities, dynamic summary lines), `subscription` summary (including `pendingPayment`), `batch` summary, `sprintSummary`, `nextPreparationAction` (6 states), and `careerTrackSlug`.
   - Zero-answer diagnostic reports currently emit `"No assessed strengths yet"` as `strengths[0]`—without guardrails, dynamic summary builders would generate awkward or misleading headlines.
2. **Subscription Plans & 3-Calendar-Month Lifecycle (`configuration` & `payment`):**
   - `subscriptionPlansPayloadSchema` in `src/modules/configuration/configuration.validation.ts` wraps `{ threeMonthPass: { durationDays, pricePoisha, currency: "BDT", ... } }` and lacks `planName`, `durationMonths`, `isIllustrative`, `benefits`, `serviceConditions`, and `refundPolicyDisclosure`.
   - Seeded backend price is `299900` poisha (BDT 2,999), whereas frontend mock defaults use `149900` poisha (BDT 1,499). Backend `configurations` MUST remain the sole authoritative price source.
   - `getPassPlansQuerySchema` uses `.strict()` allowing only `careerTrackId` (rejecting `careerTrackSlug`).
   - `payment.service.ts` computes pass expiry as `now + durationDays * DAY_MS` (fixed 90 days) instead of **+3 calendar months in `Asia/Dhaka`** with month-end clamping (`Jan 31 → Apr 30`, `Nov 30 → Feb 28/29`).
   - `GET /api/v1/payments/enrollments/:enrollmentId/subscription` omits `pendingPayment`, `latestCompletedPayment`, `batch`, enriched `activePlanOffer`, `serviceConditions`, `refundPolicyDisclosure`, and real-time lazy expiry sync when `passExpiresAt <= now`.
3. **SSLCommerz Hosted Checkout v4 (`payment` & `providers/sslcommerz.provider.ts`):**
   - `initiatePassCheckoutSchema` strictly requires `provider` (`bkash | nagad | card | manual_sandbox`), and `sslcommerz.provider.ts` sends `multi_card_name` when restricted—conflicting with Hosted Checkout where learners select bKash/Nagad/Cards inside SSLCommerz.
   - `sslcommerz.provider.ts` saves `risk_level` in metadata but **still returns `verified: true, outcome: "completed"` and auto-activates** when `risk_level === "1"`! Official SSLCommerz policy requires holding `risk_level >= 1` for manual Platform Admin review (`review_requests` type `'payment_risk_review'`).
   - `handleSslCommerzCallback` redirects to `${FRONTEND_URL}/payments/result?...`, which does not exist in the finalized frontend (`/learner/subscription` is the unified subscription screen).
   - `handleSslCommerzIpn` does not reject forged non-empty `verify_sign` signatures with `400 INVALID_IPN_SIGNATURE` + `security` audit log.
   - `verifyPaymentSchema` defaults `outcome` to `"completed"`, preventing an empty `{}` reconciliation call on `POST /api/v1/payments/:id/verify` from querying SSLCommerz live without assuming completion.
   - `SanitizedPaymentRecord` omits `paymentGateway`, `paymentMethod`, `activatedAt`, `expiresAt`, `cancelledByUser`, and `riskReviewRequired`.
4. **Automatic Batch Assignment (`batch`):**
   - `batches` table uses `batchStatusEnum` (`open | full | active | completed | archived`), default `capacity = 60`, and live `COUNT(enrollments WHERE batch_id = batch.id)` (no stored `enrolled_count` column).
   - `runAutoPlacementInTx` locks existing open batches via `FOR UPDATE`, which locks zero rows when 0 open batches exist—requiring a per-track `pg_advisory_xact_lock` to guarantee concurrent activations never auto-create duplicate overflow batches.
   - `enrollments.batch_joined_at` is not persisted, auto-created batch `endDate` uses fixed `+ 90 days` instead of `+ 3 calendar months`, and **no learner-facing Batch endpoint exists** (existing `batch.routes.ts` is `platform_admin`-only).
5. **Personalized Weekly Sprint, Pauses & Rollover (`sprint`, `ai-gateway`, `jobs`):**
   - `intakeProfileJsonSchema` (`src/db/schema/enrollment.ts`) already has `weeklyStudyDays`, `preferredStudyDays` (ISO `1..7`), and `preferredPace` (`relaxed | standard | intensive`), but lacks `dailyMinutes`, `dailyMinuteOverrides`, `preparationGoal`, and `upcomingInterviewDate`.
   - `enrollments` lacks `batch_joined_at`, `sprint_setup_completed_at`, and `pending_schedule_change`.
   - `sprint-planner.service.ts` reads legacy `missionAttempts.aiEvaluation` instead of persisted `diagnostic_reports`, ignores per-day minute budgets, has no AI Gateway `sprint_plan_recommendations` workflow, has no `sprint_generations` table/status recovery/idempotency lock, and `plannedTaskJsonSchema` lacks `estimatedMinutes`, `skillName`, `status`, `actionHint`, `availableInCurrentPhase`, `availabilityNote`, `destinationRef`, and `appointment`.
   - `sprint-pause.service.ts` lacks a range-level `sprint_pauses` table, overlap validation across ranges, `pauseOverview`, and a range-based early-resume/cancel endpoint (`POST .../pauses/:pauseId/resume` and `POST .../pauses/resume`).
   - `pathvani-backend` has **zero background jobs** (`src/jobs/` and `background_job_runs` do not exist; `package.json` intentionally omits `node-cron`/`bullmq`).
   - Existing `src/__tests__/` has **zero automated tests** covering Payment/SSLCommerz, 3-calendar-month expiry, concurrent Batch placement, Sprint setup/generation/rebalancing/pauses/rollover, or milestone authorization isolation.

---

## 5. Read-Only Frontend Reference Audit (API Requirements Source)

> **Read-Only Audit Notice:** All frontend files below were inspected exclusively to derive exact backend API requirements, payload structures, edge states, and acceptance criteria. **Do NOT modify any file listed in this section during this milestone.**

### 5.1 Reference Screen 1 — My Career Track (Skill Test Completed State)

| Requirement Dimension | Verified Reference Specification |
| --- | --- |
| **Frontend Screen & Route** | `MyCareerTrackScreen` (`/learner/career-track`) |
| **Read-Only Reference Files** | `src/features/career-tracks/screens/MyCareerTrackScreen.tsx`, `components/SkillTestCompletedSection.tsx`, `lib/completed-results.ts`, `lib/icons.ts` |
| **User Interactions** | View track header, category, icon, Profile/CV/Skill Test completion indicators, answered/total count; click any of the 3 diagnostic result rows (`?tab=report`, `?tab=skill-map`, `?tab=priorities`); retry failed diagnostic analysis; click state-driven Next Step CTA (`Unlock 3-Month Pass`, `Check Payment Status`, `Set Up Your Sprint`, `Open My Weekly Sprint`, `Renew 3-Month Pass`). |
| **Expected Data Structure (UI Needs)** | Career Track metadata (`id`, `slug`, `name`, `title`, `category`, `icon`), onboarding completion indicators, diagnostic counts (`answeredCount`, `totalQuestions`, `status`, `analysisStatus`), evidence-backed `diagnosticSummary` (`reportAvailable`, `strongestSkill`, `skillMapCoverage`, `topPriorities`, `summaryLines`), `subscription` (incl. `pendingPayment`), `batch`, `sprintSummary`, `entitlements`, and `nextPreparationAction` (6 states). |
| **Required Backend Endpoints** | `EXISTING — UPDATE`: `GET /api/v1/enrollments/:enrollmentId/career-track-overview` & `GET /api/v1/learner/journey`; `EXISTING — REUSE`: `POST /api/v1/diagnose/enrollments/:enrollmentId/retry-analysis`. |
| **Database Dependencies** | `enrollments`, `career_tracks`, `diagnostic_reports`, `mission_attempts`, `payments`, `batches`, `sprint_days`. |
| **Validation & Authorization** | `requireAuth("learner", "platform_admin")` + `requireEnrollment({ paramName: "enrollmentId", allowAdmin: true })`; strict `enrollment.userId === req.user.id`. |
| **Backend Implementation Phase** | **Phase 01** (verified in **Phase 13** & **Phase 14**). |
| **Backend Acceptance Criteria** | Single call returns persisted track metadata, completion flags, counts, evidence-backed 3-row summaries (safe for 0 answers), and all 6 deterministic `nextPreparationAction` states with zero diagnostic recomputation. |

### 5.2 Reference Screen 2 — Diagnostic Results Revisit (3 Tabs)

| Requirement Dimension | Verified Reference Specification |
| --- | --- |
| **Frontend Screen & Route** | `SkillGapReportScreen` (`/learner/diagnose/report?tab=report \| skill-map \| priorities`) |
| **Read-Only Reference Files** | `src/features/learner/diagnose/screens/SkillGapReportScreen.tsx`, `components/{SkillGapReportTab,InitialSkillMapTab,PreparationPrioritiesTab}.tsx` |
| **User Interactions** | Revisit persisted Skill-Gap Report, Initial Skill Map, and Preparation Priorities from Screen 1 rows; trigger `POST .../retry-analysis` if analysis failed. |
| **Required Backend Endpoints** | `EXISTING — REUSE`: `GET /api/v1/diagnose/enrollments/:enrollmentId/report`, `/skill-map`, `/priorities`, and `POST .../retry-analysis`. |
| **Database Dependencies** | `diagnostic_reports`, `mission_attempts`, `skill_nodes`. |
| **Validation & Authorization** | `requireAuth("learner", "platform_admin")` + `requireEnrollment`. |
| **Backend Implementation Phase** | **Phase 01** (consistency audit against `diagnosticSummary`) & **Phase 13** (regression test). |
| **Backend Acceptance Criteria** | `diagnosticSummary` skill counts, strongest skill, and top 2 priorities match `GET .../report` 1:1. |

### 5.3 Reference Screen 3 — Subscription & SSLCommerz Hosted Checkout

| Requirement Dimension | Verified Reference Specification |
| --- | --- |
| **Frontend Screen & Route** | `SubscriptionScreen` (`/learner/subscription`; `/learner/account` redirects here) |
| **Read-Only Reference Files** | `src/features/learner/subscription/screens/SubscriptionScreen.tsx`, `components/{SslCommerzCheckoutView,PaymentSuccessView,SubscriptionSummaryView,TestModeBadge,PaymentStatusBadge}.tsx`, `hooks/use-subscription.ts`, `lib/{subscription-selectors,payment-labels}.ts` |
| **User Interactions** | View backend-priced 3-Month Pass offer, benefits, Refund & Service Policy accordion, and Terms dialog; check terms acknowledgement; click `Continue to SSLCommerz` (redirect to `GatewayPageURL`); return from SSLCommerz callback; click `Check Payment Status` (pending/interrupted recovery); click `Try Again` (failed/cancelled); view `PaymentSuccessView` (receipt + assigned Batch + `Set Up Your Sprint`); view active pass dates & remaining days; view expired state & click `Purchase Again` (repurchase). |
| **Expected Data Structure (UI Needs)** | Plan offer (`pricePoisha`, `priceBdt`, `currency`, `planName`, `durationMonths: 3`, `autoRenewal: false`, `paymentGateway`, `isTestMode`, `isIllustrative`, `benefits[]`, `serviceConditions[]`, `refundPolicyDisclosure`); checkout (`payment`, `checkout.gatewayUrl`, `reusedExistingPending`); subscription status (`subscriptionState`, `hasActivePaidPass`, `isPassExpired`, `passStartedAt`, `passExpiresAt`, `daysRemaining`, `canPurchaseNewPass`, `pendingPayment`, `latestCompletedPayment`, `batch`, preserved post-expiry entitlements); risk-hold status (`riskReviewRequired`). |
| **Required Backend Endpoints** | `EXISTING — UPDATE`: `GET /api/v1/payments/plans`, `POST /api/v1/payments/checkout`, `GET/POST /api/v1/payments/sslcommerz/callback`, `POST /api/v1/payments/sslcommerz/ipn`, `POST /api/v1/payments/:id/verify`, `GET /api/v1/payments/enrollments/:enrollmentId/subscription`; `NEW`: `POST /api/v1/payments/:id/risk-review` (Admin). |
| **Database Dependencies** | `configurations` (`subscription_plans`), `payments`, `enrollments`, `batches`, `review_requests`, `readiness_passports`, `audit_logs`. |
| **Validation & Authorization** | `requireAuth("learner")` + ownership checks; `acknowledgedTerms: true`; client price fields rejected (`.strict()`); server-to-server SSLCommerz verification + IPN MD5 check; Admin RBAC on risk review. |
| **Backend Implementation Phase** | **Phase 02**, **Phase 03**, **Phase 04**, **Phase 05** (tested in **Phase 13** & **Phase 14**). |
| **Backend Acceptance Criteria** | Pricing comes 100% from `configurations`; hosted checkout omits `multi_card_name`; callback redirects to `/learner/subscription`; invalid IPN signature returns `400`; `risk_level >= 1` holds for Admin review; expiry uses exact +3 calendar months `Asia/Dhaka`. |

### 5.4 Reference Screen 4 — Payment History, Receipt Drawer & Refund Requests

| Requirement Dimension | Verified Reference Specification |
| --- | --- |
| **Frontend Screen & Route** | `PaymentHistoryScreen` (`/learner/account/payments`) |
| **Read-Only Reference Files** | `src/features/learner/subscription/screens/PaymentHistoryScreen.tsx`, `components/{TransactionDetailDrawer,RefundRequestSection,AccountSectionShell}.tsx` |
| **User Interactions** | View paginated payment list (`page`, `limit`, `total`); open single payment receipt drawer (`providerRef`, `paymentGateway`, `paymentMethod`, `amountPoisha`, `activatedAt`, `expiresAt`, `cancelledByUser`, `riskReviewRequired`, `batchPlacement`); submit refund request with reason & `serviceFailureClaim` flag enforcing `< 3` completed pro interviews cutoff. |
| **Required Backend Endpoints** | `EXISTING — UPDATE`: `GET /api/v1/payments/me`, `GET /api/v1/payments/:id`, `POST /api/v1/payments/:id/refund-request`; `EXISTING — REUSE`: Admin refund processing & subscription extension. |
| **Database Dependencies** | `payments`, `mock_interviews`, `review_requests`, `audit_logs`. |
| **Validation & Authorization** | `requireAuth("learner")` + strict `payment.userId === req.user.id`; Zod query/body `.strict()`. |
| **Backend Implementation Phase** | **Phase 04** & **Phase 05** (tested in **Phase 13**). |
| **Backend Acceptance Criteria** | Paginated `{ data, meta }` preserved; every sanitized payment exposes gateway, human-readable channel, receipt pass dates, risk-hold & cancellation flags, and live refund eligibility. |

### 5.5 Reference Screen 5 — My Batch

| Requirement Dimension | Verified Reference Specification |
| --- | --- |
| **Frontend Screen & Route** | `MyBatchScreen` (`/learner/account/batch`) |
| **Read-Only Reference Files** | `src/features/learner/subscription/screens/MyBatchScreen.tsx`, `src/features/learner/overview/components/NewlyActivatedPaidOverview.tsx` |
| **User Interactions** | View assigned cohort code, name, track, status (`open | full | active`), capacity vs enrolled count, remaining capacity, start/end dates, `joinedAt`, and unassigned/free empty state. |
| **Required Backend Endpoints** | `NEW`: `GET /api/v1/batches/enrollments/:enrollmentId` and `GET /api/v1/batches/me` (also embedded inside `journey` & `subscription`). |
| **Database Dependencies** | `batches`, `enrollments.batch_id`, `enrollments.batch_joined_at`. |
| **Validation & Authorization** | `requireAuth("learner", "platform_admin")` + `requireEnrollment`; **zero peer PII** (no peer names, emails, or rankings). |
| **Backend Implementation Phase** | **Phase 02** & **Phase 06** (tested in **Phase 13**). |
| **Backend Acceptance Criteria** | Automatic placement serializes concurrent checkouts via `pg_advisory_xact_lock`, never exceeds capacity, returns `LearnerBatchView` for placed learners and `batch: null` (`200 OK`) for unplaced free learners. |

### 5.6 Reference Screen 6 — Personalized Weekly Sprint (All 5 Finalized States)

| Requirement Dimension | Verified Reference Specification |
| --- | --- |
| **Frontend Screen & Route** | `SprintPlannerScreen` (`/learner/sprint`; `/sprint/schedule` & `/sprint/pauses` redirect here) |
| **Read-Only Reference Files** | `src/features/learner/sprint/screens/SprintPlannerScreen.tsx`, `components/{SprintSetupView,SprintPreferencesFields,SprintGeneratingView,WeeklySprintView,SprintWeekSchedule,SprintActivityList,EditScheduleDialog,PausePreparationDialog}.tsx`, `hooks/use-sprint.ts`, `lib/{sprint-schedule,sprint-labels}.ts` |
| **User Interactions (5 States)** | **01 Sprint Setup:** Select 1–7 weekdays (`1..7`), daily duration preset (`15/30/45/60/90`) or custom (`10–240 min`), per-day overrides, pace (`relaxed/standard/intensive`), preparation goal (`balanced/fundamentals/problem_solving/interview_performance/upcoming_interview` + future `upcomingInterviewDate`), live weekly commitment, submit `Generate My Sprint`.<br/>**02 Sprint Generation:** 3-stage progress recovery (`reviewing_skill_gaps` → `matching_tasks` → `preparing_schedule`), refresh recovery, failure retry.<br/>**03 My Weekly Sprint:** View Monday–Sunday `Asia/Dhaka` week, weekly progress from persisted records, 7-day selector (`today`, `completed`, `upcoming`, `rest`, `paused`, `missed`, `past_unenrolled`), daily agenda with honest deferred-module indicators, `Why this Sprint?`, Skill Map link, historical week navigation, contextual pause/pending-schedule banners.<br/>**04 Edit Schedule:** Update preferences applied to `"Next week"` (default; persists `pending_schedule_change`) or `"Rest of this week"` (rebalances unlocked days `>= today` preserving completed/in-progress work & returning confirmed mock-interview `conflicts[]`).<br/>**05 Pause & Resume:** Self-declared exam/holiday pause, >7-day or over-quota extended pause request for Admin approval, inclusive date range & overlap validation, `Resume Preparation` (early resume keeping `< today` paused) and scheduled pause cancellation, with zero pass-expiry extension. |
| **Required Backend Endpoints** | `NEW`: `GET/PUT .../preferences`, `GET .../generations/latest`, `GET .../generations/:generationId`, `POST .../pauses/:pauseId/resume`, `POST .../pauses/resume`, Admin rollover/expiry/reconcile triggers.<br/>`EXISTING — UPDATE`: `POST .../generate`, `GET .../current`, `GET .../weeks/:weekNumber`, `POST .../activity`, `PATCH .../schedule`, `GET .../pauses/summary`, `POST .../pauses`, `POST .../extended-pauses`, `POST /api/v1/sprints/admin/extended-pauses/:reviewRequestId/review`. |
| **Database Dependencies** | `enrollments` (`intake_profile`, `sprint_setup_completed_at`, `pending_schedule_change`), `sprint_days`, `sprint_generations`, `sprint_pauses`, `diagnostic_reports`, `role_knowledge_packs`, `skill_nodes`, `quest_missions`, `mock_interviews`, `review_requests`, `configurations`, `background_job_runs`. |
| **Validation & Authorization** | `requireAuth("learner")` + `requireEnrollment({ requiredTier: "paid_pass", allowExpiredEnrollment: false })` on mutations; read-only history allowed after expiry (`allowExpiredEnrollment: true`); Admin RBAC on extended-pause review & job triggers. |
| **Backend Implementation Phase** | **Phase 02**, **Phases 07–12** (tested in **Phase 13** & **Phase 14**). |
| **Backend Acceptance Criteria** | Strict per-day minute caps, zero unassessed-as-weakness hallucination, honest `availableInCurrentPhase: false` flags, idempotent generation & rollover, preserved progress on schedule edits, Consistency exclusion & Freshness suspension on pauses, zero pass-expiry extension. |

### 5.7 Shared Shell & Dashboard Reference Touchpoints (Read-Only)

- **`LearnerShell.tsx`** (`src/features/learner/shared/LearnerShell.tsx`) & **`LearnerOverviewScreen.tsx`** (`DiagnosedOverview`, `NewlyActivatedPaidOverview`, `PaidLearnerOverview`, `ExpiredLearnerOverview`) rely on `GET /api/v1/learner/journey` providing accurate `stage`, `careerTrack`, `diagnostic`, `diagnosticSummary`, `subscription`, `batch`, `sprintSummary`, and `nextPreparationAction` in a single response. Satisfied by **Phase 01**, **Phase 05**, **Phase 06**, and **Phase 07**.

---

## 6. Existing Backend Module Inventory

All existing backend modules, middleware, database schemas, migrations, seeds, and tests were directly audited in `pathvani-backend/src/`.

| Module / Component | Actual File Paths (`pathvani-backend/`) | Audit Classification | Verified Current Capabilities & Backend Readiness Notes |
| --- | --- | --- | --- |
| **App Bootstrap & Middleware** | `src/app.ts`, `src/server.ts`, `src/config/index.ts`, `src/middleware/{require-auth,require-enrollment,validate-request,error-handler,rate-limiter,not-found}.ts`, `src/utils/{app-error,send-response}.ts` | **EXISTING — REUSE** (minor update in `server.ts` & `config/index.ts` for job runner) | Express 5, helmet, CORS with credentials, Zod env config (`PAYMENT_PROVIDER_MODE`, `SSL_COMMERZ_*`), JWT + RBAC `requireAuth`, `requireEnrollment` with `hasActivePaidPass`/`isPassExpired`, centralized `AppError` JSON envelope. |
| **Authentication & Users** | `src/modules/auth/*`, `src/modules/user/*`, `src/db/schema/auth.ts` | **EXISTING — COMPLETE** | Credential + Google OAuth 2.0, `HttpOnly` cookies, single-flight refresh rotation, OTP verification, mentor invite flow. |
| **Audit Log & Governance** | `src/modules/audit-log/*`, `src/db/schema/governance.ts` | **EXISTING — UPDATE** | Append-only `audit_logs` (`recordAuditLog(payload, tx)`) and `review_requests`. Needs `'payment_risk_review'` added to `review_request_type` enum. |
| **Configuration** | `src/modules/configuration/*`, `src/db/schema/scoring.ts` (`configurations`), `src/db/seeds/foundation.seed.ts` | **EXISTING — UPDATE** | Versioned JSONB configs (`scoring_weights`, `unlock_thresholds`, `xp_caps`, `subscription_plans`, `ai_limits`, `freshness_rules`, `pause_limits`, `practice_credits`). Needs additive `planName`, `durationMonths`, `isIllustrative`, `benefits` in `subscriptionPlansPayloadSchema`. |
| **Career Track & Packs** | `src/modules/career-track/*`, `src/db/schema/career-track.ts`, `src/db/seeds/career-tracks.seed.ts` | **EXISTING — COMPLETE / REUSE** | Seeded `frontend-developer` (7 skills, 6 areas) and `backend-developer` (6 skills, 6 areas) with approved v1.0.0 Role Knowledge Packs, Scoring Guides, and `GET /api/v1/career-tracks/:id` (UUID or slug). |
| **Enrollment & Learner Journey** | `src/modules/enrollment/{enrollment.routes,learner.routes,enrollment.controller,enrollment.service,learner-journey.service,enrollment.validation}.ts`, `src/db/schema/enrollment.ts` | **EXISTING — UPDATE** | Has `GET /api/v1/learner/journey` and `GET /api/v1/enrollments/:enrollmentId/career-track-overview`. Needs additive `diagnosticSummary`, `subscription`, `batch`, `sprintSummary`, `nextPreparationAction`, `entitlements`, `careerTrackSlug`, `batch_joined_at`, `sprint_setup_completed_at`, `pending_schedule_change`, and expanded `intakeProfileJsonSchema`. |
| **Diagnose & Reports** | `src/modules/diagnose/*`, `src/db/schema/diagnose.ts`, `src/db/seeds/diagnostic-missions.seed.ts` | **EXISTING — COMPLETE / REUSE** | Complete diagnostic pipeline persisting `diagnostic_reports` (`findings`, `skill_assessments`, `skill_map_nodes`, `priorities`, `unassessed_areas`, `answered_count`, `total_questions`). Zero-answer fast path never invents weaknesses. |
| **Payment & SSLCommerz** | `src/modules/payment/*`, `src/modules/payment/providers/{index,sslcommerz,sandbox}.provider.ts`, `src/db/schema/payment.ts` | **EXISTING — UPDATE** *(Live sandbox E2E: **BLOCKED BY EXTERNAL CONFIGURATION** if store creds/tunnel absent)* | Extensive base exists. Needs hosted checkout (`provider: "sslcommerz"` default, no `multi_card_name` lock), 3-calendar-month `Asia/Dhaka` expiry, `risk_level >= 1` fraud hold + Admin review, strict IPN `verify_sign` rejection (`400`), `/learner/subscription` callback redirect, empty-body `/verify` reconciliation, pending-payment deduplication, and enriched `SanitizedPaymentRecord`. |
| **Batch Management** | `src/modules/batch/*`, `src/db/schema/batch.ts` | **EXISTING — UPDATE** | Admin CRUD + `runAutoPlacementInTx` with capacity=60 and overflow auto-creation. Needs per-track `pg_advisory_xact_lock`, 3-calendar-month batch cycle `endDate`, `batch_joined_at` persistence, and NEW learner-facing `GET /api/v1/batches/enrollments/:enrollmentId` & `GET /api/v1/batches/me`. |
| **Sprint Planning & Pauses** | `src/modules/sprint/*`, `src/db/schema/sprint.ts` | **PARTIALLY IMPLEMENTED** | Has basic generate, current, weeks/:n, days, schedule, activity, pauses/summary, pauses, pauses/:date, extended-pauses, and admin review. Needs `sprint_generations`, `sprint_pauses`, preferences API, hybrid AI + time-budgeted deterministic planner reading `diagnostic_reports`, `pending_schedule_change`, confirmed booking conflict detection, range-based early resume, and enriched `SprintWeekResponse`. |
| **Scoring (Consistency & Freshness)** | `src/modules/scoring/{consistency,mastery,eligibility-gate,score-ledger,scoring}.service.ts` | **EXISTING — REUSE** | Already implements Doc §7.5 freshness suspension, Doc §7.6 Consistency exclusion, append-only `score_ledger`, and unrounded gate checks (`51/60`, `95/100`, `90/100`). Verified against range-based pauses in Phase 11. |
| **AI Gateway** | `src/modules/ai-gateway/*`, `src/lib/ai/*` | **EXISTING — UPDATE** *(Live LLM calls: **BLOCKED BY EXTERNAL CONFIGURATION** if API key absent; sandbox/fallback always works)* | Multi-provider LangChain (`google-genai`, `openai`, `sandbox`), Redis quotas, Role Knowledge Pack RAG, PII sanitizer, Zod validation. Needs NEW `sprint_plan_recommendations` workflow. |
| **Background Jobs & Rollover** | `src/jobs/*` *(to create)*, `src/db/schema/jobs.ts` *(to create)* | **NEW** | Zero-dependency scheduler using `background_job_runs` + Redis/PG locks + `Asia/Dhaka` ticks + Admin trigger endpoints. |
| **Shared `Asia/Dhaka` Date Utility** | `src/utils/dhaka-date.ts` *(to create)* | **NEW** | Consolidates `Asia/Dhaka` date helpers and adds `addCalendarMonthsInDhaka` and `computeRemainingDaysInDhaka`. |
| **Automated Backend Tests** | `src/__tests__/*.test.ts` | **EXISTING — UPDATE** | 3 existing suites via `tsx --test`. Expand with dedicated milestone unit, service, concurrency, rollover, and authorization isolation suites in Phase 13. |
| **Career Quest / Interviews / Passport / Jobs Modules** | Tables exist in `src/db/schema/{quest-mission,interview,passport,recruitment}.ts`; no HTTP modules | **DEFERRED** | Out of scope for this milestone; Sprint references `quest_missions` and `mock_interviews` read-only for future compatibility. |

---

## 7. Backend and API Gap Analysis

> **Legend:** `EXISTING — COMPLETE` | `EXISTING — REUSE` | `EXISTING — UPDATE` | `PARTIALLY IMPLEMENTED` | `NEW` | `BLOCKED BY EXTERNAL CONFIGURATION` | `DEFERRED`

| Feature | Frontend Reference Screen | Frontend Reference File (Read-Only) | Required Data | Existing Backend Endpoint | Existing Backend Implementation | Identified Backend Gap | Required API Contract | Database Requirements | Required Backend Changes | Implementation Phase | Acceptance Criteria |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **My Career Track Completed State & Dynamic Summaries** | My Career Track (`/learner/career-track`) | `src/features/career-tracks/screens/MyCareerTrackScreen.tsx`, `SkillTestCompletedSection.tsx`, `lib/completed-results.ts` | Track name/title/category/icon, Profile/CV/Skill Test flags, answered/total counts, strongest skill, Skill Map coverage, top 2 priorities, summary lines, subscription, batch, Sprint status, 6-state next action | `GET /api/v1/enrollments/:enrollmentId/career-track-overview`, `GET /api/v1/learner/journey` | `EXISTING — UPDATE` (`learner-journey.service.ts`) | Overview & journey omit `diagnosticSummary`, `subscription`, `batch`, `sprintSummary`, `nextPreparationAction`, `entitlements`, `careerTrackSlug`; zero-answer `"No assessed strengths yet"` headline needs safe null guard | `EXISTING — UPDATE`: Add `diagnosticSummary`, `subscription`, `batch`, `sprintSummary`, `nextPreparationAction`, `entitlements`, `careerTrackSlug`, `careerTrack.{title,icon,level,assessmentHeadline,activePackVersion}` | Read-only: `enrollments`, `career_tracks`, `diagnostic_reports`, `mission_attempts`, `payments`, `batches`, `sprint_days` | Create `diagnostic-summary.helper.ts`; wire persisted summaries & 6-state next-action resolver into `learner-journey.service.ts` | Phase 01, Phase 13 | Single overview/journey call returns persisted, evidence-backed summaries (safe for 0 answers) and deterministic 6-state CTA without recomputing diagnostics |
| **Diagnostic Results Revisit** | Skill-Gap Report Tabs (`/learner/diagnose/report?tab=*`) | `src/features/learner/diagnose/screens/SkillGapReportScreen.tsx`, `*Tab.tsx` | Full Skill-Gap Report, Initial Skill Map nodes, ranked Priorities, failed-analysis retry | `GET /api/v1/diagnose/enrollments/:enrollmentId/report`, `/skill-map`, `/priorities`, `POST .../retry-analysis` | `EXISTING — COMPLETE` / `EXISTING — REUSE` (`diagnose/*`) | Verify 1:1 consistency between `GET .../report` outputs and `diagnosticSummary` produced by `career-track-overview` | `EXISTING — REUSE` (no breaking changes) | `diagnostic_reports`, `mission_attempts`, `skill_nodes` | Verify alignment in `diagnostic-summary.helper.ts` and assert consistency in automated tests | Phase 01, Phase 13 | `diagnosticSummary` skill counts, strongest skill, and top 2 priorities match `GET .../report` verbatim |
| **Subscription Plan & Backend Pricing** | Subscription Checkout (`/learner/subscription`) | `src/features/learner/subscription/components/SslCommerzCheckoutView.tsx`, `hooks/use-subscription.ts` | Authoritative price (`pricePoisha`/`priceBdt`), currency, `durationMonths: 3`, `planName`, `autoRenewal: false`, `isTestMode`, `isIllustrative`, `benefits[]`, `serviceConditions[]`, `refundPolicyDisclosure` | `GET /api/v1/payments/plans?careerTrackId=` | `EXISTING — UPDATE` (`payment.service.ts`, `configuration.validation.ts`) | `getPassPlansQuerySchema` rejects `careerTrackSlug`; `subscriptionPlansPayloadSchema` lacks `planName`, `durationMonths`, `isIllustrative`, `benefits`, `serviceConditions`, `refundPolicyDisclosure` | `EXISTING — UPDATE`: Accept `careerTrackId` OR `careerTrackSlug`; return enriched plan offer & disclosures | `configurations` (`subscription_plans`), `career_tracks` | Extend `subscriptionPlansPayloadSchema` & `foundation.seed.ts` additively; update `getPassPlansQuerySchema` & `getPassPlans` | Phase 02, Phase 03, Phase 13 | Backend `configurations` is sole pricing authority; query works with UUID or slug; returns full disclosures & test-mode flag |
| **SSLCommerz Hosted Checkout Initiation** | Checkout CTA (`/learner/subscription`) | `SslCommerzCheckoutView.tsx`, `use-subscription.ts` | Server-priced pending payment + SSLCommerz Hosted Checkout `GatewayPageURL` without local payment-method selection | `POST /api/v1/payments/checkout` | `EXISTING — UPDATE` (`payment.service.ts`, `payment.validation.ts`) | Requires client `provider` (`bkash/nagad/card`), sends `multi_card_name`, and allows duplicate pending payments when `idempotencyKey` differs | `EXISTING — UPDATE`: Optional `provider` (default `"sslcommerz"`); `acknowledgedTerms: true`; reject price fields; detect/reconcile active pending payment | `payments`, `payment_provider` enum (`+ 'sslcommerz'`), `payments_enrollment_type_status_idx`, `enrollments` | Add `'sslcommerz'` enum; default `provider = "sslcommerz"`; omit `multi_card_name`; enforce `FOR UPDATE` active-pass & active-pending deduplication | Phase 02, Phase 03, Phase 04, Phase 13 | Server computes price solely from config; returns `GatewayPageURL`; blocks duplicate active passes & concurrent pending checkouts |
| **SSLCommerz Callback, IPN, Risk Hold & Recovery** | Callback return, Pending/Failed/Cancelled/Risk Hold (`/learner/subscription`) | `SubscriptionScreen.tsx`, `SslCommerzCheckoutView.tsx` | Server-validated payment outcome, `risk_level >= 1` manual hold, invalid IPN rejection, interrupted checkout reconciliation | `GET/POST /api/v1/payments/sslcommerz/callback`, `POST .../ipn`, `POST /api/v1/payments/:id/verify` | `EXISTING — UPDATE` (`sslcommerz.provider.ts`, `payment.service.ts`) + `BLOCKED BY EXTERNAL CONFIGURATION` for live sandbox E2E | Callback redirects to broken `/payments/result`; `risk_level >= 1` auto-activates; forged `verify_sign` not rejected with `400`; `/verify` defaults `outcome: "completed"` | `EXISTING — UPDATE`: Redirect to `/learner/subscription?paymentId=&tranId=&callbackStatus=`; reject invalid `verify_sign` (`400`); hold `risk_level >= 1`; empty `{}` on `/verify` reconciles live; `NEW`: Admin `POST /api/v1/payments/:id/risk-review` | `payments`, `review_requests` (`+ 'payment_risk_review'`), `audit_logs` | Fix redirect URL; implement `risk_hold` + Admin risk review; enforce strict MD5 `verify_sign`; make `/verify` `outcome` optional for live gateway query; enrich `SanitizedPaymentRecord` | Phase 02, Phase 04, Phase 13, Phase 14 | Out-of-order IPN/callback settles once under `FOR UPDATE`; forged IPN returns `400`; `risk_level >= 1` holds without activating; empty `{}` `/verify` reconciles stuck checkouts |
| **Subscription Lifecycle, Expiry, History, Refunds & Repurchase** | Payment Success, Active/Expired Summary, Payment History & Drawer (`/learner/subscription`, `/learner/account/payments`) | `PaymentSuccessView.tsx`, `SubscriptionSummaryView.tsx`, `PaymentHistoryScreen.tsx`, `TransactionDetailDrawer.tsx`, `RefundRequestSection.tsx` | Exact +3 calendar months expiry (`Asia/Dhaka`), remaining days, `pendingPayment`, `latestCompletedPayment`, `batch`, receipt channel/dates, refund eligibility (`< 3` pro interviews), repurchase after expiry | `GET /api/v1/payments/enrollments/:enrollmentId/subscription`, `GET /api/v1/payments/me`, `GET /api/v1/payments/:id`, `POST /api/v1/payments/:id/refund-request` | `EXISTING — UPDATE` (`payment.service.ts`) | Uses fixed `+ 90 days` instead of `+ 3 calendar months`; omits `pendingPayment`, `latestCompletedPayment`, `batch`, lazy expiry sync, and receipt fields (`paymentMethod`, `activatedAt`, `expiresAt`, `cancelledByUser`, `riskReviewRequired`) | `EXISTING — UPDATE`: 3-calendar-month `Asia/Dhaka` expiry + enriched subscription & sanitized payment DTOs | `enrollments`, `payments`, `batches`, `mock_interviews`, `readiness_passports`, `configurations` | Implement `src/utils/dhaka-date.ts` (`addCalendarMonthsInDhaka`, `computeRemainingDaysInDhaka`); update settlement, lazy expiry sync, subscription DTO, and sanitized payment DTO | Phase 02, Phase 05, Phase 13 | Month-end clamping accurate (Jan 31 → Apr 30, leap-year Feb 29); expiry preserves scores/Passports/Verified Jobs; repurchase reactivates cleanly; refund cutoff enforced |
| **Automatic Batch Assignment & Learner Batch View** | My Batch & Payment Success (`/learner/account/batch`, `/learner/subscription`) | `MyBatchScreen.tsx`, `PaymentSuccessView.tsx`, `NewlyActivatedPaidOverview.tsx` | Assigned cohort code, name, track, status, capacity, `enrolledCount`, `remainingCapacity`, start/end dates, `joinedAt`, zero peer PII | Internal `batchService.runAutoPlacementInTx`; Admin `GET /api/v1/batches/*` | `EXISTING — UPDATE` (`batch.service.ts`) + `NEW` learner endpoint | No learner-facing Batch endpoint; concurrent activations with 0 open batches lack per-track advisory lock; `batch_joined_at` not persisted; auto-batch `endDate` uses fixed 90 days | `NEW`: `GET /api/v1/batches/enrollments/:enrollmentId` & `GET /api/v1/batches/me` returning non-PII `LearnerBatchView \| null` | `batches`, `enrollments.batch_id`, `enrollments.batch_joined_at` | Add `pg_advisory_xact_lock` in `runAutoPlacementInTx`, persist `batch_joined_at`, use +3 calendar months `endDate`, add learner Batch GET routes | Phase 02, Phase 06, Phase 13 | Concurrent activations fill capacity accurately without duplicate auto-batches; learner Batch endpoint returns zero peer PII and `403` for cross-user access |
| **Sprint Setup & Availability Preferences** | Sprint Setup State 01 (`/learner/sprint`) | `SprintSetupView.tsx`, `SprintPreferencesFields.tsx` | `preferredStudyDays` (`1..7`), `restDays`, `dailyMinutes` (`10–240`), `dailyMinuteOverrides`, `totalWeeklyMinutes`, `preferredPace`, `preparationGoal`, `upcomingInterviewDate`, `setupCompleted` | `PATCH /api/v1/sprints/enrollments/:enrollmentId/schedule` (partial) | `PARTIALLY IMPLEMENTED` (`enrollment.ts`, `sprint.validation.ts`) | Missing `GET/PUT .../preferences`; `intakeProfileJsonSchema` lacks `dailyMinutes`, `dailyMinuteOverrides`, `preparationGoal`, `upcomingInterviewDate`; `enrollments` lacks `sprint_setup_completed_at` | `NEW`: `GET/PUT /api/v1/sprints/enrollments/:enrollmentId/preferences` | `enrollments.intake_profile` (extended JSONB), `enrollments.sprint_setup_completed_at` | Extend `intakeProfileJsonSchema`; create `sprint-preferences.helper.ts`; implement preferences validation, service & routes | Phase 02, Phase 07, Phase 13 | Preferences validate (1–7 days, 10–240 min, overrides restricted to selected days, non-past interview date) and merge safely without wiping onboarding keys |
| **Personalized Sprint Generation & Status Recovery** | Sprint Generation State 02 (`/learner/sprint`) | `SprintGeneratingView.tsx`, `SprintPlannerScreen.tsx` | Hybrid AI + deterministic time-budgeted weekly plan grounded in `diagnostic_reports` & Role Knowledge Pack, generation stage recovery (`queued/processing/completed/failed`), idempotency | `POST /api/v1/sprints/enrollments/:enrollmentId/generate` | `PARTIALLY IMPLEMENTED` (`sprint-planner.service.ts`, `ai-gateway/*`) | Reads legacy `aiEvaluation` instead of `diagnostic_reports`; ignores daily minute caps; no AI workflow or `packId`/`packVersion` provenance; no `sprint_generations` table or status recovery endpoints | `EXISTING — UPDATE`: `POST .../generate` (inline prefs, `idempotencyKey`, `409 DIAGNOSTIC_REQUIRED`, `409 SPRINT_GENERATION_IN_PROGRESS`); `NEW`: `GET .../generations/latest` & `GET .../generations/:generationId` | `sprint_generations` (partial unique indexes), `sprint_days`, `diagnostic_reports`, `role_knowledge_packs`, `skill_nodes`, `quest_missions`, `enrollments.sprint_setup_completed_at` | Register `sprint_plan_recommendations` in AI Gateway; build deterministic `sprint-scheduler.helper.ts`; upgrade `sprint-planner.service.ts` & `sprint.service.ts`; add generation status routes | Phase 02, Phase 08, Phase 13 | Strictly honors per-day minute budgets, never labels `not_assessed` skills as weaknesses, prevents duplicate in-flight runs, gracefully falls back if AI unavailable |
| **My Weekly Sprint & Daily Activities** | My Weekly Sprint State 03 (`/learner/sprint`) | `WeeklySprintView.tsx`, `SprintWeekSchedule.tsx`, `SprintActivityList.tsx` | Full Monday–Sunday `Asia/Dhaka` week, `todayDate`, `setupCompleted`, real persisted progress metrics, 7-day `dayVisualState`/`daySummary`, enriched tasks with `availableInCurrentPhase` & `destinationRef`, `whyThisSprint`, `pauseOverview`, `pendingNextWeekSchedule`, appointments | `GET /api/v1/sprints/enrollments/:enrollmentId/current`, `GET .../weeks/:weekNumber`, `POST .../activity` | `PARTIALLY IMPLEMENTED` (`sprint.service.ts`, `sprint-activity.service.ts`) | Response omits `todayDate`, `setupCompleted`, `dayVisualState`, `daySummary`, enriched task metadata, `whyThisSprint`, `pauseOverview`, `pendingNextWeekSchedule`; `/activity` lacks guard against manual fake completion of deferred modules | `EXISTING — UPDATE`: Full `SprintWeekResponse` on `GET .../current` & `/weeks/:weekNumber`; guard deferred tasks on `POST .../activity` | `sprint_days` (enriched columns/JSONB), `sprint_generations`, `sprint_pauses`, `mock_interviews`, `configurations`, `enrollments` | Create `sprint-week-assembler.helper.ts`; update `getCurrentSprintWeek` & `getSprintWeekByNumber` (pre-setup `200`, expired read-only `200`); guard `sprint-activity.service.ts` | Phase 02, Phase 09, Phase 13 | Progress comes strictly from persisted `sprint_days`; pre-setup returns `setupCompleted: false`; deferred tasks carry `availableInCurrentPhase: false` and cannot be fake-completed |
| **Edit Preparation Schedule & Rebalancing** | Edit Schedule State 04 (`/learner/sprint` Dialog) | `EditScheduleDialog.tsx`, `SprintPreferencesFields.tsx` | Save full preferences to `"Next week"` (leaving current week untouched) or `"Rest of this week"` (rebalancing unlocked days `>= today` with confirmed booking `conflicts[]`) | `PATCH /api/v1/sprints/enrollments/:enrollmentId/schedule` | `PARTIALLY IMPLEMENTED` (`sprint.service.ts`) | Lacks `pending_schedule_change` persistence for `"Next week"`, ignores `dailyMinutes`/`dailyMinuteOverrides`/`preparationGoal`, and omits confirmed `mock_interviews` `conflicts[]` | `EXISTING — UPDATE`: Accept full prefs + `applyToCurrentWeek`/`applyToNextWeek`; return `pendingNextWeekSchedule`, `conflicts[]`, and `currentWeekSprint` | `enrollments.intake_profile`, `enrollments.pending_schedule_change`, `sprint_days`, `mock_interviews` | Add `rebalanceRemainingWeekDays` in `sprint-scheduler.helper.ts`; refactor `updateSprintSchedule` with transactional locks, pending storage, conflict checks & audit logging | Phase 02, Phase 10, Phase 13 | `"Next week"` leaves current week untouched & persists pending change; `"Rest of this week"` preserves past/paused days & completed/in-progress tasks without cancelling bookings |
| **Range-Based Pause, Approval & Early Resume** | Pause Preparation State 05 (`/learner/sprint` Dialog & Banners) | `PausePreparationDialog.tsx`, `WeeklySprintView.tsx` | Exam/Holiday self-declared pauses, >7d/over-quota Admin-approved extended pauses, inclusive range & overlap checks, `pauseOverview`, early resume (`< today` kept paused) & scheduled cancel, Consistency exclusion & Freshness suspension, zero pass-expiry shift | `POST .../pauses`, `DELETE .../pauses/:calendarDate`, `POST .../extended-pauses`, `GET .../extended-pauses`, `GET .../pauses/summary`, `POST /api/v1/sprints/admin/extended-pauses/:reviewRequestId/review` | `PARTIALLY IMPLEMENTED` (`sprint-pause.service.ts`, `scoring/{consistency,mastery}.service.ts`) | No `sprint_pauses` range table or `pauseOverview`; no overlap validation across ranges; no range-based early-resume/cancel endpoint | `EXISTING — UPDATE`: Range-backed pause & Admin review routes; `NEW`: `POST .../pauses/:pauseId/resume` & `POST .../pauses/resume` | `sprint_pauses`, `sprint_days.pause_record_id`, `sprint_days.resumed_early`, `review_requests`, `configurations` (`pause_limits`), `audit_logs` | Refactor `sprint-pause.service.ts` onto `sprint_pauses` using `pauseLimitsPayloadSchema`; implement `resumePreparation`; verify Consistency/Freshness exclusion | Phase 02, Phase 11, Phase 13 | Self pauses activate/schedule immediately; over-limit pauses require approval; overlaps return `409`; early resume restores `>= today` keeping `< today` protected; `passExpiresAt` never changes |
| **Automatic Weekly Rollover & Background Jobs** | Monday transition, Expiry transition, Pending Payment sweep *(Backend Ops)* | Reflected on `/learner/sprint`, `/learner/subscription` | Automated Monday `00:05 Asia/Dhaka` rollover (promoting `pending_schedule_change`, zero Daily Quest backlog, retaining checkpoints), hourly expiry sync, daily `00:02` pause auto-resume, 15-min pending payment sweep, startup catch-up | *(none — only unscheduled `syncExpiredEnrollmentPasses` exists)* | `NEW` | Zero background job runner, zero `background_job_runs` idempotency, zero Monday rollover, zero scheduled payment/pause sweeps | `NEW`: `src/jobs/*` runner + Admin triggers `POST /api/v1/sprints/admin/rollover`, `POST /api/v1/payments/admin/sync-expired-passes`, `POST /api/v1/payments/admin/reconcile-pending` | `background_job_runs` (unique `run_key`), `enrollments`, `sprint_days`, `sprint_generations`, `sprint_pauses`, `payments` | Build zero-dependency `src/jobs/` runner (Redis + PG advisory locks), all 4 jobs, graceful shutdown in `server.ts`, lazy Monday rollover safety in `getCurrentSprintWeek`, Admin trigger routes | Phase 02, Phase 12, Phase 13 | Jobs run idempotently without duplicate work or leaked test timers; Monday rollover promotes pending schedules, skips missed Daily Quests, keeps checkpoints, and skips expired passes |

---

## 8. Frontend Reference Data and Backend API Compatibility Matrix

> **Mock Data Preservation Policy (Mandatory):**
> All existing frontend mock data (`pathvani-frontend/src/mocks/**`), frontend mock handlers, `/dev/scenarios`, `localStorage`/`sessionStorage` mock stores, frontend test fixtures, backend development fixtures, automated test mocks, and seed data MUST remain **completely preserved and untouched** during this milestone.
> Conversely, every backend API developed under this milestone MUST execute **real persisted PostgreSQL and domain business logic**—never return fake successful responses or silently fall back to mock business data in production APIs.

The matrix below documents how finalized frontend reference data structures correspond to authoritative backend API responses, and explicitly records every intentional difference (e.g., insecure/illustrative mock assumptions corrected on the backend) for the separate future frontend integration milestone. **Do not modify any frontend file to resolve these differences during this milestone.**

| Domain Area | Frontend Reference File / Mock Structure (Read-Only) | Authoritative Backend API Endpoint & Contract | Field / Value / Semantic Difference | Resolution Strategy (Backend Rule Now vs Future Frontend Integration) |
| --- | --- | --- | --- | --- |
| **My Career Track Diagnostic Status** | `MyCareerTrackScreen.tsx` checks `diagnostic?.status === "submitted"` | `GET /api/v1/learner/journey` & `GET /api/v1/enrollments/:enrollmentId/career-track-overview` | Backend persists and returns `diagnostic.status: "completed"` (with `analysisStatus: "pending" \| "completed" \| "failed"`). | **Backend:** Keep canonical `"completed"` enum and expose `diagnosticSummary.reportAvailable` + `nextPreparationAction`. **Future Frontend:** Map `"completed"` cleanly in DTO mapper. |
| **Career Track Label & Icon** | Mock `CareerTrack` uses `title` & `icon` slug | `GET /api/v1/enrollments/:enrollmentId/career-track-overview`, `GET /api/v1/learner/journey` | Backend `career_tracks` table column is `name`. | **Backend:** Return both `name` (canonical) and additive `title`, `category`, `icon`, `level`, `assessmentHeadline`, `activePackVersion` on `careerTrack` summary. |
| **Diagnostic Skill Identifiers** | Frontend mocks use 4 semantic slugs (`server-fundamentals`, etc.) under `skillId` & `generator: "mock_deterministic"` | `GET /api/v1/diagnose/enrollments/:enrollmentId/report` | Backend uses PostgreSQL UUID `skillNodeId` + `areaId` across 6 seeded areas and real generator provenance (`live_ai \| deterministic_fallback`). | **Backend:** Keep canonical UUID `skillNodeId` + `areaId` and `diagnosticSummary.summaryLines` matching `?tab=report`, `?tab=skill-map`, `?tab=priorities`. **Future Frontend:** Map `skillNodeId`/`areaId` in `diagnostic.mapper.ts`. |
| **3-Month Pass Pricing** | `src/mocks/config/policy-defaults.ts` hardcodes `pricePoisha: 149900` (BDT 1,499) | `GET /api/v1/payments/plans` (`configurations` table `subscription_plans`) | Backend seeds `pricePoisha: 299900` (BDT 2,999) in `configurations` as configurable commercial pricing. | **Backend:** NEVER copy hardcoded mock `149900` into backend code! Serve price exclusively from active `configurations` row with `isIllustrative` flag. **Future Frontend:** Display live backend `pricePoisha`/`priceBdt`. |
| **Checkout Gateway Handoff** | `payment.client.ts` currently exports `simulateGatewayHandoff` & sends local `validationToken`/`paymentChannel` to `/verify` | `POST /api/v1/payments/checkout` → SSLCommerz `GatewayPageURL` → `sslcommerz/callback`, `ipn`, `POST /api/v1/payments/:id/verify` | Mock simulates gateway locally in browser; real backend enforces server-to-server SSLCommerz v4 Hosted Checkout and accepts empty `{}` on `/verify` for live reconciliation. | **Backend:** Implement real SSLCommerz v4 Hosted Checkout + strict `verify_sign` + `risk_level >= 1` hold + empty-body `/verify` reconciliation. **Future Frontend:** Redirect to `checkout.gatewayUrl` and reconcile callback query params via `/verify`. |
| **Subscription Endpoint & Shape** | `payment.client.ts` placeholder calls `/api/v1/subscriptions/me` & reads `devViewHint` | `GET /api/v1/payments/enrollments/:enrollmentId/subscription` | Backend is enrollment-scoped and never relies on client/dev view hints; computes expiry via exact +3 calendar months `Asia/Dhaka`. | **Backend:** Return authoritative `subscriptionState`, `pendingPayment`, `latestCompletedPayment`, `batch`, `activePlanOffer`, `daysRemaining`, `canPurchaseNewPass`, and Doc §7.17 preserved entitlements. **Future Frontend:** Point client to `:enrollmentId`-scoped route and drop `devViewHint`. |
| **Payment History Pagination & Receipt Fields** | `payment.client.ts` `listMyPayments` uses `httpRequest` (dropping top-level `meta`) | `GET /api/v1/payments/me` & `GET /api/v1/payments/:id` | Backend returns standard `{ success, message, data: SanitizedPaymentRecord[], meta }`. | **Backend:** Preserve `{ data, meta }` envelope and expose `paymentGateway`, `paymentMethod`, `activatedAt`, `expiresAt`, `cancelledByUser`, `riskReviewRequired`, `batchPlacement`. **Future Frontend:** Switch to `httpRequestWithMeta`. |
| **Batch Data Source** | `MyBatchScreen.tsx` reads `batchStore` (`localStorage: pathvani.mock.v1.batches`) & placeholder `/api/v1/batches/me` | `GET /api/v1/batches/enrollments/:enrollmentId` & `GET /api/v1/batches/me` | Backend had Admin-only batch routes only; `batches` uses `code`, `capacity: 60`, `status: open \| full \| active \| completed \| archived`, and live `COUNT(enrollments)`. | **Backend:** Provide both `/enrollments/:enrollmentId` and `/me` convenience alias returning non-PII `LearnerBatchView \| null` + embed inside `journey` & `subscription`. |
| **Sprint Endpoints & Parameter Scoping** | `sprint.client.ts` placeholders call `/api/v1/sprints/current`, `PUT /api/v1/sprints/schedule`, `/api/v1/sprints/pauses/self`, `/extended`, `/resume` without `:enrollmentId` | Enrollment-scoped `/api/v1/sprints/enrollments/:enrollmentId/*` (`PATCH .../schedule`, `POST .../pauses`, `POST .../extended-pauses`, `POST .../pauses/:pauseId/resume`, `POST .../pauses/resume`) | Backend enforces `requireEnrollment` on every `:enrollmentId` route and uses `PATCH` for partial schedule updates. | **Backend:** Keep consistent RESTful enrollment-scoped routes and exact Zod schemas documented in Section 11.4. **Future Frontend:** Pass `enrollmentId` and match exact paths/verbs in `sprint.client.ts`. |
| **Sprint Generation Progress & Fake Timers** | `SprintPlannerScreen.tsx` runs `wait(340ms)` × 3 and checks `devViewHint === "generating" \| "generation_failed"` | `POST /api/v1/sprints/enrollments/:enrollmentId/generate`, `GET .../generations/latest`, `GET .../generations/:generationId` | Real generation tracks persisted `sprint_generations` (`status: queued \| processing \| completed \| failed`, `stage: reviewing_skill_gaps \| matching_tasks \| preparing_schedule`, `packId`, `packVersion`). | **Backend:** Persist full generation lifecycle with idempotency & refresh-safe status endpoints. **Future Frontend:** Replace timers/`devViewHint` with live generation response & `generations/latest` polling. |
| **Sprint Pace & Pause Limits Config** | `SprintSetupView` labels `Light / Standard / Intensive`; `policy-defaults.ts` hardcodes pause limits (`2/wk`, `14 exam`, `7 holiday`, `>7 approval`) | `enrollments.intake_profile.preferredPace` (`relaxed \| standard \| intensive`) & `configurations` (`pause_limits`) | Backend `preferredPace` enum is `"relaxed" \| "standard" \| "intensive"` and reads pause quotas dynamically from `configurations` (`pauseLimitsPayloadSchema`). | **Backend:** Keep canonical `"relaxed" \| "standard" \| "intensive"` and return live `pauseQuotas` + `pauseOverview` from `configurations`. **Future Frontend:** Map `"relaxed"` ↔ `"Light"` label and read live backend quotas. |
| **Deferred Module Activities** | `sprint-example-fixture.ts` & `sprint-engine.ts` include Career Quest, Daily Quest, Checkpoint, Peer/Pro Interview tasks | `GET /api/v1/sprints/enrollments/:enrollmentId/current` (`plannedTasks[]`) & `POST .../activity` | Future execution modules are not implemented yet; backend must NEVER simulate fake task completions. | **Backend:** Mark deferred activities `availableInCurrentPhase: false` with structured `destinationRef` and `availabilityNote`; reject manual client completion of deferred tasks (`409 ACTIVITY_MODULE_NOT_AVAILABLE`). |

---

## 9. Business Rules and Application State Transitions

### 9.1 Authoritative Domain Rules

1. **Single-Tenant Centralized Platform (Doc §1, §5.1, §8 Feature 1):** Pathvani is the sole training institution. All Career Tracks, Role Knowledge Packs, Batches, configurations, and payments are managed centrally by Pathvani.
2. **Backend Access Control & Isolation (Doc §5.1, §12.1):** Learners can only read/write their own enrollments, diagnostics, payments, batches, and Sprints (`enrollment.userId === req.user.id`). Paid features (`PUT .../preferences`, `POST .../generate`, `PATCH .../schedule`, `POST .../activity`, `POST .../pauses`, `POST .../extended-pauses`, `POST .../pauses/:pauseId/resume`) are strictly enforced via `requireEnrollment({ requiredTier: "paid_pass", allowExpiredEnrollment: false })` on the server.
3. **Diagnostic Evidence Integrity (Doc §8 Feature 2):**
   - One free diagnostic assessment per learner across the platform.
   - Unanswered questions are strictly `not_assessed`—never scored as `0`, never included in weakness rankings, and never used to fabricate strengths or weaknesses in My Career Track summaries or Sprint generation.
   - If `answeredCount === 0` or no skill scored at strength level, `diagnosticSummary.strongestSkill` MUST be `null` and the summary copy must honestly reflect missing evidence.
   - Diagnostic results cannot award `mastered` status and do not award XP.
4. **Pricing & Commercial Integrity (Doc §5.1):**
   - Backend `configurations` (`config_type = 'subscription_plans'`, `threeMonthPass`) is the single source of truth for `pricePoisha`, `currency` (`BDT`), `durationMonths` (`3`), `maxProInterviewsTotal` (`13`), `maxProInterviewsPerWeek` (`1`), `interviewDurationMinutes` (`10`), and `refundCutoffCompletedProInterviews` (`3`).
   - One-time payment, **no auto-renewal** (`autoRenewal: false`).
   - Clients never supply or override the authoritative payment amount.
5. **Payment & Activation Authority:**
   - Payment method selection happens exclusively inside **SSLCommerz Hosted Checkout**.
   - Redirects, query params, or client state NEVER activate `paid_pass`.
   - Pass activation requires server-to-server validation via SSLCommerz Order Validation API (`validationserverAPI.php`) matching `tran_id`, `amount`, `currency`, status `VALID`/`VALIDATED`, and `risk_level === "0"`.
   - `risk_level >= 1` holds fulfillment (`riskReviewRequired: true`) for Platform Admin manual review and never auto-activates.
   - Duplicate checkout initiation is blocked while an active paid pass exists (`409 ACTIVE_PASS_ALREADY_EXISTS`) or while an unresolved pending transaction exists (replays idempotently on matching `idempotencyKey`, or reconciles gateway / returns `409 PENDING_PAYMENT_EXISTS`).
6. **Three Calendar Months Expiry & Preservation (Doc §5.1, §7.17):**
   - `passExpiresAt = addCalendarMonthsInDhaka(passStartedAt, 3)` with month-end clamping (`Jan 31 + 3m = Apr 30`; `Nov 30 + 3m = Feb 28/29`; `Aug 31 + 3m = Nov 30`).
   - Expiry preserves diagnostic reports, Score Ledger, achievements, valid Readiness Passports, and independently eligible Verified Jobs access; suspends skill freshness decay; locks new paid Sprint mutations while keeping Sprint history read-only; allows repurchase (`expired -> active_paid_pass`).
7. **Automatic Batch Placement (Doc §8 Feature 1):**
   - Triggered atomically inside the verified payment settlement transaction.
   - Matches `careerTrackId`, selects oldest `open` batch with `COUNT(enrollments) < capacity` (default `60`), self-heals stale full batches, and auto-creates a new open batch under a per-track PostgreSQL advisory lock (`pg_advisory_xact_lock`) when no open batch has space.
   - Idempotent: re-settlement or repurchase never creates duplicate membership; learners never select batches manually and never see other learners' PII or rankings.
8. **Personalized Weekly Sprint Rules (Doc §8 Feature 3, §4.13, §7.5–§7.6):**
   - Weeks run **Monday–Sunday in `Asia/Dhaka` (`UTC+06:00`)**, numbered from `getMondayOfWeek(toDhakaDateString(passStartedAt ?? createdAt))`.
   - Available days (`preferredStudyDays` ISO `1..7`), daily duration (`10–240` min), per-day overrides (restricted to selected days), pace (`relaxed | standard | intensive`), goal (`balanced | fundamentals | problem_solving | interview_performance | upcoming_interview`), and optional non-past `upcomingInterviewDate` are validated server-side.
   - Scheduled tasks on any day must never exceed that day's minute budget (`dailyMinuteOverrides[dow] ?? dailyMinutes`), except when a pre-existing confirmed interview appointment occupies the day.
   - Weekly progress (`completedTasksCount / totalTasksCount`) is computed strictly from persisted `sprint_days.planned_tasks`—never simulated client completions.
   - Weekly Sprint progress is independent of Readiness Score, Mastery, Streak, and Consistency.
   - Missed Daily Quests **never** accumulate as a mandatory backlog; mandatory Chapter Checkpoints are **never** bypassed.
9. **Schedule Editing & Pause/Resume Rules (Doc §8 Feature 3, §7.5–§7.6):**
   - `Apply changes to: Next week` stores `pending_schedule_change` and leaves the current week completely untouched until Monday rollover.
   - `Apply changes to: Rest of this week` preserves all past days (`< today`), completed activities, in-progress attempts, active/approved pauses, and confirmed interview bookings (returning conflict notices without cancelling bookings).
   - Configurable `pause_limits` (`pauseLimitsPayloadSchema`): `maxSelfDeclaredRestDaysPerWeek` (default `2`), `maxSelfDeclaredExamPauseDaysPerPass` (default `14`), `maxSelfDeclaredHolidayPauseDaysPerPass` (default `7`), `requireAdminApprovalAboveDays` (default `7`).
   - Inclusive date ranges (`startDate <= endDate`), `startDate >= today` (for self-declared), `endDate <= passExpiryDate`, zero overlap with existing active/scheduled/approved/approval_pending pauses.
   - Eligible pauses (self-declared exam/holiday, Admin-approved extended) exclude paused days from Consistency and suspend Skill Freshness decay. Pending (`approval_pending`) or declined extended pauses do **not**. Regular rest days exclude from Consistency but do **not** suspend Freshness decay.
   - **Pauses NEVER extend `passExpiresAt`.**
   - Early resumption restores dates `>= today` back to planned/rest according to current preferences, preserves past paused days (`< today`), and rebalances the remaining week within daily time limits.

### 9.2 Core State Machine Diagrams

#### Subscription Lifecycle State Diagram

```mermaid
stateDiagram-v2
    [*] --> free: Enrollment created
    free --> checkout_pending: POST /payments/checkout
    checkout_pending --> free: Gateway FAILED / CANCELLED
    checkout_pending --> risk_hold: Validated with risk_level >= 1
    risk_hold --> free: Admin rejects / refunds
    risk_hold --> active_paid_pass: Admin approves risk clearance
    checkout_pending --> active_paid_pass: Server-validated (VALID + risk_level=0) + Auto Batch Placement
    active_paid_pass --> expired_paid_pass: passExpiresAt elapsed (Scores, Passports & Verified Jobs preserved)
    active_paid_pass --> expired_paid_pass: Admin approves refund with revokePassAccess
    expired_paid_pass --> checkout_pending: Repurchase (Purchase Again)
    expired_paid_pass --> active_paid_pass: Admin service-failure extension
```

#### Pause and Resume Lifecycle State Diagram

```mermaid
stateDiagram-v2
    [*] --> scheduled: Self-declared pause (startDate > today)
    [*] --> active: Self-declared pause (startDate == today)
    [*] --> approval_pending: Extended / >7d / Over-quota pause submitted
    approval_pending --> approved: Platform Admin approves
    approval_pending --> declined: Platform Admin rejects
    approved --> active: Current Asia/Dhaka date reaches startDate
    scheduled --> active: Current Asia/Dhaka date reaches startDate
    scheduled --> cancelled: Learner cancels before startDate
    approved --> resumed_early: Learner resumes early (before/during)
    active --> resumed_early: Learner clicks Resume Preparation (Restores >= today, keeps < today paused)
    active --> completed: Current Asia/Dhaka date reaches resumeDate (endDate + 1)
    declined --> [*]
    cancelled --> [*]
    resumed_early --> [*]
    completed --> [*]
```

---

## 10. Database and Migration Requirements

Audit verified 3 existing Drizzle migrations in `pathvani-backend/drizzle/`: `0000_short_old_lace.sql`, `0001_remarkable_meteorite.sql`, and `0002_melted_slayback.sql`. All database modifications in this milestone MUST be delivered via additive, data-preserving Drizzle migrations (`npm run db:generate` + `npm run db:check` + `npm run db:migrate`) in **Phase 02**. Never hand-edit generated SQL or `drizzle/meta/`.

### 10.1 Enum Modifications

| Enum | Schema File | Existing Values | Required Modification | Reason & Migration Strategy |
| --- | --- | --- | --- | --- |
| `payment_provider` | `src/db/schema/payment.ts` | `bkash`, `nagad`, `card`, `manual_sandbox` | Add `'sslcommerz'` | Supports SSLCommerz Hosted Checkout initiation before the learner selects bKash/Nagad/Card on the gateway page. Non-destructive `ALTER TYPE "public"."payment_provider" ADD VALUE 'sslcommerz';`. Existing rows remain untouched. |
| `sprint_generation_status` *(NEW)* | `src/db/schema/sprint.ts` | *(none)* | `'queued'`, `'processing'`, `'completed'`, `'failed'` | Tracks Sprint generation job lifecycle for refresh recovery, retry, and concurrency guards. |
| `sprint_generation_trigger` *(NEW)* | `src/db/schema/sprint.ts` | *(none)* | `'manual_setup'`, `'manual_regenerate'`, `'schedule_edit'`, `'early_resume'`, `'weekly_rollover'` | Audits how each weekly Sprint was created. |
| `sprint_pause_reason` *(NEW)* | `src/db/schema/sprint.ts` | *(none)* | `'rest'`, `'examination'`, `'holiday'`, `'extended'` | Models range-based pause reason aligned with finalized pause UI & domain rules. |
| `sprint_pause_lifecycle` *(NEW)* | `src/db/schema/sprint.ts` | *(none)* | `'scheduled'`, `'approval_pending'`, `'approved'`, `'active'`, `'declined'`, `'completed'`, `'resumed_early'`, `'cancelled'` | Models authoritative lifecycle state for `pauseOverview` and early resumption. |
| `background_job_status` *(NEW)* | `src/db/schema/jobs.ts` | *(none)* | `'running'`, `'completed'`, `'failed'` | Tracks idempotent scheduled job executions. |
| `review_request_type` | `src/db/schema/governance.ts` | `job_approval`, `recruiter_verification`, `mentor_screening`, `score_dispute`, `extended_pause`, `subscription_extension`, `job_report`, `user_report` | Add `'payment_risk_review'` | Allows `risk_level >= 1` SSLCommerz payments to open an auditable Platform Admin risk-review ticket reusing `review_requests`. |

### 10.2 Modifications to Existing Tables

#### A. `enrollments` (`src/db/schema/enrollment.ts`)

| Change | Column / JSONB | Type & Constraints | Purpose | Backfill & Backward Compatibility |
| --- | --- | --- | --- | --- |
| **Add Column** | `batch_joined_at` | `timestamp with time zone`, nullable | Persists exact timestamp when learner joined their current Batch. | Nullable. Services fall back to `COALESCE(pass_started_at, updated_at)` for legacy placed rows. |
| **Add Column** | `sprint_setup_completed_at` | `timestamp with time zone`, nullable | Authoritative marker distinguishing paid learners who have not set up Sprint from those who have, even during a paused week with 0 tasks. | Nullable. Services also treat existing enrollments with rows in `sprint_days` as setup-complete cleanly. |
| **Add Column** | `pending_schedule_change` | `jsonb` (`PendingScheduleChangeJson`), nullable | Persists schedule modifications scoped to `"Next week"` (`effectiveWeekStartDate`, `preferredStudyDays`, `dailyMinutes`, `dailyMinuteOverrides`, `preferredPace`, `preparationGoal`, `upcomingInterviewDate`, `totalWeeklyMinutes`, `updatedAt`) without mutating the current week. | Nullable (`NULL` for all existing rows). Fully backward-compatible. |
| **Extend JSONB Schema** | `intake_profile` (`intakeProfileJsonSchema`) | Add optional `dailyMinutes` (int `10..240`), `dailyMinuteOverrides` (`Record<string, int 10..240>`), `preparationGoal` (`balanced \| fundamentals \| problem_solving \| interview_performance \| upcoming_interview`), `upcomingInterviewDate` (`YYYY-MM-DD \| null`) | Persists Sprint Setup & Edit Schedule preferences inside the existing `intake_profile` JSONB column without duplicating tables. | All new keys are optional; existing `intake_profile` rows remain valid under Zod parsing. |

#### B. `sprint_days` (`src/db/schema/sprint.ts`)

| Change | Column / JSONB | Type & Constraints | Purpose | Backfill & Backward Compatibility |
| --- | --- | --- | --- | --- |
| **Add Column** | `planned_budget_minutes` | `integer`, default `0`, not null | Stores the target time budget for that day (`dailyMinuteOverrides[dow] ?? dailyMinutes`) so historical days retain their original budget. | Default `0` on existing rows; computed from `planned_tasks` duration sum when `0`. |
| **Add Column** | `day_summary` | `varchar(160)`, nullable | Concise day focus label (e.g., `"Database transactions"`, `"Rest day"`, `"Examination pause"`). | Nullable; falls back to derived summary in service layer if `NULL`. |
| **Add Column** | `resumed_early` | `boolean`, default `false`, not null | Marks days restored via early resumption from a pause. | Default `false`. |
| **Add Column** | `note` | `varchar(500)`, nullable | Optional learner pause note. | Nullable. |
| **Add Column** | `pause_record_id` | `uuid`, nullable FK → `sprint_pauses.id` (`onDelete: "set null"`), indexed | Links daily pause rows back to their parent range-level `sprint_pauses` record. | Nullable; existing pause rows remain valid even if `NULL`. |
| **Extend JSONB Schema** | `planned_tasks` (`plannedTaskJsonSchema`) | Add optional `skillNodeId` (`uuid`), `skillName` (`string`), `conceptLabel` (`string`), `estimatedMinutes` (`int > 0`, default `15`), `status` (`completed \| in_progress \| ready \| planned \| unmatched \| booked \| conditional \| missed`), `actionHint`, `destinationRef` (`string \| null`), `appointment` (JSON object), `prerequisiteNote`, `availableInCurrentPhase` (`boolean`, default `false`), `availabilityNote`; add `taskType` values `'independent_challenge'`, `'peer_interviewer'` | Aligns persisted daily activity items with future-module contracts without creating a redundant `sprint_activities` table (preserving atomic per-day JSONB consistency). | All new properties have safe defaults or are optional; existing `planned_tasks` rows parse cleanly. |

#### C. `payments` (`src/db/schema/payment.ts`)

- **Reuse existing `payments` table** (no duplicate transactions table).
- Add composite index `payments_enrollment_type_status_idx` on `(enrollment_id, payment_type, status, created_at)` to accelerate pending-payment detection, latest-completed-payment lookup, and subscription status queries.
- Enrich `PassPaymentMetadata` JSONB (TypeScript + Zod validated in service layer): add `paymentGateway: "SSLCommerz"`, `paymentMethod: string | null`, `activatedAt: string | null`, `expiresAt: string | null`, `cancelledByUser?: boolean`, `riskReviewRequired?: boolean`, `riskLevel?: number`, `riskTitle?: string | null`, `riskReviewRequestId?: string`, `riskClearedByAdminId?: string`, `riskClearedAt?: string`, `reconciledAt?: string`, `gatewayExpiredAt?: string`.

#### D. `configurations` (`src/db/schema/scoring.ts`)

- **Reuse existing `configurations` table.**
- Update `subscriptionPlansPayloadSchema` (`src/modules/configuration/configuration.validation.ts`) inside `threeMonthPass` with additive optional-with-default fields so existing v1 DB rows remain 100% valid:
  - `planName: z.string().min(2).max(120).default("3-Month Pass")`
  - `durationMonths: z.number().int().min(1).max(12).default(3)`
  - `isIllustrative: z.boolean().default(true)`
  - `benefits: z.array(z.object({ id: z.string(), label: z.string() })).optional()`
  - `serviceConditions: z.array(z.string()).optional()`
  - `refundPolicyDisclosure: z.string().optional()`

### 10.3 New Tables to Create (Phase 02)

#### A. `sprint_generations` (`src/db/schema/sprint.ts`)

Stores Sprint generation lifecycle, AI provenance (`packId`, `packVersion`), `whyThisSprint` explanation, idempotency, and retry history.

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, `defaultRandom()` |
| `enrollment_id` | `uuid` | NOT NULL, FK → `enrollments.id` (`onDelete: "cascade"`) |
| `user_id` | `uuid` | NOT NULL, FK → `users.id` (`onDelete: "cascade"`) |
| `career_track_id` | `uuid` | NOT NULL, FK → `career_tracks.id` (`onDelete: "restrict"`) |
| `week_start_date` | `date` | NOT NULL (`YYYY-MM-DD`, Monday `Asia/Dhaka`) |
| `week_end_date` | `date` | NOT NULL (`YYYY-MM-DD`, Sunday `Asia/Dhaka`) |
| `sprint_week_number` | `integer` | NOT NULL |
| `trigger_source` | `sprint_generation_trigger` | NOT NULL |
| `status` | `sprint_generation_status` | NOT NULL, default `'queued'` |
| `stage` | `varchar(64)` | NOT NULL, default `'reviewing_skill_gaps'` |
| `idempotency_key` | `varchar(160)` | nullable |
| `pack_id` | `uuid` | nullable, FK → `role_knowledge_packs.id` (`onDelete: "restrict"`) |
| `pack_version` | `varchar(40)` | nullable |
| `ai_workflow` | `varchar(80)` | nullable |
| `ai_provider` | `varchar(64)` | nullable |
| `ai_model` | `varchar(120)` | nullable |
| `prompt_version` | `varchar(40)` | nullable |
| `generator_mode` | `varchar(40)` | NOT NULL, default `'deterministic_fallback'` (`live_ai \| dev_deterministic_adapter \| deterministic_fallback`) |
| `why_this_sprint` | `jsonb` | nullable (`{ summary, reasons, evidenceSources }`) |
| `input_snapshot` | `jsonb` | NOT NULL, default `'{}'::jsonb` |
| `error_code` | `varchar(80)` | nullable |
| `error_message` | `text` | nullable |
| `started_at` | `timestamptz` | NOT NULL, `defaultNow()` |
| `completed_at` | `timestamptz` | nullable |
| `created_at`, `updated_at` | `timestamptz` | `...timestamps` |

- **Indexes & Constraints:**
  - Unique partial index `sprint_generations_active_unique` on `(enrollment_id, week_start_date)` `WHERE status IN ('queued', 'processing')` — guarantees duplicate in-flight generation prevention at the DB level.
  - Unique partial index `sprint_generations_enrollment_idem_unique` on `(enrollment_id, idempotency_key)` `WHERE idempotency_key IS NOT NULL`.
  - Index `sprint_generations_enrollment_week_idx` on `(enrollment_id, week_start_date, created_at DESC)`.

#### B. `sprint_pauses` (`src/db/schema/sprint.ts`)

Models range-level preparation pauses for lifecycle tracking, overlap prevention, `pauseOverview`, and early resumption.

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, `defaultRandom()` |
| `enrollment_id` | `uuid` | NOT NULL, FK → `enrollments.id` (`onDelete: "cascade"`) |
| `user_id` | `uuid` | NOT NULL, FK → `users.id` (`onDelete: "cascade"`) |
| `reason_type` | `sprint_pause_reason` | NOT NULL |
| `pause_category` | `varchar(40)` | nullable (`medical \| exam \| family_emergency \| travel \| other`) |
| `start_date` | `date` | NOT NULL (inclusive) |
| `end_date` | `date` | NOT NULL (inclusive; updated if resumed early) |
| `original_end_date` | `date` | NOT NULL (immutable original requested end date) |
| `resume_date` | `date` | NOT NULL (`end_date + 1 day`, or early resume date) |
| `calendar_days` | `integer` | NOT NULL (`CHECK > 0`) |
| `preparation_days` | `integer` | NOT NULL (`CHECK >= 0`) |
| `requires_approval` | `boolean` | NOT NULL, default `false` |
| `lifecycle_state` | `sprint_pause_lifecycle` | NOT NULL |
| `review_request_id` | `uuid` | nullable, FK → `review_requests.id` (`onDelete: "set null"`) |
| `note` | `text` | nullable |
| `resolution_note` | `text` | nullable |
| `resumed_at` | `timestamptz` | nullable |
| `created_at`, `updated_at` | `timestamptz` | `...timestamps` |

- **Indexes & Constraints:**
  - Check `sprint_pauses_valid_range`: `end_date >= start_date`.
  - Index `sprint_pauses_enrollment_dates_idx` on `(enrollment_id, start_date, end_date)`.
  - Index `sprint_pauses_enrollment_state_idx` on `(enrollment_id, lifecycle_state)`.

#### C. `background_job_runs` (`src/db/schema/jobs.ts`)

Audits and deduplicates recurring and catch-up scheduled jobs (`weekly_sprint_rollover`, `subscription_expiry_sync`, `pending_payment_reconciliation`, `pause_auto_resume`).

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, `defaultRandom()` |
| `job_name` | `varchar(80)` | NOT NULL |
| `run_key` | `varchar(160)` | NOT NULL, UNIQUE (`background_job_runs_run_key_unique`) |
| `status` | `background_job_status` | NOT NULL, default `'running'` |
| `attempt_count` | `integer` | NOT NULL, default `1` |
| `items_processed` | `integer` | NOT NULL, default `0` |
| `items_succeeded` | `integer` | NOT NULL, default `0` |
| `items_failed` | `integer` | NOT NULL, default `0` |
| `error_summary` | `text` | nullable |
| `metadata` | `jsonb` | NOT NULL, default `'{}'::jsonb` |
| `started_at` | `timestamptz` | NOT NULL, `defaultNow()` |
| `completed_at` | `timestamptz` | nullable |
| `created_at`, `updated_at` | `timestamptz` | `...timestamps` |

- **Index:** `background_job_runs_job_created_idx` on `(job_name, created_at DESC)`.

### 10.4 Migration Validation & Rollback Strategy

- **Validation:** Run `npm run db:generate` → inspect generated `drizzle/0003_*.sql` (verify zero `DROP TABLE` / `DROP COLUMN` statements) → `npm run db:check` → `npm run db:migrate` against local dev DB → re-run `npm run db:migrate` to confirm idempotency.
- **Data Preservation:** All schema changes are purely additive (new tables, new nullable/defaulted columns, additive enum values, new indexes). Existing enrollments, diagnostic reports, payments, batches, and sprint days remain intact.
- **Rollback Considerations:** Because PostgreSQL does not support dropping values from an existing enum (`ALTER TYPE ... DROP VALUE`), rollbacks should be forward-fixed by code deployment rather than destructive enum drops; new tables (`sprint_generations`, `sprint_pauses`, `background_job_runs`) and nullable columns can be cleanly ignored by prior application code if a release rollback is ever needed.


---

## 11. API Contract Specifications

All endpoints return the standard Pathvani response envelope:

- **Success:** `{ "success": true, "message": "...", "data": { ... }, "meta": { "page": 1, "limit": 20, "total": 1 }? }`
- **Error:** `{ "success": false, "message": "...", "error": { "code": "UPPER_SNAKE_CASE", "details"?: [{ "path": "...", "message": "..." }] } }`

> **Contract Classification Key:** `EXISTING — REUSE` | `EXISTING — UPDATE` | `NEW` | `DEPRECATED`
> **Frontend Reference Policy:** Each endpoint below lists its future read-only frontend consumer for contract alignment only. Do NOT modify frontend code during this milestone.

### 11.1 Learner Journey & My Career Track Completed State

#### 1. `GET /api/v1/learner/journey` — `EXISTING — UPDATE`

- **Purpose:** Single authoritative bootstrap endpoint for the signed-in learner across completed Career Track overview, Subscription, Batch, and Sprint readiness.
- **Auth & Ownership:** `requireAuth("learner")`. Derives `userId` exclusively from `req.user.id`. Optional query `enrollmentId` (UUID) validated for ownership (`403 ENROLLMENT_ACCESS_DENIED`).
- **DB Ops:** Read-only across `users`, `enrollments`, `career_tracks`, `role_knowledge_packs`, `mission_attempts`, `diagnostic_reports`, `payments`, `batches`, `sprint_days`, `sprint_pauses`, `configurations`. No transaction required.
- **Relevant Frontend Reference (Read-Only):** `MyCareerTrackScreen.tsx`, `LearnerShell.tsx`, `LearnerOverviewScreen.tsx`, `SubscriptionScreen.tsx`, `MyBatchScreen.tsx`, `SprintPlannerScreen.tsx`.
- **Additive Fields Required (`data`):**
  - `enrollment.careerTrackSlug` (`string`), `enrollment.sprintSetupCompletedAt` (`string | null`), `enrollment.batchId` (`string | null`), `enrollment.batchJoinedAt` (`string | null`)
  - `careerTrack.title`, `careerTrack.icon`, `careerTrack.level`, `careerTrack.assessmentHeadline`, `careerTrack.activePackVersion` (additive alongside canonical `careerTrack.name`)
  - `diagnosticSummary` (when `diagnostic.status === "completed"`): `{ reportAvailable, reportId, answeredCount, totalQuestions, canRetryAnalysis, strongestSkill: { areaId, title, estimate } | null, skillMapCoverage: { assessedAreasCount, totalAreasCount, roleSubject }, topPriorities: Array<{ rank, title, skillNodeId, areaId }>, summaryLines: { report, skillMap, priorities } }`
  - `entitlements`: `{ freeDiagnosticRemaining: number, hasActiveDiagnosticReport: boolean }`
  - `subscription`: `EnrollmentSubscriptionStatus | null` (including `pendingPayment`, `latestCompletedPayment`, `activePlanOffer`, `daysRemaining`, `canPurchaseNewPass`)
  - `batch`: `LearnerBatchView | null`
  - `sprintSummary`: `{ setupCompleted: boolean, hasGeneratedSprint: boolean, currentWeekNumber: number | null, activePause: SprintPauseRecordDto | null }`
  - `nextPreparationAction`: `{ state: "free_learner" | "pending_payment" | "active_subscription_setup_sprint" | "active_subscription_open_sprint" | "expired_subscription" | "diagnostic_failed_retry", heading: string, description: string, ctaLabel: string, ctaHref: string, helperNote: string | null }`

```json
{
	"success": true,
	"message": "Learner journey fetched successfully.",
	"data": {
		"learner": {
			"id": "u1000000-0000-4000-8000-000000000001",
			"fullName": "Nadia Rahman",
			"email": "nadia@example.com",
			"emailVerified": true,
			"authProvider": "credential",
			"personal": { "phone": null, "city": "Dhaka" }
		},
		"enrollmentId": "e1000000-0000-4000-8000-000000000001",
		"stage": "diagnosed",
		"enrollment": {
			"id": "e1000000-0000-4000-8000-000000000001",
			"careerTrackId": "c1000000-0000-4000-8000-000000000002",
			"careerTrackSlug": "backend-developer",
			"accessTier": "free",
			"status": "active",
			"passStartedAt": null,
			"passExpiresAt": null,
			"batchId": null,
			"batchJoinedAt": null,
			"sprintSetupCompletedAt": null,
			"onboardingState": {
				"careerTrackSelectedAt": "2026-12-18T08:00:00.000Z",
				"profileCompletedAt": "2026-12-18T08:12:00.000Z",
				"cvUploadedAt": "2026-12-18T08:15:00.000Z"
			}
		},
		"careerTrack": {
			"id": "c1000000-0000-4000-8000-000000000002",
			"slug": "backend-developer",
			"name": "Backend Developer",
			"title": "Backend Developer",
			"category": "Software Engineering",
			"icon": "server",
			"level": "Entry level",
			"assessmentHeadline": "Check your backend skills",
			"activePackVersion": "1.0.0"
		},
		"diagnostic": {
			"status": "completed",
			"analysisStatus": "completed",
			"analysisStage": "completed",
			"attemptId": "a1000000-0000-4000-8000-000000000001",
			"answeredCount": 8,
			"flaggedCount": 1,
			"totalQuestions": 9,
			"startedAt": "2026-12-18T09:00:00.000Z",
			"submittedAt": "2026-12-18T09:24:00.000Z",
			"retryEligible": false
		},
		"diagnosticSummary": {
			"reportAvailable": true,
			"reportId": "r1000000-0000-4000-8000-000000000001",
			"answeredCount": 8,
			"totalQuestions": 9,
			"canRetryAnalysis": false,
			"strongestSkill": {
				"areaId": "rest-apis-and-express",
				"title": "HTTP and API design",
				"estimate": 88.5
			},
			"skillMapCoverage": {
				"assessedAreasCount": 5,
				"totalAreasCount": 6,
				"roleSubject": "backend"
			},
			"topPriorities": [
				{
					"rank": 1,
					"title": "Database transactions",
					"skillNodeId": "s-pg",
					"areaId": "postgresql-and-sql"
				},
				{
					"rank": 2,
					"title": "Access control",
					"skillNodeId": "s-auth",
					"areaId": "auth-and-security"
				}
			],
			"summaryLines": {
				"report": "Your strongest area is HTTP and API design.",
				"skillMap": "See your skill levels across six backend areas.",
				"priorities": "Start with database transactions, then review access control."
			}
		},
		"entitlements": {
			"freeDiagnosticRemaining": 0,
			"hasActiveDiagnosticReport": true
		},
		"subscription": {
			"enrollmentId": "e1000000-0000-4000-8000-000000000001",
			"subscriptionState": "free",
			"hasActivePaidPass": false,
			"isPassExpired": false,
			"daysRemaining": 0,
			"canPurchaseNewPass": true,
			"pendingPayment": null
		},
		"batch": null,
		"sprintSummary": {
			"setupCompleted": false,
			"hasGeneratedSprint": false,
			"currentWeekNumber": null,
			"activePause": null
		},
		"nextPreparationAction": {
			"state": "free_learner",
			"heading": "Start your preparation",
			"description": "Get a personalized weekly plan, Career Quest and peer mock interviews.",
			"ctaLabel": "Unlock 3-Month Pass",
			"ctaHref": "/learner/subscription",
			"helperNote": "One-time payment · No auto-renewal"
		}
	}
}
```

#### 2. `GET /api/v1/enrollments/:enrollmentId/career-track-overview` — `EXISTING — UPDATE`

- **Purpose:** Enrollment-scoped My Career Track overview returning track details, onboarding indicators, diagnostic counts, persisted `diagnosticSummary`, `entitlements`, `subscription` summary, `batch` summary, `sprintSummary`, and `nextPreparationAction` in a single request.
- **Auth & Ownership:** `requireAuth("learner", "platform_admin")` + `requireEnrollment({ paramName: "enrollmentId", allowAdmin: true })`.
- **Status Codes:** `200`, `401`, `403`, `404`, `422`.
- **Relevant Frontend Reference (Read-Only):** `MyCareerTrackScreen.tsx` & `SkillTestCompletedSection.tsx`.

#### 3. Diagnostic Revisit Endpoints — `EXISTING — REUSE`

- `GET /api/v1/diagnose/enrollments/:enrollmentId/report`
- `GET /api/v1/diagnose/enrollments/:enrollmentId/skill-map`
- `GET /api/v1/diagnose/enrollments/:enrollmentId/priorities`
- `POST /api/v1/diagnose/enrollments/:enrollmentId/retry-analysis`
- **Auth:** `requireAuth("learner", "platform_admin")` + `requireEnrollment`.
- **Relevant Frontend Reference (Read-Only):** `SkillGapReportScreen.tsx` (`?tab=report`, `?tab=skill-map`, `?tab=priorities`).

### 11.2 Subscription Plans, Checkout, SSLCommerz & Payment History

#### 4. `GET /api/v1/payments/plans` — `EXISTING — UPDATE`

- **Purpose:** Returns backend-authoritative 3-Month Pass pricing, duration, currency, benefits, policy disclosures, and gateway test/live indicator from `configurations` (`subscription_plans`).
- **Auth:** `optionalAuth()`.
- **Query Params (`getPassPlansQuerySchema`, `.strict()`):** `careerTrackId?: uuid` OR `careerTrackSlug?: string` (reject both supplied simultaneously with `422 VALIDATION_ERROR`).
- **DB Ops:** Reads `career_tracks` (if filtered) and active `configurations` (`config_type = 'subscription_plans'`).
- **Relevant Frontend Reference (Read-Only):** `SslCommerzCheckoutView.tsx`, `TestModeBadge.tsx`.
- **Response (`200`):**

```json
{
	"success": true,
	"message": "Active 3-Month Pass plan and terms fetched successfully.",
	"data": {
		"configId": "cfg-uuid",
		"configVersion": 1,
		"careerTrackId": null,
		"careerTrackSlug": "backend-developer",
		"planName": "3-Month Pass",
		"durationMonths": 3,
		"durationDays": 90,
		"pricePoisha": 299900,
		"priceBdt": "2999.00",
		"currency": "BDT",
		"paymentGateway": "SSLCommerz",
		"autoRenewal": false,
		"isIllustrative": true,
		"isTestMode": true,
		"maxProInterviewsTotal": 13,
		"maxProInterviewsPerWeek": 1,
		"interviewDurationMinutes": 10,
		"refundCutoffCompletedProInterviews": 3,
		"benefits": [
			{ "id": "sprint", "label": "Personalized weekly Sprint" },
			{ "id": "career_quest", "label": "Career Quest & practice" },
			{ "id": "ai_coach", "label": "AI Coach & feedback" },
			{ "id": "peer_interviews", "label": "Peer mock interviews & Squad Rooms" },
			{ "id": "cv_studio", "label": "CV Studio" },
			{ "id": "pro_interviews", "label": "Professional mock interviews" },
			{ "id": "readiness_passport", "label": "Readiness Passport eligibility" }
		],
		"serviceConditions": [
			"One-time payment valid for 3 calendar months (Asia/Dhaka) with no automatic renewal.",
			"Preparation pauses protect Consistency and Freshness but do not extend pass expiry."
		],
		"refundPolicyDisclosure": "Refund review is eligible only before completing 3 professional mock interviews, or for verified platform service failures."
	}
}
```

#### 5. `POST /api/v1/payments/checkout` — `EXISTING — UPDATE`

- **Purpose:** Creates a backend-priced pending `payments` record and initializes an SSLCommerz v4 Hosted Checkout session returning `GatewayPageURL`.
- **Auth & Rate Limit:** `requireAuth("learner")`, `paymentMutationLimiter` (30 req / 15 min), ownership verified against `enrollments.userId === req.user.id`.
- **Request Body (`initiatePassCheckoutSchema`, Zod `.strict()`):**

```json
{
	"enrollmentId": "e1000000-0000-4000-8000-000000000001",
	"acknowledgedTerms": true,
	"idempotencyKey": "sslc_m1k2n3_a9b8c7d6",
	"provider": "sslcommerz"
}
```

- `provider` is **optional** (defaults to `"sslcommerz"`; `"bkash" | "nagad" | "card" | "manual_sandbox"` remain accepted for backward compatibility).
- `acknowledgedTerms` MUST be literal `true`.
- Any client-supplied price/amount/currency/userId/role field is **strictly rejected** by `.strict()` (`422 VALIDATION_ERROR`).
- **Transaction, Deduplication & Idempotency:**
  1. Lock enrollment row (`FOR UPDATE`); reject `409 ACTIVE_PASS_ALREADY_EXISTS` if enrollment already has an active non-expired paid pass.
  2. Inspect existing `pending` `pass_purchase` payments on this enrollment:
     - If `riskReviewRequired === true` → reject `409 PAYMENT_UNDER_RISK_REVIEW` with `{ paymentId, providerRef }`.
     - If matching `idempotencyKey` within 30 min AND valid `gatewayUrl` → return `200` with `reusedExistingPending: true`.
     - If another unexpired `pending` payment exists (< 30 min old) → reconcile with SSLCommerz `merchantTransIDvalidationAPI.php`: if gateway confirms `FAILED`/`CANCELLED`/`EXPIRED`, mark failed and proceed; if `VALID`, settle atomically and return `409 ACTIVE_PASS_ALREADY_EXISTS`; if still `pending`, return `409 PENDING_PAYMENT_EXISTS` with `{ paymentId, providerRef, gatewayUrl }`.
     - If older than 30 min and unconfirmed at gateway → mark failed (`abandoned_superseded`) and proceed with a fresh transaction.
  3. Read authoritative price from `configurations` (`subscription_plans`), generate unique `providerRef` (`PVN-...`, ≤ 24 chars), insert `payments` row (`status: 'pending'`), call SSLCommerz `/gwprocess/v4/api.php` (omitting `multi_card_name`), persist `sessionKey` & `gatewayUrl`, write `audit_logs` (`payment.checkout_initiated`).
- **Response (`201` created or `200` reused):**

```json
{
	"success": true,
	"message": "3-Month Pass checkout initiated. Redirect the learner to checkout.gatewayUrl.",
	"data": {
		"payment": {
			"id": "p1000000-0000-4000-8000-000000000001",
			"provider": "sslcommerz",
			"paymentGateway": "SSLCommerz",
			"paymentMethod": null,
			"providerRef": "PVN-M9X1A2-7F3C9B12",
			"amountPoisha": 299900,
			"amountBdt": "2999.00",
			"currency": "BDT",
			"status": "pending",
			"riskReviewRequired": false,
			"cancelledByUser": false
		},
		"checkout": {
			"gatewayDriver": "sslcommerz",
			"paymentGateway": "SSLCommerz",
			"environment": "sandbox",
			"gatewaySessionKey": "DE4C3F04E85C7D735D15E48C5B321303",
			"gatewayUrl": "https://sandbox.sslcommerz.com/gwprocess/v4/gw.php?Q=pay&sessionkey=DE4C3F04...",
			"providerRef": "PVN-M9X1A2-7F3C9B12",
			"amountPoisha": 299900,
			"amountBdt": "2999.00",
			"currency": "BDT",
			"reusedExistingPending": false
		},
		"planTerms": {
			"configId": "cfg-uuid",
			"configVersion": 1,
			"durationMonths": 3,
			"durationDays": 90,
			"autoRenewal": false,
			"isIllustrative": true,
			"refundCutoffCompletedProInterviews": 3,
			"refundPolicyDisclosure": "..."
		}
	}
}
```

- **Error Codes:** `401 UNAUTHENTICATED`, `403 ENROLLMENT_ACCESS_DENIED`, `404 ENROLLMENT_NOT_FOUND`, `409 ACTIVE_PASS_ALREADY_EXISTS`, `409 PENDING_PAYMENT_EXISTS`, `409 PAYMENT_UNDER_RISK_REVIEW`, `422 VALIDATION_ERROR`, `502 PAYMENT_GATEWAY_UNAVAILABLE`, `502 PAYMENT_GATEWAY_INIT_FAILED`, `503 PAYMENT_GATEWAY_NOT_CONFIGURED`.
- **Relevant Frontend Reference (Read-Only):** `SslCommerzCheckoutView.tsx` (`Continue to SSLCommerz`).

#### 6. `POST` & `GET /api/v1/payments/sslcommerz/callback` — `EXISTING — UPDATE`

- **Purpose:** Browser redirect target from SSLCommerz (`success_url`, `fail_url`, `cancel_url`).
- **Auth:** Public gateway callback; NEVER trusts query/body alone—verifies `verify_sign` (if present) and calls `validationserverAPI.php` server-to-server for `status=success`. Records `cancelledByUser: true` on `cancel` callbacks.
- **Redirect Target (CRITICAL UPDATE):** Always redirects browser (`302`) to:
  `${FRONTEND_URL}/learner/subscription?paymentId=<uuid>&tranId=<ref>&callbackStatus=<paid|pending|under_review|failed|cancelled|error>`
  *(Replaces broken `/payments/result` redirect.)*
- **Idempotency & Transaction:** Calls `settlePassPurchaseAtomically` with `SELECT ... FOR UPDATE` on `payments` and `enrollments`. Safe when IPN arrives before, after, or concurrently with callback.

#### 7. `POST /api/v1/payments/sslcommerz/ipn` — `EXISTING — UPDATE`

- **Purpose:** Asynchronous server-to-server Instant Payment Notification listener from SSLCommerz.
- **Security:**
  - If `verify_sign` and `verify_key` are present and `verifySslCommerzIpnSignature(body)` returns `false`: write `security` audit log (`payment.ipn_invalid_signature`) and respond **`400 INVALID_IPN_SIGNATURE`** immediately (never mutate payment state).
  - For `VALID` / `VALIDATED` IPNs: always re-validate server-to-server via `validationserverAPI.php` (`val_id`), verify exact `tran_id`, `amount`, `currency`, and inspect `risk_level`.
  - Settle atomically via `settlePassPurchaseAtomically` (activates 3-Month Pass + auto-places into Batch) or hold if `risk_level >= 1`. Always returns `200` on idempotent duplicates so SSLCommerz stops retrying.

#### 8. `POST /api/v1/payments/:id/verify` — `EXISTING — UPDATE`

- **Purpose:** Server-authoritative payment verification & pending-payment status reconciliation (`Check Payment Status` action).
- **Auth & Ownership:** `requireAuth("learner", "platform_admin")`. Verifies `payment.userId === req.user.id` for learners (`403 PAYMENT_ACCESS_DENIED`).
- **Request Body (`verifyPaymentSchema`, `.strict()`, ALL fields optional — no default forcing `"completed"`!):**
  `{ "providerRef"?: string, "valId"?: string, "sandboxToken"?: string, "outcome"?: "completed" | "failed" | "cancelled" }`
  An empty `{}` triggers live SSLCommerz `merchantTransIDvalidationAPI.php` → `validationserverAPI.php` reconciliation (or returns current state cleanly if already settled or `riskReviewRequired === true`).
- **Response (`200`):** `PaymentSettlementResult` (`payment`, `alreadySettled`, `outcome: "completed" | "pending" | "under_review" | "failed" | "cancelled"`, `passActivated`, `enrollment`, `batchPlacement`).
- **Relevant Frontend Reference (Read-Only):** `SubscriptionScreen.tsx` (`Check Payment Status` & post-redirect verification).

#### 9. `POST /api/v1/payments/:id/risk-review` — `NEW` (Platform Admin)

- **Purpose:** Allows Platform Admin to approve (release hold & activate 3-Month Pass + auto-place into Batch) or reject (mark `failed`) a payment held due to SSLCommerz `risk_level >= 1`.
- **Auth:** `requireAuth("platform_admin")`.
- **Request Body (`.strict()`):** `{ "decision": "approve" | "reject", "resolutionNote": string (min 5, max 1000) }`.
- **DB & Audit:** Locks `payments` and `review_requests` (`FOR UPDATE`), resolves `payment_risk_review` ticket, activates pass + places in Batch atomically on `"approve"` or marks `failed` on `"reject"`, writes `audit_logs`.
- **Error Codes:** `401`, `403`, `404 PAYMENT_NOT_FOUND`, `409 PAYMENT_NOT_RISK_HELD`, `422`.

#### 10. `GET /api/v1/payments/enrollments/:enrollmentId/subscription` — `EXISTING — UPDATE`

- **Purpose:** Authoritative subscription status, dates, remaining days (`Asia/Dhaka`), pending payment, latest receipt, Batch summary, refund eligibility, disclosures, and Doc §7.17 score-preservation metadata.
- **Auth & Ownership:** `requireAuth("learner", "platform_admin")` + `requireEnrollment`.
- **Lazy Expiry Sync:** If `accessTier === 'paid_pass' && status === 'active' && passExpiresAt <= now`, transitions `status = 'expired'` immediately before assembling response so the API never reports stale `"active"` between hourly job ticks.
- **Additive Updates:** Return `pendingPayment`, `latestCompletedPayment`, `batch` (`LearnerBatchView | null`), enriched `activePlanOffer` (`planName`, `durationMonths`, `paymentGateway`, `isIllustrative`, `isTestMode`, `benefits`), `serviceConditions`, `refundPolicyDisclosure`, `canPurchaseNewPass`, `canRepurchasePass`, `daysRemaining` (via `computeRemainingDaysInDhaka`), and `preservedOnExpiry` (`diagnosticResultsAvailable`, `scoreHistoryPreserved`, `validPassportsPreserved`, `verifiedJobsEligible`).
- **Relevant Frontend Reference (Read-Only):** `SubscriptionScreen.tsx`, `PaymentSuccessView.tsx`, `SubscriptionSummaryView.tsx`.

#### 11. `GET /api/v1/payments/me`, `GET /api/v1/payments/:id`, `POST /api/v1/payments/:id/refund-request` — `EXISTING — UPDATE`

- **Purpose:** Paginated learner payment history (`{ success, message, data: SanitizedPaymentRecord[], meta }`), single payment detail + refund eligibility, and learner refund request submission (enforcing `< 3` completed pro interviews or `serviceFailureClaim: true`).
- **Additive Updates:** Include `paymentGateway`, `paymentMethod`, `activatedAt`, `expiresAt`, `cancelledByUser`, `riskReviewRequired`, `riskTitle`, `planSnapshot` (incl. `isIllustrative`), and `batchPlacement` (`batchId`, `batchCode`, `batchName`, `autoCreatedBatch`, `alreadyPlaced`) on every `SanitizedPaymentRecord`.
- **Relevant Frontend Reference (Read-Only):** `PaymentHistoryScreen.tsx`, `TransactionDetailDrawer.tsx`, `RefundRequestSection.tsx`.

### 11.3 Learner Batch Endpoints

#### 12. `GET /api/v1/batches/enrollments/:enrollmentId` & `GET /api/v1/batches/me` — `NEW`

- **Purpose:** Privacy-preserving learner Batch view.
- **Auth & Ownership:** `requireAuth("learner", "platform_admin")` + `requireEnrollment({ paramName: "enrollmentId", allowAdmin: true })` (and active enrollment resolution on `/me`; mount `/me` BEFORE `/:batchId` in `batch.routes.ts`).
- **Privacy Rule:** Returns ONLY aggregate cohort counts (`capacity`, `enrolledCount`, `remainingCapacity`) and cohort metadata. **NEVER** returns member lists, peer names/emails, scores, or rankings.
- **Relevant Frontend Reference (Read-Only):** `MyBatchScreen.tsx`, `PaymentSuccessView.tsx`, `NewlyActivatedPaidOverview.tsx`.
- **Response (`200`):**

```json
{
	"success": true,
	"message": "Learner Batch fetched successfully.",
	"data": {
		"batch": {
			"id": "b1000000-0000-4000-8000-000000000001",
			"code": "BE-2026-B02",
			"name": "Backend Developer — Batch 2",
			"careerTrackId": "c1000000-0000-4000-8000-000000000002",
			"careerTrackSlug": "backend-developer",
			"careerTrackName": "Backend Developer",
			"status": "open",
			"capacity": 60,
			"enrolledCount": 42,
			"remainingCapacity": 18,
			"startDate": "2026-12-06",
			"endDate": "2027-03-06",
			"joinedAt": "2026-12-20T16:40:00.000Z",
			"cycleDurationDays": 90,
			"squadRoomAvailable": false
		}
	}
}
```
*(Returns `{ "batch": null }` with `200 OK` when the learner has not been placed into a Batch yet.)*

### 11.4 Personalized Weekly Sprint Endpoints

#### 13. `GET /api/v1/sprints/enrollments/:enrollmentId/preferences` & `PUT /api/v1/sprints/enrollments/:enrollmentId/preferences` — `NEW`

- **Purpose:** Reads or persists Sprint Setup preparation preferences (`preferredStudyDays`, `dailyMinutes`, `dailyMinuteOverrides`, `preferredPace`, `preparationGoal`, `upcomingInterviewDate`) with server-side validation and computed `totalWeeklyMinutes` & `restDays`.
- **Auth:** `GET`: `requireAuth("learner", "platform_admin")` + `requireEnrollment`; `PUT`: `requireAuth("learner")` + `sprintMutationLimiter` + `requireEnrollment({ requiredTier: "paid_pass", allowExpiredEnrollment: false })`.
- **Validation (`.strict()` + `.superRefine()`):**
  - `preferredStudyDays`: unique non-empty array of 1–7 integers in `1..7` (`1 = Monday .. 7 = Sunday`).
  - `dailyMinutes`: integer `10..240`.
  - `dailyMinuteOverrides`: optional object with keys `"1".."7"`, values integer `10..240`; reject keys not present in `preferredStudyDays` (`422 VALIDATION_ERROR`).
  - `preferredPace`: `"relaxed" | "standard" | "intensive"`.
  - `preparationGoal`: `"balanced" | "fundamentals" | "problem_solving" | "interview_performance" | "upcoming_interview"`.
  - `upcomingInterviewDate`: nullable `YYYY-MM-DD`; when provided, MUST be `>= todayDhaka` (`Asia/Dhaka`).
- **Relevant Frontend Reference (Read-Only):** `SprintSetupView.tsx`, `SprintPreferencesFields.tsx`.

#### 14. `POST /api/v1/sprints/enrollments/:enrollmentId/generate` — `EXISTING — UPDATE`

- **Purpose:** Persists submitted Sprint preferences (if included), tracks `sprint_generations` lifecycle, runs hybrid AI (`sprint_plan_recommendations` + Role Knowledge Pack RAG) + deterministic time-budgeted Sprint scheduling grounded in persisted `diagnostic_reports`, persists 7 `sprint_days`, sets `enrollments.sprint_setup_completed_at`, and returns the complete `SprintWeekResponse`.
- **Auth & Gating:** `requireAuth("learner")` + `sprintMutationLimiter` + `requireEnrollment({ requiredTier: "paid_pass", allowExpiredEnrollment: false })`. Enforces `diagnosticCompleted === true` (`409 DIAGNOSTIC_REQUIRED`).
- **Request Body (`generateSprintBodySchema`, Zod `.strict()`):**

```json
{
	"preferredStudyDays": [1, 2, 3, 4, 6],
	"dailyMinutes": 45,
	"dailyMinuteOverrides": { "6": 60 },
	"preferredPace": "standard",
	"preparationGoal": "balanced",
	"upcomingInterviewDate": null,
	"weekStartDate": "2026-12-21",
	"regenerate": false,
	"idempotencyKey": "sprint_gen_e1000000_2026-12-21_1"
}
```

- **Idempotency & Concurrency:**
  - Matching completed `idempotencyKey` on this enrollment → returns `200` with persisted week immediately.
  - Partial unique index `sprint_generations_active_unique` (`WHERE status IN ('queued', 'processing')`) blocks duplicate concurrent generation with `409 SPRINT_GENERATION_IN_PROGRESS` (including `{ generationId }` in `error.details`).
  - On unexpected failure, marks `sprint_generations.status = 'failed'`, preserves all learner preferences and prior completed `sprint_days`, and unlocks clean retry.
- **Response (`201` created / `200` idempotent):** Full `SprintWeekResponse` including `generation` (`id`, `status`, `stage`, `packId`, `packVersion`, `generatorMode`, `completedAt`) and `whyThisSprint`.
- **Relevant Frontend Reference (Read-Only):** `SprintSetupView.tsx`, `SprintGeneratingView.tsx`.

#### 15. `GET /api/v1/sprints/enrollments/:enrollmentId/generations/latest` & `GET .../generations/:generationId` — `NEW`

- **Purpose:** Allows clients to recover active (`queued`/`processing`), `failed`, or `completed` Sprint generation status cleanly after a refresh or interruption.
- **Auth:** `requireAuth("learner", "platform_admin")` + `requireEnrollment`.
- **Response (`200`):** `{ "generation": { "id", "weekStartDate", "sprintWeekNumber", "triggerSource", "status", "stage", "packId", "packVersion", "generatorMode", "whyThisSprint", "errorCode", "errorMessage", "startedAt", "completedAt" } | null }`.
- **Relevant Frontend Reference (Read-Only):** `SprintGeneratingView.tsx`, `SprintPlannerScreen.tsx`.

#### 16. `GET /api/v1/sprints/enrollments/:enrollmentId/current` & `GET .../weeks/:weekNumber` — `EXISTING — UPDATE`

- **Purpose:** Returns the complete Monday–Sunday `Asia/Dhaka` weekly Sprint (returns `200 OK` with `setupCompleted: false, hasGeneratedPlan: false, days: []` for newly paid learners before Sprint Setup, and read-only persisted history after pass expiry per Doc §7.17).
- **Auth:** `requireAuth("learner", "platform_admin")` + `requireEnrollment({ allowAdmin: true })`.
- **Response (`200`):** Complete `SprintWeekResponse`:
  - `enrollmentId`, `userId`, `careerTrackSlug`, `careerTrackName`, `timezone: "Asia/Dhaka"`, `todayDate`
  - `hasGeneratedPlan`, `setupCompleted`, `hasPersistedDaysInWeek`, `isReadOnly`, `availableWeekNumbers`, `maxNavigableWeek`
  - `week`: `{ sprintWeekNumber, weekStartDate, weekEndDate, isCurrentWeek }`
  - `schedulePreferences`: `{ weeklyStudyDays, preferredStudyDays, restDays, dailyMinutes, dailyMinuteOverrides, totalWeeklyMinutes, preferredPace, preparationGoal, upcomingInterviewDate, goals }`
  - `pendingNextWeekSchedule`: `PendingScheduleChange | null`
  - `accessState`: `{ accessTier, status, hasActivePaidPass, isPassExpired, passStartedAt, passExpiresAt, mockInterviewUnlocked, diagnosticCompleted }`
  - `metrics`: `{ totalDays, plannedDaysCount, restDaysCount, pausedDaysCount, pendingPauseDaysCount, activeDaysCount, totalPlannedMinutes, totalFocusedMinutes, remainingMinutes, totalTasksCount, completedTasksCount, taskCompletionRatePercent }`
  - `recommendedNextActivity`: `SprintActivityViewDto | null`
  - `days`: 7-item `SprintDayViewDto[]` (`dayVisualState`, `daySummary`, `plannedMinutes`, `plannedBudgetMinutes`, `hasConfirmedAppointment`, `resumedEarly`, `note`, enriched `plannedTasks[]`)
  - `pauseQuotas`, `pauseOverview` (`activePause`, `scheduledPauses`, `pendingApprovalPauses`, `recentDeclinedPause`, `pauseHistory`, `policyLimits`, `passExpiryNote`)
  - `whyThisSprint`: `{ summary, reasons, evidenceSources }`
  - `interviewEligibility`, `confirmedAppointments`, `nextAvailablePreparationDate`, `streak`, `scoringSummary`, `latestGeneration`
- **Relevant Frontend Reference (Read-Only):** `WeeklySprintView.tsx`, `SprintWeekSchedule.tsx`, `SprintActivityList.tsx`.

#### 17. `POST /api/v1/sprints/enrollments/:enrollmentId/activity` — `EXISTING — UPDATE`

- **Purpose:** Verified activity-completion synchronization hook (`sprint-activity.service.ts`).
- **Update Required:** Reject direct client completion attempts targeting deferred tasks (`availableInCurrentPhase === false`) with `409 ACTIVITY_MODULE_NOT_AVAILABLE`, while preserving the internal service hook (`recordCompletedActivityInternal`) for future Career Quest / Checkpoint / Mock Interview modules (Section 22.3).

#### 18. `PATCH /api/v1/sprints/enrollments/:enrollmentId/schedule` — `EXISTING — UPDATE`

- **Purpose:** Handles schedule edits applied either to `"Next week"` (`applyToCurrentWeek: false, applyToNextWeek: true`) or `"Rest of this week"` (`applyToCurrentWeek: true, applyToNextWeek: false`).
- **Auth:** `requireAuth("learner")` + `sprintMutationLimiter` + `requireEnrollment({ requiredTier: "paid_pass", allowExpiredEnrollment: false })`.
- **Request Body (`updateSprintScheduleBodySchema`, Zod `.strict()`):**

```json
{
	"preferredStudyDays": [1, 2, 4, 6],
	"dailyMinutes": 60,
	"dailyMinuteOverrides": { "6": 90 },
	"preferredPace": "intensive",
	"preparationGoal": "upcoming_interview",
	"upcomingInterviewDate": "2027-01-15",
	"applyToCurrentWeek": false,
	"applyToNextWeek": true
}
```

- **Behavior:**
  - **Next week only:** Writes `enrollments.pending_schedule_change` (`effectiveWeekStartDate = nextMondayDhaka`); leaves current week `sprint_days` & `intake_profile` untouched; checks next week's confirmed `mock_interviews` for advisory `conflicts[]`.
  - **Rest of this week:** Updates `intake_profile` and clears any superseded `pending_schedule_change`; locks past days (`< today`), paused days, completed tasks, in-progress attempts, and confirmed `mock_interviews` (returning `conflicts[]` without cancelling bookings); rebalances remaining unlocked days `>= today` strictly within updated per-day minute caps; recalculates Consistency.
- **Response (`200`):** `{ enrollmentId, scopeApplied, intakeProfile, mandatoryAssessmentsPreserved: true, passExpiresAtUnchanged: true, currentWeekUpdated, nextWeekUpdated, pendingNextWeekSchedule, conflicts, currentWeekSprint }`.
- **Relevant Frontend Reference (Read-Only):** `EditScheduleDialog.tsx`.

#### 19. Pause, Approval & Resume Endpoints — `EXISTING — UPDATE` + `NEW`

- `GET /api/v1/sprints/enrollments/:enrollmentId/pauses/summary` (`EXISTING — UPDATE`: return `todayDate`, live `pauseLimits` from `configurations`, quota usage/remaining, `pauseHistory`, `pauseOverview`).
- `POST /api/v1/sprints/enrollments/:enrollmentId/pauses` (`EXISTING — UPDATE`: creates `sprint_pauses` range record + updates overlapping `sprint_days` with `pause_record_id`; rejects overlaps `409 PAUSE_OVERLAP`, past dates `422 CANNOT_PAUSE_PAST_DATE`, post-expiry `422 PAUSE_EXCEEDS_PASS_EXPIRY`, over-7-day/over-quota `422 EXTENDED_PAUSE_APPROVAL_REQUIRED`; returns `resumeDate`, `calendarDays`, `preparationDays`, `pauseRecord`, `passExpiresAtUnchanged: true`).
- `POST /api/v1/sprints/enrollments/:enrollmentId/extended-pauses` (`EXISTING — UPDATE`: creates linked `review_requests` + `sprint_pauses` with `lifecycle_state = 'approval_pending'`, `requires_approval = true`; does NOT mark `sprint_days` paused until approved).
- `POST /api/v1/sprints/enrollments/:enrollmentId/pauses/:pauseId/resume` AND `POST /api/v1/sprints/enrollments/:enrollmentId/pauses/resume` (`NEW`):
  - **Auth:** `requireAuth("learner")` + `sprintMutationLimiter` + `requireEnrollment({ requiredTier: "paid_pass", allowExpiredEnrollment: false })`.
  - **Behavior:** Inside a `FOR UPDATE` transaction:
    - `scheduled` / `approved` (`startDate > todayDhaka`): transitions to `'cancelled'`, restores pre-marked future days, refunds quota.
    - `active` (`startDate <= todayDhaka <= endDate`): transitions to `'resumed_early'`, keeps `< todayDhaka` permanently paused (Consistency & Freshness preserved), sets `end_date = yesterdayDhaka`, `resume_date = todayDhaka`, `resumed_at = now`, restores `[todayDhaka .. original_end_date]` (`resumed_early = true`), rebalances remaining week days within daily minute budgets, recalculates Scoring, writes `audit_logs`.
    - `approval_pending`: allows clean withdrawal/cancellation per `review_request_status` enum.
    - Never modifies `passExpiresAt`.
  - **Response (`200`):** `{ enrollmentId, resumedOnDate, restoredDates, pauseRecord, passExpiresAtUnchanged: true, currentWeekSprint }`.
- `POST /api/v1/sprints/admin/extended-pauses/:reviewRequestId/review` (`EXISTING — UPDATE`: also updates linked `sprint_pauses` to `approved`/`active` or `declined`, sets `resolution_note`, pauses overlapping `sprint_days` on approval, recalculates Scoring, never touches `passExpiresAt`).
- **Relevant Frontend Reference (Read-Only):** `PausePreparationDialog.tsx`, `WeeklySprintView.tsx` pause banners.

#### 20. Scheduled Operations Admin / Cron Trigger Endpoints — `NEW`

- `POST /api/v1/sprints/admin/rollover` (`requireAuth("platform_admin")`, optional `{ targetMondayDate?: YYYY-MM-DD, enrollmentId?: uuid }`)
- `POST /api/v1/payments/admin/sync-expired-passes` (`requireAuth("platform_admin")`)
- `POST /api/v1/payments/admin/reconcile-pending` (`requireAuth("platform_admin")`)

---

## 12. SSLCommerz Integration Architecture

Verified against official SSLCommerz v4 Hosted Checkout documentation (`gwprocess/v4/api.php`, `validationserverAPI.php`, `merchantTransIDvalidationAPI.php`, IPN `verify_sign` / `verify_key`, and `risk_level` fraud handling).

### 12.1 Payment Processing Lifecycle Diagram

```mermaid
sequenceDiagram
    actor Learner
    participant Client as Browser / Future Frontend
    participant BE as Backend (/api/v1/payments)
    participant DB as PostgreSQL
    participant SSLC as SSLCommerz Sandbox v4

    Learner->>Client: Accepts Terms & initiates checkout
    Client->>BE: POST /api/v1/payments/checkout {enrollmentId, acknowledgedTerms: true, idempotencyKey}
    BE->>DB: Lock enrollment; check active pass & pending payment; load config price
    BE->>DB: INSERT payments (status='pending', provider='sslcommerz', amountPoisha from config)
    BE->>SSLC: POST /gwprocess/v4/api.php (store_id, store_passwd, total_amount, BDT, tran_id, callbacks, ipn_url)
    SSLC-->>BE: {status: "SUCCESS", sessionkey, GatewayPageURL}
    BE->>DB: Save sessionKey & GatewayPageURL
    BE-->>Client: 201 {payment, checkout: {gatewayUrl}}
    Client->>SSLC: Browser redirect -> GatewayPageURL
    Learner->>SSLC: Selects bKash / Nagad / Card & completes sandbox payment

    par Browser Return Callback
        SSLC->>BE: POST /api/v1/payments/sslcommerz/callback?paymentId=...&tranId=...&status=success
        BE->>BE: Verify verify_sign (if present)
        BE->>SSLC: GET /validator/api/validationserverAPI.php?val_id=...&store_id=...&store_passwd=...
        SSLC-->>BE: {status: "VALID", tran_id, amount, currency_type, card_type, risk_level}
        BE->>DB: TX FOR UPDATE: match tran_id/amount/currency -> check risk_level
        alt risk_level == "0"
            BE->>DB: Mark completed, activate +3 cal months, auto-place Batch, recalc Scoring
            BE-->>Client: 302 -> /learner/subscription?paymentId=...&tranId=...&callbackStatus=paid
        else risk_level >= "1"
            BE->>DB: Hold pending (riskReviewRequired=true) + open payment_risk_review
            BE-->>Client: 302 -> /learner/subscription?paymentId=...&tranId=...&callbackStatus=under_review
        end
    and Asynchronous Server IPN (May arrive before or after callback)
        SSLC->>BE: POST /api/v1/payments/sslcommerz/ipn
        BE->>BE: Verify verify_sign (reject 400 if present & invalid)
        BE->>SSLC: GET validationserverAPI.php (idempotent)
        BE->>DB: TX FOR UPDATE: settle if still pending; no-op if already completed
        BE-->>SSLC: 200 {received: true}
    end

    Client->>BE: GET /api/v1/payments/:id or POST /api/v1/payments/:id/verify {}
    BE-->>Client: Authoritative verified payment + active pass + Batch
```

### 12.2 Official SSLCommerz Endpoints & Security Rules

| Operation | Sandbox URL | Live URL (Production Only) | Key Security & Validation Rules |
| --- | --- | --- | --- |
| **Session Init** | `https://sandbox.sslcommerz.com/gwprocess/v4/api.php` | `https://securepay.sslcommerz.com/gwprocess/v4/api.php` | `POST` `application/x-www-form-urlencoded`; `store_id` & `store_passwd` backend-only; `shipping_method=NO`, `product_profile=non-physical-goods`; omit `multi_card_name` so all gateway methods (bKash, Nagad, cards) appear inside SSLCommerz. |
| **Order Validation** | `https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php` | `https://securepay.sslcommerz.com/validator/api/validationserverAPI.php` | `GET` with `val_id`, `store_id`, `store_passwd`, `format=json`. Mandatory before activating any pass. Must confirm `status IN ('VALID', 'VALIDATED')`, `tran_id === payment.providerRef`, `currency === 'BDT'`, `Math.round(amount * 100) === payment.amountPoisha`, and `Number(risk_level ?? 0) === 0`. |
| **Transaction Query** | `https://sandbox.sslcommerz.com/validator/api/merchantTransIDvalidationAPI.php` | `https://securepay.sslcommerz.com/validator/api/merchantTransIDvalidationAPI.php` | `GET` with `tran_id`, `store_id`, `store_passwd`, `v=1`, `format=json`. Used for interrupted checkouts, lost browser redirects, delayed IPNs, `POST /:id/verify` (`{}`), and background reconciliation. |
| **IPN Verification** | Incoming `POST /api/v1/payments/sslcommerz/ipn` | Same | Compute `md5(sorted key=value pairs from verify_key + store_passwd=md5(store_passwd))` and compare with `crypto.timingSafeEqual`. Non-empty invalid `verify_sign` → `400 INVALID_IPN_SIGNATURE` + `security` audit log. |

### 12.3 Interrupted Checkout, Out-of-Order Delivery & Risk Handling

1. **Callback before IPN / IPN before Callback:** Both acquire `FOR UPDATE` on `payments` and `enrollments`; the first settles atomically, the second returns idempotently with zero duplicate side effects.
2. **Lost redirect AND delayed IPN:** Calling `POST /api/v1/payments/:id/verify` with `{}` (or the 15-minute `pending_payment_reconciliation` job) queries `merchantTransIDvalidationAPI.php` → validates `val_id` via `validationserverAPI.php` if `VALID`, marks failed if `FAILED`/`CANCELLED`/`EXPIRED`, or keeps `pending` cleanly.
3. **High-Risk Transaction (`risk_level >= 1`):** Keeps `payments.status = 'pending'`, sets `metadata.riskReviewRequired = true`, opens `review_requests` (`payment_risk_review`), logs `security` audit record, and NEVER activates until Platform Admin decides via `POST /api/v1/payments/:id/risk-review`.
4. **Channel Extraction:** Extracts sanitized `paymentMethod` from SSLCommerz `card_issuer`/`card_type` (e.g., `"bKash"`, `"Nagad"`, `"Visa"`, `"Mastercard"`) without storing raw PANs or sensitive cardholder data.

---

## 13. Subscription and Batch Lifecycle

### 13.1 Three-Calendar-Month Subscription Computation (`Asia/Dhaka`)

Create `src/utils/dhaka-date.ts` implementing DST-free `Asia/Dhaka` (`UTC+06:00`) calendar arithmetic:

- `addCalendarMonthsInDhaka(startedAt: Date, months: number): Date`: shifts instant by `+06:00`, adds `months` calendar months, clamps end-of-month overflow (`2027-01-31 + 3m -> 2027-04-30`, `2026-11-30 + 3m -> 2027-02-28`, `2027-11-30 + 3m -> 2028-02-29`), preserves `Asia/Dhaka` wall-clock time-of-day, and converts back to UTC `Date`.
- `computeRemainingDaysInDhaka(expiresAt: Date | null, asOfDate: Date): number`: returns `0` if `expiresAt <= asOfDate`, otherwise `Math.max(1, diffCalendarDays(todayDhaka, expiryDhaka))`.

### 13.2 Subscription Expiry & Repurchase Rules

- **No Overlapping Active Purchase:** Active paid passes block checkout (`409 ACTIVE_PASS_ALREADY_EXISTS`).
- **On Expiry (`passExpiresAt <= now`):**
  - `enrollments.status` transitions to `'expired'` via hourly `subscription_expiry_sync` AND lazy sync on read.
  - Paid mutations reject with `403 PASS_EXPIRED`; read-only historical views remain accessible.
  - Permanently preserved: `diagnostic_reports`, `score_ledger`, `enrollments.achievements`, valid `readiness_passports`, and independently eligible `verified_jobs_unlocked` access.
- **On Repurchase After Expiry:**
  - Verified checkout reactivates `status = 'active'`, sets new `passStartedAt = now`, `passExpiresAt = addCalendarMonthsInDhaka(now, durationMonths)`, runs idempotent Batch placement (reusing valid non-archived track batch or assigning a new open batch), preserves all historical records.

### 13.3 Automatic Batch Assignment Lifecycle Diagram

```mermaid
flowchart TD
    A["Verified Payment Settled (Inside DB Transaction)"] --> B["Lock enrollment row FOR UPDATE"]
    B --> C{"Already in non-archived Batch for same Track?"}
    C -- Yes --> D["Idempotent Return (alreadyPlaced: true)"]
    C -- No --> E["Acquire PG Advisory Lock pg_advisory_xact_lock('batch_auto_place:' || trackId)"]
    E --> F["Query open Batches for careerTrackId ORDER BY startDate ASC, createdAt ASC FOR UPDATE"]
    F --> G{"Found open Batch with enrolledCount < capacity?"}
    G -- "No (Self-heal stale full batches)" --> H["Auto-create new open Batch (capacity=60, startDate=todayDhaka, endDate=+3 calendar months, createdBy=null)"]
    G -- Yes --> I["Select earliest open Batch"]
    H --> J["UPDATE enrollments SET batch_id, batch_joined_at=now"]
    I --> J
    J --> K{"enrolledCount + 1 >= capacity?"}
    K -- Yes --> L["UPDATE batches SET status='full'"]
    K -- No --> M["Keep status='open'"]
    L --> N["Record audit_logs (batch.learner_placed) + Commit Transaction"]
    M --> N
```

---

## 14. Personalized Sprint Architecture

### 14.1 Sprint Generation Lifecycle Diagram

```mermaid
sequenceDiagram
    actor Learner
    participant Client as API Client / Future Frontend
    participant BE as Sprint Service
    participant DB as PostgreSQL
    participant AI as AI Gateway (Pack RAG)

    Learner->>Client: Submits Sprint Setup (days, minutes, overrides, pace, goal)
    Client->>BE: POST /api/v1/sprints/enrollments/:id/generate (+ idempotencyKey)
    BE->>DB: Validate active paid pass + diagnostic completed + check idempotencyKey
    BE->>DB: INSERT sprint_generations (status='processing', stage='reviewing_skill_gaps')
    Note over DB: Partial UNIQUE index blocks duplicate in-flight generation (409)
    BE->>DB: Persist updated intake_profile preferences
    BE->>DB: Load diagnostic_reports, skill_nodes, activePack, reviewQueue, scorecards, mock_interviews, approved quest_missions
    BE->>DB: UPDATE sprint_generations SET stage='matching_tasks'
    BE->>AI: executeWorkflow('sprint_plan_recommendations', {diagnostic, pack, goal, interviewDate})
    alt AI succeeds & passes Zod schema
        AI-->>BE: Ranked focus recommendations + whyThisSprint (packId, packVersion)
    else AI unavailable / timeout / sandbox
        BE->>BE: Deterministic fallback ranking & whyThisSprint from diagnostic_reports
    end
    BE->>DB: UPDATE sprint_generations SET stage='preparing_schedule'
    BE->>BE: Deterministic Time-Budget Scheduler (Enforce per-day budgets, rest days, mandatory checkpoints, exclude unassessed from weaknesses, set availableInCurrentPhase)
    BE->>DB: TX: Upsert sprint_days + set sprint_setup_completed_at + mark sprint_generations 'completed'
    BE-->>Client: 201 Full SprintWeekResponse (days, metrics, whyThisSprint, generation)
```

### 14.2 Schedule Modification Lifecycle Diagram

```mermaid
flowchart TD
    A["Schedule Modification Request"] --> B["Validate preferredStudyDays, dailyMinutes, overrides, pace, goal"]
    B --> C{"Apply Changes To?"}
    C -- "Next week" --> D["PATCH /sprints/enrollments/:id/schedule (applyToCurrentWeek: false, applyToNextWeek: true)"]
    D --> E["Persist enrollments.pending_schedule_change (effectiveWeekStartDate = nextMondayDhaka)"]
    E --> F["Current week sprint_days untouched; next-week conflicts checked"]
    F --> G["Monday 00:05 Asia/Dhaka Rollover promotes pending_schedule_change into intake_profile"]

    C -- "Rest of this week" --> H["PATCH /sprints/enrollments/:id/schedule (applyToCurrentWeek: true, applyToNextWeek: false)"]
    H --> I["Check confirmed mock_interviews on deselected/shortened weekdays"]
    I --> J{"Any confirmed booking conflicts?"}
    J -- Yes --> K["Keep confirmed appointments intact; Collect conflicts[] warnings"]
    J -- No --> L["No appointment conflicts"]
    K --> M["Lock past days (< today), completed tasks, in-progress attempts & active/approved pauses"]
    L --> M
    M --> N["Rebalance remaining unlocked days >= today within new daily/override minute caps"]
    N --> O["Update intake_profile, clear pending_schedule_change, recalc Scoring & return updated SprintWeekResponse"]
```

### 14.3 Deterministic Time-Budget & Midweek Scheduling Rules

1. **Per-Day Minute Budget:** For each selected study weekday `dow ∈ preferredStudyDays`, `dayBudget = dailyMinuteOverrides[String(dow)] ?? dailyMinutes`. Sum of `task.estimatedMinutes` on any unlocked planned day MUST NOT exceed `dayBudget` (unless `dayBudget < smallestActivityMinutes`, placing at most 1 compact activity matching `dayBudget`, or a pre-existing confirmed appointment is pinned).
2. **Activity Duration & Pace Calibration:** `daily_quest` (`5 min`, added on `standard`/`intensive` when remaining budget ≥ `15 min`), `quest_mission`/`independent_challenge` (`15–35 min`), `targeted_review` (`10–20 min`), `chapter_checkpoint` (`10–15 min`, mandatory on last study day when required checkpoints remain), `peer_interview`/`peer_interviewer` (`20 min`, only if `peerWeight > 0`), `mentor_interview` (`10 min`, only if `mockInterviewUnlocked` or already booked).
3. **Midweek First-Time Enrollment:** Past weekdays `< todayDhaka` are NEVER generated as missed days; only `today..Sunday` within `passExpiryDate` are scheduled. If 0 selected study days remain this week, persist cleanly with 0 tasks and populate `nextAvailablePreparationDate` pointing to next week's first study day.
4. **Unassessed ≠ Weakness:** Filter `diagnostic_reports` strictly to assessed skills (`status !== "not_assessed"` and `answeredQuestions > 0`). Unassessed areas may be scheduled as neutral baseline exploration only AFTER confirmed weak skills and MUST NEVER be called "weaknesses".
5. **Future-Module Honesty:** Deferred-module tasks MUST carry `availableInCurrentPhase: false`, explicit `availabilityNote`, `referenceId`, and structured `destinationRef`—never fake completion!

---

## 15. AI Integration Requirements

Reuse `pathvani-backend/src/modules/ai-gateway/` without duplicating LangChain, RAG, quota, or PII logic.

### 15.1 Division of Responsibility: AI vs Deterministic Server Logic

| Concern | Owner | Rationale |
| --- | --- | --- |
| Ranked skill/topic focus nuances, natural-language `whyThisSprint` (`summary`, `reasons`, `evidenceSources`), focus sequencing aligned to `preparationGoal` & `upcomingInterviewDate` | **AI Gateway** (`sprint_plan_recommendations` workflow, `tier: "standard"`, RAG over active `role_knowledge_packs`) | Genuine diagnostic-aware personalization grounded in the Career Track's approved Role Knowledge Pack, validated against strict Zod output schemas. |
| Weekday selection, rest days, per-day minute budgets (`dailyMinutes` + `dailyMinuteOverrides`), midweek cutoffs, mandatory Chapter Checkpoints, confirmed interview locking, zero Daily Quest backlog, `availableInCurrentPhase` gating, and deterministic fallback | **Deterministic Server Planner** (`sprint-planner.service.ts` + `sprint-scheduler.helper.ts`) | Guarantees hard business invariants, time constraints, and resilience even when external AI providers are slow, rate-limited, or unconfigured. |

### 15.2 AI Gateway Workflow Specification (`sprint_plan_recommendations`)

- **Registration:** Register `sprint_plan_recommendations` in `src/modules/ai-gateway/prompts/registry.ts` and `sprintPlanRecommendationsOutputSchema` in `src/modules/ai-gateway/ai-gateway.validation.ts`.
- **Provenance & Privacy (Doc §12.4, §12.7):** Store `packId`, `packVersion`, `aiWorkflow`, `aiProvider`, `aiModel`, `promptVersion`, and `generatorMode` on `sprint_generations`. Sanitize free-text goals via `redactPiiFromText`; never transmit learner name/email/phone/CV or run emotion/personality inference; pass `unassessedAreaTitles` under a `"NOT ASSESSED — DO NOT TREAT AS WEAKNESS"` prompt guard.
- **Validation & Fallback Gate:** Reject any AI-returned `skillNodeId` not belonging to the track's `skill_nodes` or mislabeling an unassessed area as a weakness. On timeout/error/quota exhaustion, fall back deterministically (`generatorMode: "deterministic_fallback"`) without failing the learner's Sprint generation.

---

## 16. Background Jobs and Scheduled Operations

Because `pathvani-backend/package.json` intentionally omits `node-cron` and `bullmq` (and adding dependencies requires explicit user approval per `AGENTS.md` §3), implement a zero-dependency, concurrency-safe job runner under `src/jobs/` using PostgreSQL `background_job_runs` + Redis distributed locks (`SET key val NX EX ttl`, with PostgreSQL advisory lock fallback) + native `setInterval` ticks evaluating the `Asia/Dhaka` clock, paired with Platform Admin trigger endpoints for persistent Node hosts and external cron schedulers alike.

### 16.1 Scheduled Jobs Inventory

| Job Name | Schedule (`Asia/Dhaka`) | `run_key` Format (Idempotency) | Responsibilities | Failure & Recovery Behavior |
| --- | --- | --- | --- | --- |
| **`subscription_expiry_sync`** | Hourly (`:02` past hour) + immediately before weekly rollover | `subscription_expiry_sync:YYYY-MM-DDTHH` | Calls `paymentService.syncExpiredEnrollmentPasses(now)`. Marks elapsed `paid_pass` enrollments `expired`, freezes freshness decay, preserves history/Passports/Verified Jobs, writes `audit_logs`. | Safe to retry; queries `access_tier='paid_pass' AND status='active' AND pass_expires_at <= now`. |
| **`pause_auto_resume`** | Daily at `00:02` `Asia/Dhaka` (+ startup catch-up) | `pause_auto_resume:YYYY-MM-DD` | Transitions `sprint_pauses` where `lifecycle_state IN ('scheduled', 'approved') AND start_date <= todayDhaka AND end_date >= todayDhaka` to `'active'`, and transitions `'active'` pauses where `end_date < todayDhaka` to `'completed'`, recalculating Streak/Consistency. | Idempotent transitions; startup catch-up recovers missed midnight ticks. |
| **`weekly_sprint_rollover`** | Every Monday at `00:05` `Asia/Dhaka` (+ daily catch-up sweep for missed Mondays) | `weekly_sprint_rollover:YYYY-MM-DD` (Monday date) | 1) Run `subscription_expiry_sync` & `pause_auto_resume` first.<br/>2) Select enrollments with active paid pass (`pass_expires_at > now`) AND `sprint_setup_completed_at IS NOT NULL`.<br/>3) Per enrollment: promote due `pending_schedule_change`; skip if week already generated; discard missed Daily Quests (zero backlog); retain mandatory Chapter Checkpoints; rebalance missed weak concepts within daily budgets; honor overlapping pauses; generate Monday–Sunday Sprint (`trigger_source: 'weekly_rollover'`). | Per-enrollment isolation (one failure never aborts others); records `items_processed/succeeded/failed` in `background_job_runs`; retryable via startup catch-up, lazy Monday read fallback, or `POST /api/v1/sprints/admin/rollover`. |
| **`pending_payment_reconciliation`** | Every 15 minutes | `pending_payment_reconciliation:YYYY-MM-DDTHH:MM` | Finds up to 50 `payments` with `status='pending'`, `payment_type='pass_purchase'`, `riskReviewRequired != true`, aged `15m..24h`. Queries SSLCommerz `merchantTransIDvalidationAPI.php`: settles `VALID` payments atomically, marks `FAILED`/`CANCELLED`/`EXPIRED` failed, and marks >24h abandoned checkouts failed. | Rate-limited batch size; safe against concurrent callback/IPN via `FOR UPDATE` row locks. |

### 16.2 Concurrency & Graceful Shutdown

- Every tick acquires Redis lock `lock:job:<jobName>` (`NX EX 300`, falling back to PostgreSQL advisory lock when Redis is unavailable) and claims `background_job_runs.run_key` (`ON CONFLICT DO NOTHING`) so multi-instance deployments never double-run.
- Gated by `ENABLE_BACKGROUND_JOBS` env flag (default `true` in `development`/`production`, `false` in `NODE_ENV === "test"` so `npm test` exits cleanly with zero leaked timers).
- `src/server.ts` calls `stopBackgroundJobs()` during `SIGINT`/`SIGTERM` shutdown before closing Redis and PostgreSQL pools.

---

## 17. Authentication, Authorization and Data Integrity

| Security Control | Backend Implementation Specification |
| --- | --- |
| **Session & Identity Derivation** | Every protected route extracts `req.user.id` and `req.user.role` strictly from verified JWT (`HttpOnly` cookie / `requireAuth`). Client-supplied `userId` or `role` fields are rejected by Zod `.strict()` schemas. |
| **User-Level Ownership Isolation (Doc §12.1)** | Every enrollment-scoped route uses `requireEnrollment({ paramName: "enrollmentId", allowAdmin: true })` verifying `enrollment.userId === req.user.id`. Payment routes (`GET /:id`, `POST /:id/verify`, `POST /:id/refund-request`) independently verify `payment.userId === req.user.id`. Learner Batch endpoints expose only aggregate cohort capacity counts—zero peer PII. |
| **Server-Side Paid-Tier Gating (Doc §5.1)** | All paid Sprint mutation routes (`PUT .../preferences`, `POST .../generate`, `PATCH .../schedule`, `POST .../activity`, `POST .../pauses`, `POST .../extended-pauses`, `POST .../pauses/:pauseId/resume`, `POST .../pauses/resume`) enforce `requireEnrollment({ requiredTier: "paid_pass", allowExpiredEnrollment: false })` on the server. |
| **Financial Integrity** | Prices come solely from active `configurations` (`subscription_plans`) in integer `poisha`. SSLCommerz credentials stay strictly in backend env config (`src/config/index.ts`). Activation requires server-to-server `validationserverAPI.php` verification matching `tran_id`, `amount`, `currency`, and `risk_level === "0"`. Invalid `verify_sign` returns `400` and writes a `security` audit log. |
| **Append-Only Audit & Score Integrity** | `score_ledger` and `audit_logs` are strictly append-only (never `UPDATE`/`DELETE`). All payment initiations, settlements, risk holds, refunds, extensions, batch placements, self/extended pauses, early resumptions, and admin reviews write sanitized `audit_logs` (zero secrets, JWTs, or raw PII). |
| **Concurrency & Idempotency** | Row-level `FOR UPDATE` locks on `payments`, `enrollments`, `batches`, `review_requests`, and `sprint_pauses`; per-track `pg_advisory_xact_lock` for batch auto-creation; DB partial unique indexes on `sprint_generations` (`active` and `idempotency_key`); unique `run_key` on `background_job_runs`. |
| **Rate Limiting & Input Validation** | Zod `.strict()` validation on all `params`, `query`, and `body`; `paymentMutationLimiter` (30/15m) and `sprintMutationLimiter` (60/15m) enforced on write routes. |

---

## 18. Implementation Phase Overview

This backend-only milestone is organized into **14 dependency-ordered, independently executable backend implementation phases** starting from **Phase 01**. Every phase targets `pathvani-backend` exclusively and leaves `pathvani-frontend` and all existing mock data completely untouched.

| Phase | Title | Target Repository | Primary Prerequisites | Core Backend Deliverables |
| --- | --- | --- | --- | --- |
| **Phase 01** | My Career Track Completed-State & Dynamic Diagnostic Summary Backend | Backend | None | Evidence-backed `diagnosticSummary`, `entitlements`, `subscription`, `batch`, `sprintSummary`, `nextPreparationAction` (6 states), `careerTrackSlug`, and compatibility track fields on `GET /api/v1/enrollments/:enrollmentId/career-track-overview` & `GET /api/v1/learner/journey`. |
| **Phase 02** | Shared Database Schema Extensions, `Asia/Dhaka` Utilities & Migration (`0003_*`) | Backend | Phase 01 | `payment_provider` enum (`+ 'sslcommerz'`), `review_request_type` enum (`+ 'payment_risk_review'`), `payments` composite index, `enrollments` columns (`batch_joined_at`, `sprint_setup_completed_at`, `pending_schedule_change`), `sprint_days` columns + enriched JSONB schemas, new tables (`sprint_generations`, `sprint_pauses`, `background_job_runs`), relations, `src/utils/dhaka-date.ts`, `ENABLE_BACKGROUND_JOBS`, and additive migration `0003_*`. |
| **Phase 03** | Subscription Plans & Backend-Controlled Checkout Initiation | Backend | Phase 02 | Enhanced `subscriptionPlansPayloadSchema` & seed (`planName`, `durationMonths`, `isIllustrative`, `benefits`, `serviceConditions`, `refundPolicyDisclosure`), `GET /api/v1/payments/plans` supporting `careerTrackId` or `careerTrackSlug`, hosted-checkout `POST /api/v1/payments/checkout` defaulting to `provider: "sslcommerz"` with `acknowledgedTerms: true` and active-pending deduplication. |
| **Phase 04** | SSLCommerz Hosted Checkout v4, Callbacks, IPN & Risk Verification | Backend | Phase 03 | Official v4 Hosted Checkout omitting `multi_card_name`, fixed callback redirect to `/learner/subscription?paymentId=&tranId=&callbackStatus=`, strict `verify_sign` MD5 rejection (`400` + `security` audit), mandatory `risk_level >= 1` manual hold (`payment_risk_review`), Admin `POST /api/v1/payments/:id/risk-review`, empty-body live reconciliation on `POST /api/v1/payments/:id/verify`, and enriched `SanitizedPaymentRecord`. |
| **Phase 05** | Subscription Lifecycle, 3-Calendar-Month Expiry, Refunds & Repurchase | Backend | Phase 02, Phase 04 | Exact 3-calendar-month `Asia/Dhaka` expiry math (month-end clamping), lazy single-enrollment expiry sync, enriched `GET /api/v1/payments/enrollments/:enrollmentId/subscription`, repurchase validation after expiry, double-purchase block while active, score/Passport/Verified Jobs preservation, and live refund-request verification. |
| **Phase 06** | Concurrency-Safe Automatic Batch Assignment & Learner Batch API | Backend | Phase 02, Phase 05 | Per-track `pg_advisory_xact_lock` in `runAutoPlacementInTx`, `enrollments.batch_joined_at` persistence, 3-calendar-month cohort `endDate`, stale-full batch self-healing, and NEW learner-facing `GET /api/v1/batches/enrollments/:enrollmentId` + `GET /api/v1/batches/me` with zero peer PII. |
| **Phase 07** | Sprint Setup Preferences & Availability Validation Backend | Backend | Phase 02, Phase 05 | Extended `intakeProfileJsonSchema` (`dailyMinutes`, `dailyMinuteOverrides`, `preparationGoal`, `upcomingInterviewDate`), `sprint-preferences.helper.ts`, `GET/PUT /api/v1/sprints/enrollments/:enrollmentId/preferences`, strict server validation, and `sprint_setup_completed_at` integration. |
| **Phase 08** | Hybrid AI & Deterministic Personalized Sprint Generation Backend | Backend | Phase 07 | AI Gateway `sprint_plan_recommendations` workflow + Role Knowledge Pack RAG + deterministic time-budgeted scheduler reading persisted `diagnostic_reports` (excluding `not_assessed` from weaknesses, enforcing `409 DIAGNOSTIC_REQUIRED`), `sprint_generations` lifecycle & idempotency, and `GET .../generations/latest` + `/:generationId`. |
| **Phase 09** | My Weekly Sprint Retrieval & Future-Compatible Activity Contracts Backend | Backend | Phase 08 | Full `SprintWeekResponse` assembly on `GET .../current` and `GET .../weeks/:weekNumber`, 7-day `dayVisualState` & `daySummary`, persisted progress math, `recommendedNextActivity`, `whyThisSprint`, `pauseOverview`, confirmed appointments, honest `availableInCurrentPhase: false` + `destinationRef` metadata, and deferred-task guard on `POST .../activity`. |
| **Phase 10** | Schedule Editing, Pending Next-Week Changes & Workload Rebalancing Backend | Backend | Phase 09 | Updated `PATCH /api/v1/sprints/enrollments/:enrollmentId/schedule` supporting `"Next week"` (`pending_schedule_change`) vs `"Rest of this week"` (progress-preserving rebalancing of unlocked days `>= today` + confirmed `mock_interviews` `conflicts[]`). |
| **Phase 11** | Range-Based Preparation Pause, Admin Approval & Early Resumption Backend | Backend | Phase 09 | Range-level `sprint_pauses` persistence using `pauseLimitsPayloadSchema`, overlap & quota enforcement, `POST .../pauses/:pauseId/resume` + `/pauses/resume` early resume & scheduled cancellation, Admin review (`POST /api/v1/sprints/admin/extended-pauses/:reviewRequestId/review`), Consistency/Freshness preservation, and zero pass-expiry extension. |
| **Phase 12** | Automatic Weekly Rollover, Expiry Sync & Background Job Infrastructure | Backend | Phase 05, Phase 10, Phase 11 | Zero-dependency `src/jobs/` runner (Redis + PG advisory locks, `background_job_runs` idempotency, graceful shutdown), Monday `00:05 Asia/Dhaka` rollover (pending schedule promotion, zero Daily Quest backlog, mandatory checkpoints), hourly expiry sync, daily `00:02` pause auto-resume, 15-min pending payment sweep, lazy Monday rollover safety, and Admin trigger endpoints. |
| **Phase 13** | Backend Automated Unit, Service & Authorization Integration Testing | Backend | Phases 01–12 | Comprehensive `tsx --test` suites covering `dhaka-date`, My Career Track summaries, SSLCommerz callbacks/IPN/risk holds, 3-month expiry/repurchase, concurrent batch placement, Sprint preferences/generation/rebalancing/pauses/rollover, and full `401`/`403` ownership/tier/RBAC isolation. |
| **Phase 14** | Backend API Readiness, Fresh-DB Migration/Seed Verification & External Sandbox Validation | Backend | Phase 13 | Fresh PostgreSQL migration (`0000`–`0003`) + idempotent startup seed verification, full 30-scenario backend API contract audit against Section 8 Compatibility Matrix, external SSLCommerz Sandbox & AI Gateway verification (distinguishing local automated checks from credential-gated checks), and final read-only frontend & mock-preservation verification. |


---

## 19. Detailed Backend Implementation Phases

### Phase 01 — My Career Track Completed-State & Dynamic Diagnostic Summary Backend

#### Objective
Upgrade `GET /api/v1/enrollments/:enrollmentId/career-track-overview` and `GET /api/v1/learner/journey` so the backend delivers all persisted data required by the `My Career Track — Skill Test Completed State` screen—Career Track metadata, Profile/CV/Skill Test completion indicators, answered/total counts, evidence-backed diagnostic result summaries (Skill-Gap Report strongest skill, Initial Skill Map coverage, top two Preparation Priorities), free diagnostic entitlement, subscription/pending-payment summary, batch summary, Sprint setup/active summary, and deterministic 6-state `nextPreparationAction`—in one authoritative API call without recomputing diagnostics.

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
None (builds directly on completed Milestone 1 auth, career-track, enrollment, and diagnose implementations).

#### Existing Backend Implementation
- `src/modules/enrollment/learner-journey.service.ts` implements `getLearnerJourneyOverview(userId)` and `getCareerTrackOverview(userId, enrollmentId)` returning `learner`, `activeEnrollment`, `careerTrack`, `steps`, `diagnostic`, `nextAction`, `stage`, and `readinessSnapshot`.
- `src/modules/diagnose/diagnose-report.mapper.ts` maps persisted `diagnostic_reports` rows (`skillMapNodes`, `findings`, `priorities`, `answeredCount`, `totalQuestions`).
- `src/modules/enrollment/enrollment.routes.ts`, `src/modules/enrollment/learner.routes.ts`, and `src/modules/enrollment/enrollment.controller.ts` mount `GET /api/v1/learner/journey` and `GET /api/v1/enrollments/:enrollmentId/career-track-overview`.

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- `pathvani-frontend/src/features/career-tracks/screens/MyCareerTrackScreen.tsx`
- `pathvani-frontend/src/features/career-tracks/components/SkillTestCompletedSection.tsx`
- `pathvani-frontend/src/features/career-tracks/lib/completed-results.ts`
- `pathvani-frontend/src/features/learner/diagnose/screens/SkillGapReportScreen.tsx`

#### Identified Backend Gaps
1. Neither `getCareerTrackOverview` nor `getLearnerJourneyOverview` returns persisted `diagnosticSummary` (`strongestSkill`, `skillMapCoverage`, `topPriorities`, `summaryLines`), `entitlements`, `subscription`, `batch`, `sprintSummary`, `nextPreparationAction`, or `enrollment.careerTrackSlug`.
2. Zero-answer or sparse diagnostic reports currently emit `"No assessed strengths yet"` in report strengths—without explicit null guards, dynamic summary lines would render misleading copy.
3. `careerTrack` overview payload omits additive compatibility fields (`title`, `icon`, `level`, `assessmentHeadline`, `activePackVersion`) needed alongside canonical `name`.
4. `diagnosticSummary` must guarantee 1:1 consistency with persisted `GET /api/v1/diagnose/enrollments/:enrollmentId/report` outputs.

#### Backend Files to Inspect
- `src/modules/enrollment/learner-journey.service.ts`
- `src/modules/enrollment/enrollment.controller.ts`
- `src/modules/enrollment/enrollment.routes.ts`
- `src/modules/enrollment/learner.routes.ts`
- `src/modules/diagnose/diagnose-report.mapper.ts`
- `src/modules/diagnose/diagnose.service.ts`
- `src/db/schema/diagnose.ts`
- `src/db/schema/enrollment.ts`
- `src/db/schema/payment.ts`
- `src/db/schema/sprint.ts`
- `src/__tests__/my-career-track-journey.test.ts`

#### Backend Files to Create
- `src/modules/enrollment/diagnostic-summary.helper.ts` — Pure, unit-testable helper and additive DTO interfaces (`DiagnosticSummaryDto`, `CareerTrackSubscriptionSummaryDto`, `CareerTrackBatchSummaryDto`, `CareerTrackSprintSummaryDto`, `NextPreparationActionDto`, `LearnerEntitlementsDto`) constructing `diagnosticSummary` and 6-state `nextPreparationAction` strictly from persisted DB rows.

#### Backend Files to Modify
- `src/modules/enrollment/learner-journey.service.ts` — Fetch latest persisted `diagnostic_reports`, latest pending/completed `payments`, linked `batches` row (non-PII summary), and `sprint_days` presence in parallel (`Promise.all`); attach additive fields (`diagnosticSummary`, `entitlements`, `subscription`, `batch`, `sprintSummary`, `nextPreparationAction`, `enrollment.careerTrackSlug`, and additive `careerTrack.{title,icon,level,assessmentHeadline,activePackVersion}`) to both `getCareerTrackOverview` and `getLearnerJourneyOverview`.

#### Database Requirements
- **None (read-only queries against existing tables):** Queries `enrollments`, `career_tracks`, `role_knowledge_packs`, `diagnostic_reports`, `mission_attempts`, `payments`, `batches`, and `sprint_days`.
- Infers `sprintSummary.setupCompleted` from `sprint_days` existence initially (Phase 07 updates the check to `Boolean(enrollment.sprintSetupCompletedAt) || sprintDaysCount > 0` once Phase 02 adds `sprint_setup_completed_at`).

#### API Contract Requirements
- **Update (Additive, Backward-Compatible):**
  - `GET /api/v1/enrollments/:enrollmentId/career-track-overview` (Section 11.1 #2)
  - `GET /api/v1/learner/journey` (Section 11.1 #1)
- **Reuse (Verify 1:1 Consistency):**
  - `GET /api/v1/diagnose/enrollments/:enrollmentId/report`, `/skill-map`, `/priorities`, `POST .../retry-analysis` (Section 11.1 #3)
- Preserve all existing fields verbatim; add only documented additive properties.

#### Business Rules
1. **Evidence-Backed Summaries Only:** Populate `strongestSkill` ONLY when assessed skill evidence exists (`assessedAreasCount > 0` and title is not a placeholder like `"No assessed strengths yet"`). Otherwise return `strongestSkill: null` and an honest baseline summary line.
2. **Dynamic Summary Construction:**
   - `summaryLines.report`: `"Your strongest area is <strongestSkill.title>."` when backed by evidence, else honest baseline/zero-answer copy.
   - `summaryLines.skillMap`: Constructed dynamically from persisted `totalAreasCount` and track role subject (e.g., `"See your skill levels across six backend areas."`), noting partial coverage accurately when some areas are unassessed.
   - `summaryLines.priorities`: `"Start with <p1>, then review <p2>."` (2+ items), `"Start with <p1>."` (1 item), or safe neutral copy (0 items).
3. **6-State `nextPreparationAction`:**
   - `diagnostic_failed_retry` (highest priority when `analysisStatus === 'failed'` → `/learner/diagnose/report`)
   - `pending_payment` (active pending pass purchase → `/learner/subscription`)
   - `expired_subscription` (`status === 'expired'` or `passExpiresAt <= now` → `/learner/subscription`)
   - `free_learner` (`accessTier === 'free'` → `/learner/subscription`, `ctaLabel: "Unlock 3-Month Pass"`)
   - `active_subscription_setup_sprint` (active paid pass, Sprint not set up → `/learner/sprint`)
   - `active_subscription_open_sprint` (active paid pass, Sprint set up → `/learner/sprint`)
4. **No Recalculation:** Never invoke `diagnose-analysis.service.ts` or AI Gateway inside GET overview endpoints.

#### Implementation Tasks
- [x] Inspect `src/modules/enrollment/learner-journey.service.ts`, `src/modules/enrollment/learner.routes.ts`, and `src/modules/diagnose/diagnose-report.mapper.ts` to verify exact persisted `diagnostic_reports` JSONB field names.
- [x] Create `src/modules/enrollment/diagnostic-summary.helper.ts` exporting additive DTO types and pure functions `buildDiagnosticSummaryFromReport(...)` and `resolveNextPreparationAction(...)`.
- [x] Update `getCareerTrackOverview` and `getLearnerJourneyOverview` in `src/modules/enrollment/learner-journey.service.ts` to fetch persisted `diagnostic_reports`, latest pending/completed `payments`, linked `batches` summary, and `sprint_days` presence via parallel queries and attach all additive properties.
- [x] Add `careerTrackSlug` to enrollment output and additive `title`, `icon`, `level`, `assessmentHeadline`, `activePackVersion` to `careerTrack` output without renaming or removing existing fields.
- [x] Verify 1:1 consistency between `diagnosticSummary` and `GET /api/v1/diagnose/enrollments/:enrollmentId/report` (counts, strongest area, and top 2 priority rankings).
- [x] Create `src/__tests__/diagnostic-summary.helper.test.ts` covering full report, sparse/zero-answer report, pending analysis, failed analysis, and all 6 `nextPreparationAction` states.

#### Phase 01 Verification Results
- `npm run lint:check`: PASS (0 warnings, 0 errors across 136 files)
- `npm run format:check`: PASS (136 files)
- `npx tsc --noEmit`: PASS
- `npm test`: PASS (24/24 tests passing including 4 new `diagnostic-summary.helper.test.ts` suites)
- `npm run build`: PASS (`dist/` emitted cleanly)

#### Edge Cases
- Skill Test submitted with `0` answered questions → `strongestSkill: null`, zero invented strengths or weaknesses.
- `analysisStatus === 'pending'` or `'failed'` → `reportAvailable: false`, accurate `canRetryAnalysis` boolean.
- Elapsed `passExpiresAt <= now` before hourly expiry job runs → `resolveNextPreparationAction` evaluates real-time clock and returns `expired_subscription`.
- Authenticated learner with no enrollment yet → `getLearnerJourneyOverview` returns `enrollment: null`, `diagnosticSummary: null`, `nextPreparationAction: null` without throwing.

#### Error Handling
- `401 UNAUTHENTICATED` when unauthenticated (`requireAuth`).
- `403 ENROLLMENT_ACCESS_DENIED` when `enrollmentId` does not belong to `req.user.id`.
- `404 ENROLLMENT_NOT_FOUND` on unknown `enrollmentId`.
- Null/incomplete JSONB fields on `diagnostic_reports` safely degrade to neutral summaries instead of `500`.

#### Authorization and Data Integrity
- Derives `userId` strictly from authenticated JWT session (`req.user.id`).
- Enforces `requireEnrollment({ paramName: "enrollmentId", allowAdmin: true })` ownership isolation.
- Batch summary embedded in overview exposes aggregate cohort metadata only—zero peer PII.

#### Automated Testing Requirements
- `src/__tests__/diagnostic-summary.helper.test.ts` (new pure unit tests).
- Regression run of existing `src/__tests__/my-career-track-journey.test.ts`.

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. `GET /api/v1/enrollments/:enrollmentId/career-track-overview` and `GET /api/v1/learner/journey` return persisted `diagnosticSummary`, `entitlements`, `subscription`, `batch`, `sprintSummary`, and `nextPreparationAction` alongside all existing fields.
2. Zero-answer and partial diagnostic reports never fabricate strengths or weaknesses.
3. All 6 post-diagnostic `nextPreparationAction` states resolve deterministically from persisted DB rows and current time.
4. All existing Milestone 1 fields remain intact and all backend verification commands pass.

#### API Readiness for Future Frontend Integration
Provides the complete single-request contract powering `/learner/career-track` (`MyCareerTrackScreen` + `SkillTestCompletedSection`), `/learner` (`DiagnosedOverview`), and `LearnerShell` without requiring multi-endpoint waterfalls or client-side summary synthesis.

#### Definition of Done
- All backend tasks checked off, unit and regression tests green, lint/format/typecheck/build passing, `pathvani-frontend` untouched, and `WORKFLOW.md` checkboxes updated with actual command results.

#### Next Phase Dependencies
Unlocks Phase 02 (Shared Database Schema Extensions & Migration `0003_*`).

---

### Phase 02 — Shared Database Schema Extensions, `Asia/Dhaka` Utilities & Migration (`0003_*`)

#### Objective
Deliver every additive PostgreSQL enum, column, table, constraint, index, Drizzle relation, environment flag (`ENABLE_BACKGROUND_JOBS`), and consolidated `Asia/Dhaka` (`UTC+06:00`) calendar utility required by Subscription, SSLCommerz Hosted Checkout, Batch Assignment, Personalized Sprint, Pause/Resume, and Background Jobs in one clean, non-destructive Drizzle migration (`0003_*`).

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phase 01

#### Existing Backend Implementation
- Existing Drizzle migrations in `drizzle/`: `0000_short_old_lace.sql`, `0001_remarkable_meteorite.sql`, `0002_melted_slayback.sql`.
- Existing schemas in `src/db/schema/{auth,batch,career-track,diagnose,enrollment,governance,payment,quest-mission,scoring,sprint,index}.ts` and `src/db/relations.ts`.
- `src/config/index.ts` parses environment variables via Zod (`PAYMENT_PROVIDER_MODE`, `SSL_COMMERZ_*`, etc.).

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- `pathvani-frontend/src/lib/dhaka-date.ts` (verify identical `Asia/Dhaka` month-end clamping and Monday–Sunday week semantics).

#### Identified Backend Gaps
1. `payment_provider` enum lacks `'sslcommerz'`; `payments` lacks composite index `payments_enrollment_type_status_idx`.
2. `review_request_type` enum lacks `'payment_risk_review'`.
3. `enrollments` lacks `batch_joined_at`, `sprint_setup_completed_at`, and `pending_schedule_change` (JSONB); `intakeProfileJsonSchema` lacks `dailyMinutes`, `dailyMinuteOverrides`, `preparationGoal`, and `upcomingInterviewDate`.
4. `sprint_days` lacks `planned_budget_minutes`, `day_summary`, `resumed_early`, `note`, and `pause_record_id`; `plannedTaskJsonSchema` lacks future-compatible activity fields.
5. No `sprint_generations`, `sprint_pauses`, or `background_job_runs` tables exist.
6. No shared `src/utils/dhaka-date.ts` with `addCalendarMonthsInDhaka` and `computeRemainingDaysInDhaka`, and no `ENABLE_BACKGROUND_JOBS` env config flag.

#### Backend Files to Inspect
- `src/db/schema/payment.ts`
- `src/db/schema/governance.ts`
- `src/db/schema/enrollment.ts`
- `src/db/schema/sprint.ts`
- `src/db/schema/index.ts`
- `src/db/relations.ts`
- `drizzle.config.ts`
- `drizzle/meta/_journal.json`
- `src/config/index.ts`
- `.env.example`

#### Backend Files to Create
- `src/utils/dhaka-date.ts` — Pure, DST-free `Asia/Dhaka` (`UTC+06:00`) date and calendar utility (`getDhakaDateString`, `addDaysToDateKey`, `addCalendarMonthsInDhaka`, `getMondayOfDhakaWeek`, `getIsoWeekdayOfDateKey`, `diffCalendarDaysInDhaka`, `computeRemainingDaysInDhaka`, `startOfDhakaDateUtc`, `endOfDhakaDateUtc`).
- `src/db/schema/jobs.ts` — Drizzle enum `backgroundJobStatusEnum` (`'running' | 'completed' | 'failed'`) and table `background_job_runs` (`id`, `job_name`, `run_key` UNIQUE, `status`, `attempt_count`, `items_processed`, `items_succeeded`, `items_failed`, `error_summary`, `metadata`, `started_at`, `completed_at`, `...timestamps`) with index `(job_name, created_at DESC)`.
- Generated migration `drizzle/0003_<auto_name>.sql` + `drizzle/meta/` snapshot generated strictly via `npm run db:generate` (never hand-edited).

#### Backend Files to Modify
- `src/db/schema/payment.ts` — Add `'sslcommerz'` to `paymentProviderEnum` and composite index `payments_enrollment_type_status_idx` on `(enrollment_id, payment_type, status, created_at)`.
- `src/db/schema/governance.ts` — Add `'payment_risk_review'` to `reviewRequestTypeEnum`.
- `src/db/schema/enrollment.ts` — Add nullable columns `batchJoinedAt`, `sprintSetupCompletedAt`, `pendingScheduleChange` (`PendingScheduleChangeJson | null`), and extend `intakeProfileJsonSchema` additively with optional `dailyMinutes`, `dailyMinuteOverrides`, `preparationGoal`, and `upcomingInterviewDate`.
- `src/db/schema/sprint.ts` — Add enums `sprintGenerationStatusEnum` (`'queued' | 'processing' | 'completed' | 'failed'`), `sprintGenerationTriggerEnum` (`'manual_setup' | 'manual_regenerate' | 'schedule_edit' | 'early_resume' | 'weekly_rollover'`), `sprintPauseReasonEnum` (`'rest' | 'examination' | 'holiday' | 'extended'`), `sprintPauseLifecycleEnum` (`'scheduled' | 'approval_pending' | 'approved' | 'active' | 'declined' | 'completed' | 'resumed_early' | 'cancelled'`); create `sprint_generations` (with partial unique indexes `sprint_generations_active_unique` `WHERE status IN ('queued', 'processing')` and `sprint_generations_enrollment_idem_unique` `WHERE idempotency_key IS NOT NULL`) and `sprint_pauses` (with check `end_date >= start_date` and indexes); add nullable/defaulted `sprint_days` columns (`plannedBudgetMinutes`, `daySummary`, `resumedEarly`, `note`, `pauseRecordId`); extend `plannedTaskJsonSchema` additively per Section 10.2.
- `src/db/schema/index.ts` & `src/db/relations.ts` — Export `./jobs.js` and wire Drizzle relations for `sprint_generations`, `sprint_pauses`, and `sprint_days.pauseRecord`.
- `src/config/index.ts` & `.env.example` — Add optional `ENABLE_BACKGROUND_JOBS` boolean flag (default `true` except `false` when `NODE_ENV === "test"`).

#### Database Requirements
- Follow Section 10.1–10.4 verbatim.
- Every new column on existing tables MUST be nullable or carry a safe non-null default.
- Run `npm run db:generate` and `npm run db:check`; verify zero `DROP` or destructive `ALTER` statements in generated SQL. Never run `drizzle-kit push` or hand-edit generated migration files.

#### API Contract Requirements
None (database & calendar foundation phase).

#### Business Rules
1. `addCalendarMonthsInDhaka(startedAt: Date, months: number)` clamps month-end dates accurately in `Asia/Dhaka` (`2026-01-31 + 3m = 2026-04-30`, `2025-11-30 + 3m = 2026-02-28`, `2027-11-30 + 3m = 2028-02-29`) without depending on host OS timezone.
2. `getMondayOfDhakaWeek` and `getIsoWeekdayOfDateKey` always follow Monday (`1`) to Sunday (`7`) in `UTC+06:00`.

#### Implementation Tasks
- [x] Create `src/utils/dhaka-date.ts` with all DST-free `Asia/Dhaka` calendar utilities.
- [x] Update `src/db/schema/payment.ts` (`+ 'sslcommerz'`, `+ payments_enrollment_type_status_idx`).
- [x] Update `src/db/schema/governance.ts` (`+ 'payment_risk_review'`).
- [x] Update `src/db/schema/enrollment.ts` (`batchJoinedAt`, `sprintSetupCompletedAt`, `pendingScheduleChange`, extended `intakeProfileJsonSchema`).
- [x] Update `src/db/schema/sprint.ts` (4 new enums, `sprint_generations` with partial unique indexes, `sprint_pauses`, additive `sprint_days` columns, extended `plannedTaskJsonSchema`).
- [x] Create `src/db/schema/jobs.ts` (`backgroundJobStatusEnum`, `background_job_runs`).
- [x] Update `src/db/schema/index.ts` and `src/db/relations.ts`.
- [x] Add `ENABLE_BACKGROUND_JOBS` to `src/config/index.ts` and document it in `.env.example` (NEVER touch `.env`).
- [x] Run `npm run db:generate` and `npm run db:check`; inspect `drizzle/0003_*.sql` to verify 100% additive DDL; run `npm run db:migrate` against local PostgreSQL if online (or document pending local DB execution explicitly).
- [x] Create `src/__tests__/dhaka-date.test.ts` verifying month-end clamping, leap-year clamping, UTC-vs-Dhaka midnight rollover boundaries, and remaining-day calculations.

#### Phase 02 Verification Results
- `npm run db:generate`: PASS (`drizzle/0003_flowery_logan.sql` — 100% additive DDL, zero `DROP` or destructive `ALTER`)
- `npm run db:migrate` (executed twice): PASS (applied cleanly and verified idempotent on local PostgreSQL)
- `npm run db:check`: PASS (`Everything's fine`)
- `npm run lint:check`: PASS (0 warnings, 0 errors across 139 files)
- `npm run format:check`: PASS (139 files)
- `npx tsc --noEmit`: PASS
- `npm test`: PASS (28/28 tests passing including 4 new `dhaka-date.test.ts` suites)
- `npm run build`: PASS (`dist/` emitted cleanly)

#### Edge Cases
- `2026-05-03T18:30:00Z` UTC = `2026-05-04 00:30` `Asia/Dhaka` (Monday) → must evaluate Monday in Dhaka, never Sunday in UTC.
- Invalid date string (`2026-02-30`) passed to `dhaka-date.ts` → throws descriptive validation error.
- Legacy `enrollments` rows with `batch_id IS NOT NULL` have `batch_joined_at = NULL` → downstream services fall back to `passStartedAt ?? updatedAt`.

#### Error Handling
- Invalid `ENABLE_BACKGROUND_JOBS` env value fails fast at boot via Zod.
- `dhaka-date.ts` rejects malformed `YYYY-MM-DD` keys explicitly.

#### Authorization and Data Integrity
- Partial unique index `sprint_generations_active_unique` prevents concurrent generation corruption at the database constraint level.
- Unique `background_job_runs.run_key` prevents duplicate scheduled job execution across multiple backend instances.
- Zero `.env` file reads/edits; zero destructive DDL.

#### Automated Testing Requirements
- `src/__tests__/dhaka-date.test.ts` covering all calendar edge cases.
- `npm run db:check` validating Drizzle schema snapshot consistency.

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run db:check
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. Additive migration `0003_*` generates cleanly via `npm run db:generate` and passes `npm run db:check`.
2. All new schemas, indexes, relations, and `src/utils/dhaka-date.ts` compile under strict TypeScript 7 (`noUncheckedIndexedAccess`) and pass tests.
3. All existing tables and migrations remain 100% intact.

#### API Readiness for Future Frontend Integration
Establishes the persistent PostgreSQL schema and exact `Asia/Dhaka` calendar parity (`pathvani-frontend/src/lib/dhaka-date.ts`) required by all Subscription, Batch, Sprint, Pause, and Rollover APIs.

#### Definition of Done
- All tasks checked off, migration checked, tests and build green, `pathvani-frontend` untouched, and `WORKFLOW.md` updated.

#### Next Phase Dependencies
Unlocks Phases 03, 04, 05, 06, 07, 08, 09, 10, 11, and 12.

---

### Phase 03 — Subscription Plans & Backend-Controlled Checkout Initiation

#### Objective
Make PostgreSQL `configurations` (`subscription_plans` → `threeMonthPass`) the single authoritative source of subscription pricing, 3-calendar-month duration, benefits, policy disclosures, and gateway test/live status; enable `GET /api/v1/payments/plans` by either `careerTrackId` or `careerTrackSlug`; and upgrade `POST /api/v1/payments/checkout` for hosted SSLCommerz (`provider` defaulting to `"sslcommerz"`) with `acknowledgedTerms: true`, strict price-tampering rejection, and active pending-payment deduplication.

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phase 02

#### Existing Backend Implementation
- `src/modules/configuration/configuration.validation.ts` defines `subscriptionPlansPayloadSchema` wrapping `{ threeMonthPass: { durationDays, pricePoisha, currency: "BDT", maxProInterviewsTotal, maxProInterviewsPerWeek, interviewDurationMinutes, refundCutoffCompletedProInterviews } }`.
- `src/db/seeds/foundation.seed.ts` seeds `subscription_plans` (`pricePoisha: 299900`, `durationDays: 90`).
- `src/modules/payment/payment.validation.ts` defines `getPassPlansQuerySchema` (currently `careerTrackId` only) and `initiatePassCheckoutSchema` (already requires `acknowledgedTerms: z.literal(true)`, currently requires `provider`).
- `src/modules/payment/payment.service.ts` implements `getPassPlans` and `initiatePassCheckout`.

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- `pathvani-frontend/src/features/learner/subscription/components/SslCommerzCheckoutView.tsx`
- `pathvani-frontend/src/features/learner/subscription/hooks/use-subscription.ts`
- `pathvani-frontend/src/features/learner/subscription/lib/subscription-selectors.ts`

#### Identified Backend Gaps
1. `subscriptionPlansPayloadSchema` and seed lack `planName`, `durationMonths` (3), `isIllustrative`, `benefits[]` (`{ id, label }`), `serviceConditions[]`, and `refundPolicyDisclosure`.
2. `getPassPlansQuerySchema` rejects `careerTrackSlug` due to `.strict()`.
3. `initiatePassCheckoutSchema` requires client-supplied `provider`, conflicting with hosted checkout where payment method selection happens inside SSLCommerz.
4. `initiatePassCheckout` does not deduplicate or reconcile an existing unsettled `pending` payment when `idempotencyKey` is absent or differs, allowing multiple concurrent pending rows for the same enrollment.

#### Backend Files to Inspect
- `src/modules/configuration/configuration.validation.ts`
- `src/db/seeds/foundation.seed.ts`
- `src/modules/payment/payment.validation.ts`
- `src/modules/payment/payment.types.ts`
- `src/modules/payment/payment.service.ts`
- `src/modules/payment/payment.controller.ts`
- `src/modules/payment/payment.routes.ts`
- `src/modules/payment/providers/sandbox.provider.ts`

#### Backend Files to Create
- None.

#### Backend Files to Modify
- `src/modules/configuration/configuration.validation.ts` — Extend `subscriptionPlansPayloadSchema.shape.threeMonthPass` additively with optional-with-default `planName`, `durationMonths` (default `3`), `isIllustrative` (default `true`), `benefits` (`Array<{ id: string; label: string }>`), `serviceConditions` (`string[]`), and `refundPolicyDisclosure` (`string`). Preserve `durationDays` for backward compatibility.
- `src/db/seeds/foundation.seed.ts` — Add enriched `threeMonthPass` defaults (`planName: "3-Month Pass"`, `durationMonths: 3`, `benefits`, `serviceConditions`, `refundPolicyDisclosure`) while preserving authoritative backend `pricePoisha` from config (NEVER hardcode frontend mock `149900`).
- `src/modules/payment/payment.validation.ts`:
  - Update `getPassPlansQuerySchema` to accept optional `careerTrackId` (UUID) OR optional `careerTrackSlug` (slug string), rejecting both supplied together (`422`).
  - Update `initiatePassCheckoutSchema` to make `provider` optional defaulting to `"sslcommerz"` (`paymentProviderSchema.default("sslcommerz")`), preserving `acknowledgedTerms: z.literal(true)`, optional `idempotencyKey`, and `.strict()` rejection of any price/amount/currency/userId/role fields.
- `src/modules/payment/payment.types.ts` — Extend `PassPlanOffer` and checkout DTOs with `planName`, `durationMonths`, `paymentGateway`, `autoRenewal`, `isIllustrative`, `isTestMode`, `benefits`, `serviceConditions`, `refundPolicyDisclosure`, and `reusedExistingPending`.
- `src/modules/payment/payment.service.ts`:
  - Update `getPassPlans` to filter by `careerTrackId` or `careerTrackSlug` and emit full backend-authoritative plan details (`isTestMode: config.PAYMENT_PROVIDER_MODE === "sandbox" || !config.SSL_COMMERZ_IS_LIVE`, `paymentGateway: "SSLCommerz"`, `autoRenewal: false`).
  - Update `initiatePassCheckout`:
    1. Lock `enrollments` row (`FOR UPDATE`); reject `409 ACTIVE_PASS_ALREADY_EXISTS` if active non-expired paid pass exists.
    2. Inspect existing `status = 'pending'` `pass_purchase` rows:
       - `riskReviewRequired === true` → `409 PAYMENT_UNDER_RISK_REVIEW` with `{ paymentId, providerRef }`.
       - Same `idempotencyKey` within 30 min with valid `gatewayUrl` → replay `200` (`reusedExistingPending: true`).
       - Different/absent `idempotencyKey` within 30 min → query gateway status (Phase 04 hook): settle + `409 ACTIVE_PASS_ALREADY_EXISTS` if already `VALID`, mark failed + proceed if `FAILED`/`CANCELLED`/`EXPIRED`, else return `409 PENDING_PAYMENT_EXISTS` with `{ paymentId, providerRef, gatewayUrl }`.
       - Older than 30 min & unverified → mark `failed` (`abandoned_superseded`) and create a new transaction.
    3. Compute `amountPoisha` and `currency` strictly from `configurations`, create `payments` row, invoke payment adapter, persist `sessionKey`/`gatewayUrl`, write `audit_logs` (`payment.checkout_initiated`).
- `src/modules/payment/providers/sandbox.provider.ts` — Support `provider: "sslcommerz"` cleanly when `PAYMENT_PROVIDER_MODE=sandbox` is used for local offline development/tests.

#### Database Requirements
- Uses `'sslcommerz'` enum value and `payments_enrollment_type_status_idx` added in Phase 02.
- Backward-compatible with already-seeded `configurations` rows via Zod `.default(...)` fallbacks.

#### API Contract Requirements
- `GET /api/v1/payments/plans` (`EXISTING — UPDATE`, Section 11.2 #4)
- `POST /api/v1/payments/checkout` (`EXISTING — UPDATE`, Section 11.2 #5)

#### Business Rules
1. Backend `configurations` (`subscription_plans`) is the sole price authority; any client-supplied amount/currency field is rejected (`422 VALIDATION_ERROR`).
2. One-time payment, `autoRenewal: false`, `durationMonths: 3`.
3. Active paid learners cannot purchase an overlapping pass (`409 ACTIVE_PASS_ALREADY_EXISTS`).
4. Learners cannot accumulate concurrent unresolved pending pass checkouts.

#### Implementation Tasks
- [x] Extend `subscriptionPlansPayloadSchema` in `src/modules/configuration/configuration.validation.ts` additively with `planName`, `durationMonths`, `isIllustrative`, `benefits`, `serviceConditions`, and `refundPolicyDisclosure`.
- [x] Update `src/db/seeds/foundation.seed.ts` with enriched `threeMonthPass` metadata defaults.
- [x] Update `getPassPlansQuerySchema` and `initiatePassCheckoutSchema` in `src/modules/payment/payment.validation.ts`.
- [x] Update `PassPlanOffer` and checkout types in `src/modules/payment/payment.types.ts`.
- [x] Update `getPassPlans` and `initiatePassCheckout` in `src/modules/payment/payment.service.ts` with `FOR UPDATE` locking, active-pass guard, active-pending deduplication/reconciliation, and `audit_logs`.
- [x] Update `src/modules/payment/providers/sandbox.provider.ts` to handle `provider: "sslcommerz"` cleanly in sandbox mode.

#### Phase 03 Verification Results
- `npm run lint:check`: PASS (0 warnings, 0 errors across 140 files)
- `npm run format:check`: PASS (140 files)
- `npx tsc --noEmit`: PASS
- `npm test`: PASS (32/32 tests passing including 4 new `payment-checkout-validation.test.ts` suites)
- `npm run build`: PASS (`dist/` emitted cleanly)

#### Edge Cases
- Pre-Phase-03 seeded `configurations` row lacks `durationMonths`/`benefits` → Zod defaults populate `durationMonths: 3` and standard benefits seamlessly.
- Rapid double-click with identical `idempotencyKey` → returns existing `gatewayUrl` (`200`, `reusedExistingPending: true`) without invoking SSLCommerz twice.
- Abandoned checkout >30 min old → safely marked `abandoned_superseded` so learner can initiate a fresh checkout cleanly.

#### Error Handling
- `422 VALIDATION_ERROR`: Unknown fields (e.g., `amountPoisha`), both `careerTrackId` and `careerTrackSlug` provided, or `acknowledgedTerms !== true`.
- `404 CAREER_TRACK_NOT_FOUND` / `ENROLLMENT_NOT_FOUND`.
- `409 ACTIVE_PASS_ALREADY_EXISTS`, `409 PENDING_PAYMENT_EXISTS`, `409 PAYMENT_UNDER_RISK_REVIEW`.
- `502 PAYMENT_GATEWAY_UNAVAILABLE` / `PAYMENT_GATEWAY_INIT_FAILED` (marks failed pending row cleanly so learner is never stuck).

#### Authorization and Data Integrity
- `POST /api/v1/payments/checkout` requires `requireAuth("learner")`, `paymentMutationLimiter`, and strict `enrollment.userId === req.user.id`.
- `FOR UPDATE` row lock prevents race conditions on simultaneous checkout requests.

#### Automated Testing Requirements
- Service & validation unit tests for `getPassPlans` (UUID vs slug vs both), price-tampering rejection, active-pass `409`, idempotent replay, and pending deduplication (expanded in Phase 13).

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. `GET /api/v1/payments/plans` supports `careerTrackId` or `careerTrackSlug` and returns live config pricing, 3-month duration, `isTestMode`, `benefits`, and policy disclosures.
2. `POST /api/v1/payments/checkout` defaults `provider` to `"sslcommerz"`, rejects client-supplied amounts, blocks overlapping active passes, and prevents duplicate pending rows.
3. All backend verification commands pass cleanly.

#### API Readiness for Future Frontend Integration
Delivers authoritative pricing, plan disclosures, and single-click hosted checkout initiation ready for future `SslCommerzCheckoutView` integration.

#### Definition of Done
- All tasks checked off, tests and build green, `pathvani-frontend` untouched, and `WORKFLOW.md` updated.

#### Next Phase Dependencies
Directly feeds Phase 04 (SSLCommerz v4 Hosted Checkout, Callbacks, IPN & Risk Verification).

---

### Phase 04 — SSLCommerz Hosted Checkout v4, Callbacks, IPN & Risk Verification

#### Objective
Harden the SSLCommerz Hosted Checkout v4 backend integration end-to-end: omit local payment-channel restriction (`multi_card_name`), redirect callbacks cleanly to `${FRONTEND_URL}/learner/subscription`, enforce strict IPN `verify_sign` MD5 validation (`400 INVALID_IPN_SIGNATURE` + `security` audit log), hold `risk_level >= 1` payments for mandatory manual Platform Admin review instead of auto-activating, add `POST /api/v1/payments/:id/risk-review`, allow empty-body `{}` live gateway reconciliation on `POST /api/v1/payments/:id/verify`, and enrich `SanitizedPaymentRecord`.

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phase 02, Phase 03

#### Existing Backend Implementation
- `src/modules/payment/providers/sslcommerz.provider.ts` calls `gwprocess/v4/api.php`, `validationserverAPI.php`, and `merchantTransIDvalidationAPI.php`, and implements `verifyIpnSignature`.
- `src/modules/payment/payment.service.ts` implements `handleSslCommerzCallback`, `handleSslCommerzIpn`, `verifyPayment`, `listMyPayments`, and `getPaymentById`.
- `src/modules/payment/payment.routes.ts` & `payment.controller.ts` mount callback, IPN, verify, `GET /me`, and `GET /:id`.

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- `pathvani-frontend/src/features/learner/subscription/screens/SubscriptionScreen.tsx`
- `pathvani-frontend/src/features/learner/subscription/screens/PaymentHistoryScreen.tsx`
- `pathvani-frontend/src/features/learner/subscription/components/TransactionDetailDrawer.tsx`

#### Identified Backend Gaps
1. `sslcommerz.provider.ts` sends `multi_card_name` when restricted, instead of allowing learners to select bKash/Nagad/Cards inside SSLCommerz Hosted Checkout.
2. `sslcommerz.provider.ts` currently returns `outcome: "completed"` and auto-activates even when `risk_level === "1"`.
3. `handleSslCommerzCallback` redirects to non-existent `${FRONTEND_URL}/payments/result?...` instead of `${FRONTEND_URL}/learner/subscription?paymentId=...&tranId=...&callbackStatus=...`.
4. `handleSslCommerzIpn` does not reject forged non-empty `verify_sign` with `400 INVALID_IPN_SIGNATURE` + `security` audit log.
5. `verifyPaymentSchema` defaults `outcome: "completed"`, breaking empty-body `{}` live gateway status reconciliation.
6. `SanitizedPaymentRecord` omits `paymentGateway`, `paymentMethod`, `activatedAt`, `expiresAt`, `cancelledByUser`, and `riskReviewRequired`.
7. No Admin endpoint exists to approve or reject a `payment_risk_review` hold.

#### Backend Files to Inspect
- `src/modules/payment/providers/sslcommerz.provider.ts`
- `src/modules/payment/providers/index.ts`
- `src/modules/payment/providers/sandbox.provider.ts`
- `src/modules/payment/payment.service.ts`
- `src/modules/payment/payment.validation.ts`
- `src/modules/payment/payment.types.ts`
- `src/modules/payment/payment.controller.ts`
- `src/modules/payment/payment.routes.ts`
- `src/db/schema/governance.ts`

#### Backend Files to Create
- None.

#### Backend Files to Modify
- `src/modules/payment/payment.types.ts` — Extend provider verification result types (`outcome: "completed" | "failed" | "pending" | "risk_hold"`, `riskLevel`, `riskTitle`, `paymentMethodLabel`, `bankTranId`, `valId`, `cardType`, `cancelledByUser`) and `SanitizedPaymentRecord` (`paymentGateway`, `paymentMethod`, `activatedAt`, `expiresAt`, `cancelledByUser`, `riskReviewRequired`, `riskTitle`, `planSnapshot`, `batchPlacement`).
- `src/modules/payment/providers/sslcommerz.provider.ts`:
  - Omit `multi_card_name` by default (`SSL_COMMERZ_RESTRICT_CHANNEL=false`) so all configured SSLCommerz payment channels appear on Hosted Checkout.
  - Enforce server-to-server validation (`validationserverAPI.php` & `merchantTransIDvalidationAPI.php`): require `status IN ('VALID', 'VALIDATED')`, exact `tran_id === payment.providerRef`, exact `currency === 'BDT'`, and exact integer poisha match (`Math.round(Number(currency_amount || amount) * 100) === payment.amountPoisha`); return `outcome: "failed"` (`AMOUNT_OR_CURRENCY_MISMATCH`) on mismatch.
  - Parse `Number(data.risk_level ?? 0)`: when `riskLevel >= 1`, return `outcome: "risk_hold"` (NEVER `"completed"`).
  - Extract safe human-readable `paymentMethodLabel` from `card_issuer`/`card_type` (e.g., `"bKash"`, `"Nagad"`, `"Visa"`, `"Mastercard"`) without storing raw PANs.
  - Tighten `verifyIpnSignature` using `crypto.timingSafeEqual`.
- `src/modules/payment/providers/sandbox.provider.ts` — Support `risk_hold` testing hook when triggered in tests; align return fields with updated types.
- `src/modules/payment/payment.service.ts`:
  - Add `holdPaymentForRiskReviewInTx(tx, payment, verification)` keeping `status = 'pending'`, setting `metadata.riskReviewRequired = true`, opening idempotent `review_requests` (`requestType: 'payment_risk_review'`), logging `audit_logs` (`payment.risk_hold`), and NEVER activating the pass.
  - Update `handleSslCommerzCallback`: validate server-to-server, set `cancelledByUser: true` on cancel callbacks, settle or hold idempotently under `FOR UPDATE`, redirect `302` to `${config.FRONTEND_URL}/learner/subscription?paymentId=${payment.id}&tranId=${encodeURIComponent(payment.providerRef)}&callbackStatus=${callbackStatus}` (`paid | pending | under_review | failed | cancelled | error`).
  - Update `handleSslCommerzIpn`: reject invalid non-empty `verify_sign` with `400 INVALID_IPN_SIGNATURE` + `security` audit log; validate server-to-server and settle/hold idempotently under `FOR UPDATE`.
  - Update `verifyPayment`: make `outcome` optional; when called with `{}` (or without forcing a sandbox outcome), reconcile live against SSLCommerz (`val_id` or `merchantTransIDvalidationAPI.php`), respecting ownership (`payment.userId === userId`) and `riskReviewRequired` holds.
  - Add `reviewRiskHeldPayment(adminUserId, paymentId, { decision, resolutionNote })` behind `FOR UPDATE` locks (approve → atomic pass activation + batch placement; reject → mark `failed`; update `review_requests` + `audit_logs`).
  - Enrich `sanitizePayment` across `listMyPayments`, `getPaymentById`, `verifyPayment`, and `requestRefund` (zero credentials, tokens, or raw PII).
- `src/modules/payment/payment.validation.ts`, `payment.controller.ts`, `payment.routes.ts` — Make `verifyPaymentSchema.outcome` optional, add `reviewRiskPaymentSchema`, and mount `POST /api/v1/payments/:id/risk-review` (`requireAuth("platform_admin")`).

#### Database Requirements
- Uses `'payment_risk_review'` enum on `review_requests` (Phase 02).
- Uses transactional `FOR UPDATE` row locks on `payments`, `enrollments`, and `review_requests`.

#### API Contract Requirements
- `GET/POST /api/v1/payments/sslcommerz/callback` (`EXISTING — UPDATE`, Section 11.2 #6)
- `POST /api/v1/payments/sslcommerz/ipn` (`EXISTING — UPDATE`, Section 11.2 #7)
- `POST /api/v1/payments/:id/verify` (`EXISTING — UPDATE`, Section 11.2 #8)
- `POST /api/v1/payments/:id/risk-review` (`NEW`, Platform Admin, Section 11.2 #9)
- `GET /api/v1/payments/me` & `GET /api/v1/payments/:id` (`EXISTING — UPDATE`, Section 11.2 #11)

#### Business Rules
1. Redirect query parameters NEVER activate a pass—only server-to-server SSLCommerz verification settles payment.
2. Exact `tran_id`, `currency`, and integer `amountPoisha` match is mandatory.
3. `risk_level >= 1` ALWAYS holds fulfillment until Platform Admin approval.
4. Out-of-order / duplicate callbacks & IPNs settle cleanly at most once.
5. `SSL_COMMERZ_STORE_ID` and `SSL_COMMERZ_STORE_PASSWORD` never leave backend memory/config and are never logged.

#### Implementation Tasks
- [x] Update provider verification and sanitized payment types in `src/modules/payment/payment.types.ts` (and `providers/index.ts`).
- [x] Update `src/modules/payment/providers/sslcommerz.provider.ts` to omit default `multi_card_name`, enforce exact `tran_id`/`currency`/`amountPoisha` checks, return `risk_hold` on `risk_level >= 1`, extract safe `paymentMethodLabel`, and verify `verify_sign` timing-safely.
- [x] Implement `holdPaymentForRiskReviewInTx` and `reviewRiskHeldPayment` in `src/modules/payment/payment.service.ts`.
- [x] Update `handleSslCommerzCallback` redirect URL to `${config.FRONTEND_URL}/learner/subscription?paymentId=...&tranId=...&callbackStatus=...` and mark `cancelledByUser: true` on cancellation.
- [x] Update `handleSslCommerzIpn` to reject invalid non-empty `verify_sign` (`400 INVALID_IPN_SIGNATURE` + `security` audit log) and settle idempotently.
- [x] Update `verifyPaymentSchema` (make `outcome` optional) and `verifyPayment` for live empty-body `{}` reconciliation.
- [x] Update `sanitizePayment` to expose `paymentGateway`, `paymentMethod`, `activatedAt`, `expiresAt`, `cancelledByUser`, `riskReviewRequired`, `riskTitle`, `planSnapshot`, and `batchPlacement`.
- [x] Mount `POST /api/v1/payments/:id/risk-review` behind `requireAuth("platform_admin")`.

#### Phase 04 Verification Results
- `npm run lint:check`: PASS (0 warnings, 0 errors across 141 files)
- `npm run format:check`: PASS (141 files)
- `npx tsc --noEmit`: PASS
- `npm test`: PASS (38/38 tests passing including new `sslcommerz-provider.test.ts` and IPN/callback/risk-review endpoint tests)
- `npm run build`: PASS (`dist/` emitted cleanly)

#### Edge Cases
- IPN completes 500 ms before browser hits callback → callback sees `completed` under `FOR UPDATE`, performs no duplicate activation/batch work, and redirects with `callbackStatus=paid`.
- Browser closed on gateway before callback → learner later calls `POST /api/v1/payments/:id/verify` (`{}`), which queries `merchantTransIDvalidationAPI.php` and settles cleanly.
- Amount differs by 1 poisha → marks `failed`, logs `security` audit record, never activates.
- Duplicate IPN received 3 times → returns `200` idempotently with zero side effects.

#### Error Handling
- `400 INVALID_IPN_SIGNATURE`, `403 PAYMENT_ACCESS_DENIED`, `404 PAYMENT_NOT_FOUND`, `409 PAYMENT_NOT_RISK_HELD`, `502 PAYMENT_VALIDATION_UNAVAILABLE` (leaves payment `pending` for retry/reconciliation).

#### Authorization and Data Integrity
- Learner payment inspection/verification checks `payment.userId === req.user.id`.
- Risk review endpoint restricted strictly to `platform_admin`.
- Audit logs record every settlement, risk hold, admin decision, and invalid IPN signature without leaking secrets.

#### Automated Testing Requirements
- Mocked-HTTP unit/service tests (`mock.method(globalThis, "fetch")`) covering callback + IPN in both orders, forged `verify_sign` (`400`), amount mismatch, `risk_level = 1` hold + Admin approve/reject, cancel callback, and empty-body `/verify` reconciliation (full suite in Phase 13; live Sandbox verification in Phase 14).

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. Hosted checkout sends no channel lock and returns `GatewayPageURL`.
2. Callback redirects to `/learner/subscription` with standardized `callbackStatus`.
3. Invalid IPN signatures return `400` + `security` audit log; `risk_level >= 1` holds cleanly without activating.
4. `POST /api/v1/payments/:id/verify` reconciles live on empty `{}` body, and `SanitizedPaymentRecord` includes all required receipt fields.

#### API Readiness for Future Frontend Integration
Fully satisfies the finalized `/learner/subscription` callback/recovery flow and `/learner/account/payments` history & receipt drawer contracts without exposing gateway secrets.

#### Definition of Done
- All tasks checked off, tests and build green, `pathvani-frontend` untouched, and `WORKFLOW.md` updated.

#### Next Phase Dependencies
Directly feeds Phase 05 (Subscription Lifecycle), Phase 12 (Pending Payment Reconciliation Job), and Phase 14 (External Sandbox Validation).

---

### Phase 05 — Subscription Lifecycle, 3-Calendar-Month Expiry, Refunds & Repurchase

#### Objective
Align subscription activation, expiry, remaining-day calculation, lazy expiry transitions, refund-request verification, repurchase after expiry, and the enriched `GET /api/v1/payments/enrollments/:enrollmentId/subscription` API with the confirmed **3-calendar-month `Asia/Dhaka`** business rules while preserving diagnostic results, Score Ledger history, valid Readiness Passports, and independently eligible Verified Jobs access upon expiry.

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phase 02, Phase 04

#### Existing Backend Implementation
- `src/modules/payment/payment.service.ts` implements `settlePassPurchaseAtomically`, `getEnrollmentSubscriptionStatus`, `syncExpiredEnrollmentPasses`, `requestRefund`, `processRefund`, and `grantAdminExtension`.
- `src/modules/payment/payment.routes.ts` mounts `GET /api/v1/payments/enrollments/:enrollmentId/subscription`, `POST /api/v1/payments/:id/refund-request`, and `POST /api/v1/payments/enrollments/:enrollmentId/extend`.

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- `pathvani-frontend/src/features/learner/subscription/components/PaymentSuccessView.tsx`
- `pathvani-frontend/src/features/learner/subscription/components/SubscriptionSummaryView.tsx`
- `pathvani-frontend/src/features/learner/subscription/components/RefundRequestSection.tsx`
- `pathvani-frontend/src/features/learner/overview/components/ExpiredLearnerOverview.tsx`

#### Identified Backend Gaps
1. Settlement computes `passExpiresAt = startedAt + durationDays * 86_400_000` (fixed 90 days) instead of `addCalendarMonthsInDhaka(startedAt, durationMonths)`.
2. `getEnrollmentSubscriptionStatus` omits `pendingPayment`, `latestCompletedPayment`, `batch`, enriched `activePlanOffer`, `serviceConditions`, `refundPolicyDisclosure`, `canPurchaseNewPass`, `canRepurchasePass`, and `Asia/Dhaka` `daysRemaining`.
3. `getEnrollmentSubscriptionStatus` does not lazily sync an already-elapsed `passExpiresAt <= now` enrollment between hourly job runs.
4. Receipt `activatedAt` and `expiresAt` granted by each transaction must be persisted inside `payments.metadata` at settlement time so historical receipts stay accurate even after later repurchases.

#### Backend Files to Inspect
- `src/modules/payment/payment.service.ts`
- `src/modules/payment/payment.types.ts`
- `src/modules/payment/payment.controller.ts`
- `src/modules/payment/payment.routes.ts`
- `src/utils/dhaka-date.ts`
- `src/modules/scoring/scoring.service.ts`

#### Backend Files to Create
- None.

#### Backend Files to Modify
- `src/modules/payment/payment.types.ts` — Enrich `EnrollmentSubscriptionStatus` DTO with `pendingPayment`, `latestCompletedPayment`, `batch`, `daysRemaining`, `canPurchaseNewPass`, `canRepurchasePass`, `activePlanOffer`, `serviceConditions`, `refundPolicyDisclosure`, and `preservedOnExpiry` (`diagnosticResultsAvailable`, `scoreHistoryPreserved`, `validPassportsPreserved`, `verifiedJobsEligible`).
- `src/modules/payment/payment.service.ts`:
  - Replace fixed `+ 90 days` math in settlement with `addCalendarMonthsInDhaka(startedAt, durationMonths)` (default `3`), saving `activatedAt` and `expiresAt` into `payments.metadata`.
  - Allow `syncExpiredEnrollmentPasses` to accept an optional `enrollmentId` filter (single-enrollment lazy sync) while preserving batch-sweep mode for Phase 12's hourly job; verify expiry ONLY transitions `enrollments.status = 'expired'` and NEVER deletes/truncates `diagnostic_reports`, `score_ledger`, `achievements`, `readiness_passports`, or `payments`, and preserves eligible Verified Jobs access (Doc §7.17).
  - Update `getEnrollmentSubscriptionStatus`: run lazy single-enrollment expiry sync if `passExpiresAt <= now`, compute `daysRemaining` via `computeRemainingDaysInDhaka`, and attach `pendingPayment`, `latestCompletedPayment`, `batch`, enriched `activePlanOffer`, `serviceConditions`, `refundPolicyDisclosure`, and `preservedOnExpiry`.
  - Verify repurchase (`expired` → `active`) sets fresh `passStartedAt` and `passExpiresAt = addCalendarMonthsInDhaka(now, durationMonths)` without erasing prior history.
  - Verify `requestRefund` enforces ownership, `status === 'completed'`, `< refundCutoffCompletedProInterviews` (default 3) OR `serviceFailureClaim: true`, single open refund request per payment, and writes `audit_logs`.
  - Verify `grantAdminExtension` extends from `max(currentPassExpiresAt, now)` and reactivates expired enrollments with audit logging.

#### Database Requirements
- Uses existing `enrollments`, `payments`, `batches`, `mock_interviews`, `readiness_passports`, `configurations`, and `audit_logs`. No additional DDL beyond Phase 02.

#### API Contract Requirements
- `GET /api/v1/payments/enrollments/:enrollmentId/subscription` (`EXISTING — UPDATE`, Section 11.2 #10)
- `POST /api/v1/payments/:id/refund-request` (`EXISTING — UPDATE`, Section 11.2 #11)
- `POST /api/v1/payments/enrollments/:enrollmentId/extend` (`EXISTING — REUSE`, verified audit & reactivation)

#### Business Rules
1. Pass validity is exactly **3 calendar months** in `Asia/Dhaka` with month-end clamping (`Jan 31 → Apr 30`, `Nov 30 → Feb 28/29`).
2. `canPurchaseNewPass = (accessTier === 'free' && !pendingPayment)`; `canRepurchasePass = (isPassExpired && !pendingPayment)`; active pass blocks repurchase (`409 ACTIVE_PASS_ALREADY_EXISTS`).
3. Expiry permanently preserves diagnostic results, Score Ledger, achievements, valid Readiness Passports, and independently eligible Verified Jobs access.
4. Pauses NEVER modify `passExpiresAt`.

#### Implementation Tasks
- [x] Replace fixed 90-day expiry calculation in `src/modules/payment/payment.service.ts` with `addCalendarMonthsInDhaka(startedAt, durationMonths)` and persist receipt `activatedAt`/`expiresAt` inside `payments.metadata`.
- [x] Enrich `EnrollmentSubscriptionStatus` in `src/modules/payment/payment.types.ts` with all required fields.
- [x] Update `syncExpiredEnrollmentPasses` to support optional single-enrollment lazy sync while preserving Doc §7.17 records & Verified Jobs eligibility.
- [x] Update `getEnrollmentSubscriptionStatus` to run lazy expiry sync, compute `Asia/Dhaka` `daysRemaining`, and return `pendingPayment`, `latestCompletedPayment`, `batch`, `activePlanOffer`, disclosures, and `preservedOnExpiry`.
- [x] Verify repurchase flow (`expired -> active`), refund request cutoff (`< 3` completed pro interviews or `serviceFailureClaim`), and Admin extension behavior.

#### Phase 05 Verification Results
- `npm run lint:check`: PASS (0 warnings, 0 errors across 141 files)
- `npm run format:check`: PASS (141 files)
- `npx tsc --noEmit`: PASS
- `npm test`: PASS (38/38 tests passing)
- `npm run build`: PASS (`dist/` emitted cleanly)

#### Edge Cases
- Pass expires at `2026-07-31 23:59:59+06:00`; API read at `2026-08-01 00:00:05+06:00` before hourly job → lazy sync immediately transitions enrollment to `expired` and sets `canRepurchasePass: true`.
- Learner with Readiness Score 96 (above configured Verified Jobs threshold) lets pass expire → `preservedOnExpiry.verifiedJobsEligible` stays `true` while paid Sprint mutations lock (`403 PASS_EXPIRED`).
- Learner with 3 completed pro interviews requests standard refund (`serviceFailureClaim: false`) → rejected with `409` and stable error code.

#### Error Handling
- `403 ENROLLMENT_ACCESS_DENIED` / `PAYMENT_ACCESS_DENIED`, `409 ACTIVE_PASS_ALREADY_EXISTS`, `409 REFUND_INELIGIBLE` / `REFUND_INTERVIEW_LIMIT_REACHED` / `REFUND_ALREADY_REQUESTED`.

#### Authorization and Data Integrity
- Enforces `requireEnrollment` ownership on subscription reads and `payment.userId === req.user.id` on refund requests.
- `score_ledger` and `audit_logs` remain strictly append-only across expiry, refund, extension, and repurchase.

#### Automated Testing Requirements
- Tests for 3-calendar-month clamping (Jan 31 → Apr 30, leap-year Feb 29), lazy expiry, Doc §7.17 preservation, repurchase reactivation, double-purchase block, and refund cutoff (Phase 13).

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. Verified settlement sets `passExpiresAt` via exact 3-calendar-month `Asia/Dhaka` arithmetic and persists receipt dates.
2. `GET /api/v1/payments/enrollments/:enrollmentId/subscription` returns complete subscription state, pending payment, latest receipt, batch summary, active plan offer, and disclosures.
3. Expiry preserves diagnostic results, Score Ledger, valid Passports, and eligible Verified Jobs while enabling clean repurchase.

#### API Readiness for Future Frontend Integration
Supplies 100% of the authoritative data needed by `PaymentSuccessView`, `SubscriptionSummaryView`, `RefundRequestSection`, `LearnerShell`, and `ExpiredLearnerOverview`.

#### Definition of Done
- All tasks checked off, tests and build green, `pathvani-frontend` untouched, and `WORKFLOW.md` updated.

#### Next Phase Dependencies
Unlocks Phase 06 (Batch Assignment), Phase 07 (Sprint Preferences), and Phase 12 (Expiry Sync Job).

---

### Phase 06 — Concurrency-Safe Automatic Batch Assignment & Learner Batch API

#### Objective
Make automatic post-payment Batch placement 100% concurrency-safe under simultaneous activations (preventing duplicate auto-created overflow batches and capacity over-allocation), persist `enrollments.batch_joined_at`, align auto-created Batch `endDate` to 3 calendar months, and expose privacy-preserving learner Batch endpoints (`GET /api/v1/batches/enrollments/:enrollmentId` and `GET /api/v1/batches/me`) with zero peer PII.

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phase 02, Phase 05

#### Existing Backend Implementation
- `src/db/schema/batch.ts` defines `batches` (`code`, `name`, `capacity` default `60`, `status: open | full | active | completed | archived`, `startDate`, `endDate`, `createdBy`). Active headcount is derived via `COUNT(enrollments WHERE batch_id = batch.id)`.
- `src/modules/batch/batch.service.ts` implements `runAutoPlacementInTx` (invoked inside payment settlement) and Admin CRUD.
- `src/modules/batch/batch.routes.ts` exposes `platform_admin`-only batch routes.

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- `pathvani-frontend/src/features/learner/subscription/screens/MyBatchScreen.tsx`
- `pathvani-frontend/src/features/learner/subscription/components/PaymentSuccessView.tsx`
- `pathvani-frontend/src/features/learner/overview/components/NewlyActivatedPaidOverview.tsx`

#### Identified Backend Gaps
1. No learner-facing Batch endpoint exists (`GET /api/v1/batches/enrollments/:enrollmentId` and `/me` are missing).
2. Concurrent activations when 0 open batches exist lock 0 rows under `FOR UPDATE`, allowing competing transactions to auto-create duplicate overflow batches.
3. `enrollments.batch_joined_at` is not populated during placement.
4. Auto-created batch `endDate` uses fixed `+ 90 days` instead of `addCalendarMonthsInDhaka(now, 3)`.

#### Backend Files to Inspect
- `src/modules/batch/batch.service.ts`
- `src/modules/batch/batch.controller.ts`
- `src/modules/batch/batch.routes.ts`
- `src/modules/batch/batch.validation.ts`
- `src/db/schema/batch.ts`
- `src/modules/payment/payment.service.ts`

#### Backend Files to Create
- None.

#### Backend Files to Modify
- `src/modules/batch/batch.service.ts`:
  - Export `LearnerBatchView` (`id`, `code`, `name`, `careerTrackId`, `careerTrackSlug`, `careerTrackName`, `status`, `capacity`, `enrolledCount`, `remainingCapacity`, `startDate`, `endDate`, `joinedAt`, `cycleDurationDays`, `squadRoomAvailable: false`).
  - Acquire parameterized PostgreSQL advisory lock `SELECT pg_advisory_xact_lock(hashtext('batch_auto_place:' || ${careerTrackId}))` at the start of `runAutoPlacementInTx`.
  - Check idempotency first: if `enrollment.batchId` already references a batch for the same `careerTrackId` with status in `['open', 'full', 'active']`, return `{ alreadyPlaced: true }` cleanly.
  - Lock earliest `'open'` batch (`ORDER BY start_date ASC, created_at ASC FOR UPDATE`), compute live `COUNT(enrollments)`, self-heal stale full batches to `'full'`, auto-create a new `'open'` batch (`capacity = 60` from config, `startDate = todayDhaka`, `endDate = getDhakaDateString(addCalendarMonthsInDhaka(now, 3))`, `createdBy = null`) if none has capacity, update `enrollments.batchId` & `enrollments.batchJoinedAt = now`, transition batch to `'full'` when `enrolledCount + 1 >= capacity`, and write `audit_logs` (`batch.learner_placed`).
  - Add `getLearnerBatchForEnrollment(userId, enrollmentId)` and `getLearnerActiveBatch(userId)` returning zero-PII `LearnerBatchView | null`.
- `src/modules/batch/batch.validation.ts` — Add `enrollmentBatchParamsSchema`.
- `src/modules/batch/batch.controller.ts` & `batch.routes.ts` — Mount `GET /api/v1/batches/me` (BEFORE `/:batchId`!) and `GET /api/v1/batches/enrollments/:enrollmentId` (`requireAuth`, `requireEnrollment({ allowAdmin: true })`).

#### Database Requirements
- Uses `enrollments.batch_joined_at` (Phase 02) and parameterized Drizzle `sql` for `pg_advisory_xact_lock`.

#### API Contract Requirements
- `GET /api/v1/batches/enrollments/:enrollmentId` (`NEW`, Section 11.3 #12)
- `GET /api/v1/batches/me` (`NEW`, active-enrollment alias, Section 11.3 #12)
- Internal `batchService.runAutoPlacementInTx` called atomically inside payment settlement.

#### Business Rules
1. Placement is automatic on verified 3-Month Pass activation; learners never select a batch.
2. Batch MUST match `enrollment.careerTrackId`, and live `COUNT(enrollments)` MUST NEVER exceed `batches.capacity`.
3. Concurrent activations serialize per `careerTrackId` via `pg_advisory_xact_lock`.
4. Learner Batch API MUST expose zero peer PII (no peer names, emails, scores, or rankings) and `squadRoomAvailable: false`.

#### Implementation Tasks
- [x] Export `LearnerBatchView` in `src/modules/batch/batch.service.ts`.
- [x] Add parameterized `pg_advisory_xact_lock`, idempotency guard, stale-full self-healing, +3-calendar-month `endDate`, `batchJoinedAt = now`, and `audit_logs` to `runAutoPlacementInTx`.
- [x] Implement `getLearnerBatchForEnrollment` and `getLearnerActiveBatch` returning zero-PII `LearnerBatchView | null`.
- [x] Add `enrollmentBatchParamsSchema` in `src/modules/batch/batch.validation.ts`.
- [x] Mount `GET /api/v1/batches/me` (before `/:batchId`) and `GET /api/v1/batches/enrollments/:enrollmentId` in `batch.controller.ts` & `batch.routes.ts`.
- [x] Verify payment settlement embeds the resulting `batchPlacement` & `batch` summary for receipt and subscription endpoints.

#### Phase 06 Verification Results
- `npm run lint:check`: PASS (0 warnings, 0 errors across 141 files)
- `npm run format:check`: PASS (141 files)
- `npx tsc --noEmit`: PASS
- `npm test`: PASS (38/38 tests passing)
- `npm run build`: PASS (`dist/` emitted cleanly)

#### Edge Cases
- Batch at `59/60` with 2 simultaneous verified payments → advisory lock assigns Learner A to slot `60/60` (`status = 'full'`) and auto-creates Batch B02 (`1/60`, `status = 'open'`) for Learner B.
- Expired learner repurchases after previous batch became `'completed'`/`'archived'` → placed cleanly into a new `'open'` batch with updated `batchJoinedAt`.
- Unplaced free learner calls `GET /api/v1/batches/me` → returns `200 OK` with `{ batch: null }`.

#### Error Handling
- `401 UNAUTHENTICATED`, `403 ENROLLMENT_ACCESS_DENIED` on cross-learner `enrollmentId`, `404 ENROLLMENT_NOT_FOUND`.

#### Authorization and Data Integrity
- Enforces `requireEnrollment` ownership isolation; zero peer PII exposed.
- Per-track transaction-scoped `pg_advisory_xact_lock` automatically releases on commit/rollback (zero leaked locks).

#### Automated Testing Requirements
- Service & concurrency tests for capacity boundary `59/60 → 60/60 + new batch`, idempotent re-runs, zero-PII response shape, and cross-learner `403` (Phase 13).

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. Concurrent activations never exceed batch capacity or create duplicate overflow batches.
2. `enrollments.batch_joined_at` is persisted and auto-batch `endDate` uses 3 calendar months.
3. Both learner Batch endpoints return `LearnerBatchView | null` with zero peer PII and enforce `403` across users.

#### API Readiness for Future Frontend Integration
Directly powers `MyBatchScreen`, `PaymentSuccessView`, `NewlyActivatedPaidOverview`, and batch data inside `GET /api/v1/learner/journey`.

#### Definition of Done
- All tasks checked off, tests and build green, `pathvani-frontend` untouched, and `WORKFLOW.md` updated.

#### Next Phase Dependencies
Enriches `journey` and `subscription` batch summaries; feeds Phase 13 testing.

---

### Phase 07 — Sprint Setup Preferences & Availability Validation Backend

#### Objective
Deliver validated persistence and retrieval of full Sprint Setup preparation preferences—selected weekdays (`preferredStudyDays` ISO `1..7`), derived `restDays`, daily duration (`dailyMinutes` `10–240`), per-day duration overrides (`dailyMinuteOverrides`), pace (`preferredPace`: `relaxed | standard | intensive`), preparation goal (`balanced | fundamentals | problem_solving | interview_performance | upcoming_interview`), optional non-past `upcomingInterviewDate`, and computed `totalWeeklyMinutes`—stored inside `enrollments.intake_profile` without breaking existing onboarding intake profiles.

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phase 02, Phase 05

#### Existing Backend Implementation
- `src/db/schema/enrollment.ts` already defines `intakeProfileJsonSchema` with `weeklyStudyDays`, `preferredStudyDays` (ISO `1..7`), and `preferredPace` (`relaxed | standard | intensive`).
- `src/modules/sprint/sprint.routes.ts` mounts enrollment-scoped Sprint endpoints with `requireAuth`, `sprintMutationLimiter`, and `requireEnrollment`.

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- `pathvani-frontend/src/features/learner/sprint/components/SprintSetupView.tsx`
- `pathvani-frontend/src/features/learner/sprint/components/SprintPreferencesFields.tsx`
- `pathvani-frontend/src/features/learner/sprint/lib/sprint-schedule.ts`

#### Identified Backend Gaps
1. No `GET /api/v1/sprints/enrollments/:enrollmentId/preferences` or `PUT /api/v1/sprints/enrollments/:enrollmentId/preferences` endpoints exist.
2. Sprint validation lacks strict checks for `dailyMinutes` (`10..240`), `dailyMinuteOverrides` keys restricted to `preferredStudyDays`, `preparationGoal`, and `upcomingInterviewDate >= todayDhaka`.
3. `learner-journey.service.ts` needs to incorporate `enrollments.sprint_setup_completed_at` (added in Phase 02) into `sprintSummary.setupCompleted`.

#### Backend Files to Inspect
- `src/db/schema/enrollment.ts`
- `src/modules/enrollment/enrollment.validation.ts`
- `src/modules/enrollment/learner-journey.service.ts`
- `src/modules/sprint/sprint.validation.ts`
- `src/modules/sprint/sprint.types.ts`
- `src/modules/sprint/sprint.service.ts`
- `src/modules/sprint/sprint.controller.ts`
- `src/modules/sprint/sprint.routes.ts`

#### Backend Files to Create
- `src/modules/sprint/sprint-preferences.helper.ts` — Pure helper normalizing legacy `intake_profile` JSONB into `SprintPreferencesDto`, deriving `restDays` (`[1..7] - preferredStudyDays`), computing exact `totalWeeklyMinutes` (`sum(overrides[String(d)] ?? dailyMinutes)`), and syncing `weeklyStudyDays = preferredStudyDays.length`.

#### Backend Files to Modify
- `src/modules/sprint/sprint.types.ts` — Add `IsoWeekdayNumber` (`1..7`), `SprintPace` (`"relaxed" | "standard" | "intensive"`), `PreparationGoal` (`"balanced" | "fundamentals" | "problem_solving" | "interview_performance" | "upcoming_interview"`), `SprintPreferencesDto`, and `UpdateSprintPreferencesInput`.
- `src/modules/sprint/sprint.validation.ts` — Add `sprintPreferencesBodySchema` (`.strict()` + `.superRefine()`) validating unique `preferredStudyDays` (`1..7`), `dailyMinutes` (`10..240`), `dailyMinuteOverrides` keys subset of `preferredStudyDays` and values `10..240`, `preferredPace`, `preparationGoal`, and `upcomingInterviewDate >= getDhakaDateString(new Date())`.
- `src/modules/sprint/sprint.service.ts` — Implement `getSprintPreferences(userId, enrollmentId)` and `upsertSprintPreferences(userId, enrollmentId, input)` merging safely into `enrollments.intake_profile` (preserving existing onboarding keys like `institution`, `experience`, `technicalSkills`) inside a transaction and writing `audit_logs` (`sprint.preferences_updated`).
- `src/modules/sprint/sprint.controller.ts` & `sprint.routes.ts` — Mount `GET` (`allowAdmin: true`) and `PUT` (`requiredTier: "paid_pass", allowExpiredEnrollment: false`, `sprintMutationLimiter`) on `/api/v1/sprints/enrollments/:enrollmentId/preferences`.
- `src/modules/enrollment/learner-journey.service.ts` — Update `sprintSummary.setupCompleted` to `Boolean(enrollment.sprintSetupCompletedAt) || sprintDaysCount > 0`.

#### Database Requirements
- Uses extended `enrollments.intake_profile` and `enrollments.sprint_setup_completed_at` from Phase 02.
- Merges Sprint keys non-destructively into existing `intake_profile` JSONB.

#### API Contract Requirements
- `GET /api/v1/sprints/enrollments/:enrollmentId/preferences` (`NEW`, Section 11.4 #13)
- `PUT /api/v1/sprints/enrollments/:enrollmentId/preferences` (`NEW`, Section 11.4 #13)

#### Business Rules
1. `preferredStudyDays`: 1–7 unique ISO weekdays (`1=Monday .. 7=Sunday`); `restDays` derived automatically.
2. `dailyMinutes`: integer `10..240`; `dailyMinuteOverrides` keys MUST belong to `preferredStudyDays` and values `10..240`.
3. `totalWeeklyMinutes` computed deterministically from overrides + default `dailyMinutes`.
4. `upcomingInterviewDate`: nullable `YYYY-MM-DD`; when non-null, MUST be `>= todayDhaka`.
5. Paid-pass gating enforced server-side on `PUT`; read-only `GET` permitted for owners & admins.

#### Implementation Tasks
- [x] Create `src/modules/sprint/sprint-preferences.helper.ts` with legacy normalization, `restDays`, `weeklyStudyDays`, and `totalWeeklyMinutes` math.
- [x] Add Sprint preference types in `src/modules/sprint/sprint.types.ts` and `sprintPreferencesBodySchema` in `src/modules/sprint/sprint.validation.ts`.
- [x] Implement `getSprintPreferences` and `upsertSprintPreferences` in `src/modules/sprint/sprint.service.ts` with safe JSONB merge and `audit_logs`.
- [x] Mount `GET` and `PUT /api/v1/sprints/enrollments/:enrollmentId/preferences` in `sprint.controller.ts` and `sprint.routes.ts`.
- [x] Update `learner-journey.service.ts` `sprintSummary.setupCompleted` check to use `enrollments.sprintSetupCompletedAt`.
- [x] Verify existing `src/modules/enrollment/enrollment.validation.ts` intake onboarding compatibility.

#### Phase 07 Verification Results
- `npm run db:check`: PASS (`Everything's fine`)
- `npm run lint:check`: PASS (0 warnings, 0 errors across 143 files)
- `npm run format:check`: PASS (143 files)
- `npx tsc --noEmit`: PASS
- `npm test`: PASS (42/42 tests passing including 4 new `sprint-preferences.test.ts` suites)
- `npm run build`: PASS (`dist/` emitted cleanly)
- `git -C pathvani-frontend status --short`: EMPTY (strictly read-only, zero changes)

#### Edge Cases
- Legacy `intake_profile` has `weeklyStudyDays: 5` without `preferredStudyDays`/`dailyMinutes` → normalizes cleanly to default `[1, 2, 3, 4, 5]`, `dailyMinutes: 45`, `dailyMinuteOverrides: {}`.
- All 7 weekdays selected → `restDays: []` valid.
- `upcomingInterviewDate === todayDhaka` → valid (`>= todayDhaka`); yesterday → rejected (`422`).
- `upcomingInterviewDate: null` → clears stored interview date without touching other preferences.

#### Error Handling
- `422 VALIDATION_ERROR` with exact `details[{ path, message }]` on empty days, unselected-day override, out-of-range minutes, invalid enum, or past interview date.
- `403 PAID_PASS_REQUIRED` / `403 PASS_EXPIRED` on `PUT` for free/expired learners.
- `403 ENROLLMENT_ACCESS_DENIED` on cross-learner access.

#### Authorization and Data Integrity
- Enforces `requireAuth` + `requireEnrollment` ownership and `paid_pass` gating on `PUT`.
- Never overwrites unrelated onboarding keys stored inside `enrollments.intake_profile`.

#### Automated Testing Requirements
- Unit tests for `sprint-preferences.helper.ts` and `sprintPreferencesBodySchema` covering presets, custom minutes, invalid override day, past interview date, legacy normalization, and paid-tier gating (Phase 13).

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. `GET` and `PUT /api/v1/sprints/enrollments/:enrollmentId/preferences` validate, persist, and retrieve full Sprint preferences while preserving existing onboarding intake fields.
2. `totalWeeklyMinutes` and `restDays` match per-day overrides deterministically.
3. Unpaid/expired and cross-user mutation requests are rejected server-side (`403`).

#### API Readiness for Future Frontend Integration
Completely supports State 01 (`SprintSetupView`) preference persistence and prefill without modifying any frontend files.

#### Definition of Done
- All tasks checked off, tests and build green, `pathvani-frontend` untouched, and `WORKFLOW.md` updated.

#### Next Phase Dependencies
Directly feeds Phase 08 (Sprint Generation) and Phase 10 (Schedule Editing).


---

### Phase 08 — Hybrid AI & Deterministic Personalized Sprint Generation Backend

#### Objective
Upgrade `POST /api/v1/sprints/enrollments/:enrollmentId/generate` to combine persisted diagnostic results (`diagnostic_reports`), active `role_knowledge_packs` RAG via AI Gateway (`sprint_plan_recommendations` with strict Zod output and PII sanitization), and deterministic server-side time-budgeted scheduling; track full generation lifecycles in `sprint_generations` with database-enforced concurrency/idempotency locks; expose `GET .../generations/latest` and `GET .../generations/:generationId` for status recovery; and mark `enrollments.sprint_setup_completed_at` upon first completion.

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phase 02, Phase 07

#### Existing Backend Implementation
- `src/modules/sprint/sprint-planner.service.ts` currently generates a 7-day plan reading legacy `missionAttempts.aiEvaluation` without daily minute budgets, AI Gateway workflow, or `sprint_generations` tracking.
- `src/modules/ai-gateway/ai-gateway.service.ts`, `prompts/registry.ts`, `ai-gateway.validation.ts`, and `src/lib/ai/pii-sanitizer.ts` enforce Redis quotas, Role Knowledge Pack RAG, PII redaction, Zod schema validation, and fallback handling.
- `src/modules/sprint/sprint.routes.ts` mounts `POST /api/v1/sprints/enrollments/:enrollmentId/generate`.

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- `pathvani-frontend/src/features/learner/sprint/screens/SprintPlannerScreen.tsx`
- `pathvani-frontend/src/features/learner/sprint/components/SprintSetupView.tsx`
- `pathvani-frontend/src/features/learner/sprint/components/SprintGeneratingView.tsx`

#### Identified Backend Gaps
1. `sprint-planner.service.ts` reads legacy `aiEvaluation` instead of persisted `diagnostic_reports` and fails to exclude `not_assessed` areas from weaknesses.
2. Planner ignores `dailyMinutes` and `dailyMinuteOverrides` minute caps, prerequisite ordering, and honest `availableInCurrentPhase` + `destinationRef` metadata.
3. No `sprint_plan_recommendations` AI Gateway workflow or Zod schema exists, and no `packId`/`packVersion` provenance is persisted on generated Sprints.
4. No `sprint_generations` lifecycle persistence, duplicate in-flight lock (`409 SPRINT_GENERATION_IN_PROGRESS`), `idempotencyKey` replay, or `GET .../generations/latest` & `/:generationId` endpoints exist.
5. `generateSprintBodySchema` does not accept inline Sprint Setup preferences or enforce `409 DIAGNOSTIC_REQUIRED`.

#### Backend Files to Inspect
- `src/modules/sprint/sprint-planner.service.ts`
- `src/modules/sprint/sprint.service.ts`
- `src/modules/sprint/sprint.validation.ts`
- `src/modules/sprint/sprint.types.ts`
- `src/modules/sprint/sprint.controller.ts`
- `src/modules/sprint/sprint.routes.ts`
- `src/modules/ai-gateway/ai-gateway.service.ts`
- `src/modules/ai-gateway/ai-gateway.validation.ts`
- `src/modules/ai-gateway/prompts/registry.ts`
- `src/lib/ai/pii-sanitizer.ts`
- `src/db/schema/diagnose.ts`
- `src/db/schema/quest-mission.ts`
- `src/db/schema/sprint.ts`

#### Backend Files to Create
- `src/modules/sprint/sprint-scheduler.helper.ts` — Pure deterministic time-budgeted weekly scheduler (takes assessed weak skills, unassessed skills, prerequisite graph, Career Track approved `quest_missions`, per-day minute budgets, `todayDhaka`, rest days, overlapping `sprint_pauses`, pace, goal, and optional AI recommendations → produces validated 7-day Monday–Sunday `sprint_days` schedule + `whyThisSprint` rationale).

#### Backend Files to Modify
- `src/modules/ai-gateway/ai-gateway.validation.ts` & `prompts/registry.ts` — Register workflow `sprint_plan_recommendations` (`promptVersion: "1.0.0"`, `tier: "standard"`, RAG over active `role_knowledge_packs`) and `sprintPlanRecommendationsOutputSchema` (`whyThisSprint` + `recommendedFocusOrder`), redacting any free-text via `redactPiiFromText`, zero learner PII, and explicit `"NOT ASSESSED — DO NOT TREAT AS WEAKNESS"` prompt guard.
- `src/modules/sprint/sprint.validation.ts` — Update `generateSprintBodySchema` (`.strict()`) to accept optional inline preference fields (`preferredStudyDays`, `dailyMinutes`, `dailyMinuteOverrides`, `preferredPace`, `preparationGoal`, `upcomingInterviewDate`), optional `weekStartDate` (`YYYY-MM-DD`, defaults to Monday of current `Asia/Dhaka` week), optional `regenerate` (boolean, default `false`), and optional `idempotencyKey` (string, max 160 chars).
- `src/modules/sprint/sprint.types.ts` — Add `SprintGenerationDto`, `SprintWhySummaryDto`, and enriched `PlannedTaskDto`.
- `src/modules/sprint/sprint-planner.service.ts`:
  1. Load persisted `diagnostic_reports` (latest), `career_tracks`, `skill_nodes` (incl. prerequisites), active `role_knowledge_packs` (`packId` & `packVersion`), approved `quest_missions`, existing mastery/scorecards/review queue (when present), and overlapping `sprint_pauses`.
  2. Strictly separate assessed weak skills (`status !== 'not_assessed'`, `answeredQuestions > 0`) from `not_assessed` skills (never labeled as weaknesses!) and strong skills.
  3. Call AI Gateway `sprint_plan_recommendations` (validating every returned `skillNodeId` belongs to track and is not mislabeled); on provider error/timeout/quota/sandbox, fall back deterministically (`generatorMode: 'deterministic_fallback'`) without blocking the learner.
  4. Run `sprint-scheduler.helper.ts` enforcing per-day minute caps, midweek partial-week handling, 0-remaining-day handling, rest/pause day preservation, prerequisite ordering, mandatory Chapter Checkpoints, and honest `availableInCurrentPhase: false` + `destinationRef` + `availabilityNote` for deferred modules.
- `src/modules/sprint/sprint.service.ts`:
  - Update `generateWeeklySprint(userId, enrollmentId, body)`:
    - Verify `diagnosticCompleted === true` (`409 DIAGNOSTIC_REQUIRED`).
    - Persist inline preferences via `upsertSprintPreferences` if provided.
    - Replay completed `idempotencyKey` (`200 OK`) if already generated.
    - Insert `sprint_generations` (`status: 'processing'`, `stage: 'reviewing_skill_gaps'`); catch unique violation on `sprint_generations_active_unique` and throw `409 SPRINT_GENERATION_IN_PROGRESS` with `{ generationId }`.
    - Advance `stage` (`'matching_tasks'` → `'preparing_schedule'`); in a DB transaction upsert 7 `sprint_days`, update `sprint_generations` (`status: 'completed'`, `packId`, `packVersion`, `aiModel`, `generatorMode`, `whyThisSprint`, `completedAt`), set `enrollments.sprintSetupCompletedAt = COALESCE(sprint_setup_completed_at, now)`, write `audit_logs` (`sprint.generated`).
    - On failure, mark `sprint_generations` (`status: 'failed'`, `errorCode`, `errorMessage`, `completedAt`) preserving preferences & existing completed days, then rethrow typed `AppError`.
  - Add `getLatestSprintGeneration(userId, enrollmentId)` and `getSprintGenerationById(userId, enrollmentId, generationId)`.
- `src/modules/sprint/sprint.controller.ts` & `sprint.routes.ts` — Mount `GET /api/v1/sprints/enrollments/:enrollmentId/generations/latest` and `GET /api/v1/sprints/enrollments/:enrollmentId/generations/:generationId` (`requireAuth("learner", "platform_admin")`, `requireEnrollment({ allowAdmin: true })`).

#### Database Requirements
- Uses `sprint_generations` (partial unique indexes `sprint_generations_active_unique` and `sprint_generations_enrollment_idem_unique`), enriched `sprint_days`, and `enrollments.sprint_setup_completed_at` from Phase 02.

#### API Contract Requirements
- `POST /api/v1/sprints/enrollments/:enrollmentId/generate` (`EXISTING — UPDATE`, Section 11.4 #14)
- `GET /api/v1/sprints/enrollments/:enrollmentId/generations/latest` (`NEW`, Section 11.4 #15)
- `GET /api/v1/sprints/enrollments/:enrollmentId/generations/:generationId` (`NEW`, Section 11.4 #15)

#### Business Rules
1. **Unassessed ≠ Weakness:** `not_assessed` areas MUST NEVER be labeled as weaknesses in `whyThisSprint` or activity rationales.
2. **Strict Minute Budgets:** `sum(plannedTasks.estimatedMinutes) <= plannedBudgetMinutes` on every unlocked planned day.
3. **AI Provenance & Zero-Training Privacy (Doc §12.4, §12.7):** Store `packId` & `packVersion` on every generation; send zero learner PII; never perform emotion or personality inference.
4. **Honest Deferred Module Markers:** Deferred modules carry `availableInCurrentPhase: false`, `destinationRef`, and `availabilityNote`.
5. **Single In-Flight Generation:** Enforced at the PostgreSQL unique-index level.

#### Implementation Tasks
- [x] Register `sprint_plan_recommendations` workflow and `sprintPlanRecommendationsOutputSchema` in `src/modules/ai-gateway/prompts/registry.ts` and `ai-gateway.validation.ts`.
- [x] Create `src/modules/sprint/sprint-scheduler.helper.ts` implementing deterministic time-budget packing, prerequisite order, midweek & 0-remaining-day rules, rest/pause preservation, unassessed separation, and honest `availableInCurrentPhase` + `destinationRef` tagging.
- [x] Refactor `src/modules/sprint/sprint-planner.service.ts` to read persisted `diagnostic_reports`, active `role_knowledge_packs`, `skill_nodes`, `quest_missions`, and `sprint_pauses`, call AI Gateway with deterministic fallback, and run `sprint-scheduler.helper.ts`.
- [x] Update `generateSprintBodySchema` in `src/modules/sprint/sprint.validation.ts` and DTO types in `sprint.types.ts`.
- [x] Update `generateWeeklySprint` in `src/modules/sprint/sprint.service.ts` for `409 DIAGNOSTIC_REQUIRED`, `sprint_generations` lifecycle, `idempotencyKey` replay, `409 SPRINT_GENERATION_IN_PROGRESS`, failure recovery, and `sprint_setup_completed_at` persistence.
- [x] Implement & mount `GET .../generations/latest` and `GET .../generations/:generationId` in `sprint.service.ts`, `sprint.controller.ts`, and `sprint.routes.ts`.

#### Edge Cases
- Midweek setup on Thursday with `preferredStudyDays = [1, 3, 5]` → Mon–Wed not marked missed (`past_unenrolled`, 0 tasks); only Friday scheduled within Friday's budget.
- Midweek setup on Saturday with `preferredStudyDays = [1, 2, 3]` (0 remaining study days this week) → persists valid week with 0 tasks and `nextAvailablePreparationDate` pointing to next Monday.
- 0 answered diagnostic questions → schedules exploratory baseline without inventing weaknesses.
- External AI provider unavailable/rate-limited → deterministic fallback completes generation (`generatorMode: 'deterministic_fallback'`) with `packId`/`packVersion` persisted.

#### Error Handling
- `403 PAID_PASS_REQUIRED` / `403 PASS_EXPIRED` for free/expired learners.
- `409 DIAGNOSTIC_REQUIRED` if learner has not completed the Skill Test.
- `409 SPRINT_GENERATION_IN_PROGRESS` (includes `{ generationId }`).
- `422 VALIDATION_ERROR` on invalid inline preferences or date formats.
- `500 SPRINT_GENERATION_FAILED` (persists `status: 'failed'` cleanly unlocking retry).

#### Authorization and Data Integrity
- Enforces `requireAuth("learner")`, `sprintMutationLimiter`, and `requireEnrollment({ requiredTier: "paid_pass", allowExpiredEnrollment: false })`.
- AI Gateway prompts strip PII via `redactPiiFromText` and validate output strictly against Zod before persistence.

#### Automated Testing Requirements
- Unit & service tests covering `sprint-scheduler.helper.ts` (minute caps, midweek, 0 remaining days, unassessed exclusion, prerequisites, rest/pause days, AI fallback), `409 DIAGNOSTIC_REQUIRED`, idempotency replay, concurrent `409`, and failure state recovery (Phase 13).

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. `POST /api/v1/sprints/enrollments/:enrollmentId/generate` persists `sprint_generations` (with `packId`/`packVersion`), 7 `sprint_days`, and `enrollments.sprint_setup_completed_at`.
2. Every unlocked planned day obeys its minute budget and `not_assessed` skills are never called weaknesses.
3. `GET .../generations/latest` and `GET .../generations/:generationId` accurately expose `queued`, `processing`, `completed`, and `failed` runs with stage metadata.
4. Concurrent requests hit `409 SPRINT_GENERATION_IN_PROGRESS` or idempotent replay without duplicating rows.

#### API Readiness for Future Frontend Integration
Delivers genuine stage-tracked generation and refresh-safe status recovery ready for `SprintSetupView` and `SprintGeneratingView` (eliminating any need for fake timers once frontend integrates later).

#### Definition of Done
- All tasks checked off, tests and build green, `pathvani-frontend` untouched, and `WORKFLOW.md` updated.

#### Next Phase Dependencies
Directly unlocks Phase 09 (My Weekly Sprint Retrieval), Phase 10 (Schedule Editing), and Phase 12 (Weekly Rollover).

---

### Phase 09 — My Weekly Sprint Retrieval & Future-Compatible Activity Contracts Backend

#### Objective
Upgrade `GET /api/v1/sprints/enrollments/:enrollmentId/current` and `GET /api/v1/sprints/enrollments/:enrollmentId/weeks/:weekNumber` to return the complete, authoritative `SprintWeekResponse`—`Asia/Dhaka` `todayDate`, `setupCompleted`, real persisted progress metrics, 7-day `dayVisualState` & `daySummary`, enriched tasks with honest `availableInCurrentPhase` & `destinationRef`, `recommendedNextActivity`, `whyThisSprint`, `pauseOverview`, `pendingNextWeekSchedule`, confirmed appointments, and interview eligibility (reading thresholds from `configurations`, never hardcoding)—and guard `POST .../activity` against manual client completion of deferred-module tasks.

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phase 02, Phase 08

#### Existing Backend Implementation
- `src/modules/sprint/sprint.service.ts` implements `getCurrentSprintWeek` and `getSprintWeekByNumber` returning minimal `sprint_days` rows.
- `src/modules/sprint/sprint-activity.service.ts` implements `recordPreparationActivity` (`POST /api/v1/sprints/enrollments/:enrollmentId/activity`).
- `src/modules/sprint/sprint.routes.ts` mounts `GET .../current` and `GET .../weeks/:weekNumber` with `requireEnrollment({ paramName: "enrollmentId", allowAdmin: true })` (allowing read-only history after pass expiry).

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- `pathvani-frontend/src/features/learner/sprint/components/WeeklySprintView.tsx`
- `pathvani-frontend/src/features/learner/sprint/components/SprintWeekSchedule.tsx`
- `pathvani-frontend/src/features/learner/sprint/components/SprintActivityList.tsx`

#### Identified Backend Gaps
1. `GET .../current` and `GET .../weeks/:weekNumber` omit `todayDate`, `setupCompleted`, `hasGeneratedPlan`, `isReadOnly`, `schedulePreferences`, `pendingNextWeekSchedule`, `metrics`, `recommendedNextActivity`, `dayVisualState`, `daySummary`, `whyThisSprint`, `pauseOverview`, `confirmedAppointments`, `interviewEligibility`, and `latestGeneration`.
2. Newly activated paid learners before Sprint Setup need a clean `200 OK` response (`setupCompleted: false, hasGeneratedPlan: false, days: []`) rather than `404`.
3. `POST .../activity` needs a server-side guard rejecting direct client completion of deferred tasks (`availableInCurrentPhase === false`) while keeping an internal service completion hook (`recordCompletedActivityInternal`) ready for future modules.

#### Backend Files to Inspect
- `src/modules/sprint/sprint.service.ts`
- `src/modules/sprint/sprint-activity.service.ts`
- `src/modules/sprint/sprint.types.ts`
- `src/modules/sprint/sprint.controller.ts`
- `src/modules/sprint/sprint.routes.ts`
- `src/db/schema/sprint.ts`
- `src/modules/configuration/configuration.service.ts`

#### Backend Files to Create
- `src/modules/sprint/sprint-week-assembler.helper.ts` — Pure assembler computing `SprintWeekResponse` from persisted `enrollment`, `careerTrack`, `sprint_days`, `sprint_generations`, `sprint_pauses`, `mock_interviews`, `configurations` (`pause_limits`, `unlock_thresholds`, `scoring_weights`), and scoring snapshot.

#### Backend Files to Modify
- `src/modules/sprint/sprint.types.ts` — Define exact `SprintWeekResponse`, `SprintDayViewDto`, `SprintActivityViewDto`, `WeeklyMetricsDto`, `PauseOverviewDto`, `ConfirmedAppointmentDto`, and `InterviewEligibilitySummaryDto` matching Section 11.4 #16.
- `src/modules/sprint/sprint.service.ts` — Refactor `getCurrentSprintWeek` and `getSprintWeekByNumber` to load all persisted data in parallel, return `200` with `setupCompleted: false, hasGeneratedPlan: false` pre-setup (and `isReadOnly: true` for expired passes), compute metrics strictly from persisted `sprint_days.planned_tasks`, and select `recommendedNextActivity` deterministically (first incomplete task on `todayDhaka`, else next upcoming non-rest non-paused study day).
- `src/modules/sprint/sprint-activity.service.ts` — Reject direct HTTP completion attempts targeting tasks with `availableInCurrentPhase === false` (`409 ACTIVITY_MODULE_NOT_AVAILABLE`); expose clean internal `recordCompletedActivityInternal(tx, payload)` hook documented in Section 22.3 for future Career Quest / Checkpoint / Interview modules.

#### Database Requirements
- Read-only queries across `enrollments`, `career_tracks`, `sprint_days`, `sprint_generations`, `sprint_pauses`, `mock_interviews`, `configurations`, and `score_ledger`. No new DDL.

#### API Contract Requirements
- `GET /api/v1/sprints/enrollments/:enrollmentId/current` (`EXISTING — UPDATE`, Section 11.4 #16)
- `GET /api/v1/sprints/enrollments/:enrollmentId/weeks/:weekNumber` (`EXISTING — UPDATE`, Section 11.4 #16)
- `POST /api/v1/sprints/enrollments/:enrollmentId/activity` (`EXISTING — UPDATE`, Section 11.4 #17)

#### Business Rules
1. **Persisted Progress Only:** `completedTasksCount`, `totalTasksCount`, `taskCompletionRatePercent`, and `remainingMinutes` come solely from persisted `sprint_days.planned_tasks` rows.
2. **Decoupled from Scoring:** Weekly Sprint completion percentage is strictly independent of Readiness Score, Mastery, Streak, and Consistency.
3. **Config-Driven Thresholds:** Read Pre-Mentor (`51/60`) and Verified Jobs (`95`/`90`) thresholds strictly from active `configurations` (`unlock_thresholds`), never hardcoded constants.
4. **No Simulated Module Execution:** Deferred tasks carry `availableInCurrentPhase: false` and cannot be fake-completed by direct client calls.

#### Implementation Tasks
- [x] Define full `SprintWeekResponse` and nested DTOs in `src/modules/sprint/sprint.types.ts`.
- [x] Create `src/modules/sprint/sprint-week-assembler.helper.ts` computing `dayVisualState` (all 7 states), `daySummary`, `metrics`, `recommendedNextActivity`, `whyThisSprint`, `pauseOverview`, `pendingNextWeekSchedule`, `confirmedAppointments`, and config-driven `interviewEligibility`.
- [x] Update `getCurrentSprintWeek` and `getSprintWeekByNumber` in `src/modules/sprint/sprint.service.ts` to use `sprint-week-assembler.helper.ts`, returning `200` pre-setup (`setupCompleted: false`) and `isReadOnly: true` for expired enrollments.
- [x] Update `src/modules/sprint/sprint-activity.service.ts` to block direct client completion of `availableInCurrentPhase: false` tasks (`409 ACTIVITY_MODULE_NOT_AVAILABLE`) while exporting `recordCompletedActivityInternal`.

#### Edge Cases
- Newly activated paid learner before Sprint Setup → `200 OK`, `setupCompleted: false`, `hasGeneratedPlan: false`, `days: []`, prefilled default preferences.
- All 7 days rest/paused (`totalTasksCount === 0`) → `taskCompletionRatePercent: 0` (zero `NaN` division risk), `recommendedNextActivity: null`.
- Expired learner reads historical Sprint → `200 OK`, `isReadOnly: true`, persisted history preserved verbatim.
- Free learner calls `GET .../current` → `200 OK` with `accessState.hasActivePaidPass: false`, `hasGeneratedPlan: false`, `days: []` (consistent with `requireEnrollment({ allowAdmin: true })` so future UI renders locked access gate cleanly; all write endpoints enforce `403 PAID_PASS_REQUIRED`).

#### Error Handling
- `401 UNAUTHENTICATED`, `403 ENROLLMENT_ACCESS_DENIED`, `404 SPRINT_WEEK_NOT_FOUND`, `409 ACTIVITY_MODULE_NOT_AVAILABLE`.

#### Authorization and Data Integrity
- Enforces `requireEnrollment` ownership on all read/write routes and `paid_pass` non-expired gating on `POST .../activity`.
- Prevents client-side forging of activity completion for unbuilt modules.

#### Automated Testing Requirements
- Unit & service tests for `sprint-week-assembler.helper.ts` (all 7 `dayVisualState` variants, zero-task division safety, `recommendedNextActivity`, expired read-only, config thresholds) and `409 ACTIVITY_MODULE_NOT_AVAILABLE` guard (Phase 13).

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. `GET .../current` and `GET .../weeks/:weekNumber` return full persisted `SprintWeekResponse` in `Asia/Dhaka`.
2. Pre-setup paid learners receive `setupCompleted: false` (`200 OK`) and expired learners receive read-only persisted history (`isReadOnly: true`).
3. Deferred tasks carry honest `availableInCurrentPhase: false` + `destinationRef` and reject manual client completion (`409`).
4. Eligibility thresholds are read strictly from `configurations`.

#### API Readiness for Future Frontend Integration
Delivers the complete contract required by `WeeklySprintView`, `SprintWeekSchedule`, and `SprintActivityList` with zero simulated progress.

#### Definition of Done
- All tasks checked off, tests and build green, `pathvani-frontend` untouched, and `WORKFLOW.md` updated.

#### Next Phase Dependencies
Directly feeds Phase 10 (Schedule Editing) and Phase 11 (Pause & Resume).

---

### Phase 10 — Schedule Editing, Pending Next-Week Changes & Workload Rebalancing Backend

#### Objective
Upgrade `PATCH /api/v1/sprints/enrollments/:enrollmentId/schedule` to persist full schedule edits (`preferredStudyDays`, `dailyMinutes`, `dailyMinuteOverrides`, `preferredPace`, `preparationGoal`, `upcomingInterviewDate`) applied either to **Next week** (`enrollments.pending_schedule_change` without mutating the current week) or **Rest of this week** (rebalancing only unlocked days `>= todayDhaka` while locking past days, paused days, completed tasks, in-progress attempts, and confirmed `mock_interviews` with non-destructive `conflicts[]` warnings).

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phase 02, Phase 07, Phase 09

#### Existing Backend Implementation
- `src/modules/sprint/sprint.service.ts` implements `updateSprintSchedule` overwriting `intake_profile` and eagerly regenerating next week rather than storing `pending_schedule_change` or detecting confirmed mock-interview conflicts.

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- `pathvani-frontend/src/features/learner/sprint/components/EditScheduleDialog.tsx`
- `pathvani-frontend/src/features/learner/sprint/components/SprintPreferencesFields.tsx`

#### Identified Backend Gaps
1. No `pending_schedule_change` persistence for `"Next week"` scope (current week must remain untouched until Monday rollover).
2. `updateSprintScheduleBodySchema` does not accept `dailyMinutes`, `dailyMinuteOverrides`, `preparationGoal`, or `upcomingInterviewDate`.
3. No confirmed `mock_interviews` conflict detection returning `conflicts[]` without cancelling or moving bookings.
4. Rebalancing logic must preserve past days (`< todayDhaka`), active/approved paused days, completed tasks, and in-progress attempts strictly within new per-day minute caps.

#### Backend Files to Inspect
- `src/modules/sprint/sprint.service.ts`
- `src/modules/sprint/sprint.validation.ts`
- `src/modules/sprint/sprint.types.ts`
- `src/modules/sprint/sprint-scheduler.helper.ts`
- `src/modules/sprint/sprint-week-assembler.helper.ts`
- `src/modules/scoring/consistency.service.ts`
- `src/db/schema/enrollment.ts` & `src/db/schema/sprint.ts`

#### Backend Files to Create
- None.

#### Backend Files to Modify
- `src/modules/sprint/sprint.validation.ts` — Update `updateSprintScheduleBodySchema` (`.strict()`) combining `sprintPreferencesBodySchema` + `applyToCurrentWeek: z.boolean()` + `applyToNextWeek: z.boolean()` (refining at least one is `true`).
- `src/modules/sprint/sprint.types.ts` — Add `ScheduleConflictDto` (`interviewId`, `interviewType`, `scheduledDate`, `scheduledTimeRange`, `reason`, `message`) and `UpdateScheduleResponseDto`.
- `src/modules/sprint/sprint-scheduler.helper.ts` — Add `rebalanceRemainingWeekDays({ currentDays, todayDhaka, newPreferences, pauses, confirmedAppointments, candidateTaskPool })`:
  - Days `< todayDhaka` and paused days `>= todayDhaka`: completely immutable.
  - Preserves all `completed` and `in_progress` tasks (even if that day is toggled to rest, completed evidence stays intact!).
  - Redistributes remaining unstarted tasks across new unlocked study days `>= todayDhaka` within `newDayBudget - preservedMinutes`, retaining mandatory Chapter Checkpoints and deferring overflow gracefully rather than overloading any day.
- `src/modules/sprint/sprint.service.ts`:
  - Refactor `updateSprintSchedule` inside a `FOR UPDATE` transaction on `enrollments`:
    - **Next week only (`applyToCurrentWeek: false, applyToNextWeek: true`):** Compute `effectiveWeekStartDate = addDaysToDateKey(currentMondayDhaka, 7)`, persist `enrollments.pendingScheduleChange`, leave current week `sprint_days` & `intake_profile` untouched, check next week's confirmed `mock_interviews` for advisory `conflicts[]`, write `audit_logs` (`sprint.schedule_pending_next_week`).
    - **Rest of this week (`applyToCurrentWeek: true`):** Check confirmed `mock_interviews` (`>= todayDhaka`) for `conflicts[]` (never cancel/move bookings!), run `rebalanceRemainingWeekDays`, update unlocked `sprint_days`, update `enrollments.intake_profile`, clear `enrollments.pendingScheduleChange = null`, trigger Consistency recalculation, write `audit_logs` (`sprint.schedule_updated_current_week`).
    - Return `{ enrollmentId, scopeApplied, intakeProfile, mandatoryAssessmentsPreserved: true, passExpiresAtUnchanged: true, currentWeekUpdated, nextWeekUpdated, pendingNextWeekSchedule, conflicts, currentWeekSprint }`.

#### Database Requirements
- Uses `enrollments.pending_schedule_change`, `enrollments.intake_profile`, `sprint_days`, and read-only `mock_interviews`. No new DDL.

#### API Contract Requirements
- `PATCH /api/v1/sprints/enrollments/:enrollmentId/schedule` (`EXISTING — UPDATE`, Section 11.4 #18)

#### Business Rules
1. Past days (`< today`), paused days, completed tasks, and in-progress attempts are NEVER erased or overwritten.
2. Confirmed mock interviews are NEVER cancelled or rescheduled automatically; conflicts return as non-destructive `conflicts[]` warnings.
3. `"Next week"` leaves current week untouched until Monday `00:05 Asia/Dhaka` rollover promotes `pending_schedule_change`.
4. Schedule edits NEVER modify `passExpiresAt` or bypass mandatory Chapter Checkpoints.

#### Implementation Tasks
- [x] Update `updateSprintScheduleBodySchema` in `src/modules/sprint/sprint.validation.ts` and DTOs in `sprint.types.ts`.
- [x] Implement `rebalanceRemainingWeekDays` in `src/modules/sprint/sprint-scheduler.helper.ts`.
- [x] Refactor `updateSprintSchedule` in `src/modules/sprint/sprint.service.ts` for transactional `"Next week"` (`pending_schedule_change`) vs `"Rest of this week"` rebalancing + confirmed `mock_interviews` conflict detection + Consistency refresh + `audit_logs`.
- [x] Verify `sprint-week-assembler.helper.ts` surfaces `pendingNextWeekSchedule` on `GET .../current`.

#### Edge Cases
- Learner completed 2 tasks on Tuesday (`todayDhaka = Tuesday`) then toggles Tuesday to a rest day (`applyToCurrentWeek: true`) → completed tasks stay preserved on Tuesday; unstarted Tuesday tasks rebalance to remaining study days.
- Learner saves `"Next week"` on Wednesday, then saves a newer `"Next week"` on Friday → replaces `pending_schedule_change` cleanly.
- Learner saves `"Next week"` on Wednesday, then saves `"Rest of this week"` on Thursday → clears `pending_schedule_change` so stale pending prefs never override Thursday's choice on Monday.
- Confirmed mock interview on Saturday when Saturday becomes a rest day → interview preserved, `conflicts[]` reports `DAY_MARKED_REST`.

#### Error Handling
- `403 PAID_PASS_REQUIRED` / `403 PASS_EXPIRED`, `409 SPRINT_NOT_SETUP`, `422 VALIDATION_ERROR` (both scope flags `false`, or invalid preference constraints).

#### Authorization and Data Integrity
- Enforces `requireAuth("learner")`, `sprintMutationLimiter`, and `requireEnrollment({ requiredTier: "paid_pass", allowExpiredEnrollment: false })`.
- `FOR UPDATE` enrollment lock prevents race conditions with concurrent rollover or generation.

#### Automated Testing Requirements
- Unit & service tests covering `"Next week"` pending persistence, `"Rest of this week"` rebalancing with completed-task & pause-day preservation, confirmed interview conflict detection, and minute-cap enforcement (Phase 13).

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. `"Next week"` leaves current week untouched and persists `pendingNextWeekSchedule` across subsequent `GET .../current` calls.
2. `"Rest of this week"` rebalances only unlocked days `>= todayDhaka` within new minute budgets while preserving all past/paused days and completed/in-progress work.
3. Confirmed mock interview conflicts return accurately in `conflicts[]` without mutating bookings.

#### API Readiness for Future Frontend Integration
Fully satisfies State 04 (`EditScheduleDialog`) and the pending next-week schedule banner on `WeeklySprintView`.

#### Definition of Done
- All tasks checked off, tests and build green, `pathvani-frontend` untouched, and `WORKFLOW.md` updated.

#### Next Phase Dependencies
Directly feeds Phase 12 (Monday rollover promotion of `pending_schedule_change`).

---

### Phase 11 — Range-Based Preparation Pause, Admin Approval & Early Resumption Backend

#### Objective
Upgrade preparation pause and resume management to first-class range-level `sprint_pauses` records supporting Examination, Holiday, and Extended/Exceptional pauses using versioned `configurations` (`pause_limits` via `pauseLimitsPayloadSchema`), inclusive date-range & overlap validation, immediate activation vs Platform Admin approval workflow (`POST /api/v1/sprints/admin/extended-pauses/:reviewRequestId/review`), range-based early resumption & scheduled cancellation (`POST .../pauses/:pauseId/resume` and `POST .../pauses/resume`), Consistency exclusion, Skill Freshness decay suspension, and strict enforcement that pauses NEVER extend `pass_expires_at`.

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phase 02, Phase 09

#### Existing Backend Implementation
- `src/modules/sprint/sprint-pause.service.ts` implements `declareSelfPause` (daily `sprint_days` only), `cancelSelfPause` (single `calendarDate`), `requestExtendedPause`, `listExtendedPauseRequests`, `getPauseSummary`, and Admin `reviewExtendedPauseRequest`.
- `src/modules/configuration/configuration.validation.ts` defines `pauseLimitsPayloadSchema` (`maxSelfDeclaredRestDaysPerWeek`, `maxSelfDeclaredExamPauseDaysPerPass`, `maxSelfDeclaredHolidayPauseDaysPerPass`, `requireAdminApprovalAboveDays`).
- `src/modules/scoring/consistency.service.ts` and `mastery.service.ts` honor paused `sprint_days` for Consistency exclusion and Freshness suspension (verify during inspection).

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- `pathvani-frontend/src/features/learner/sprint/components/PausePreparationDialog.tsx`
- `pathvani-frontend/src/features/learner/sprint/components/WeeklySprintView.tsx` (pause banners & resume/cancel buttons)

#### Identified Backend Gaps
1. No range-level `sprint_pauses` table writes or `pauseOverview` response structure.
2. No range-based overlap check rejecting conflicting `active`/`scheduled`/`approved`/`approval_pending` pauses (`409 PAUSE_OVERLAP`).
3. No range-based early resume / scheduled-pause cancellation endpoint (`POST .../pauses/:pauseId/resume` and `POST .../pauses/resume`).
4. Admin review route (`POST /api/v1/sprints/admin/extended-pauses/:reviewRequestId/review`) must also update linked `sprint_pauses` (`approved`/`active` or `declined`) and `sprint_days`.

#### Backend Files to Inspect
- `src/modules/sprint/sprint-pause.service.ts`
- `src/modules/sprint/sprint.validation.ts`
- `src/modules/sprint/sprint.types.ts`
- `src/modules/sprint/sprint.controller.ts`
- `src/modules/sprint/sprint.routes.ts`
- `src/modules/sprint/sprint-scheduler.helper.ts`
- `src/modules/configuration/configuration.validation.ts`
- `src/modules/scoring/consistency.service.ts`
- `src/modules/scoring/mastery.service.ts`
- `src/db/schema/sprint.ts` & `src/db/schema/governance.ts`

#### Backend Files to Create
- None.

#### Backend Files to Modify
- `src/modules/sprint/sprint.validation.ts`:
  - Update `declareSelfPauseBodySchema` (`startDate`, `endDate` inclusive `YYYY-MM-DD`, `reasonType: z.enum(["examination", "holiday"])`, optional `note` max 300 chars; reject `startDate < todayDhaka`, `endDate < startDate`, `endDate > passExpiryDhaka`).
  - Update `requestExtendedPauseBodySchema` (`startDate`, `endDate`, `pauseCategory: z.enum(["exam", "holiday", "medical", "family_emergency", "travel", "other"])`, `explanation` min 10 max 1000 chars).
  - Add `resumePauseParamsSchema` (`enrollmentId`, optional `pauseId` UUID) and `resumePauseBodySchema` (optional `note`).
- `src/modules/sprint/sprint.types.ts` — Add `SprintPauseRecordDto` and `PauseOverviewDto` (`activePause`, `scheduledPauses`, `pendingApprovalPauses`, `recentDeclinedPause`, `pauseHistory`, `policyLimits`, quota usage/remaining per exam/holiday/rest, `passExpiryNote`).
- `src/modules/sprint/sprint-pause.service.ts`:
  - Read configurable caps strictly from active `configurations` (`pause_limits` → `maxSelfDeclaredRestDaysPerWeek`, `maxSelfDeclaredExamPauseDaysPerPass`, `maxSelfDeclaredHolidayPauseDaysPerPass`, `requireAdminApprovalAboveDays`)—never hardcode caps.
  - Implement `assertNoOverlappingPausesInTx(tx, enrollmentId, startDate, endDate)` locking `sprint_pauses` (`FOR UPDATE`) and throwing `409 PAUSE_OVERLAP` when any `active`/`scheduled`/`approved`/`approval_pending` pause overlaps `[startDate..endDate]`.
  - Compute `calendarDays = diffCalendarDaysInDhaka(startDate, endDate) + 1` and `preparationDays` (count of dates in range whose ISO weekday is in `preferredStudyDays`).
  - **Update `declareSelfPause`:** Enforce `calendarDays <= requireAdminApprovalAboveDays` (default 7) and remaining exam/holiday pass quota (else `422 EXTENDED_PAUSE_APPROVAL_REQUIRED`); insert `sprint_pauses` (`lifecycleState = startDate <= todayDhaka ? 'active' : 'scheduled'`), mark overlapping `sprint_days` paused with `pauseRecordId` (preserving already-completed tasks on today if paused mid-day), NEVER touch `passExpiresAt`, recalculate Scoring, write `audit_logs`.
  - **Update `requestExtendedPause`:** Enforce overlap & pass-expiry checks; create `review_requests` (`requestType: 'extended_pause'`) + linked `sprint_pauses` (`reasonType: 'extended'`, `requiresApproval: true`, `lifecycleState: 'approval_pending'`); do NOT mark `sprint_days` paused until approved; write `audit_logs`.
  - **Update Admin `reviewExtendedPauseRequest`:** On **approve** → update `review_requests.status = 'approved'`, update `sprint_pauses.lifecycleState = (startDate <= todayDhaka ? 'active' : 'approved')`, mark overlapping `sprint_days` paused with `pauseRecordId`, recalculate Scoring, NEVER extend `passExpiresAt`. On **reject** → update `review_requests.status = 'rejected'`, `sprint_pauses.lifecycleState = 'declined'`, store `resolutionNote`, leave `sprint_days` untouched. Write `audit_logs`.
  - **Add `resumePreparation(userId, enrollmentId, pauseId?)`:** Lock target `sprint_pauses` row (`FOR UPDATE`):
    - `scheduled`/`approved` (`startDate > todayDhaka`) → `'cancelled'`, restore future days, refund quota cleanly.
    - `active` (`startDate <= todayDhaka <= endDate`) → `'resumed_early'`, update `endDate = yesterdayDhaka` (keeping immutable `originalEndDate`), `resumeDate = todayDhaka`, `resumedAt = now`, keep `[startDate..todayDhaka-1]` permanently paused (Consistency & Freshness intact!), restore `[todayDhaka..originalEndDate]` (`resumedEarly = true`, `pauseRecordId = null`) and rebalance remaining current-week days via `rebalanceRemainingWeekDays`.
    - `approval_pending` → cancel/withdraw per verified `review_request_status` enum in `src/db/schema/governance.ts`.
    - Recalculate Scoring, write `audit_logs`, NEVER modify `passExpiresAt`.
  - Verify `consistency.service.ts` and `mastery.service.ts` accurately exclude eligible paused days from Consistency and suspend Freshness decay for self-declared exam/holiday & approved extended pauses (and NOT for `approval_pending`/`declined` or regular rest days); fix surgically if any gap is found.
- `src/modules/sprint/sprint.controller.ts` & `sprint.routes.ts` — Mount `POST /api/v1/sprints/enrollments/:enrollmentId/pauses/:pauseId/resume` and `POST /api/v1/sprints/enrollments/:enrollmentId/pauses/resume` (`requireAuth("learner")`, `sprintMutationLimiter`, `requireEnrollment({ requiredTier: "paid_pass", allowExpiredEnrollment: false })`), keeping all existing pause routes & `/admin/extended-pauses/:reviewRequestId/review` backward-compatible.

#### Database Requirements
- Uses `sprint_pauses` and `sprint_days.{pause_record_id, resumed_early, note}` (Phase 02).
- Inspect `reviewRequestStatusEnum` in `src/db/schema/governance.ts` before writing pending-request cancellation.

#### API Contract Requirements
- `POST /api/v1/sprints/enrollments/:enrollmentId/pauses` (`EXISTING — UPDATE`, Section 11.4 #19)
- `POST /api/v1/sprints/enrollments/:enrollmentId/extended-pauses` (`EXISTING — UPDATE`, Section 11.4 #19)
- `POST /api/v1/sprints/enrollments/:enrollmentId/pauses/:pauseId/resume` & `/pauses/resume` (`NEW`, Section 11.4 #19)
- `GET /api/v1/sprints/enrollments/:enrollmentId/pauses/summary` (`EXISTING — UPDATE`, Section 11.4 #19)
- `POST /api/v1/sprints/admin/extended-pauses/:reviewRequestId/review` (`EXISTING — UPDATE`, Section 11.4 #19)

#### Business Rules
1. Inclusive date ranges (`startDate <= endDate`), `startDate >= todayDhaka`, `endDate <= passExpiryDhaka`.
2. Overlapping pauses (`active`, `scheduled`, `approved`, `approval_pending`) reject with `409 PAUSE_OVERLAP`.
3. Self-declared pauses > `requireAdminApprovalAboveDays` or exceeding exam/holiday quota reject with `422 EXTENDED_PAUSE_APPROVAL_REQUIRED`.
4. Eligible pauses exclude days from Consistency and suspend Freshness decay; pending/declined requests do NOT.
5. **Pauses NEVER alter `enrollments.pass_expires_at`.**

#### Implementation Tasks
- [x] Inspect `consistency.service.ts`, `mastery.service.ts`, and `governance.ts` (`reviewRequestStatusEnum`).
- [x] Update pause validation schemas (`sprint.validation.ts`) and DTOs (`sprint.types.ts`).
- [x] Refactor `declareSelfPause`, `requestExtendedPause`, `reviewExtendedPauseRequest`, and `getPauseSummary` in `src/modules/sprint/sprint-pause.service.ts` onto `sprint_pauses` with overlap locking and config-driven `pauseLimitsPayloadSchema`.
- [x] Implement `resumePreparation` in `src/modules/sprint/sprint-pause.service.ts` for early resume (`< today` kept paused, `>= today` restored & rebalanced) and scheduled cancellation.
- [x] Update `sprint-week-assembler.helper.ts` to populate `pauseOverview` and `pauseQuotas`.
- [x] Mount `POST .../pauses/:pauseId/resume` and `POST .../pauses/resume` in `sprint.controller.ts` & `sprint.routes.ts`.
- [x] Verify Consistency exclusion & Freshness decay suspension invariants across self, approved extended, pending, and early-resumed pauses.

#### Edge Cases
- 5-day active pause starting Monday, learner resumes early on Wednesday → Mon–Tue stay paused (protected in Consistency/Freshness), Wed–Fri restored & rebalanced within daily caps, `passExpiresAt` unchanged.
- Future scheduled pause cancelled before `startDate` → `lifecycleState = 'cancelled'`, exam/holiday quota refunded immediately.
- Pause spanning Sunday → Monday (e.g., Fri–Tue) → Fri–Sun paused in current week immediately, Mon–Tue automatically paused when Phase 12 rollover creates next week.

#### Error Handling
- `403 PAID_PASS_REQUIRED` / `403 PASS_EXPIRED`, `409 PAUSE_OVERLAP`, `409 NO_ACTIVE_OR_SCHEDULED_PAUSE`, `422 CANNOT_PAUSE_PAST_DATE`, `422 PAUSE_EXCEEDS_PASS_EXPIRY`, `422 EXTENDED_PAUSE_APPROVAL_REQUIRED`.

#### Authorization and Data Integrity
- Enforces `requireEnrollment({ requiredTier: "paid_pass", allowExpiredEnrollment: false })` on learner pause/resume mutations and `requireAuth("platform_admin")` on `/admin/extended-pauses/:reviewRequestId/review`.
- All pause transitions write `audit_logs` and never mutate `passExpiresAt`.

#### Automated Testing Requirements
- Unit & service tests covering self active/scheduled pauses, `409 PAUSE_OVERLAP`, `422 EXTENDED_PAUSE_APPROVAL_REQUIRED`, extended pause + Admin approve/reject, early resume (`< today` paused, `>= today` restored), scheduled cancel quota refund, Consistency exclusion, Freshness suspension, and `passExpiresAt` immutability (Phase 13).

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. Self, scheduled, and extended pauses persist as range-level `sprint_pauses` records enforcing `pause_limits` config and overlap prevention.
2. Early resume restores `>= todayDhaka` and rebalances remaining week while preserving `< todayDhaka` Consistency/Freshness protections.
3. Scheduled pause cancellation refunds quota cleanly, and `pass_expires_at` never shifts.

#### API Readiness for Future Frontend Integration
Fully satisfies State 05 (`PausePreparationDialog`) and all pause/resume banners on `WeeklySprintView`.

#### Definition of Done
- All tasks checked off, tests and build green, `pathvani-frontend` untouched, and `WORKFLOW.md` updated.

#### Next Phase Dependencies
Directly feeds Phase 12 (`pause_auto_resume` & rollover pause awareness).

---

### Phase 12 — Automatic Weekly Rollover, Expiry Sync & Background Job Infrastructure

#### Objective
Build a zero-dependency, multi-instance-safe background job runner under `src/jobs/` (backed by PostgreSQL `background_job_runs` + Redis distributed locks with PostgreSQL advisory lock fallback + `Asia/Dhaka` wall-clock scheduling, zero new npm dependencies) plus Platform Admin trigger endpoints automating: (1) Monday `00:05 Asia/Dhaka` Weekly Sprint rollover with `pending_schedule_change` promotion and zero Daily Quest backlog, (2) hourly Subscription Expiry sync, (3) daily `00:02 Asia/Dhaka` Pause auto-activation & auto-resumption, and (4) 15-minute Pending Payment reconciliation against SSLCommerz.

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phase 02, Phase 04, Phase 05, Phase 10, Phase 11

#### Existing Backend Implementation
- `src/server.ts` boots Express and handles `SIGINT`/`SIGTERM` graceful shutdown.
- `src/lib/redis.ts` provides Redis client access.
- `paymentService.syncExpiredEnrollmentPasses` exists unscheduled.
- No `src/jobs/` directory or rollover/reconciliation/auto-resume scheduler exists.

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- Seamless Monday rollover, expiry state transition, and pending-payment recovery reflected automatically when clients query `GET .../sprints/.../current` and `GET .../payments/.../subscription`.

#### Identified Backend Gaps
1. No background job runner, distributed locking, or `background_job_runs` idempotency tracking.
2. No automatic Monday `00:05 Asia/Dhaka` Weekly Sprint generation or `pending_schedule_change` promotion.
3. No carryover rebalancing discarding missed Daily Quests while preserving mandatory Chapter Checkpoints and overlapping pauses.
4. No automated `sprint_pauses` midnight transitions (`scheduled`/`approved` → `active`, `active` → `completed`).
5. No scheduled pending-payment reconciliation or outage catch-up sweep.

#### Backend Files to Inspect
- `src/server.ts`
- `src/config/index.ts`
- `src/lib/redis.ts`
- `src/db/schema/jobs.ts`
- `src/modules/sprint/sprint.service.ts`
- `src/modules/sprint/sprint-planner.service.ts`
- `src/modules/sprint/sprint-pause.service.ts`
- `src/modules/sprint/sprint.routes.ts`
- `src/modules/payment/payment.service.ts`
- `src/modules/payment/payment.routes.ts`

#### Backend Files to Create
- `src/jobs/job-runner.ts` — Concurrency-safe job execution harness acquiring Redis lock `lock:job:<jobName>` (`SET NX EX 300`, falling back to PostgreSQL advisory lock when Redis unavailable), claiming unique `background_job_runs.run_key` (`ON CONFLICT DO NOTHING`), recording `itemsProcessed/itemsSucceeded/itemsFailed/errorSummary`, running `Asia/Dhaka` 60s clock ticks + startup catch-up sweep, gated by `config.ENABLE_BACKGROUND_JOBS`.
- `src/jobs/subscription-expiry.job.ts` — Hourly (`subscription_expiry_sync:YYYY-MM-DDTHH`) calling `paymentService.syncExpiredEnrollmentPasses`.
- `src/jobs/pause-lifecycle.job.ts` — Daily `00:02 Asia/Dhaka` (`pause_auto_resume:YYYY-MM-DD`) advancing `sprint_pauses` (`scheduled`/`approved` → `active` on `startDate`; `active` → `completed` after `endDate`) and refreshing Scoring.
- `src/jobs/weekly-sprint-rollover.job.ts` — Monday `00:05 Asia/Dhaka` (+ missed-Monday catch-up, `weekly_sprint_rollover:YYYY-MM-DD`):
  1. Runs `subscription_expiry_sync` and `pause_auto_resume` first.
  2. Selects active paid enrollments (`pass_expires_at > now` AND `sprint_setup_completed_at IS NOT NULL`).
  3. Per-enrollment isolated loop: promotes due `pending_schedule_change` into `intake_profile` & clears it; skips idempotently if week already exists; **discards missed `daily_quest` tasks (zero Daily Quest backlog!)**; retains incomplete mandatory `chapter_checkpoint` tasks; rebalances missed weak concepts within daily minute budgets; preserves overlapping pauses; calls `sprintService.generateWeeklySprint` (`triggerSource: "weekly_rollover"`).
- `src/jobs/pending-payment-reconciliation.job.ts` — Every 15 min (`pending_payment_reconciliation:YYYY-MM-DDTHH:MM`) reconciling up to 50 `pending` (`riskReviewRequired != true`, aged `15m..24h`) payments via `merchantTransIDvalidationAPI.php` and expiring >24h abandoned pending checkouts.
- `src/jobs/index.ts` — Registers all 4 jobs and exports `startBackgroundJobs`, `stopBackgroundJobs`, and manual trigger helpers.

#### Backend Files to Modify
- `src/server.ts` — Start `startBackgroundJobs()` after DB/Redis init when `config.ENABLE_BACKGROUND_JOBS` is true; call `stopBackgroundJobs()` inside graceful `SIGINT`/`SIGTERM` shutdown before closing Redis/PG pools.
- `src/modules/sprint/sprint.service.ts` — Add safe lazy single-enrollment Monday rollover inside `getCurrentSprintWeek` when an active paid learner with `sprintSetupCompletedAt !== null` queries after Monday `00:00 Asia/Dhaka` before the `00:05` tick completes.
- `src/modules/sprint/sprint.routes.ts` & `sprint.controller.ts` — Mount `POST /api/v1/sprints/admin/rollover` (`requireAuth("platform_admin")`).
- `src/modules/payment/payment.routes.ts` & `payment.controller.ts` — Mount `POST /api/v1/payments/admin/sync-expired-passes` and `POST /api/v1/payments/admin/reconcile-pending` (`requireAuth("platform_admin")`).

#### Database Requirements
- Uses `background_job_runs` (unique `run_key`), `enrollments`, `sprint_days`, `sprint_generations`, `sprint_pauses`, and `payments` from Phase 02.

#### API Contract Requirements
- `POST /api/v1/sprints/admin/rollover` (`NEW`, Platform Admin, Section 11.4 #20)
- `POST /api/v1/payments/admin/sync-expired-passes` (`NEW`, Platform Admin, Section 11.4 #20)
- `POST /api/v1/payments/admin/reconcile-pending` (`NEW`, Platform Admin, Section 11.4 #20)

#### Business Rules
1. Always schedules Monday–Sunday in `Asia/Dhaka` (`UTC+06:00`).
2. Missed Daily Quests NEVER accumulate as a backlog; mandatory Chapter Checkpoints are NEVER skipped.
3. Rebalanced carryover never overloads daily minute budgets or overrides rest/paused days.
4. Expired passes never roll over (`subscription_expiry_sync` runs first).
5. `ENABLE_BACKGROUND_JOBS=false` in `NODE_ENV=test` guarantees zero leaked timers.

#### Implementation Tasks
- [x] Create `src/jobs/job-runner.ts` with Redis lock + PG advisory lock fallback, `background_job_runs` unique `run_key` deduplication, startup catch-up sweep, and clean shutdown.
- [x] Create `src/jobs/subscription-expiry.job.ts`, `src/jobs/pause-lifecycle.job.ts`, `src/jobs/weekly-sprint-rollover.job.ts`, `src/jobs/pending-payment-reconciliation.job.ts`, and `src/jobs/index.ts`.
- [x] Wire `startBackgroundJobs()` and `stopBackgroundJobs()` into `src/server.ts`.
- [x] Add safe idempotent lazy Monday rollover fallback in `sprintService.getCurrentSprintWeek`.
- [x] Mount Admin trigger endpoints (`POST /api/v1/sprints/admin/rollover`, `POST /api/v1/payments/admin/sync-expired-passes`, `POST /api/v1/payments/admin/reconcile-pending`) behind `requireAuth("platform_admin")`.

#### Edge Cases
- Overnight outage past Monday `00:05 Asia/Dhaka` → startup catch-up detects missing `weekly_sprint_rollover:<thisMonday>` and runs cleanly once.
- Two backend instances tick concurrently → Redis lock + unique `run_key` guarantee single execution.
- Enrollment has both `pending_schedule_change` AND overlapping Mon–Tue approved pause → rollover promotes new schedule, keeps Mon–Tue paused, and schedules Wed–Sun under new daily budgets.
- Single enrollment throws an error during batch rollover → isolated `try/catch` increments `items_failed` and continues rolling over all other learners cleanly.

#### Error Handling
- Sanitized error summaries stored in `background_job_runs.error_summary` (zero PII or secrets).
- Admin trigger endpoints return `200 OK` with `{ runId, jobName, runKey, status, skippedDuplicate, itemsProcessed, itemsSucceeded, itemsFailed }`.

#### Authorization and Data Integrity
- Admin trigger routes strictly require `requireAuth("platform_admin")`.
- Zero new packages added to `package.json`.

#### Automated Testing Requirements
- Unit & service tests for rollover (pending schedule promotion, zero Daily Quest backlog, mandatory checkpoint retention, pause overlap, expired-pass skip, `run_key` deduplication, per-enrollment error isolation), pause auto-resume, and pending payment reconciliation (Phase 13).

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. All 4 background jobs execute idempotently via `background_job_runs` with zero new npm dependencies and shut down gracefully on `SIGINT`/`SIGTERM`.
2. Weekly rollover promotes `pending_schedule_change`, discards missed Daily Quests, preserves mandatory Chapter Checkpoints, honors pauses, and skips expired passes.
3. Admin trigger endpoints enforce `platform_admin` RBAC and report structured run stats.

#### API Readiness for Future Frontend Integration
Guarantees seamless Monday transitions, automatic pass expiration, pause auto-resumption, and stuck-payment recovery behind the APIs without requiring any client-side background polling hacks.

#### Definition of Done
- All tasks checked off, tests and build green, `pathvani-frontend` untouched, and `WORKFLOW.md` updated.

#### Next Phase Dependencies
Completes all core backend features; unlocks Phase 13 (Comprehensive Backend Automated Testing).

---

### Phase 13 — Backend Automated Unit, Service & Authorization Integration Testing

#### Objective
Build a comprehensive, deterministic automated backend test suite using the existing `tsx --test` runner (`npm test`, zero new packages) covering every domain rule, API contract, concurrency lock, SSLCommerz callback/IPN/risk-hold path, 3-calendar-month calculation, Sprint generation/rebalancing/pause/rollover invariant, and `401`/`403` authorization isolation boundary across Phases 01–12.

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phases 01–12

#### Existing Backend Implementation
- `package.json` wires `"test": "tsx --test src/__tests__/*.test.ts"`.
- Existing test suites: `my-career-track-journey.test.ts`, `diagnose-security-concurrency.test.ts`, `scoring-diagnostic-integration.test.ts`.
- Phase 01 & Phase 02 added `diagnostic-summary.helper.test.ts` and `dhaka-date.test.ts`.

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- Cross-check backend JSON envelopes and fields asserted in tests against Section 8 (Frontend Reference Data and Backend API Compatibility Matrix).

#### Identified Backend Gaps
1. No automated backend test suites exist yet for SSLCommerz Checkout/Callback/IPN/Risk Hold, 3-calendar-month expiry/repurchase/refund cutoff, concurrent Batch placement & zero-PII Learner Batch API, Sprint Setup/Generation/Weekly Retrieval/Schedule Editing/Pauses/Early Resume, Weekly Rollover & Background Jobs, or Cross-User/RBAC Authorization Isolation.

#### Backend Files to Inspect
- `src/__tests__/my-career-track-journey.test.ts`
- `src/__tests__/diagnose-security-concurrency.test.ts`
- `src/__tests__/scoring-diagnostic-integration.test.ts`
- `package.json`
- All service, helper, validation, and job files modified/created in Phases 01–12.

#### Backend Files to Create
- `src/__tests__/payment-sslcommerz.test.ts` — Plan retrieval (`careerTrackId` vs `careerTrackSlug` vs both), client price-tampering `422`, SSLCommerz `verify_sign` valid vs forged (`400 INVALID_IPN_SIGNATURE` + audit), amount/currency mismatch rejection, `risk_level >= 1` hold + Admin approve/reject, out-of-order callback/IPN idempotency, empty-body `/verify` reconciliation, cancel callback `cancelledByUser`, 3-calendar-month clamping (Jan 31 → Apr 30, leap-year Feb 29), lazy expiry, Doc §7.17 preservation, repurchase reactivation, active-pass `409`, and refund 3-interview cutoff.
- `src/__tests__/batch-auto-placement.test.ts` — Capacity boundary `59/60 → 60/60` (`full`) + single auto-created overflow batch (`1/60`), advisory lock serialization, duplicate-settlement idempotency, +3-calendar-month `endDate`, `batchJoinedAt`, zero-PII `LearnerBatchView`, unplaced free learner `{ batch: null }`, and cross-user `403`.
- `src/__tests__/sprint-lifecycle.test.ts` — Preferences validation (days, custom min, overrides restricted to selected days, past interview date), `409 DIAGNOSTIC_REQUIRED`, hybrid AI + deterministic generation + AI fallback, `not_assessed` exclusion from weaknesses, strict per-day minute caps, midweek & 0-remaining-day setup, `SprintWeekResponse` assembly, `409 ACTIVITY_MODULE_NOT_AVAILABLE` guard on deferred tasks, Edit Schedule (`Next week` pending persistence vs `Rest of this week` completed-task/pause preservation & mock-interview `conflicts[]`), self/extended pauses, `409 PAUSE_OVERLAP`, `422 EXTENDED_PAUSE_APPROVAL_REQUIRED`, Admin approve/reject, early resume (`< today` paused, `>= today` restored, `passExpiresAt` unchanged), scheduled cancel quota refund, and Consistency/Freshness exclusion.
- `src/__tests__/background-jobs-rollover.test.ts` — Monday `00:05 Asia/Dhaka` rollover, `pending_schedule_change` promotion, zero Daily Quest backlog, mandatory Chapter Checkpoint retention, overlapping pause preservation, expired-pass skip, `run_key` deduplication, per-enrollment error isolation, pause auto-resume midnight transitions, and pending-payment sweep.
- `src/__tests__/authorization-isolation.test.ts` — Full security regression matrix verifying `401` unauthenticated, `403` cross-learner ownership isolation (`:enrollmentId`, `:paymentId`, `:pauseId`), `403` free/expired paid-tier gating on all Sprint mutations, and `403` non-admin blocked from all Admin endpoints (`risk-review`, `extended-pauses/:id/review`, `rollover`, `sync-expired-passes`, `reconcile-pending`).

#### Backend Files to Modify
- `src/__tests__/my-career-track-journey.test.ts` — Extend with non-breaking assertions covering Phase 01 additive fields (`diagnosticSummary`, `entitlements`, `nextPreparationAction`, zero-answer safety, and 1:1 consistency with `GET .../report`).

#### Database Requirements
- Pure unit/service tests mock external HTTP via Node `mock.method(globalThis, "fetch", ...)` and run deterministically with `ENABLE_BACKGROUND_JOBS=false` without mutating production or shared databases.
- Any DB-backed integration test must cleanly isolate or roll back its own test fixtures and skip gracefully with clear output only when a test PostgreSQL instance is unavailable.

#### API Contract Requirements
- Asserts exact response envelopes (`{ success, message, data, meta?, error? }`), HTTP status codes (`200`, `201`, `302`, `400`, `401`, `403`, `404`, `409`, `422`, `502`), and stable `UPPER_SNAKE_CASE` error codes across all 20 endpoint groups in Section 11.

#### Business Rules
- Every invariant in Section 9 has at least one explicit automated assertion; zero real financial transactions or external paid API calls in `npm test`.

#### Implementation Tasks
- [x] Extend `src/__tests__/my-career-track-journey.test.ts` for Phase 01 additive fields and `GET .../report` consistency.
- [x] Create `src/__tests__/payment-sslcommerz.test.ts` covering Phases 03–05.
- [x] Create `src/__tests__/batch-auto-placement.test.ts` covering Phase 06.
- [x] Create `src/__tests__/sprint-lifecycle.test.ts` covering Phases 07–11.
- [x] Create `src/__tests__/background-jobs-rollover.test.ts` covering Phase 12.
- [x] Create `src/__tests__/authorization-isolation.test.ts` covering security & RBAC isolation.
- [x] Execute `npm test` and confirm 100% pass rate, zero flaky tests, and clean exit with zero dangling handles/timers.

#### Edge Cases
- Verify `NODE_ENV=test` disables background job intervals so `tsx --test` terminates immediately upon completion.
- Verify existing Milestone 1 test suites (`my-career-track-journey`, `diagnose-security-concurrency`, `scoring-diagnostic-integration`) continue passing with zero regressions.

#### Error Handling
- Asserts every error case returns `{ success: false, message, error: { code, details? } }` with zero stack-trace or secret leakage.

#### Authorization and Data Integrity
- Proves cross-learner `403`, unpaid/expired `403`, non-admin `403`, forged IPN `400`, and append-only `score_ledger`/`audit_logs` integrity automatically on every test run.

#### Automated Testing Requirements
- Every test file lives under `src/__tests__/*.test.ts` and runs automatically via `npm test`.

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
```

#### Backend Acceptance Criteria
1. All existing and newly added backend tests pass 100% under `npm test`.
2. All 30 test areas from Section 20.1 have automated local coverage (with external credential-gated checks explicitly separated for Phase 14).
3. Zero new dependencies added to `package.json`.

#### API Readiness for Future Frontend Integration
Certifies backend contract stability and regression safety before live handoff to the separate future frontend milestone.

#### Definition of Done
- All tasks checked off, full backend test suite green, lint/format/typecheck/build passing, `pathvani-frontend` untouched, and `WORKFLOW.md` updated.

#### Next Phase Dependencies
Directly unlocks Phase 14 (Backend API Readiness, Fresh-DB Migration/Seed Verification & External Sandbox Validation).

---

### Phase 14 — Backend API Readiness, Fresh-DB Migration/Seed Verification & External Sandbox Validation

#### Objective
Complete final backend release certification for this milestone: verify additive migrations (`0000`–`0003`) and idempotent startup seeding on PostgreSQL, audit every implemented API response against the finalized frontend requirements in Section 8 (Frontend Reference Data and Backend API Compatibility Matrix) and Section 11 (API Contract Specifications), execute credential-gated external SSLCommerz Sandbox & AI Gateway verification (recording any unavailable external credentials explicitly as pending rather than pretending verified), and verify strict read-only preservation of `pathvani-frontend` and all existing mock data.

#### Target Repository
Backend (`C:\Projects\pathvani-university-se-lab-project\pathvani-backend`)

#### Prerequisite Phases
Phases 01–13

#### Existing Backend Implementation
- All backend schemas, migration `0003_*`, APIs, services, AI Gateway workflow, background jobs, and automated test suites from Phases 01–13 are complete and green.
- Startup seed logic lives in `src/utils/seed.ts`, `src/db/seeds/foundation.seed.ts`, `src/db/seeds/career-tracks.seed.ts`, and `src/db/seeds/diagnostic-missions.seed.ts`.

#### Frontend Reference
Read-only inspection only (DO NOT modify):
- Verify every finalized screen in Section 5 and every compatibility mapping in Section 8 has a verified, predictable live backend API response ready for the separate future frontend integration milestone.
- Confirm `git -C C:\Projects\pathvani-university-se-lab-project\pathvani-frontend status --short` shows ZERO modifications.

#### Identified Backend Gaps
1. Fresh-DB migration + idempotent startup seed verification must confirm `0000`–`0003` apply cleanly with zero errors and populate updated `subscription_plans` config defaults without clobbering existing rows.
2. Live external sandbox checks (SSLCommerz Sandbox `gwprocess/v4/api.php` + `validationserverAPI.php` + `merchantTransIDvalidationAPI.php`, and live LLM provider call for `sprint_plan_recommendations`) must be clearly separated from local automated tests and recorded honestly based on credential availability.
3. Final API contract audit must confirm zero undocumented response-shape drift between implemented controllers/services and Section 11 / Section 8 documentation.

#### Backend Files to Inspect
- `drizzle/` (`0000`–`0003` + `meta/_journal.json`)
- `src/utils/seed.ts` & `src/db/seeds/*.seed.ts`
- `src/app.ts` & `src/server.ts`
- All route/controller/service files touched in Phases 01–12
- `WORKFLOW.md` (Sections 8, 11, 20, 23)

#### Backend Files to Create
- None (verification, documentation reconciliation, and readiness certification phase).

#### Backend Files to Modify
- `WORKFLOW.md` — Update any verified response examples or field notes if implementation revealed subtle nuances, mark completed checkboxes, and record final verification evidence & any remaining external credential dependencies.
- Minimal surgical bug fixes in `pathvani-backend/src/` ONLY if final migration, seed, or contract verification uncovers a real defect.

#### Database Requirements
- Run `npm run db:check` and `npm run db:migrate` against local PostgreSQL (confirming idempotent re-run of `npm run db:migrate` succeeds cleanly).
- Verify startup seed (`src/utils/seed.ts`) runs idempotently twice in a row without duplicating roles, tracks, packs, or `configurations`.

#### API Contract Requirements
- Verify every single endpoint in Section 11 (#1 through #20) returns its exact documented status codes, envelope, fields, and error codes.
- Verify no production API endpoint silently returns fake/mock business data.

#### Business Rules
1. Never mark external SSLCommerz Sandbox or live LLM verification as completed unless actually executed against valid sandbox credentials/API keys—otherwise record exact pending external verification steps clearly.
2. Confirm `pathvani-frontend` has ZERO modified, added, or deleted files, and all mock data remains preserved in both repositories.
3. Confirm `.env` / `.env.*` files remain untracked and untouched.

#### Implementation Tasks
- [x] Run `npm run db:check` and verify `npm run db:migrate` applies cleanly and idempotently on PostgreSQL (or explicitly document pending DB verification if local PostgreSQL is offline).
- [x] Verify `src/utils/seed.ts` startup seeding populates enriched `subscription_plans` and existing tracks/packs idempotently without errors.
- [x] Audit all 20 API endpoint groups in Section 11 against actual Express routes, Zod validation schemas, and service return DTOs; reconcile any minor doc drift in `WORKFLOW.md`.
- [x] Verify Section 8 (Frontend Reference Data and Backend API Compatibility Matrix) accurately documents every field/enum difference for the future frontend milestone.
- [x] Execute local Backend API Acceptance Scenarios (Section 20.1) via automated `npm test` and live local HTTP smoke checks (`POST/GET/PATCH` against running `pathvani-backend` if DB/Redis are running).
- [x] Execute credential-gated External Sandbox Verification (Section 20.2) for SSLCommerz Sandbox v4 (`SSL_COMMERZ_STORE_ID` / `SSL_COMMERZ_STORE_PASSWORD`, `SSL_COMMERZ_IS_LIVE=false`) and live AI Gateway (`GOOGLE_API_KEY` / `OPENAI_API_KEY`) when configured, OR document exact pending external verification cleanly without fabricating pass status.
  - **Verified Live External Sandbox:** SSLCommerz Sandbox v4 (`gwprocess/v4/api.php` session init returned `https://sandbox.sslcommerz.com/...` `GatewayPageURL` + `sessionKey`; `merchantTransIDvalidationAPI.php` query returned `pending`).
  - **Pending External Configuration:** Live inbound SSLCommerz IPN delivery requires a public HTTPS `APP_URL` tunnel; live LLM `sprint_plan_recommendations` call requires switching `AI_PROVIDER` from local `sandbox` (`dev_deterministic_adapter`) to a live provider key.
- [x] Run final `git status` verification on BOTH `pathvani-backend` (only expected backend changes) and `pathvani-frontend` (100% clean, zero changes) and run all backend verification commands.

#### Edge Cases
- Local environment lacks `SSL_COMMERZ_STORE_ID` or `GOOGLE_API_KEY` → local automated tests (`npm test`) still pass 100% via mocked HTTP & deterministic adapters, while external sandbox verification is explicitly logged as `PENDING EXTERNAL CONFIGURATION` in the handoff report.
- Local backend booted twice consecutively → startup seed and `background_job_runs` startup catch-up remain 100% idempotent with zero duplicate records.

#### Error Handling
- Confirm centralized `error-handler.ts` handles unknown routes (`404`), malformed JSON (`400`), Zod validation errors (`422`), rate limits (`429`), and unexpected errors (`500`) in the single standard error envelope.

#### Authorization and Data Integrity
- Confirm zero secrets, JWTs, or raw PII appear in API responses or server logs during smoke verification.
- Confirm `pathvani-frontend` git tree is 100% unchanged.

#### Automated Testing Requirements
- Full green run of `npm test` (`tsx --test src/__tests__/*.test.ts`) across all unit, service, concurrency, rollover, and authorization suites.

#### Verification Commands
Run from `C:\Projects\pathvani-university-se-lab-project\pathvani-backend`:
```powershell
npm run db:check
npm run lint:check
npm run format:check
npx tsc --noEmit
npm test
npm run build
git -C C:\Projects\pathvani-university-se-lab-project\pathvani-frontend status --short
```
*(Expected `pathvani-frontend` git status output: completely empty — zero modified, added, or deleted files.)*

#### Backend Acceptance Criteria
1. All backend verification commands (`db:check`, `lint:check`, `format:check`, `tsc --noEmit`, `npm test`, `npm run build`) pass cleanly with exit code `0`.
2. Every endpoint contract in Section 11 and every compatibility note in Section 8 matches actual backend code 1:1.
3. `pathvani-frontend` remains completely untouched and all existing mock data remains preserved.
4. Any unverified external credential-dependent check (SSLCommerz Sandbox / live LLM) is explicitly documented as pending rather than falsely marked complete.

#### API Readiness for Future Frontend Integration
Formally certifies `pathvani-backend` as 100% API-ready for the separate future frontend integration milestone covering `My Career Track — Completed State` through `Personalized Weekly Sprint`.

#### Definition of Done
- Every checkbox in Phases 01–14 and Section 23 satisfied (with external credential status explicitly recorded), all backend verification commands green, and `pathvani-frontend` confirmed untouched.

#### Next Phase Dependencies
Backend milestone complete! Ready for handoff to the separate future frontend integration milestone.


---

## 20. Backend Testing, API Contract Verification & Acceptance Scenarios

All verification in this milestone runs strictly against `pathvani-backend` (`npm test` via `tsx --test src/__tests__/*.test.ts`). Frontend changes or browser UI integration are **never** required to verify or complete any phase.

### 20.1 Local Automated Backend Test Coverage Matrix (30 Required Areas)

Every area below MUST be verified deterministically in `pathvani-backend/src/__tests__/*.test.ts` (using Node `node:test`, `node:assert/strict`, `mock.method(globalThis, "fetch", ...)`, and `ENABLE_BACKGROUND_JOBS=false` with zero real financial transactions):

| # | Test Area | Primary Backend Test Suite | Verified Invariant / Contract |
| --- | --- | --- | --- |
| **01** | Authenticated completed Career Track retrieval | `my-career-track-journey.test.ts`, `diagnostic-summary.helper.test.ts` | Returns persisted track metadata, completion flags, counts, `entitlements`, `subscription`, `batch`, `sprintSummary`, and 6-state `nextPreparationAction`. |
| **02** | Dynamic diagnostic summary retrieval | `diagnostic-summary.helper.test.ts`, `my-career-track-journey.test.ts` | Evidence-backed summaries match `GET .../report` 1:1; zero-answer reports return `strongestSkill: null` without inventing strengths/weaknesses. |
| **03** | Subscription eligibility | `payment-sslcommerz.test.ts` | Free learners eligible (`canPurchaseNewPass: true`); active pass blocks repurchase (`409 ACTIVE_PASS_ALREADY_EXISTS`); pending payment blocks duplicate checkout (`409 PENDING_PAYMENT_EXISTS`). |
| **04** | Subscription plan retrieval | `payment-sslcommerz.test.ts` | `GET /api/v1/payments/plans` supports `careerTrackId` or `careerTrackSlug` (rejects both `422`); serves price strictly from `configurations`. |
| **05** | Payment initiation & price tampering rejection | `payment-sslcommerz.test.ts` | `POST /api/v1/payments/checkout` defaults `provider: "sslcommerz"`, requires `acknowledgedTerms: true`, rejects client price fields (`422`), returns `GatewayPageURL`. |
| **06** | SSLCommerz sandbox adapter integration (unit-mocked) | `payment-sslcommerz.test.ts` | Omits `multi_card_name` by default; constructs valid v4 form payloads; extracts safe `paymentMethodLabel` from `card_issuer`/`card_type`. |
| **07** | Callback and IPN processing | `payment-sslcommerz.test.ts` | Callback redirects `302` to `${FRONTEND_URL}/learner/subscription?paymentId=&tranId=&callbackStatus=`; IPN verifies `verify_sign` via timing-safe MD5 (`400 INVALID_IPN_SIGNATURE` + `security` audit log on forgery). |
| **08** | Server-side payment validation & risk holds | `payment-sslcommerz.test.ts` | Enforces exact `tran_id`, `currency`, and integer `amountPoisha` match; holds `risk_level >= 1` (`riskReviewRequired: true`, `payment_risk_review` ticket) without activating until Admin approves via `POST /:id/risk-review`. |
| **09** | Duplicate payment notifications | `payment-sslcommerz.test.ts` | Repeated IPNs and concurrent callback + IPN serialize under `FOR UPDATE`; single activation, single batch placement, zero duplicate audit corruption. |
| **10** | Payment failure and cancellation | `payment-sslcommerz.test.ts` | Fail/cancel callbacks mark payment `failed` (`cancelledByUser: true` on cancel), never activate pass, and allow clean subsequent retry. |
| **11** | Pending payment recovery | `payment-sslcommerz.test.ts`, `background-jobs-rollover.test.ts` | Empty `{}` body on `POST /api/v1/payments/:id/verify` and 15-min reconciliation job query `merchantTransIDvalidationAPI.php` and settle/fail stuck checkouts cleanly. |
| **12** | Subscription activation (3 calendar months `Asia/Dhaka`) | `dhaka-date.test.ts`, `payment-sslcommerz.test.ts` | Month-end clamping verified (`Jan 31 → Apr 30`, `Nov 30 → Feb 28`, leap-year `Nov 30 → Feb 29`); receipt dates saved in `payments.metadata`. |
| **13** | Subscription expiration & preservation | `payment-sslcommerz.test.ts`, `background-jobs-rollover.test.ts` | Hourly job & lazy read sync transition `status = 'expired'`; preserves diagnostic reports, Score Ledger, achievements, valid Passports, and eligible Verified Jobs. |
| **14** | Subscription repurchase | `payment-sslcommerz.test.ts` | Expired enrollment repurchases via verified checkout, reactivates `active` for fresh +3 calendar months, preserves all prior history/receipts. |
| **15** | Automatic batch assignment | `batch-auto-placement.test.ts` | Places into compatible open Career Track batch, persists `batch_joined_at`, sets +3-calendar-month `endDate`, returns zero-PII `LearnerBatchView`. |
| **16** | Concurrent batch placement | `batch-auto-placement.test.ts` | Per-track `pg_advisory_xact_lock` serializes simultaneous activations at `59/60` boundary (`60/60` `'full'` + single auto-created `'open'` batch `1/60`). |
| **17** | Sprint preference persistence | `sprint-lifecycle.test.ts` | `GET/PUT .../preferences` validates 1–7 weekdays, `10–240` min, overrides subset of selected days, non-past interview date, merges cleanly into `intake_profile`. |
| **18** | Personalized Sprint generation | `sprint-lifecycle.test.ts` | Enforces `409 DIAGNOSTIC_REQUIRED`, hybrid AI + deterministic fallback, `packId`/`packVersion` provenance, strict per-day minute budgets, unassessed exclusion from weaknesses, midweek & 0-remaining-day handling, `sprint_generations` recovery endpoints. |
| **19** | Weekly Sprint retrieval | `sprint-lifecycle.test.ts` | `GET .../current` & `/weeks/:n` return full `SprintWeekResponse`, `200` pre-setup (`setupCompleted: false`), read-only expired history (`isReadOnly: true`), config-driven thresholds. |
| **20** | Daily activity retrieval & deferred-module guard | `sprint-lifecycle.test.ts` | Persisted progress counts only; deferred tasks carry `availableInCurrentPhase: false` + `destinationRef`; `POST .../activity` returns `409 ACTIVITY_MODULE_NOT_AVAILABLE` on client forgery attempts. |
| **21** | Schedule modification (`Rest of week` vs `Next week`) | `sprint-lifecycle.test.ts` | `"Next week"` persists `pending_schedule_change` leaving current week untouched; `"Rest of this week"` preserves past/paused days & completed/in-progress tasks and returns confirmed `mock_interviews` `conflicts[]`. |
| **22** | Pause requests (self & extended) | `sprint-lifecycle.test.ts` | Enforces `pause_limits` config, inclusive ranges, `409 PAUSE_OVERLAP`, `422 EXTENDED_PAUSE_APPROVAL_REQUIRED`, and `passExpiresAt` immutability. |
| **23** | Administrator approval & rejection | `sprint-lifecycle.test.ts` | `POST /api/v1/sprints/admin/extended-pauses/:reviewRequestId/review` transitions `sprint_pauses` to `approved`/`active` or `declined`, pauses `sprint_days` only on approval, updates Scoring, never changes `passExpiresAt`. |
| **24** | Early resumption & scheduled cancellation | `sprint-lifecycle.test.ts` | `POST .../pauses/:pauseId/resume` keeps `< today` paused (Consistency/Freshness preserved), restores & rebalances `>= today`, refunds quota on scheduled cancel. |
| **25** | Automatic resumption (`pause_auto_resume`) | `background-jobs-rollover.test.ts` | Midnight `Asia/Dhaka` job transitions `scheduled`/`approved` → `active` on `startDate` and `active` → `completed` after `endDate`. |
| **26** | Weekly rollover (`weekly_sprint_rollover`) | `background-jobs-rollover.test.ts` | Promotes `pending_schedule_change`, discards missed Daily Quests (zero backlog), retains mandatory Chapter Checkpoints, honors overlapping pauses, skips expired passes, isolates per-enrollment errors. |
| **27** | Database persistence & schema integrity | `npm run db:check` + migration verification | Additive migration `0003_*` passes `db:check`, applies cleanly via `db:migrate`, preserves existing data, startup seed is idempotent. |
| **28** | Authorization & ownership enforcement | `authorization-isolation.test.ts` | `401` unauthenticated, `403` cross-learner ownership on every `:enrollmentId`/`:paymentId`/`:pauseId`, `403` free/expired paid-tier gating, `403` non-admin on Admin routes. |
| **29** | Invalid request handling | All suites | Zod `.strict()` rejects unknown fields, malformed UUIDs, invalid enums, out-of-range durations, and past dates with `422 VALIDATION_ERROR`. |
| **30** | Duplicate request & job handling | `payment-sslcommerz.test.ts`, `sprint-lifecycle.test.ts`, `background-jobs-rollover.test.ts` | Idempotent `idempotencyKey` replay on checkout & generation, `409 SPRINT_GENERATION_IN_PROGRESS` partial unique index, and `background_job_runs.run_key` deduplication. |

### 20.2 Separation of Local Automated Tests vs External Credential-Gated Verification

| Verification Category | Requires External Credentials / Live Infrastructure? | Execution & Completion Policy |
| --- | --- | --- |
| **Local Automated Backend Suite (`npm test`, `lint:check`, `format:check`, `tsc --noEmit`, `build`, `db:check`)** | **No** (mocked HTTP for SSLCommerz/AI, pure deterministic assertions, `ENABLE_BACKGROUND_JOBS=false`). | **Mandatory gate** for every phase (Phases 01–14). Must pass 100% before marking any phase complete. |
| **Live PostgreSQL Migration & Startup Seed Check (`npm run db:migrate`, `src/utils/seed.ts`)** | Requires reachable local/dev `DATABASE_URL`. | Run in Phase 02 & Phase 14 when local PostgreSQL is online; if offline, record explicitly as `PENDING LOCAL DB EXECUTION` without fabricating pass status. |
| **Live SSLCommerz Sandbox v4 Check (`gwprocess/v4/api.php`, `validationserverAPI.php`, `merchantTransIDvalidationAPI.php`, IPN)** | Requires valid sandbox `SSL_COMMERZ_STORE_ID` + `SSL_COMMERZ_STORE_PASSWORD` (`SSL_COMMERZ_IS_LIVE=false`) and HTTPS `APP_URL` tunnel for live inbound IPN. | Run in Phase 14 when sandbox credentials are configured; NEVER initiate real financial transactions; if credentials/tunnel are absent, record explicitly as `BLOCKED BY EXTERNAL CONFIGURATION` rather than marking live sandbox verified. |
| **Live LLM Provider Check (`sprint_plan_recommendations`)** | Requires `GOOGLE_API_KEY` or `OPENAI_API_KEY` (`AI_PROVIDER=auto`). | Verify live structured Zod output in Phase 14 when key is present; deterministic fallback (`AI_PROVIDER=sandbox`) is always verified locally. |

---

## 21. Environment Variables and External Dependencies

> **Security & Read-Only Rules:**
> - NEVER read, edit, print, or commit `.env` or `.env.*` in either repository.
> - NEVER modify `pathvani-frontend/.env.example` or any frontend environment files during this milestone.
> - All backend variables below are verified directly against `pathvani-backend/.env.example` and `pathvani-backend/src/config/index.ts`.

### 21.1 Backend Environment Variables (`pathvani-backend`)

| Variable | Status | Required For | Notes |
| --- | --- | --- | --- |
| `NODE_ENV`, `PORT`, `DATABASE_URL` | Existing | Express 5 & PostgreSQL / Drizzle ORM | Required for migrations, seeding, and API persistence. |
| `APP_URL` | Existing | SSLCommerz Callback & IPN URLs | Backend base URL (`http://localhost:5000` locally; public HTTPS tunnel needed only for live inbound SSLCommerz Sandbox IPN). |
| `FRONTEND_URL` | Existing | CORS & SSLCommerz Post-Callback `302` Redirect | Target base URL for `/learner/subscription?paymentId=&tranId=&callbackStatus=` callback redirect (`http://localhost:3000`). |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`, `OTP_SECRET` | Existing | Authentication | Session cookies and refresh rotation. |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_USER`, `REDIS_PASSWORD` | Existing | Rate limiters, AI quotas, Job locks | Distributed `lock:job:<jobName>` in Phase 12 (with PostgreSQL advisory lock fallback when offline). |
| `SMTP_USERNAME`, `SMTP_PASSWORD`, `EMAIL_SENDER` | Existing | Transactional emails | Existing auth/notification flows. |
| `AI_PROVIDER`, `GOOGLE_API_KEY`, `OPENAI_API_KEY`, `AI_MODEL_FAST`, `AI_MODEL_STANDARD`, `AI_MODEL_REASONING`, `AI_TEMPERATURE`, `AI_TIMEOUT_MS`, `AI_RESPONSE_CACHE_TTL_SECONDS` | Existing | AI Gateway (`sprint_plan_recommendations`) | Multi-provider LangChain routing; falls back deterministically when `AI_PROVIDER=sandbox` or provider unavailable. |
| `PAYMENT_PROVIDER_MODE` | Existing (`src/config/index.ts`) | Payment adapter selection | `"auto" \| "sslcommerz" \| "sandbox"` (default `"auto"`). |
| `SSL_COMMERZ_STORE_ID`, `SSL_COMMERZ_STORE_PASSWORD` | Existing | SSLCommerz v4 Hosted Checkout & Validation | Backend-only sandbox merchant credentials. |
| `SSL_COMMERZ_IS_LIVE` | Existing (`src/config/index.ts`) | Sandbox vs Production endpoints | MUST stay `false` during development/sandbox testing. |
| `SSL_COMMERZ_RESTRICT_CHANNEL` | Existing (`src/config/index.ts`) | Channel restriction flag | MUST stay `false` so payment method selection occurs inside SSLCommerz Hosted Checkout. |
| `SSL_COMMERZ_TIMEOUT_MS` | Existing (`src/config/index.ts`) | Gateway HTTP timeout | Default `20000` ms. |
| `ENABLE_BACKGROUND_JOBS` | **NEW (Phase 02)** | Background job scheduler toggle | `"true" \| "false"` (default `true` in dev/prod, `false` in `NODE_ENV=test`). Add to `pathvani-backend/.env.example`. |

### 21.2 External Infrastructure & Credential Dependencies

1. **PostgreSQL 16+:** Local/dev PostgreSQL for `npm run db:migrate` (`0000`–`0003`) and idempotent startup seeding (`src/utils/seed.ts`).
2. **Redis:** For rate limiting, AI quotas, and multi-instance job locks (Phase 12 includes PG advisory lock fallback for local single-node resilience).
3. **SSLCommerz Sandbox Account:** Sandbox `SSL_COMMERZ_STORE_ID` and `SSL_COMMERZ_STORE_PASSWORD` (`https://sandbox.sslcommerz.com`). Browser callbacks work on `localhost:5000`; live server-to-server IPN requires a reachable HTTPS `APP_URL`, while `POST /api/v1/payments/:id/verify` (`{}`) and `pending_payment_reconciliation` work without inbound IPN.
4. **LLM Provider API Key (`GOOGLE_API_KEY` / `OPENAI_API_KEY`):** Optional for local testing (`AI_PROVIDER=sandbox` / deterministic fallback), required for live AI Gateway `sprint_plan_recommendations` validation.

---

## 22. Deferred Features and Future Integration Points

### 22.1 Explicitly Excluded / Deferred Work

1. **Separate Future Frontend Integration Milestone (EXPLICITLY EXCLUDED HERE):**
   - Connecting `pathvani-frontend` API clients, DTO mappers, screens, hooks, and dialogs to these backend APIs.
   - Updating or removing frontend mock data, mock handlers, `/dev/scenarios`, or `localStorage` stores.
2. **Deferred Future Backend & Product Modules (DO NOT IMPLEMENT HERE):**
   - Career Quest mission player & interactive learning challenges
   - Daily Quest execution & scoring
   - Chapter Checkpoint execution & mastery gating
   - Peer Mock Interview matching, scheduling & live sessions
   - Squad Rooms
   - Professional Mock Interview booking & Mentor execution
   - Full Readiness Score dashboard APIs beyond existing snapshots
   - AI Coach interactive chat interface
   - Readiness Passport issuance/viewer flows
   - CV Studio
   - Verified Jobs board & recruiter/mentor/full admin dashboards

### 22.2 Future-Compatible Sprint Activity Contract

Every planned activity inside `sprint_days.planned_tasks` (Phases 08–09) MUST conform to this forward-compatible structure so future backend modules plug in with zero schema breaking changes:

```json
{
	"taskId": "uuid-v4",
	"title": "Database Transactions & Isolation Levels — Practice Mission",
	"taskType": "quest_mission",
	"skillNodeId": "uuid-of-skill-node",
	"skillName": "Database Transactions",
	"conceptLabel": "ACID isolation & row locking",
	"estimatedMinutes": 25,
	"status": "planned",
	"completedAt": null,
	"isMandatoryCheckpoint": false,
	"actionHint": "Focus on ACID isolation anomalies and row locking.",
	"availableInCurrentPhase": false,
	"availabilityNote": "Career Quest missions launch in the next milestone.",
	"referenceId": "uuid-of-approved-quest-mission-or-null",
	"destinationRef": "/learner/career-quest/missions/uuid-of-mission",
	"eligibility": {
		"requiredTier": "paid_pass",
		"requiresPreMentorThreshold": false,
		"minPreMentorScore": null
	}
}
```

### 22.3 Activity Type & Future Module Dependency Matrix

| `taskType` | Immediately Executable in This Milestone? | Future Owning Module | Future Completion Event Hook |
| --- | --- | --- | --- |
| `diagnostic_review` | **Yes (`availableInCurrentPhase: true`)** | Existing Diagnostic Report (`/learner/diagnose/report?tab=skill-map`) | Read-only navigation (never awards Mastery/XP) |
| `quest_mission` / `independent_challenge` | **No (`availableInCurrentPhase: false`)** | Career Quest Engine | `questMissionService.submitAttempt` → `sprintActivityService.recordCompletedActivityInternal` |
| `daily_quest` | **No (`availableInCurrentPhase: false`)** | Quest Mission Engine (Daily Quest mode) | `questMissionService.submitAttempt` → `sprintActivityService.recordCompletedActivityInternal` |
| `targeted_review` | **No (`availableInCurrentPhase: false`)** | Targeted Review Queue | Review queue completion hook (NEVER contributes to Mastery) |
| `chapter_checkpoint` | **No (`availableInCurrentPhase: false`)** | Chapter Checkpoint Engine | `questMissionService.submitCheckpoint` → `sprintActivityService.recordCompletedActivityInternal` |
| `peer_interview` / `peer_interviewer` | **No (`availableInCurrentPhase: false`)** | Peer Mock Interview & Squads | Completed peer scorecard confirmation → `recordCompletedActivityInternal` |
| `mentor_interview` | **No (`availableInCurrentPhase: false`)** | Mentor Mock Interview | Verified mentor scorecard submission (requires config Pre-Mentor threshold) → `recordCompletedActivityInternal` |

### 22.4 Internal Completion Synchronization Contract (`recordCompletedActivityInternal`)

Future backend modules will invoke `sprintActivityService.recordCompletedActivityInternal(tx, { enrollmentId, calendarDateDhaka, taskId, taskType, sourceEntityId, minutesSpent, completedAt })` inside their own verified completion transaction to update `sprint_days.planned_tasks[i].status = "completed"`, recompute `sprint_days.dayStatus`, and keep Weekly Sprint progress strictly independent of Readiness Score and Mastery.

---

## 23. Final Definition of Done

This backend development and API readiness milestone is **DONE** only when ALL of the following conditions are verified and recorded:

- [x] **All 14 Backend Phases Completed:** Every actionable task checkbox in Phases 01 through 14 is completed and verified.
- [x] **All Required Backend APIs Implemented:** All 20 endpoint groups in Section 11 are implemented, validated with Zod `.strict()`, and returning predictable, documented response contracts.
- [x] **Database Structures & Migrations Completed and Verified:** Additive Drizzle migration `0003_*` is generated via `npm run db:generate`, passes `npm run db:check`, applies cleanly via `npm run db:migrate`, and preserves all existing data.
- [x] **Dynamic Diagnostic Summaries Live:** `GET /api/v1/enrollments/:enrollmentId/career-track-overview` and `GET /api/v1/learner/journey` return persisted, evidence-backed diagnostic summaries and 6-state next actions without fabricating strengths or weaknesses.
- [x] **Subscription & Payment Functionality Ready:** Backend `configurations` exclusively controls pricing; 3-calendar-month `Asia/Dhaka` activation, expiry, preservation, refunds, receipt history, and repurchase are implemented and tested.
- [x] **SSLCommerz Sandbox Integration Verified (Subject to Credentials):** Hosted Checkout v4, callback redirect to `/learner/subscription`, strict IPN `verify_sign` rejection, `risk_level >= 1` manual holds, and empty-body `/verify` reconciliation pass automated tests; live SSLCommerz Sandbox v4 session init (`gwprocess/v4/api.php`) and transaction query (`merchantTransIDvalidationAPI.php`) verified against `https://sandbox.sslcommerz.com` (live inbound IPN awaits a public HTTPS `APP_URL` tunnel; live LLM `sprint_plan_recommendations` call awaits switching `AI_PROVIDER` from `sandbox`).
- [x] **Automatic Batch Assignment & Learner Batch API Functional:** Concurrency-safe `pg_advisory_xact_lock` placement, overflow batch creation, `batch_joined_at`, and zero-PII learner Batch retrieval work cleanly.
- [x] **Sprint Preferences, Generation, Weekly Schedules & Activities Functional:** Preferences, hybrid AI + deterministic generation (`sprint_generations`), full `SprintWeekResponse`, and future-compatible deferred-module guards work against PostgreSQL.
- [x] **Schedule Editing, Pause & Resume Functional:** `"Next week"` (`pending_schedule_change`), `"Rest of this week"` rebalancing with booking `conflicts[]`, range-based `sprint_pauses`, Admin approval/rejection, early resumption, Consistency exclusion, Freshness suspension, and `pass_expires_at` immutability are verified.
- [x] **Background Jobs & Weekly Rollover Ready:** Zero-dependency `src/jobs/` runner (Monday `00:05` rollover, hourly expiry sync, daily `00:02` pause auto-resume, 15-min payment reconciliation) and Admin triggers operate idempotently via `background_job_runs` with graceful shutdown and zero leaked test timers.
- [x] **Backend Automated Tests Pass:** `npm test` (`tsx --test src/__tests__/*.test.ts`) passes 100% across all Milestone 1 and Milestone 2 suites.
- [x] **Backend Validation Commands Pass:** `npm run db:check`, `npm run lint:check`, `npm run format:check`, `npx tsc --noEmit`, `npm test`, and `npm run build` all exit `0` in `pathvani-backend`.
- [x] **API Contracts Ready for Future Frontend Integration:** Section 8 Compatibility Matrix and Section 11 contracts are verified 1:1 against actual backend responses.
- [x] **Frontend Repository Strictly Unchanged:** `git -C C:\Projects\pathvani-university-se-lab-project\pathvani-frontend status --short` outputs zero modified, added, or deleted files.
- [x] **Existing Mock Data Preserved:** All frontend mock data, mock handlers, `/dev/scenarios`, localStorage/sessionStorage mock stores, backend test fixtures, and seed data remain intact; zero fake/mock fallback responses exist inside production backend APIs.
- [x] **Clean Repository Hygiene:** Zero `.env` / `.env.*` files read, modified, or committed; zero `dist/` / `node_modules/` committed; zero unauthorized dependency changes in `package.json`.
