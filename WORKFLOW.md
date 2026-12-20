# Pathvani Backend — My Career Track & Free Diagnose Implementation Roadmap

> [!IMPORTANT]
> **Execution Rule for Coding Agents:** This document is the authoritative, self-contained backend implementation roadmap for the **Learner → Preparation → My Career Track & Free Diagnose** journey (from Career Track selection through Recommended Preparation Priorities). Before executing any phase (`"Implement Phase XX from WORKFLOW.md"`), verify the referenced backend files, [AGENTS.md](./AGENTS.md), and [pathvani-project-document.md](./pathvani-project-document.md). After every code change, run `npm run lint:check`, `npm run format:check`, `npx tsc --noEmit`, and `npm run build` from `pathvani-backend`.

---

## 1. Scope and Objectives

### 1.1 In-Scope Learner Journey

This roadmap covers the complete backend architecture, database evolution, REST API contracts, AI orchestration boundaries, security enforcement, and verification steps for the **Learner → Preparation → My Career Track** flow:

1. **Career Track Discovery and Selection** (`/learner/career-track`, `/learner/onboarding/career-track`) — search-first discovery without pre-listing roles, minimal preview, enrollment creation, pre-diagnostic track change, and post-start locking.
2. **Learner Profile Completion** (`/learner/onboarding/profile`) — candidate background form (education, technical skills, previous training, work/project experience), debounced draft autosave, validation, and profile completion state.
3. **CV Upload and Management** (`/learner/onboarding/cv`) — temporary PDF/DOCX CV upload, private authenticated storage, metadata retrieval, replacement, deletion, automatic retention expiry, and text extraction interface.
4. **My Career Track Overview** (`/learner/career-track`) — unified learner journey & track overview displaying track metadata, onboarding completion indicators, dynamic 6-area test coverage, deliverables, remaining free diagnostic entitlement, and state-driven CTA.
5. **Skill Test Instructions & Configuration** (`/learner/diagnose`) — role-specific test metadata, approved versioned Role Knowledge Pack grounding, question formats, untimed/estimated duration, and strict hiding of reference answers and rubrics.
6. **Skill Test Execution** (`/learner/diagnose/assessment`) — starting/resuming the single free attempt, written-answer submission, debounced autosave, Skip, Flag for review, Question Navigator, Save & Exit, refresh recovery, and concurrency protection.
7. **Review & Final Submission** (`/learner/diagnose/assessment` review state) — answered/unanswered/flagged summary, pre-submission answer edits, confirmation permitting unanswered questions, atomic/idempotent submission, and post-submission immutability.
8. **AI Diagnostic Analysis** (processing view & backend orchestration) — evaluating answered responses against approved Role Knowledge Packs and Scoring Guides via LangChain AI Gateway, treating unanswered questions as unassessed, managing `processing`/`completed`/`failed` states, safe retry without consuming another free attempt, and deterministic development-only testing without live AI credentials.
9. **AI Skill-Gap Report** (`/learner/diagnose/report?tab=report`) — structured 4-quadrant findings (strengths, needs improvement, missing concept, observable written communication), answer-specific evidence, unassessed area notices, and immutable report persistence.
10. **Initial Skill Map** (`/learner/diagnose/report?tab=skill-map` & `/learner/skill-map`) — visual 6-node role skill tree and full `Skill → Topic → Concept` hierarchy using the 5 official statuses, seeding initial Mastery via the append-only Score Ledger without awarding `mastered` or simulating professional verification.
11. **Recommended Preparation Priorities** (`/learner/diagnose/report?tab=priorities`) — ranked, evidence-backed preparation topics with improvement rationale and concrete practice steps, excluding unassessed areas from false weakness rankings, and seamlessly returning to My Career Track.

### 1.2 Explicitly Out of Scope (Preserved, Not Rebuilt)

The following features are **excluded** from implementation work in this roadmap, though their existing backend modules, tables, and routes MUST be preserved without regressions:

- **Payments & 3-Month Pass** (`src/modules/payment/*`, `src/db/schema/payment.ts`) — preserve existing endpoints and `accessTier` / `passExpiresAt` contracts.
- **Platform-Managed Batches** (`src/modules/batch/*`, `src/db/schema/batch.ts`) — preserve existing CRUD and auto-placement hooks.
- **Personalized Weekly Sprint & Pauses** (`src/modules/sprint/*`, `src/db/schema/sprint.ts`) — preserve compatibility with `enrollments.intakeProfile`, `enrollments.skillMap`, and `mission_attempts.aiEvaluation.skillGapReport`.
- **Career Quest (Standard Missions, Checkpoints, Daily Quest, Review Queue), Peer Mock Interviews, Mentors & Professional Mock Interviews, Readiness Passport, AI Coach, CV Studio, Verified Jobs, Governance/Disputes, and Scheduled Cron Workers** — schemas already exist in `src/db/schema/`; do not implement those features under this roadmap.

### 1.3 Governing Business Rules (Doc & `AGENTS.md`)

- **Single-tenant centralized model (Doc §1, §4.2):** Pathvani centrally owns all Career Tracks, Skill Nodes, Role Knowledge Packs, Scoring Guides, and versioned configurations.
- **Backend enforces all access control and state transitions (Doc §5.1, §12.1):** Never trust client-supplied `userId`, `role`, completion flags, scores, or free-attempt eligibility.
- **Strict Free Diagnostic Quota (Doc §5.1):** _"Each free learner receives one diagnostic assessment and one skill-gap report."_ Enforced server-side at the **learner level** (not merely per enrollment).
- **Versioned Grounding & Traceability (Doc §8 Feature 4.3, §10.2, §10.5):** Every diagnostic assessment instance, attempt, report, and Score Ledger entry pins the active `packId`, `packVersion`, `contentVersion`, `scoringGuide` reference, and scoring `configId`. Historical records are never mutated when a pack or configuration updates.
- **Append-Only Score Ledger (Doc §8 Feature 7.15):** Never `UPDATE` or `DELETE` `score_ledger` rows. Diagnostic assessments write `diagnostic` ledger entries only after server-side Zod validation of AI output, and **only for assessed skills**.
- **Unanswered ≠ Incorrect:** Skipped or blank diagnostic questions remain `not_assessed` (`estimate: null`) and do not write zero-score `score_ledger` entries.
- **Initial Estimate ≠ Professional Verification (Doc §8 Feature 2 Step 5, §8 Feature 8.2):** Diagnostic outputs are clearly labeled as initial estimates (`isInitialEstimate: true`), never award `mastered` status alone, and keep `Mentor Score` in `pending` state.
- **Privacy, Consent & Fairness (Doc §12.1–§12.7):** No audio/video storage; temporary CV storage with mandatory expiry timestamp and private owner-only access; no emotion recognition, facial analysis, or personality inference; learner data is never sent to AI providers for model training.
- **Exact Glossary Naming (Doc §16):** Use `career_track`, `role_knowledge_pack`, `scoring_guide`, `quest_mission`, `skill_map`, `score_ledger`, `skill_gap_report`, `readiness_score`, `mastery` verbatim.

---

## 2. Architectural Conventions

All work in this roadmap adheres strictly to [AGENTS.md](./AGENTS.md) and existing `pathvani-backend` patterns:

| Dimension                      | Convention                                                                                                                                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Runtime & Language**         | Node.js + Express 5 (async errors forward automatically without `try/catch` boilerplate), TypeScript 7 (`strict: true`, `noUncheckedIndexedAccess: true`, `isolatedModules: true`), ESM (`"type": "module"`, NodeNext).                                                  |
| **Imports**                    | All relative imports MUST include `.js` extensions (e.g., `import { x } from "./foo.js"`). Use `import type` for type-only imports.                                                                                                                                      |
| **Layering**                   | `routes` (auth + Zod validation + enrollment guard) → `controller` (HTTP request/response only, zero DB access) → `service` (business logic, transactions, audit logs) → Drizzle ORM (`src/db/schema/*`).                                                                |
| **Validation**                 | Zod 4 `.strict()` schemas at route boundaries via `validateRequest({ body, params, query })` (`src/middleware/validate-request.ts`). Validated query lives in `res.locals.validatedQuery`.                                                                               |
| **Response Envelope**          | Success: `{ success: true, message, data?, meta? }` via `sendResponse` (`src/utils/send-response.ts`). Failure: `{ success: false, message, error: { code, details? } }` via `AppError` (`src/utils/app-error.ts`) + `errorHandler` (`src/middleware/error-handler.ts`). |
| **Error Codes**                | Stable `UPPER_SNAKE_CASE` codes. Correct HTTP statuses: `400`, `401`, `403`, `404`, `409`, `413`, `422`, `429`, `502`, `503`.                                                                                                                                            |
| **Database**                   | PostgreSQL via `pg` + Drizzle ORM. `snake_case` plural tables; `camelCase` TS properties. Migrations strictly via `npm run db:generate` + `npm run db:migrate` (never `db:push` on shared DB, never hand-edit generated SQL or `drizzle/meta/`).                         |
| **Transactions (`pg` safety)** | Inside `db.transaction(async (tx) => ...)`, run queries sequentially on `tx` (matching `scoring.service.ts` and `diagnose.service.ts`).                                                                                                                                  |
| **Formatting & Linting**       | Biome (`tabs`, double quotes, organized imports, `noExplicitAny` warning). Never disable rules with `@ts-ignore`, `@ts-expect-error`, or `biome-ignore`.                                                                                                                 |
| **Additive Compatibility**     | Existing response fields are contracts. Changes to existing endpoints MUST be additive; never silently rename or drop fields consumed by Stage 7 (Payments), Stage 8 (Sprint), or Postman.                                                                               |
| **Dependencies & Secrets**     | Never read/edit/commit `.env` or `.env.*` (only `.env.example` is tracked). Do not add/remove/upgrade npm dependencies without explicit user approval.                                                                                                                   |

---

## 3. Existing Implementation Audit

Every existing module, table, middleware, and seed in `pathvani-backend` has been audited directly from source code (not from prior documentation).

### 3.1 Module-by-Module Classification

| Component / File Path                                                                                                 | Classification       | Verified Current State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Required Action for This Roadmap                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Auth & Sessions** (`src/modules/auth/*`, `src/lib/passport.ts`, `src/utils/jwt.ts`, `src/utils/cookies.ts`)         | **REUSE**            | Complete JWT + HttpOnly cookie + refresh token rotation with OWASP family reuse detection, OTP verification, Google OAuth, `GET /api/v1/auth/me`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Reuse as-is. Learners authenticate via verified session.                                                                                                                                                                                                                                                                                                                                                            |
| **Core Middleware** (`require-auth.ts`, `validate-request.ts`, `error-handler.ts`, `rate-limiter.ts`, `not-found.ts`) | **REUSE**            | Production-grade RBAC (`requireAuth`, `optionalAuth`), Zod boundary validation, centralized error envelope, IP rate limiting.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Reuse as-is. Add dedicated rate limiters on CV upload and AI diagnostic submit/retry routes.                                                                                                                                                                                                                                                                                                                        |
| **Enrollment Guard** (`src/middleware/require-enrollment.ts`)                                                         | **REUSE**            | Enforces UUID validation, learner ownership isolation (`403 ENROLLMENT_ACCESS_DENIED`), admin override, `hasActivePaidPass`, `isPassExpired`, tier & eligibility gating.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Reuse across all enrollment-scoped routes.                                                                                                                                                                                                                                                                                                                                                                          |
| **Audit Logs** (`src/modules/audit-log/*`, `src/db/schema/governance.ts`)                                             | **REUSE**            | Append-only `audit_logs` with `DbOrTx` support and recursive secret/PII key scrubbing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Reuse for CV deletion, diagnostic analysis failures/retries, and admin pack updates.                                                                                                                                                                                                                                                                                                                                |
| **Versioned Configurations** (`src/modules/configuration/*`, `src/db/schema/scoring.ts`)                              | **REUSE**            | 8 typed versioned configs (`scoring_weights`, `unlock_thresholds`, `ai_limits`, `freshness_rules`, etc.) with track-level overrides and global defaults.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Reuse `ai_limits`, `scoring_weights`, `freshness_rules`, `practice_credits`.                                                                                                                                                                                                                                                                                                                                        |
| **User Profile** (`src/modules/user/*`, `src/db/schema/auth.ts`)                                                      | **EXTEND**           | `PATCH /api/v1/users/me` updates `fullName`, `phone`, `profile` (`UserProfileJson`: `education`, `existingSkills`, `previousTraining`, `experienceSummary`, URLs).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Extend `UserProfileJson` additively (`city`, `educationLevel`, `currentStatus`, `institution`, `fieldOfStudy`) and sync candidate background when enrollment profile completes.                                                                                                                                                                                                                                     |
| **Career Tracks & Packs** (`src/modules/career-track/*`, `src/db/schema/career-track.ts`)                             | **UPDATE / EXTEND**  | Full CRUD for `career_tracks`, 3-level `skill_nodes` (`skill→topic→concept`), and immutable versioned `role_knowledge_packs` with 4-level `scoringGuide`. Gaps: no `?q=` alias, no `category`/`slug` search, no `requireQuery` mode, no slug lookup on `GET /:id`, no `icon` or `assessmentHeadline`/`assessmentAreas` metadata, only 2 tracks seeded.                                                                                                                                                                                                                                                                                                                                                                                                                        | Add `icon` & track overview/assessment metadata (`career_tracks`, `skill_nodes`), support `?q=` + `category`/`slug` matching + `requireQuery`, support slug-or-UUID detail lookup, and enrich active pack/assessment area responses.                                                                                                                                                                                |
| **Enrollments** (`src/modules/enrollment/*`, `src/db/schema/enrollment.ts`)                                           | **UPDATE / EXTEND**  | `POST /api/v1/enrollments`, `GET /me`, `GET /:id`, `PATCH /:id/intake-profile`. Gaps: `intakeProfile` lacks Step 02 fields (`educationalBackground`, `technicalSkills`, `previousTraining`, `experience`, `educationLevel`, `currentStatus`, `weeklyHours`, `preferredSchedule`, `preparationPreferences`, `preferredStudyDays`); no `intakeDraft` column; no `onboardingState` timestamps; no pre-diagnostic Career Track switching; no `learner/journey` or overview endpoint.                                                                                                                                                                                                                                                                                              | Add `intakeDraft` and `onboardingState` columns, extend `IntakeProfileJson` additively, add pre-diagnostic track selection/switch flow, add draft autosave endpoint, and add My Career Track overview & learner journey bootstrap endpoints.                                                                                                                                                                        |
| **CV File Storage & Multer** (`src/lib/storage/*`, `src/middleware/upload-cv.ts`)                                     | **UPDATE / EXTEND**  | `cvStorageService` with Cloudinary REST + in-memory Sandbox adapters, 5 MB limit, audio/video ban, magic-byte validation, mandatory `expiresAt` (24h diagnostic / 30d app), `cleanupExpiredCvAssets()`. Gaps: `CvAssetJson` lacks `fileSize` & `mimeType`; Cloudinary uploads publicly instead of `authenticated` private mode; no signed download URL generator; allows `text/plain` publicly; no PDF/DOCX text extraction adapter; no `GET /cv` or `DELETE /cv` endpoints.                                                                                                                                                                                                                                                                                                  | Add `fileSize`, `mimeType`, `accessMode` to `CvAssetJson`; switch Cloudinary uploads to authenticated/private delivery with short-lived signed download URLs; add `GET /cv` and `DELETE /cv`; align MIME rules to PDF/DOCX; add pluggable PDF/DOCX text extractor interface.                                                                                                                                        |
| **Diagnose Module** (`src/modules/diagnose/*`, `src/db/schema/quest-mission.ts`)                                      | **UPDATE / EXTEND**  | 6 endpoints exist (`status`, `cv`, `start`, `draft`, `submit`, `report`). Gaps: enforces 1-attempt per enrollment instead of per free learner; does not enforce profile+CV onboarding completion before start; `start` lacks `estimatedMinutes`/`timeLimitMinutes`/`instructions`/rich question metadata; `draft` requires non-empty responses and lacks `flaggedQuestionIds`/`currentIndex`/optimistic locking; `submit` rejects unanswered questions (`422`); no `review` endpoint; synchronous AI execution with no `processing`/`failed` states or `retry-analysis`; fallback assigns `overallScore` to unassessed skills; report shape lacks 4-quadrant `findings`, 6-node `skillMapNodes`, structured `priorities[]`, answer-specific feedback, and unassessed notices. | Evolve into full Phase 04–12 Diagnose engine: add `diagnostic_reports` table, learner-level free quota check, onboarding gate, rich question preparation, full player draft/flag/skip/index/concurrency support, review summary, partial-answer atomic submission, `processing`/`completed`/`failed` analysis lifecycle + safe retry, and full structured Skill-Gap Report + Initial Skill Map + Ranked Priorities. |
| **AI Gateway & LangChain** (`src/lib/ai/*`, `src/modules/ai-gateway/*`)                                               | **UPDATE / EXTEND**  | Strong foundation: `initChatModel` (`google-genai`, `openai`), model tier routing (`fast`/`standard`/`reasoning`), PII redactor, token budgeter, DB-only scoped Role Knowledge Pack RAG (`rag.service.ts`), Redis quota & response cache, `PROMPT_REGISTRY` with 6 workflows + Zod validation + `audit_logs`. Gaps: `AI_PROVIDER=auto` silently falls back to `sandbox` in `production` (unsafe!); `diagnostic_skill_gap` prompt/schema lacks per-question evaluation, 4-quadrant findings, unassessed-question rules, and structured ranked priorities; no diagnostic question preparation workflow contract.                                                                                                                                                                | Add fail-closed production guard (`NODE_ENV=production` never resolves to sandbox), tag `generatorMode` explicitly, upgrade `diagnostic_skill_gap` input/output Zod schemas & prompt (`v2.0.0`) + deterministic dev adapter, and define optional LangChain `diagnostic_question_generation` workflow contract (disabled/deferred for live provider verification).                                                   |
| **Scoring Engine & Score Ledger** (`src/modules/scoring/*`, `src/db/schema/scoring.ts`)                               | **REUSE / UPDATE**   | Complete append-only `score_ledger`, `mastery.service.ts` (best-3-of-last-5, freshness decay/pause/restoration), `consistency.service.ts`, `peer-score.service.ts`, `mentor-score.service.ts`, `eligibility-gate.service.ts`, `achievements.service.ts`, `scoring.service.ts`. Gap: `mapMasteryScoreToStatus` awards `mastered` at `>= 80` even if a skill's only evidence is a `diagnostic` baseline estimate.                                                                                                                                                                                                                                                                                                                                                               | Reuse entire engine; update `mapMasteryScoreToStatus` so diagnostic-only evidence caps Initial Skill Map status at `proficient` (requiring independent practice/checkpoint/mentor evidence to reach `mastered`), and ensure unassessed diagnostic skills write zero ledger rows (`not_assessed`).                                                                                                                   |
| **Database Seeds** (`src/db/seeds/*`, `src/utils/seed.ts`)                                                            | **EXTEND**           | `foundation.seed.ts` (admin + 8 configs), `career-tracks.seed.ts` (2 tracks + packs + skill trees), `diagnostic-missions.seed.ts` (2 v1.0.0 diagnostic missions with 6–7 mixed challenges incl. MCQ), `seed.ts` (dev test users).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Extend track/skill seeds with icons, `assessmentHeadline`, and 6 assessment area alignments; add versioned `v2.0.0` written-answer diagnostic mission seeds (preserving `v1.0.0` archived); optionally add searchable Career Track catalog rows with status clearly separating fully configured tracks.                                                                                                             |
| **Payments, Batches, Sprint** (`src/modules/payment/*`, `batch/*`, `sprint/*`)                                        | **REUSE (Preserve)** | Implemented in Stages 3, 7, 8.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Out of scope for modification; preserve full backward compatibility (especially `enrollments.intakeProfile` and `missionAttempts.aiEvaluation.skillGapReport` read by `sprint-planner.service.ts`).                                                                                                                                                                                                                 |
| **Live AI Provider Connectivity** (Gemini / OpenAI API keys & manual E2E LLM verification)                            | **DEFERRED**         | Code is wired via `initChatModel`, but live API keys are unconfigured and live LLM quality/latency verification is deferred.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Documented in Section 12 (**Deferred Milestone — Live AI Provider Integration**). Does not block Phases 01–13.                                                                                                                                                                                                                                                                                                      |
| **Automated Test Suite** (`package.json` `"test"` script)                                                             | **CREATE**           | Currently placeholder `exit 1`; no test files exist in `pathvani-backend`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Create comprehensive integration & unit tests in Phase 13 using built-in `node:test` + `tsx` (no new dependencies required unless explicitly approved).                                                                                                                                                                                                                                                             |

### 3.2 Obsolete / Legacy Assumptions & Safe Migration Strategy

Do **not** delete existing working code prematurely. The following legacy behaviors in the current codebase are superseded by this roadmap and must be migrated safely:

| Legacy Behavior & Location                                                                                             | Dependents                                        | Safe Migration Strategy                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Mandatory all-answers check** in `diagnose.service.ts` (`INCOMPLETE_DIAGNOSTIC_RESPONSES`, lines 834–848)            | Current Postman `Submit Diagnostic` sample        | Remove rejection of blank answers in Phase 08; treat missing/blank answers as `unassessed`. Existing full-answer requests continue passing identically.                                                                                    |
| **Fallback `overallScore` seeding for all root skills** in `diagnose.service.ts` (lines 906–916)                       | `score_ledger` writes during submit               | Replace in Phase 09/11 so only skills with at least 1 answered question receive `diagnostic` ledger rows; unanswered skills stay `not_assessed`.                                                                                           |
| **String-prefix skill resolution** (`diag:<slug>` in `resolveChallengeRootSkill`, `diagnose.service.ts` lines 192–220) | `diagnostic-missions.seed.ts` v1.0.0              | Keep `diag:<slug>` as backward-compatible fallback for v1.0.0 missions, while prioritizing explicit `challenge.skillNodeId` and `challenge.areaId` introduced in Phase 06.                                                                 |
| **Flat string responses map** (`Record<string, string>` in `diagnose.validation.ts`)                                   | Existing Postman `Save Draft` / `Submit` requests | Accept **both** structured `ResponseMap` (`{ questionId, type: "text", text, updatedAt }`) used by the frontend AND legacy `Record<string, string>` via a Zod union/normalizer so existing Postman callers do not break during transition. |
| **Silent `auto → sandbox` AI fallback in production** (`src/lib/ai/ai-model.factory.ts` lines 71–80)                   | `aiGatewayService.executeWorkflow`                | Keep `auto → sandbox` strictly for `NODE_ENV !== "production"`; fail closed (`503 AI_PROVIDER_NOT_CONFIGURED`) in `production` in Phase 09.                                                                                                |
| **Public Cloudinary raw CV upload** (`src/lib/storage/cloudinary.adapter.ts`)                                          | `cvStorageService.uploadTemporaryCv`              | Add `type: "authenticated"` on new uploads in Phase 04; keep `deleteFile` handling both legacy public and authenticated `public_id` assets gracefully during expiry cleanup.                                                               |
| **v1.0.0 diagnostic missions with `mcq` challenge** (`src/db/seeds/diagnostic-missions.seed.ts`)                       | Existing DB rows if already seeded                | Do **not** `DELETE` v1.0.0 missions (historical `mission_attempts` have `ON DELETE RESTRICT`). Mark v1.0.0 `archived` and seed v2.0.0 `approved` written-answer missions in Phase 06.                                                      |
| **Prior multi-feature `WORKFLOW.md` (Stages 0–17)**                                                                    | Historical reference only                         | Replaced completely by this focused roadmap; all Stage 0–8 backend implementations remain intact in `src/`.                                                                                                                                |

---

## 4. Frontend-to-Backend Gap Analysis & Conflict Resolutions

Inspecting `C:\Projects\pathvani-university-se-lab-project\pathvani-frontend` alongside `pathvani-backend` and `pathvani-project-document.md` revealed **12 concrete gaps and conflicts**. Each is resolved explicitly below:

| #       | Area                                                               | Frontend Expectation (`pathvani-frontend`)                                                                                                                                                                                                                                                                                                      | Existing Backend (`pathvani-backend`)                                                                                                                                                                                                                                          | Project Doc Requirement                                                                                                                                                                                                                   | Agreed Resolution                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **G1**  | **Career Track Search & Empty State**                              | `CareerTrackSearchStep.tsx` shows no tracks initially; calls `GET /api/v1/career-tracks?q=...` (300ms debounce); matches title & category; expects `{ slug, title, category, icon }`.                                                                                                                                                           | `GET /api/v1/career-tracks` only accepts `?search=`, returns all tracks when empty, matches `name` + `description` only, has no `icon`.                                                                                                                                        | Dynamic search/discovery; no hardcoded frontend tracks (§4.2, §10.1).                                                                                                                                                                     | Accept both `?q=` and `?search=`, search across `name`, `category`, `slug`, `description`, add optional `?requireQuery=true` (returns `[]` when query empty), return `icon`, `title` (additive alias of `name`), `slug`, `category` plus pagination `meta`.                                                                                                                                                                                                                                                                                                                                                       |
| **G2**  | **Career Track Lookup by Slug & Coverage Areas**                   | `MyCareerTrackScreen.tsx` calls `GET /api/v1/career-tracks/:slug` expecting `assessmentHeadline` and 6 `assessmentAreas` (`{ id, title, description, icon }`).                                                                                                                                                                                  | `GET /api/v1/career-tracks/:id` only accepts UUID; table has no `icon`, `assessmentHeadline`, or `assessmentAreas`.                                                                                                                                                            | Role-specific skills & pack metadata stored dynamically in DB (§4.2, §10.2).                                                                                                                                                              | Support **UUID or slug** on `GET /api/v1/career-tracks/:idOrSlug`. Add `icon`, `level`, and `metadata` JSONB (`assessmentHeadline`, `shortDescription`, `overview`, `responsibilities`) to `career_tracks`, plus `icon` & optional `assessmentAreaId` metadata on root `skill_nodes`, returning derived `assessmentAreas[]` deterministically.                                                                                                                                                                                                                                                                    |
| **G3**  | **Track Catalog Size (2 vs 21 Tracks)**                            | `career-track-selection.ts` lists 21 searchable roles across 10 categories; `track-assessment-builder.ts` dynamically builds tests for tracks without hand-authored banks.                                                                                                                                                                      | `career-tracks.seed.ts` seeds 2 complete tracks (`frontend-developer`, `backend-developer`).                                                                                                                                                                                   | Prototype requires 1–2 complete Career Tracks; architecture must support adding more without code changes (§14.2).                                                                                                                        | Keep `frontend-developer` and `backend-developer` as the 2 fully seeded tracks with approved Role Knowledge Packs & Skill Trees (Phase 01/06). Ensure search, enrollment, and diagnostic preparation work dynamically for **any** Career Track added via Admin APIs/seeds without code changes. Reject enrollment into a track lacking an active approved pack (`409 CAREER_TRACK_NO_ACTIVE_PACK`) cleanly.                                                                                                                                                                                                       |
| **G4**  | **Track Selection vs Pre-Diagnostic Track Switching**              | `enrollmentClient.selectCareerTrack(slug)` allows creating an enrollment OR changing the selected Career Track anytime **before** the Skill Test starts; locks track once attempt exists (`CAREER_TRACK_LOCKED`).                                                                                                                               | `POST /api/v1/enrollments` takes `{ careerTrackId }` and fails with `409 ENROLLMENT_ALREADY_EXISTS` on same track; no switch endpoint.                                                                                                                                         | Free learner selects 1 track for free Diagnose (§5.1); schema supports multi-track (`unique(user_id, career_track_id)`).                                                                                                                  | Preserve `POST /api/v1/enrollments` (accepting `careerTrackId` OR `careerTrackSlug`, idempotent if already enrolled in the same free pre-diagnostic track). Add `PATCH /api/v1/enrollments/:id/career-track` to switch track **only** while `accessTier === 'free'` and no diagnostic attempt exists (`409 CAREER_TRACK_LOCKED` otherwise).                                                                                                                                                                                                                                                                       |
| **G5**  | **Learner Profile Fields & Draft Autosave**                        | Step 02 (`CandidateProfileStep.tsx`) captures 4 required/optional fields (`educationalBackground`, `technicalSkills[]`, `previousTraining`, `experience`) + debounced 600ms draft autosave (`intakeDraft`) + `onboarding.profileCompletedAt`.                                                                                                   | `users.profile` has `education`, `existingSkills`, `previousTraining`, `experienceSummary`; `enrollments.intakeProfile` only has `targetRole`, `weeklyStudyDays`, `preferredPace`, `selfReportedSkills`, `goals`. No `intakeDraft` or `profileCompletedAt`.                    | Doc §8 Feature 2 Step 2 lists: Educational background, Existing technical skills, Previous training, Work/project experience, Target role, CV/resume.                                                                                     | Extend `enrollments` with `intake_draft` JSONB and `onboarding_state` JSONB (`careerTrackSelectedAt`, `profileCompletedAt`, `cvUploadedAt`). Extend `IntakeProfileJson` additively with all Step 02 + Sprint fields. Add `PATCH /api/v1/enrollments/:id/intake-profile/draft` (partial autosave) and update `PUT`/`PATCH /api/v1/enrollments/:id/intake-profile` (validates required fields, sets `profileCompletedAt`, clears `intakeDraft`, and syncs background to `users.profile`).                                                                                                                           |
| **G6**  | **CV Upload Transport, Metadata, Deletion & Privacy**              | `CvUploadStep.tsx` validates `.pdf`/`.docx` (max 5 MB), displays `fileName` & `fileSize`, supports **Remove** (`DELETE`), and requires CV before completing onboarding. (Note: mock client sends JSON metadata instead of `multipart/form-data`.)                                                                                               | `POST /api/v1/diagnose/enrollments/:enrollmentId/cv` uses `multipart/form-data` (`cv`), allows `.pdf`/`.docx`/`.txt`, omits `fileSize`/`mimeType` from `CvAssetJson`, uses public Cloudinary upload, lacks `GET /cv` and `DELETE /cv`, and does not gate `start` on CV upload. | Temporary storage with mandatory expiry, automatic deletion, private user-level isolation (§5.1, §8 Feature 9.2, §12.1–§12.2).                                                                                                            | Require `multipart/form-data` (`cv` field) on backend upload (document frontend client update to `FormData` in Phase 13). Restrict learner CV uploads to `.pdf` and `.docx` (<= 5 MB) with magic-byte checks. Add `fileSize`, `mimeType`, `accessMode` to `CvAssetJson`. Switch Cloudinary to `type: "authenticated"` + add `GET .../cv` (metadata + short-lived signed download URL) and `DELETE .../cv` (deletes from storage, clears `cvAsset`, clears `cvUploadedAt` only if diagnostic not started). Enforce `profileCompletedAt` + `cvUploadedAt` before starting Skill Test (`403 ONBOARDING_INCOMPLETE`). |
| **G7**  | **Route Scoping: Active-Enrollment Shortcuts vs `:enrollmentId`**  | Frontend clients call `/api/v1/learner/journey`, `/api/v1/enrollments/career-track`, `/api/v1/diagnostics/*` without `:enrollmentId` in the path.                                                                                                                                                                                               | Backend routes are explicitly enrollment-scoped: `/api/v1/enrollments/:id/*`, `/api/v1/diagnose/enrollments/:enrollmentId/*`, `/api/v1/scoring/enrollments/:enrollmentId/*`.                                                                                                   | Multi-track extensibility (§4.2, §14.2) & explicit object-level authorization (§12.1).                                                                                                                                                    | **Keep enrollment-scoped REST routes as the primary canonical API** (ensuring multi-track extensibility and clean `requireEnrollment` authorization). Add `GET /api/v1/learner/journey` as the single bootstrap endpoint that resolves the learner's active enrollment (or `null`) and returns `enrollmentId`, `stage`, `careerTrack`, `onboarding`, `diagnostic` summary, and `entitlement` so the frontend immediately knows the active `enrollmentId` for all subsequent calls.                                                                                                                                |
| **G8**  | **Free Diagnostic Entitlement Scope**                              | `diagnosticPolicy.freeAttemptsPerEnrollment = 1`; assumes 1 free enrollment & 1 free Skill Test.                                                                                                                                                                                                                                                | `diagnose.service.ts` only checks existing diagnostic attempt for the given `enrollmentId`.                                                                                                                                                                                    | **Strict learner-level rule (§5.1):** _"Each free learner receives one diagnostic assessment and one skill-gap report."_                                                                                                                  | Enforce learner-level free diagnostic quota across all enrollments of `req.user.id` (`403 FREE_DIAGNOSTIC_ENTITLEMENT_EXHAUSTED` if free learner already submitted a diagnostic on any enrollment; `409 DIAGNOSTIC_ALREADY_COMPLETED` on the same enrollment).                                                                                                                                                                                                                                                                                                                                                    |
| **G9**  | **Question Formats & Unanswered Questions**                        | `QuestionRenderer.tsx` renders all Diagnose questions as written text (`Textarea`, max 2000 chars); allows **Skip**, **Flag for review**, `currentIndex` resume, and submitting with unanswered questions (treated as `not_assessed`).                                                                                                          | Seeded v1.0.0 missions include `mcq` items; `draft` lacks `flaggedQuestionIds`/`currentIndex`; `submit` rejects unanswered questions (`422 INCOMPLETE_DIAGNOSTIC_RESPONSES`).                                                                                                  | Doc §8 Feature 2 Step 3 lists written explanations, comparisons, reasoning, scenarios, etc. Unanswered items must not distort Mastery.                                                                                                    | Upgrade seeded v2.0.0 diagnostic missions to role-specific written questions mapped explicitly to `skillNodeId` & `areaId` (keeping schema extensible for `single_choice`). Add `flaggedQuestionIds`, `currentIndex`, `lastSavedAt`, and optimistic `version` to draft persistence. Allow partial submission and treat blank/skipped questions strictly as `unassessed`.                                                                                                                                                                                                                                          |
| **G10** | **AI Analysis State Machine & Failure Recovery**                   | `AssessmentAnalysisScreen.tsx` displays a 3-step analysis progress view (`Answers received` → `Identifying strengths and skill gaps` → `Preparing your Skill Map and priorities`) using fake client `sleep()` calls; `ConfirmSubmissionDialog` has retry on submit failure.                                                                     | `POST .../submit` runs AI synchronously; no `processing`/`failed` states; no `retry-analysis` endpoint; silent production fallback to sandbox AI.                                                                                                                              | AI Gateway must handle errors, logging, structured output validation, and avoid penalizing learners on system failures (§11.4).                                                                                                           | Persist `diagnostic_reports` row with `status: processing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | completed | failed`+`analysisStage`. Lock `mission_attempts.status = 'submitted'`atomically before AI evaluation so answers are immutable. On AI error, mark report`failed`(attempt stays`submitted`) and allow `POST .../retry-analysis`without consuming another free attempt. Hard-block sandbox AI in`NODE_ENV=production`. |
| **G11** | **Skill-Gap Report, Initial Skill Map & Priorities Payload Shape** | 3 tabs on `/learner/diagnose/report`: Tab 1 needs 4 structured `findings` cards + `unassessedReportNote`; Tab 2 needs 6 `skillMapNodes[]` (3×2 visual tree, never `mastered` from diagnostic alone); Tab 3 needs ranked `priorities[]` (`title`, `whatToImprove`, `whyItMatters`, `practiceNext`, `questionNumbers`) + `unassessedRankingNote`. | `GET .../report` returns flat arrays (`strengths[]`, `weakConcepts[]`, `recommendedPriorities[]`) and flat root-skill list (`initialSkillMap[]`); `mastery.service.ts` awards `mastered` at `>= 80` from diagnostic alone.                                                     | Report must identify strengths, weak concepts, missing knowledge, observable communication weaknesses, and priorities (§8 Feature 2 Step 4); Initial Skill Map is an initial estimate, not verified mastery (§8 Feature 2 Step 5, §4.10). | Enrich `diagnostic_reports` and `GET .../report` **additively** with `findings`, `questionFeedback[]`, `skillMapNodes[]`, `skills[]`, `priorities[]`, `unassessedAreas[]`, `unassessedReportNote`, `unassessedRankingNote`, and `generatorMode`, while preserving legacy fields (`evaluation`, `skillGapReport`, `initialSkillMap`, `readinessBaseline`, `recommendedJourney`). Cap diagnostic-only skill status at `proficient` in `mastery.service.ts`.                                                                                                                                                         |
| **G12** | **Skill Map Node Mapping (6 Areas vs N Root Skills)**              | `MyCareerTrackScreen` & `InitialSkillMapTab` display 6 role-specific areas in a 3×2 grid/tree.                                                                                                                                                                                                                                                  | `backend-developer` has 6 root `skill_nodes`; `frontend-developer` has 7 root `skill_nodes`.                                                                                                                                                                                   | Skill Map hierarchy is `Career Track → Skill → Topic → Concept` (§8 Feature 4.2, §4.10).                                                                                                                                                  | Derive `assessmentAreas` and `skillMapNodes` cleanly from the track's configured diagnostic coverage areas mapped to `skill_nodes.id` (6 areas per track for visual 3×2 Skill Map parity, with every area bound to a canonical root `skill_nodes.id` or explicit ordered subset, while the full `Skill → Topic → Concept` tree remains intact in `/scoring/.../progress` and `/skill-map`).                                                                                                                                                                                                                       |

---

## 5. Complete Learner Journey and State Transitions

### 5.1 End-to-End State Machine

```mermaid
stateDiagram-v2
    [*] --> select_track: Verified Learner (No Enrollment)
    select_track --> profile: POST /enrollments (or select track)
    profile --> select_track: PATCH /enrollments/:id/career-track (before test starts)
    profile --> profile: PATCH /enrollments/:id/intake-profile/draft (autosave)
    profile --> cv: PUT /enrollments/:id/intake-profile (profileCompletedAt set)
    cv --> profile: Back to Profile (edit)
    cv --> cv: DELETE /diagnose/enrollments/:id/cv (cvUploadedAt cleared)
    cv --> diagnostic_ready: POST /diagnose/enrollments/:id/cv (PDF/DOCX uploaded)

    diagnostic_ready --> select_track: PATCH /enrollments/:id/career-track (still unlocked)
    diagnostic_ready --> diagnostic_in_progress: POST /diagnose/enrollments/:id/start (Track now LOCKED)

    diagnostic_in_progress --> diagnostic_in_progress: PATCH /diagnose/enrollments/:id/draft (autosave / skip / flag / index / Save & Exit)
    diagnostic_in_progress --> diagnostic_processing: POST /diagnose/enrollments/:id/submit (Atomic lock, allows unanswered)

    diagnostic_processing --> diagnosed: AI Validated + Report Saved + Ledger Written + Skill Map Seeded
    diagnostic_processing --> diagnostic_failed: AI Error / Timeout / Schema Failure

    diagnostic_failed --> diagnostic_processing: POST /diagnose/enrollments/:id/retry-analysis (No extra attempt consumed)

    diagnosed --> diagnosed: View Report / Initial Skill Map / Preparation Priorities / Return to My Career Track
    diagnosed --> paid_pass_flows: Out of Scope (3-Month Pass / Sprint / Career Quest)
```

### 5.2 Step-by-Step UI → Backend → Persistence Trace

| Journey Step                              | Frontend Screen & Trigger                                    | Backend Endpoint(s)                                                                                                        | Server State Transition & DB Writes                                                                                                                                                                                                                                                                                               |
| ----------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0. Bootstrap**                          | `/learner/career-track` mounts (`useLearnerJourney`)         | `GET /api/v1/learner/journey`                                                                                              | Derives `stage` from active enrollment, `onboardingState`, diagnostic `mission_attempts`, and `diagnostic_reports`.                                                                                                                                                                                                               |
| **1. Search Role**                        | Step 01 input (300ms debounce)                               | `GET /api/v1/career-tracks?q=<term>&requireQuery=true&page=1&limit=20`                                                     | Queries active `career_tracks` matching `name`, `category`, `slug`, `description`. Returns `[]` when empty.                                                                                                                                                                                                                       |
| **2. Confirm Track**                      | Click `Confirm & Continue`                                   | `POST /api/v1/enrollments` (new) or `PATCH /api/v1/enrollments/:id/career-track` (switch before test)                      | Creates/updates free `enrollments` row, sets `onboardingState.careerTrackSelectedAt`, initializes `practiceCredits` from config.                                                                                                                                                                                                  |
| **3. Profile Draft**                      | Step 02 typing (600ms debounce)                              | `PATCH /api/v1/enrollments/:id/intake-profile/draft`                                                                       | Persists partial `enrollments.intake_draft` JSONB without marking `profileCompletedAt`.                                                                                                                                                                                                                                           |
| **4. Profile Save**                       | Click `Continue to CV upload`                                | `PUT /api/v1/enrollments/:id/intake-profile`                                                                               | Validates required fields (`educationalBackground`, `technicalSkills`), saves `enrollments.intake_profile`, clears `intake_draft`, sets `onboardingState.profileCompletedAt`, syncs `users.profile`.                                                                                                                              |
| **5. CV Upload / Manage**                 | Step 03 upload / preview / delete                            | `POST /api/v1/diagnose/enrollments/:id/cv` (`multipart/form-data`), `GET .../cv`, `DELETE .../cv`                          | Validates PDF/DOCX + magic bytes + <=5 MB, uploads privately with mandatory `expiresAt`, saves `enrollments.cv_asset` + `onboardingState.cvUploadedAt`, extracts & caches redacted CV text (if extractor ready).                                                                                                                  |
| **6. Track Overview**                     | `/learner/career-track` (post-onboarding)                    | `GET /api/v1/learner/journey` + `GET /api/v1/career-tracks/:slug` (or `GET /api/v1/enrollments/:id/career-track-overview`) | Returns track overview, `Profile complete` / `CV uploaded`, 6 `assessmentAreas`, 3 deliverables, remaining free entitlement, and state-driven CTA.                                                                                                                                                                                |
| **7. Test Instructions**                  | `/learner/diagnose` (`useDiagnosticSession`)                 | `GET /api/v1/diagnose/enrollments/:id/session`                                                                             | Loads active approved `diagnostic` `quest_missions` config + sanitized questions (zero reference answers/rubrics) + existing attempt if any.                                                                                                                                                                                      |
| **8. Start / Resume Test**                | Click `Start Skill Test` / `Resume Skill Test`               | `POST /api/v1/diagnose/enrollments/:id/start`                                                                              | Enforces onboarding complete + 1 free diagnostic per learner; inserts `mission_attempts` (`in_progress`) pinned to active `packId`, locking Career Track.                                                                                                                                                                         |
| **9. Answer / Skip / Flag / Save & Exit** | `/learner/diagnose/assessment`                               | `PATCH /api/v1/diagnose/enrollments/:id/draft`                                                                             | Merges responses, `flaggedQuestionIds`, `currentIndex`, `lastSavedAt` with optimistic version guard; supports refresh recovery.                                                                                                                                                                                                   |
| **10. Review Summary**                    | Click `Review answers` / last question Next                  | `GET /api/v1/diagnose/enrollments/:id/review`                                                                              | Returns answered/unanswered/flagged counts and per-question review table; learner may jump back and edit via `PATCH .../draft`.                                                                                                                                                                                                   |
| **11. Submit & Analyze**                  | Click `Submit test` in confirmation dialog                   | `POST /api/v1/diagnose/enrollments/:id/submit` (+ `GET .../analysis-status`, `POST .../retry-analysis`)                    | Atomically locks `mission_attempts.status = 'submitted'`, creates `diagnostic_reports` (`processing`), runs AI Gateway evaluation (unanswered = unassessed), validates Zod output, saves immutable report (`completed`), appends `diagnostic` rows to `score_ledger` (assessed skills only), runs `recalculateEnrollmentScoring`. |
| **12. Results Tabs**                      | `/learner/diagnose/report?tab=report\|skill-map\|priorities` | `GET /api/v1/diagnose/enrollments/:id/report`, `GET .../skill-map`, `GET .../priorities`                                   | Returns consistent Skill-Gap Report (4 findings + per-question evidence), Initial Skill Map (6-node visual tree + hierarchy), and Ranked Preparation Priorities. Returning to `/learner/career-track` shows `Completed` + `View Results`.                                                                                         |

---

## 6. Database Change Summary

All schema changes are **strictly additive and non-destructive** (managed via `npm run db:generate` and `npm run db:migrate`). No existing tables or columns are dropped or renamed.

### 6.1 Summary of Schema Updates

| Table                                                                                                   | Change Type                                | Columns / Constraints / Indexes Added                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Purpose                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `career_tracks` (`src/db/schema/career-track.ts`)                                                       | **ALTER (Additive)**                       | `icon varchar(40) NOT NULL DEFAULT 'code'`; `level varchar(64) NOT NULL DEFAULT 'Entry level'`; `metadata jsonb NOT NULL DEFAULT '{}'::jsonb` (holds `shortDescription`, `overview`, `responsibilities[]`, `assessmentHeadline`, `assessmentAreas[]`). Add index `career_tracks_active_name_idx` on `(is_active, name)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Powers search preview icons, track detail overview, and dynamic 6-area "What the test covers" grid without hardcoding in frontend.                                                                                                                                             |
| `skill_nodes` (`src/db/schema/career-track.ts`)                                                         | **ALTER (Additive)**                       | `icon varchar(40)` (nullable); `assessment_area_key varchar(80)` (nullable).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Maps root skills cleanly to visual Initial Skill Map node icons and role-specific assessment areas.                                                                                                                                                                            |
| `users` (`src/db/schema/auth.ts`)                                                                       | **JSONB Schema Extension (No DDL needed)** | Extend `UserProfileJson` Zod schema additively with `city`, `educationLevel`, `institution`, `fieldOfStudy`, `currentStatus`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Keeps learner profile fields synchronized across onboarding and settings.                                                                                                                                                                                                      |
| `enrollments` (`src/db/schema/enrollment.ts`)                                                           | **ALTER (Additive)**                       | `intake_draft jsonb` (nullable); `onboarding_state jsonb NOT NULL DEFAULT '{}'::jsonb` (`{ careerTrackSelectedAt, profileCompletedAt, cvUploadedAt }`). Extend `IntakeProfileJson` & `CvAssetJson` (`fileSize`, `mimeType`, `accessMode`, `extractedTextDigest?`) Zod schemas additively.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Persists Step 02 autosave drafts, explicit onboarding timestamps, and full CV file metadata cleanly while preserving Sprint compatibility.                                                                                                                                     |
| `mission_attempts` (`src/db/schema/quest-mission.ts`)                                                   | **ALTER (Additive)**                       | `flagged_question_ids jsonb NOT NULL DEFAULT '[]'::jsonb`; `current_question_index integer NOT NULL DEFAULT 0`; `last_saved_at timestamptz`; `version integer NOT NULL DEFAULT 1` (optimistic concurrency lock). Add partial unique index `mission_attempts_single_in_progress_diagnostic_unique` or enforce single diagnostic per enrollment via `(enrollment_id, mission_id, attempt_number)` + transaction lock.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | First-class persistence for Flag for review, Question Navigator resume position, autosave timestamp, and concurrent-tab write safety.                                                                                                                                          |
| `quest_missions` (`src/db/schema/quest-mission.ts`)                                                     | **JSONB Schema Extension (No DDL needed)** | Extend `questMissionContentJsonSchema` additively with optional `estimatedMinutes`, `timeLimitMinutes`, `instructions[]`, `assessmentAreas[]`, and per-challenge optional `skillNodeId`, `areaId`, `topic`, `format`, `scenario`, `code`, `responseSpec` (`type`, `placeholder`, `minWords`, `maxLength`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Stores rich role-specific Skill Test configuration and explicit skill/area references inside the unified `quest_missions` table without creating parallel question tables.                                                                                                     |
| `diagnostic_reports` (**NEW** in `src/db/schema/diagnose.ts`, re-exported via `src/db/schema/index.ts`) | **CREATE TABLE**                           | `id uuid PK`; `enrollment_id uuid NOT NULL FK→enrollments.id ON DELETE CASCADE`; `user_id uuid NOT NULL FK→users.id ON DELETE CASCADE`; `career_track_id uuid NOT NULL FK→career_tracks.id ON DELETE RESTRICT`; `attempt_id uuid NOT NULL FK→mission_attempts.id ON DELETE RESTRICT`; `pack_id uuid NOT NULL FK→role_knowledge_packs.id ON DELETE RESTRICT`; `pack_version varchar(40) NOT NULL`; `scoring_guide_ref varchar(160)`; `prompt_version varchar(40)`; `analysis_status diagnostic_analysis_status NOT NULL DEFAULT 'processing'` (`processing`, `completed`, `failed`); `analysis_stage varchar(64) NOT NULL DEFAULT 'answers_received'`; `analysis_attempts integer NOT NULL DEFAULT 1`; `last_error_code varchar(80)`; `last_error_message text`; `generator_mode diagnostic_generator_mode NOT NULL DEFAULT 'dev_deterministic_adapter'` (`live_ai`, `dev_deterministic_adapter`); `ai_provider varchar(64)`; `ai_model varchar(120)`; `answered_count integer NOT NULL DEFAULT 0`; `total_questions integer NOT NULL DEFAULT 0`; `skipped_question_numbers jsonb NOT NULL DEFAULT '[]'::jsonb`; `overall_score numeric(5,2)`; `summary text`; `findings jsonb`; `question_feedback jsonb NOT NULL DEFAULT '[]'::jsonb`; `skill_assessments jsonb NOT NULL DEFAULT '[]'::jsonb`; `skill_map_nodes jsonb NOT NULL DEFAULT '[]'::jsonb`; `unassessed_areas jsonb NOT NULL DEFAULT '[]'::jsonb`; `unassessed_report_note text`; `unassessed_ranking_note text`; `priorities jsonb NOT NULL DEFAULT '[]'::jsonb`; `legacy_skill_gap_report jsonb`; `ledger_seeded_at timestamptz`; `analysis_started_at timestamptz NOT NULL DEFAULT now()`; `analysis_completed_at timestamptz`; `...timestamps`. **Unique constraints:** `unique(attempt_id)` (`diagnostic_reports_attempt_unique`), `unique(enrollment_id)` (`diagnostic_reports_enrollment_unique` — 1 diagnostic report per enrollment). **Indexes:** `(user_id, analysis_status)`, `(career_track_id, pack_id)`. | Normalizes immutable Skill-Gap Reports, Initial Skill Map snapshots, Ranked Priorities, and AI analysis lifecycle (`processing`/`completed`/`failed` + retry safety) per Doc §12 (`Skill-Gap Reports`), preventing duplicate reports and ledger double-writes at the DB level. |

### 6.2 Backfill & Non-Destructive Compatibility Rules

- Existing `enrollments` rows with non-null `created_at` default `onboarding_state` safely: service reads derive `careerTrackSelectedAt ?? enrollment.createdAt`, `cvUploadedAt ?? enrollment.cvAsset?.uploadedAt`, and check `profileCompletedAt` cleanly.
- Existing `mission_attempts` rows with `status = 'evaluated'` and `aiEvaluation.skillGapReport` continue working: `GET .../report` reads `diagnostic_reports` first and can backfill/adapt legacy evaluated attempts cleanly without mutating historical `score_ledger` entries.
- `sprint-planner.service.ts` (Stage 8) reads `missionAttempts.aiEvaluation.skillGapReport` and `enrollments.intakeProfile` (`weeklyStudyDays`, `preferredPace`). Phase 03 and Phase 09 keep both fields populated with backward-compatible shapes so Stage 8 never breaks.
- Never run `DROP`, `TRUNCATE`, or destructive `ALTER COLUMN TYPE` statements.

---

## 7. API Inventory

All endpoints use the standard envelope (`{ success, message, data?, meta? }` / `{ success: false, message, error: { code, details? } }`).

### 7.1 Endpoint Classification Matrix

| Status Tag            | HTTP Method & Path                                                                                                      | Auth / Role                            | Phase            | Purpose & Notes                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[EXISTING — UPDATE]` | `GET /api/v1/career-tracks`                                                                                             | Public / `optionalAuth`                | Phase 02         | Add `?q=` alias, search `name`/`category`/`slug`/`description`, optional `?requireQuery=true` (returns `[]` when blank), return additive `icon`, `title`, `level`, `assessmentHeadline`.                                                                                                                                                                                              |
| `[EXISTING — UPDATE]` | `GET /api/v1/career-tracks/:idOrSlug`                                                                                   | Public / `optionalAuth`                | Phase 02, 05     | Support both UUID and slug lookup; add additive `icon`, `level`, `shortDescription`, `overview`, `responsibilities`, `assessmentHeadline`, `assessmentAreas[]` while preserving `careerTrack`, `activePack`, `skillTree`.                                                                                                                                                             |
| `[EXISTING — REUSE]`  | `POST /api/v1/career-tracks`, `PATCH /:id`, `POST/PATCH/DELETE /:trackId/skill-nodes`, `GET/POST/PATCH /:trackId/packs` | `platform_admin`                       | Phase 01, 02, 06 | Extend validation schemas additively for `icon`, `level`, `metadata` on tracks and `icon`/`assessmentAreaKey` on skill nodes.                                                                                                                                                                                                                                                         |
| `[EXISTING — UPDATE]` | `POST /api/v1/enrollments`                                                                                              | `learner`                              | Phase 02         | Accept `careerTrackId` OR `careerTrackSlug`; initialize `onboardingState.careerTrackSelectedAt`; remain idempotent if learner confirms same pre-diagnostic track.                                                                                                                                                                                                                     |
| `[EXISTING — REUSE]`  | `GET /api/v1/enrollments/me`, `GET /api/v1/enrollments/:id`                                                             | `learner` (`platform_admin` on `/:id`) | Phase 02, 03     | Add additive `onboardingState`, `intakeDraft`, `cvAsset` (`fileSize`, `mimeType`) to `EnrichedEnrollment`.                                                                                                                                                                                                                                                                            |
| `[NEW]`               | `PATCH /api/v1/enrollments/:id/career-track`                                                                            | `learner` (owner)                      | Phase 02         | Switch selected Career Track during free onboarding **before** diagnostic starts (`409 CAREER_TRACK_LOCKED` if any diagnostic attempt exists or paid pass active).                                                                                                                                                                                                                    |
| `[NEW]`               | `PATCH /api/v1/enrollments/:id/intake-profile/draft`                                                                    | `learner` (owner)                      | Phase 03         | Autosave partial, unvalidated Step 02 candidate profile draft (`enrollments.intake_draft`) without marking `profileCompletedAt`.                                                                                                                                                                                                                                                      |
| `[EXISTING — UPDATE]` | `PATCH /api/v1/enrollments/:id/intake-profile` _(+ `PUT` alias)_                                                        | `learner` (owner)                      | Phase 03         | Validate complete Step 02 fields (`educationalBackground`, `technicalSkills`, optional `previousTraining`, `experience`, plus optional Sprint preferences), persist `intakeProfile`, clear `intakeDraft`, set `onboardingState.profileCompletedAt`, sync `users.profile`.                                                                                                             |
| `[EXISTING — REUSE]`  | `PATCH /api/v1/users/me`                                                                                                | Authenticated                          | Phase 03         | Account settings profile updates (`fullName`, `phone`, `profile` incl. `city`).                                                                                                                                                                                                                                                                                                       |
| `[NEW]`               | `GET /api/v1/learner/journey`                                                                                           | `learner`                              | Phase 02, 05     | Single bootstrap endpoint resolving active enrollment (or `null`), derived `stage`, `careerTrack` summary, `onboarding`, `diagnostic` status summary (incl. `analysisStatus`), and `freeDiagnosticEntitlement` (`eligible`, `remainingAttempts`, `usedEnrollmentId`).                                                                                                                 |
| `[NEW]`               | `GET /api/v1/enrollments/:enrollmentId/career-track-overview`                                                           | `learner` (owner) / `platform_admin`   | Phase 05         | Returns My Career Track Overview payload: selected track info, onboarding statuses, 6 `assessmentAreas`, expected deliverables, free entitlement state, and state-driven primary action metadata.                                                                                                                                                                                     |
| `[EXISTING — UPDATE]` | `POST /api/v1/diagnose/enrollments/:enrollmentId/cv`                                                                    | `learner` (owner)                      | Phase 04         | `multipart/form-data` (`cv`). Enforce PDF/DOCX + magic bytes + <=5 MB, private authenticated Cloudinary upload with mandatory `expiresAt`, persist `fileSize` + `mimeType` + `onboardingState.cvUploadedAt`, delete replaced file, trigger redacted CV text extraction hook.                                                                                                          |
| `[NEW]`               | `GET /api/v1/diagnose/enrollments/:enrollmentId/cv`                                                                     | `learner` (owner) / `platform_admin`   | Phase 04         | Return CV metadata (`fileName`, `fileSize`, `mimeType`, `uploadedAt`, `expiresAt`) and optional short-lived private signed download URL (only when `?includeDownloadUrl=true`).                                                                                                                                                                                                       |
| `[NEW]`               | `DELETE /api/v1/diagnose/enrollments/:enrollmentId/cv`                                                                  | `learner` (owner)                      | Phase 04         | Delete CV from storage adapter, clear `enrollments.cv_asset`, and clear `onboardingState.cvUploadedAt` only if diagnostic has not yet started.                                                                                                                                                                                                                                        |
| `[EXISTING — EXTEND]` | `GET /api/v1/diagnose/enrollments/:enrollmentId/status`                                                                 | `learner` (owner) / `platform_admin`   | Phase 05, 08, 09 | Add `analysisStatus`, `analysisStage`, `answeredCount`, `flaggedCount`, `totalQuestions`, `freeDiagnosticEntitlement`, `onboardingCompleted`, and `retryEligible`.                                                                                                                                                                                                                    |
| `[NEW]`               | `GET /api/v1/diagnose/enrollments/:enrollmentId/session`                                                                | `learner` (owner)                      | Phase 06, 07     | Return sanitized role-specific Skill Test configuration (`assessment`: title, version, `packVersion`, `estimatedMinutes`, `timeLimitMinutes`, `instructions`, `questionFormats`, `assessmentAreas`, sanitized `questions[]`) + current `attempt` (or `null`). Never leaks `referenceAnswer` or rubrics.                                                                               |
| `[EXISTING — UPDATE]` | `POST /api/v1/diagnose/enrollments/:enrollmentId/start`                                                                 | `learner` (owner)                      | Phase 06, 07     | Enforce onboarding complete (`403 ONBOARDING_INCOMPLETE`), learner-level 1 free diagnostic quota (`403 FREE_DIAGNOSTIC_ENTITLEMENT_EXHAUSTED` / `409 DIAGNOSTIC_ALREADY_COMPLETED`), create or resume attempt pinned to active `packId`, lock Career Track.                                                                                                                           |
| `[EXISTING — UPDATE]` | `PATCH /api/v1/diagnose/enrollments/:enrollmentId/draft`                                                                | `learner` (owner)                      | Phase 07         | Accept structured `ResponseMap` (and legacy `Record<string, string>`), `flaggedQuestionIds[]`, `currentIndex`, optional `expectedVersion` (optimistic locking → `409 DRAFT_VERSION_CONFLICT`). Allow saving empty responses when only flagging/navigating/clearing an answer.                                                                                                         |
| `[NEW]`               | `GET /api/v1/diagnose/enrollments/:enrollmentId/review`                                                                 | `learner` (owner)                      | Phase 08         | Return pre-submission Review Summary: `answeredCount`, `unansweredCount`, `flaggedCount`, `unansweredQuestionNumbers[]`, `flaggedQuestionNumbers[]`, and ordered per-question status rows.                                                                                                                                                                                            |
| `[EXISTING — UPDATE]` | `POST /api/v1/diagnose/enrollments/:enrollmentId/submit`                                                                | `learner` (owner)                      | Phase 08, 09     | Allow unanswered questions; atomically lock `mission_attempts` (`submitted`), enforce learner-level free quota, create `diagnostic_reports` (`processing`), execute AI evaluation (or return `202` / `200` with completed report), persist report + assessed-only `score_ledger` + `recalculateEnrollmentScoring`. Idempotent on already-completed attempts or conflict-safe (`409`). |
| `[NEW]`               | `GET /api/v1/diagnose/enrollments/:enrollmentId/analysis-status`                                                        | `learner` (owner) / `platform_admin`   | Phase 09         | Poll/fetch real analysis progress (`processing` / `completed` / `failed`, `analysisStage`, `answeredCount`, `retryEligible`, sanitized error info).                                                                                                                                                                                                                                   |
| `[NEW]`               | `POST /api/v1/diagnose/enrollments/:enrollmentId/retry-analysis`                                                        | `learner` (owner)                      | Phase 09         | Retry AI evaluation **only** when `diagnostic_reports.analysis_status === 'failed'` and `mission_attempts.status === 'submitted'`. Reuses frozen responses without consuming another free attempt or creating duplicate reports/ledger rows.                                                                                                                                          |
| `[EXISTING — UPDATE]` | `GET /api/v1/diagnose/enrollments/:enrollmentId/report`                                                                 | `learner` (owner) / `platform_admin`   | Phase 10, 11, 12 | Return complete Skill-Gap Report payload supporting all 3 results tabs (`findings`, `questionFeedback`, `skills`, `skillMapNodes`, `priorities`, `unassessedAreas`, `unassessedReportNote`, `unassessedRankingNote`, `isInitialEstimate: true`, `generatorMode`) + backward-compatible legacy fields.                                                                                 |
| `[NEW]`               | `GET /api/v1/diagnose/enrollments/:enrollmentId/skill-map`                                                              | `learner` (owner) / `platform_admin`   | Phase 11         | Dedicated Initial Skill Map & visual skill tree view combining `diagnostic_reports.skill_map_nodes` with live `scoring.service.ts` Mastery & hierarchy (`Skill → Topic → Concept`).                                                                                                                                                                                                   |
| `[NEW]`               | `GET /api/v1/diagnose/enrollments/:enrollmentId/priorities`                                                             | `learner` (owner) / `platform_admin`   | Phase 12         | Dedicated Ranked Preparation Priorities view (`priorities[]`, `unassessedRankingNote`, `careerTrack`, `generatedAt`, linked report metadata).                                                                                                                                                                                                                                         |
| `[EXISTING — REUSE]`  | `GET /api/v1/scoring/enrollments/:enrollmentId/readiness`, `/ledger`, `/progress`                                       | `learner` (owner) / `platform_admin`   | Phase 11         | Reuse existing scoring endpoints; `/progress` reflects diagnostic-seeded Mastery and `not_assessed` skills consistently.                                                                                                                                                                                                                                                              |
| `[EXISTING — REUSE]`  | `GET /api/v1/ai-gateway/usage`, `GET /status`, `POST /rag-preview`                                                      | `learner` (`/usage`), `platform_admin` | Phase 06, 09, 13 | Reuse for quota visibility, admin health check, and RAG grounding verification.                                                                                                                                                                                                                                                                                                       |

---

## 8. AI Integration Strategy

### 8.1 Existing LangChain Infrastructure to Preserve

The backend already ships a clean, provider-portable LangChain stack that MUST be preserved (do **not** introduce parallel SDK wrappers or competing LLM frameworks):

- **`src/lib/ai/ai-model.factory.ts`:** Uses `initChatModel` from `langchain` (`^1.6.11`) with `@langchain/google-genai` (`^2.3.9`) and `@langchain/openai` (`^1.8.8`), tier routing (`fast` / `standard` / `reasoning`), timeouts, zero-retention flags (`store: false` for OpenAI), and opt-in PII-redacted LangSmith metadata.
- **`src/lib/ai/pii-sanitizer.ts`:** Redacts emails, phone numbers, JWTs, API keys, and sensitive object keys before traces/logs and compacts CV text (`compactCvText`).
- **`src/lib/ai/token-budget.ts`:** Estimates input/output tokens, truncates dynamic learner input cleanly to hard ceilings, and extracts provider token/prompt-cache metrics.
- **`src/modules/ai-gateway/rag.service.ts`:** DB-only scoped Role Knowledge Pack retriever querying PostgreSQL (`career_tracks`, active approved `role_knowledge_packs`, `skill_nodes`, approved `quest_missions`), outputting a static, prompt-cache-optimal grounding block with `packId` and `packVersion`.
- **`src/modules/ai-gateway/usage-limiter.service.ts`:** Redis-backed (with non-production memory fallback) Asia/Dhaka hourly/daily learner quota enforcement reading dynamically from `configurations` (`ai_limits`) plus exact-key response caching.
- **`src/modules/ai-gateway/prompts/base-rules.ts` & `registry.ts`:** Versioned `PROMPT_REGISTRY` with static Pathvani fairness/grounding/integrity rules (`PATHVANI_BASE_SYSTEM_RULES`), Zod `withStructuredOutput` + single-retry schema repair, and sanitized `audit_logs` (`category: 'ai_gateway'`).

### 8.2 Required AI Extensions (Without Activating Live Providers)

1. **Production Fail-Closed Guard (`src/lib/ai/ai-model.factory.ts`):**
   - When `NODE_ENV === "production"`, `resolveAiConfig()` MUST reject `AI_PROVIDER=sandbox` and MUST NOT silently fall back from `AI_PROVIDER=auto` to `sandbox` when `GOOGLE_API_KEY` and `OPENAI_API_KEY` are absent. Throw `AppError(503, "AI_PROVIDER_NOT_CONFIGURED", ...)` instead.
   - Expose `generatorMode: "live_ai" | "dev_deterministic_adapter"` on `ExecuteWorkflowMetadata` and persist it in `diagnostic_reports.generator_mode`.
2. **Upgraded `diagnostic_skill_gap` Workflow (`promptVersion: "2.0.0"`, `registry.ts` & `ai-gateway.validation.ts`):**
   - **Inputs:** `careerTrackTitle`, `intakeSummary` (redacted), `cvText` (redacted + compacted), `assessmentAreas[]`, `answeredQuestions[]` (with `questionId`, `questionNumber`, `skillNodeId`, `areaId`, `topic`, `prompt`, `learnerAnswer`, `referenceAnswer`, `requiredConcepts`, `commonMisconceptions`), and `unansweredQuestions[]` (`questionId`, `questionNumber`, `skillNodeId`, `areaId`, `topic` — explicitly marked as unassessed so the AI never grades them).
   - **Structured Zod Output (`diagnosticSkillGapV2OutputSchema`):**
     - `overallScore` (`0..100`, or `null` if 0 questions answered)
     - `summary` (concise baseline summary)
     - `questionEvaluations[]` (`questionId`, `questionNumber`, `skillNodeId`, `areaId`, `score`, `correctlyExplained[]`, `missingOrIncorrect[]`, `strengthNote`, `improvementNote`, `communicationNote`, `referenceExplanation`)
     - `findings` (`strengths`, `needsImprovement`, `missingConcept`, `communication` — each `{ headline, detail, questionNumbers[] }`)
     - `priorities[]` (`skillNodeId`, `areaId`, `title`, `whatToImprove`, `whyItMatters`, `practiceNext`, `questionNumbers[]`)
     - `skillSeedScores` (`Record<uuid, number>` — restricted strictly to assessed root `skillNodeId`s!)
     - `legacySummaryFields` (`strength`, `improvementPoint`, `correctlyExplained[]`, `missingOrIncorrect[]`, `referenceExplanation`, `strengths[]`, `weakConcepts[]`, `missingKnowledge[]`, `communicationNotes[]`, `recommendedPriorities[]`) for seamless Stage 8 Sprint compatibility.
   - **Deterministic Development Adapter (`sandboxGenerator`):**
     - Runs behind the exact same `aiGatewayService.executeWorkflow` contract when `NODE_ENV !== "production"` and `AI_PROVIDER=sandbox` (or `auto` with no keys).
     - Evaluates answered questions deterministically via required-concept overlap, word depth, reasoning indicators, and unassessed exclusion — producing identical output for identical answers so Phases 09–13 are 100% testable without paid API keys.
     - Passes through the **same** server-side Zod validation, `skillNodeId` allowlist verification, and `audit_logs` pipeline as live LLM output.
3. **Diagnostic Question Preparation Contract (`diagnostic_question_set`, Optional/Ready for Live AI):**
   - Primary runtime source for Skill Test questions in Phases 06–13 is **approved, versioned `quest_missions` (`missionType = 'diagnostic'`)** tied to the active `role_knowledge_packs` version (guaranteeing zero per-learner latency/cost and full admin review compliance per Doc §8 Feature 4.3 & §10.4).
   - Define the typed `diagnostic_question_set` prompt/schema contract in `ai-gateway` (grounded via `ragService` over the Role Knowledge Pack) so Platform Admin drafting or future live adaptive generation plugs directly into the same `questMissionContentJsonSchema` without restructuring.
4. **Strict Separation of Readiness vs Live Verification:**
   - **Backend Implementation Readiness (Phases 01–13):** Complete schema, APIs, state machine, validation, persistence, scoring integration, deterministic dev adapter, and integration tests.
   - **Live AI Provider Verification (Deferred Milestone, Section 12):** Configuring `GOOGLE_API_KEY` / `OPENAI_API_KEY`, invoking live Gemini/OpenAI models via `initChatModel`, validating real RAG grounding and structured output accuracy, and manual E2E verification.

---

## 9. Phase Dependency Overview

```mermaid
flowchart TD
    P01["Phase 01: DB & Domain Foundation"]
    P02["Phase 02: Career Track Discovery & Selection"]
    P03["Phase 03: Learner Profile Completion"]
    P04["Phase 04: CV Upload & Management"]
    P05["Phase 05: My Career Track Overview"]
    P06["Phase 06: Skill Test Config & Question Prep"]
    P07["Phase 07: Skill Test Execution"]
    P08["Phase 08: Review & Final Submission"]
    P09["Phase 09: AI Diagnostic Analysis Architecture"]
    P10["Phase 10: AI Skill-Gap Report"]
    P11["Phase 11: Initial Skill Map"]
    P12["Phase 12: Recommended Preparation Priorities"]
    P13["Phase 13: Backend API Readiness & Validation"]
    DEF["Deferred Milestone: Live AI Provider Integration"]

    P01 --> P02
    P01 --> P06
    P02 --> P03
    P03 --> P04
    P02 --> P05
    P03 --> P05
    P04 --> P05
    P05 --> P07
    P06 --> P07
    P07 --> P08
    P06 --> P09
    P08 --> P09
    P09 --> P10
    P09 --> P11
    P10 --> P12
    P11 --> P12
    P12 --> P13
    P13 -.->|"Manual Testing Gate"| DEF
```

**Why this ordering is optimal for the codebase:**

- **Phase 01** lands all additive schema migrations once up front (avoiding migration churn across 10 separate phases) while establishing domain helpers and backward compatibility with Stages 7–8.
- **Phases 02 → 03 → 04** match the exact sequential 3-step onboarding funnel (`Career Track → Profile → CV`), each unlocking the next prerequisite and culminating in **Phase 05** (My Career Track Overview & `GET /api/v1/learner/journey`).
- **Phase 06** can run in parallel with Phases 03–05 once Phase 01 is complete, establishing approved v2.0.0 diagnostic configurations, sanitized delivery contracts, and LangChain grounding contracts before **Phase 07** (Player execution) and **Phase 08** (Review & atomic submission).
- **Phase 09** owns the entire AI analysis pipeline, failure/retry state machine, production safety guard, and persistence into `diagnostic_reports`, directly feeding **Phase 10** (Skill-Gap Report), **Phase 11** (Initial Skill Map + Score Ledger/Mastery), and **Phase 12** (Ranked Preparation Priorities).
- **Phase 13** validates the full end-to-end journey, updates Postman, verifies security/concurrency, and freezes the frontend API integration contract prior to the **Deferred Live AI Milestone**.

---

## 10. Detailed Implementation Phases

Each phase below is self-contained and actionable via `"Implement Phase XX from WORKFLOW.md"`.

---

### Phase 01 — Database and Domain Foundation

#### Objective and Scope

Establish all non-destructive database schema extensions, relations, indexes, constraints, and shared domain helpers needed across Phases 02–12 for the **My Career Track & Free Diagnose** journey, while preserving 100% compatibility with existing Stage 0–8 modules (`auth`, `user`, `career-track`, `batch`, `enrollment`, `scoring`, `diagnose`, `payment`, `sprint`).

#### Current Implementation Status

**EXTEND / UPDATE** — All 21 core tables and 33 enums already exist in `src/db/schema/*` (migrations `0000_short_old_lace.sql` and `0001_remarkable_meteorite.sql`). Additive columns on `career_tracks`, `skill_nodes`, `enrollments`, and `mission_attempts`, plus the normalized `diagnostic_reports` table, are **CREATE / UPDATE**.

#### Dependencies and Prerequisites

- Existing PostgreSQL database running with `drizzle/0000_short_old_lace.sql` and `drizzle/0001_remarkable_meteorite.sql` applied.
- Existing `src/db/schema/*`, `src/db/relations.ts`, and `src/db/columns.ts`.
- Verified `npm run db:check` passes prior to editing schemas.

#### Relevant Frontend and Backend Source File Paths

- **Backend (modify):**
  - `src/db/schema/auth.ts` (`userProfileJsonSchema`)
  - `src/db/schema/career-track.ts` (`careerTracks`, `skillNodes`, `roleKnowledgePacks`, metadata Zod schemas)
  - `src/db/schema/enrollment.ts` (`enrollments`, `intakeProfileJsonSchema`, `cvAssetJsonSchema`, new `onboardingStateJsonSchema`, `intakeDraftJsonSchema`)
  - `src/db/schema/quest-mission.ts` (`missionAttempts`, `questMissionContentJsonSchema`)
  - `src/db/schema/diagnose.ts` _(NEW — `diagnosticReports` table + enums + Zod JSON schemas)_
  - `src/db/schema/index.ts` _(re-export `./diagnose.js`)_
  - `src/db/relations.ts` _(add `diagnosticReportsRelations` and link from `enrollments`, `users`, `careerTracks`, `missionAttempts`, `roleKnowledgePacks`)_
  - `src/db/seeds/career-tracks.seed.ts` _(populate additive `icon`, `level`, `metadata.assessmentHeadline`, `metadata.assessmentAreas`, `skill_nodes.icon`)_
- **Backend (read-only compatibility checks):**
  - `src/modules/sprint/sprint-planner.service.ts`
  - `src/modules/scoring/scoring.service.ts`
  - `src/modules/payment/payment.service.ts`
- **Frontend (read-only reference):**
  - `pathvani-frontend/src/api/contracts/career-track.ts`
  - `pathvani-frontend/src/api/contracts/learner/enrollment.ts`
  - `pathvani-frontend/src/api/contracts/learner/diagnostic.ts`
  - `pathvani-frontend/src/api/contracts/assessment.ts`

#### Existing Functionality to Reuse

- `src/db/columns.ts` (`timestamps`, `immutableTimestamps`).
- `src/db/index.ts` (`getDb`, `getPool`, `closeDb`).
- Existing `career_tracks`, `role_knowledge_packs`, `skill_nodes`, `enrollments`, `quest_missions`, `mission_attempts`, `score_ledger`, `configurations`, and `audit_logs` tables and constraints.
- `src/db/seeds/foundation.seed.ts` and `src/utils/seed.ts`.

#### Required Updates and New Implementations

1. **Extend `src/db/schema/career-track.ts`:**
   - Add `careerTrackIconEnum` or validated `icon: varchar("icon", { length: 40 }).default("code").notNull()` and `level: varchar("level", { length: 64 }).default("Entry level").notNull()`.
   - Add `careerTrackMetadataJsonSchema` (`shortDescription?`, `overview?`, `responsibilities?`, `technicalSkills?`, `assessmentHeadline?`, `assessmentAreas?: Array<{ id, title, description, icon, skillNodeId? }>`) and column `metadata: jsonb("metadata").$type<CareerTrackMetadataJson>().default(sql\`'{}'::jsonb\`).notNull()`.
   - Add index `career_tracks_active_name_idx` on `(isActive, name)`.
   - On `skillNodes`, add nullable `icon: varchar("icon", { length: 40 })` and `assessmentAreaKey: varchar("assessment_area_key", { length: 80 })`.
2. **Extend `src/db/schema/auth.ts`:**
   - Extend `userProfileJsonSchema` additively with optional `city`, `educationLevel`, `institution`, `fieldOfStudy`, `currentStatus`.
3. **Extend `src/db/schema/enrollment.ts`:**
   - Extend `intakeProfileJsonSchema` additively with optional `educationalBackground`, `educationLevel`, `institution`, `fieldOfStudy`, `currentStatus`, `technicalSkills`, `previousTraining`, `experience`, `weeklyHours`, `preferredSchedule`, `preferredStudyDays`, `preparationPreferences` while keeping existing defaults on `weeklyStudyDays` (5), `preferredPace` (`"standard"`), `selfReportedSkills` (`[]`), `targetRole`, `goals`.
   - Add `onboardingStateJsonSchema` (`careerTrackSelectedAt: string | null`, `profileCompletedAt: string | null`, `cvUploadedAt: string | null`) and column `onboardingState: jsonb("onboarding_state").$type<OnboardingStateJson>().default(sql\`'{}'::jsonb\`).notNull()`.
   - Add `intakeDraft: jsonb("intake_draft").$type<Partial<IntakeProfileJson>>()` (nullable).
   - Extend `cvAssetJsonSchema` additively with optional `fileSize` (non-negative int), `mimeType` (string), `accessMode` (`"authenticated" | "sandbox" | "public_legacy"`), `extractedTextCacheKey?`.
4. **Extend `src/db/schema/quest-mission.ts`:**
   - Extend `questChallengeJsonSchema` additively with optional `skillNodeId: z.uuid()`, `areaId: z.string()`, `topic: z.string()`, `format: z.enum(["multiple_choice", "short_explanation", "conceptual_comparison", "technical_reasoning", "code_analysis", "role_scenario"])`, `scenario: z.string()`, `code: z.object({ language: z.string(), content: z.string() })`, `responseSpec: z.object({ type: z.enum(["text", "single_choice"]), placeholder: z.string().optional(), minWords: z.number().int().positive().optional(), maxLength: z.number().int().positive().optional() })`.
   - Extend `questMissionContentJsonSchema` additively with optional `estimatedMinutes: z.number().int().positive()`, `timeLimitMinutes: z.number().int().positive().nullable()`, `instructions: z.array(z.string())`, `questionFormats: z.array(z.string())`.
   - On `missionAttempts`, add:
     - `flaggedQuestionIds: jsonb("flagged_question_ids").$type<string[]>().default(sql\`'[]'::jsonb\`).notNull()`
     - `currentQuestionIndex: integer("current_question_index").default(0).notNull()`
     - `lastSavedAt: timestamp("last_saved_at", { withTimezone: true })`
     - `version: integer("version").default(1).notNull()` (for optimistic locking on draft updates)
5. **Create `src/db/schema/diagnose.ts`:**
   - Create enums `diagnosticAnalysisStatusEnum` (`"processing"`, `"completed"`, `"failed"`) and `diagnosticGeneratorModeEnum` (`"live_ai"`, `"dev_deterministic_adapter"`).
   - Define Zod JSONB schemas for `diagnosticFindingJsonSchema`, `diagnosticQuestionFeedbackJsonSchema`, `diagnosticSkillAssessmentJsonSchema`, `diagnosticSkillMapNodeJsonSchema`, `diagnosticUnassessedAreaJsonSchema`, `diagnosticPriorityJsonSchema`.
   - Define `diagnosticReports` (`diagnostic_reports`) table with FKs to `enrollments`, `users`, `careerTracks`, `missionAttempts`, `roleKnowledgePacks`, unique indexes on `(attemptId)` and `(enrollmentId)`, and composite indexes on `(userId, analysisStatus)` and `(careerTrackId, packId)`.
   - Re-export from `src/db/schema/index.ts` and register full relations in `src/db/relations.ts`.
6. **Generate & Validate Drizzle Migration:**
   - Run `npm run db:generate` and `npm run db:check` (never hand-edit generated SQL).
   - Update `src/db/seeds/career-tracks.seed.ts` idempotently so existing seeded tracks (`frontend-developer`, `backend-developer`) receive `icon`, `level`, `metadata` (`assessmentHeadline`, 6 `assessmentAreas` linked to root `skill_nodes`), and `skill_nodes.icon` via `UPDATE` when missing.

#### Database Changes and Relationships

- **New Enum:** `diagnostic_analysis_status` (`processing`, `completed`, `failed`), `diagnostic_generator_mode` (`live_ai`, `dev_deterministic_adapter`).
- **New Table:** `diagnostic_reports` (1:1 with `mission_attempts` via `diagnostic_reports_attempt_unique`; 1:1 per enrollment via `diagnostic_reports_enrollment_unique`; `FK → enrollments.id`, `users.id`, `career_tracks.id`, `mission_attempts.id`, `role_knowledge_packs.id`).
- **Altered Tables (Additive):** `career_tracks` (+3 cols, +1 idx), `skill_nodes` (+2 cols), `enrollments` (+2 cols), `mission_attempts` (+4 cols).
- **Ownership & Integrity:** Every operational table (`enrollments`, `mission_attempts`, `diagnostic_reports`, `score_ledger`) carries `user_id` and `enrollment_id`. Knowledge tables (`career_tracks`, `role_knowledge_packs`, `skill_nodes`, `quest_missions`) stay strictly separated from learner operational data.

#### API Endpoints

None newly exposed in Phase 01 (schema and domain foundation only). All existing endpoints in `src/app.ts` MUST continue compiling and passing unchanged.

#### Request Parameters, Validation and Response Structures

Shared Zod JSONB contracts exported from `src/db/schema/career-track.ts`, `src/db/schema/enrollment.ts`, `src/db/schema/quest-mission.ts`, and `src/db/schema/diagnose.ts`:

```json
{
	"onboardingState": {
		"careerTrackSelectedAt": "2026-12-19T10:00:00.000Z",
		"profileCompletedAt": "2026-12-19T10:04:12.000Z",
		"cvUploadedAt": "2026-12-19T10:06:45.000Z"
	},
	"careerTrackMetadata": {
		"shortDescription": "Build reliable server-side APIs, databases, and secure backend services.",
		"assessmentHeadline": "Check your backend skills",
		"assessmentAreas": [
			{
				"id": "nodejs-and-typescript",
				"skillNodeId": "00000000-0000-4000-8000-000000000001",
				"title": "Programming & Node.js",
				"description": "Runtime, async I/O, and TypeScript logic",
				"icon": "code"
			}
		]
	}
}
```

#### Authentication and Authorization Requirements

- Not directly HTTP-facing; schemas enforce `user_id` and `enrollment_id` non-null ownership foreign keys on `diagnostic_reports` and preserve `ON DELETE RESTRICT` on immutable assessment/pack references.

#### Business Rules and State Transitions

- No destructive DDL (`DROP`, `TRUNCATE`, or dropping enum values).
- Every existing JSONB column (`profile`, `intakeProfile`, `cvAsset`, `content`, `aiEvaluation`) MUST remain backward-compatible with already-persisted rows (new fields are optional or defaulted).
- Updating `role_knowledge_packs` never mutates historical `mission_attempts.pack_id` or `diagnostic_reports.pack_id` / `pack_version`.

#### Error Responses and Edge Cases

- Existing rows in `enrollments` with `onboarding_state = '{}'` MUST parse safely via Zod defaults without throwing runtime parse errors.
- Seed re-runs (`career-tracks.seed.ts`) MUST be idempotent (updating missing metadata without creating duplicate tracks, packs, or skill nodes).

#### AI Dependencies

None directly in Phase 01; `diagnostic_reports` establishes the persistence contract for Phase 09's AI evaluation outputs and `generator_mode` provenance.

#### Detailed Implementation Checklist

- [x] Core schema tables (`users`, `career_tracks`, `role_knowledge_packs`, `skill_nodes`, `enrollments`, `quest_missions`, `mission_attempts`, `score_ledger`, `configurations`, `audit_logs`) exist in `src/db/schema/`.
- [x] Extend `careerTracks` and `skillNodes` in `src/db/schema/career-track.ts` with `icon`, `level`, `metadata`, `assessmentAreaKey`, and `career_tracks_active_name_idx`.
- [x] Extend `userProfileJsonSchema` in `src/db/schema/auth.ts` additively (`city`, `educationLevel`, `institution`, `fieldOfStudy`, `currentStatus`).
- [x] Extend `enrollments` and JSONB schemas in `src/db/schema/enrollment.ts` (`intakeDraft`, `onboardingState`, enriched `intakeProfileJsonSchema` and `cvAssetJsonSchema`).
- [x] Extend `missionAttempts` and `questMissionContentJsonSchema` in `src/db/schema/quest-mission.ts` (`flaggedQuestionIds`, `currentQuestionIndex`, `lastSavedAt`, `version`, rich challenge/test metadata).
- [x] Create `src/db/schema/diagnose.ts` with `diagnosticReports`, enums, unique indexes, and Zod schemas; export in `src/db/schema/index.ts`.
- [x] Wire `diagnosticReportsRelations` and inverse relations in `src/db/relations.ts`.
- [x] Generate migration via `npm run db:generate` and validate with `npm run db:check`.
- [x] Update `src/db/seeds/career-tracks.seed.ts` to populate additive track/skill metadata and icons idempotently.
- [x] Verify existing Stage 7 (`payment`) and Stage 8 (`sprint`) services still type-check cleanly.

#### Testing Requirements

- Run `npm run db:check` to validate Drizzle snapshot consistency.
- Apply migration on a clean local DB and an already-seeded local DB (`npm run db:migrate`) and verify zero errors.
- Re-run `foundation.seed.ts` and `career-tracks.seed.ts` twice to confirm idempotency and verify `career_tracks.metadata.assessmentAreas` links to valid `skill_nodes.id` UUIDs.
- Verify `npm run lint:check`, `npm run format:check`, `npx tsc --noEmit`, `npm run build`.

#### Acceptance Criteria

- Migration applies cleanly on both fresh and populated PostgreSQL instances without data loss.
- All new Zod JSONB schemas parse both legacy records (empty/partial JSON) and new rich records.
- `diagnostic_reports` enforces uniqueness on `(attempt_id)` and `(enrollment_id)` at the database level.
- Zero regressions in existing `auth`, `career-track`, `enrollment`, `scoring`, `diagnose`, `payment`, or `sprint` compilation.

#### Definition of Done

All checklists complete, Drizzle migration generated and verified, seed script updated idempotently, and all 4 verification commands (`lint:check`, `format:check`, `tsc --noEmit`, `build`) pass with zero errors.

---

### Phase 02 — Career Track Discovery and Selection

#### Objective and Scope

Deliver search-first Career Track discovery (displaying no roles initially until the learner searches), minimal selected-role preview, Career Track detail lookup by UUID or slug, enrollment creation/retrieval, pre-diagnostic Career Track switching, post-start locking, and multi-track extensibility.

#### Current Implementation Status

**UPDATE / EXTEND** — `src/modules/career-track/*` and `src/modules/enrollment/*` already provide track listing, UUID detail lookup, admin CRUD, enrollment creation, and `GET /enrollments/me`. Search query aliases (`?q=`), category/slug matching, `requireQuery` empty initial state, slug lookup, minimal preview fields (`icon`, `title`), and pre-diagnostic track switching (`PATCH /enrollments/:id/career-track`) are **UPDATE / CREATE**.

#### Dependencies and Prerequisites

- **Phase 01** completed (`career_tracks.icon`, `career_tracks.level`, `career_tracks.metadata`, `enrollments.onboarding_state`).

#### Relevant Frontend and Backend Source File Paths

- **Backend (modify):**
  - `src/modules/career-track/career-track.validation.ts`
  - `src/modules/career-track/career-track.service.ts`
  - `src/modules/career-track/career-track.controller.ts`
  - `src/modules/career-track/career-track.routes.ts`
  - `src/modules/enrollment/enrollment.validation.ts`
  - `src/modules/enrollment/enrollment.service.ts`
  - `src/modules/enrollment/enrollment.controller.ts`
  - `src/modules/enrollment/enrollment.routes.ts`
- **Frontend (read-only reference):**
  - `pathvani-frontend/src/features/learner/onboarding/components/CareerTrackSearchStep.tsx`
  - `pathvani-frontend/src/api/clients/career-track.client.ts`
  - `pathvani-frontend/src/api/clients/learner/enrollment.client.ts`
  - `pathvani-frontend/src/mocks/handlers/career-track.handler.ts`
  - `pathvani-frontend/src/mocks/handlers/learner/enrollment.handler.ts`

#### Existing Functionality to Reuse

- `listCareerTracks`, `getCareerTrackById`, `getActiveTrackWithPack`, `buildSkillTree` (`src/modules/career-track/career-track.service.ts`).
- `createEnrollment`, `listMyEnrollments`, `getEnrollmentDetail`, `buildEnrollmentAccessState` (`src/modules/enrollment/enrollment.service.ts`).
- `optionalAuth`, `requireAuth`, `requireEnrollment` middleware.

#### Required Updates and New Implementations

1. **Career Track Discovery (`career-track.validation.ts` & `career-track.service.ts`):**
   - Accept both `search` and `q` query params on `GET /api/v1/career-tracks` (normalize `const effectiveSearch = query.search ?? query.q`).
   - Add optional boolean query param `requireQuery` (default `false`): when `requireQuery=true` and `effectiveSearch` is absent/empty, return `{ items: [], meta: { page, limit, total: 0 } }` immediately without querying or exposing the full catalog (supports Step 01's empty initial state).
   - Expand search `ILIKE` filter to match `career_tracks.name`, `career_tracks.category`, `career_tracks.slug`, and `career_tracks.description`.
   - Include `icon`, `level`, `title` (additive alias of `name`), `metadata.shortDescription`, `metadata.assessmentHeadline`, and `hasActivePack: boolean` in each list item while preserving every existing field (`id`, `slug`, `name`, `category`, `description`, `activePack`, `counts`).
   - Add optional `?selectableOnly=true` filter (returns only active tracks that have an `approved` `activePackId`).
2. **Career Track Detail by UUID or Slug (`career-track.routes.ts`, `.validation.ts`, `.service.ts`):**
   - Update `GET /api/v1/career-tracks/:id` parameter validation to accept either a valid UUID or a valid lowercase kebab-case slug (`idOrSlug`).
   - Resolve by `eq(careerTracks.id, param)` if UUID, else `eq(careerTracks.slug, param)`.
   - Enrich detail response additively with derived `assessmentHeadline` and `assessmentAreas[]` (ordered list from `careerTrack.metadata.assessmentAreas`, falling back cleanly to root `skill_nodes` with `icon` and `description` so newly added Admin tracks work dynamically without hardcoding).
3. **Enrollment Selection & Pre-Diagnostic Track Switching (`enrollment.*`):**
   - Update `POST /api/v1/enrollments` (`createEnrollmentSchema`) to accept either `careerTrackId` (UUID) OR `careerTrackSlug` (slug) — exactly one required.
   - Populate `onboardingState: { careerTrackSelectedAt: nowIso, profileCompletedAt: null, cvUploadedAt: null }` on creation.
   - If the learner already has an active enrollment in that exact Career Track, return `200` with the existing enrollment (idempotent selection confirmation when clicking `Confirm & Continue` on an already-saved track) OR keep `409 ENROLLMENT_ALREADY_EXISTS` only if `?strict=true` — **recommended:** make `POST /api/v1/enrollments` return `201` on creation and add `idempotent?: boolean` or return `409 ENROLLMENT_ALREADY_EXISTS` on `POST /enrollments` while providing dedicated `PATCH /api/v1/enrollments/:id/career-track` for switching! Keep `POST /enrollments` returning `409 ENROLLMENT_ALREADY_EXISTS` to avoid breaking existing Postman tests, and document that frontend calls `POST /enrollments` when `enrollment === null` and `PATCH /enrollments/:id/career-track` when switching an existing enrollment!
   - Add **`PATCH /api/v1/enrollments/:id/career-track`** (`requireAuth("learner")`, `requireEnrollment({ paramName: "id" })`):
     - Accepts `{ careerTrackId?: uuid, careerTrackSlug?: string }` (exactly one).
     - Verifies target track is active and has an approved active Role Knowledge Pack (`getActiveTrackWithPack`).
     - Verifies **lock guard**: reject with `409 CAREER_TRACK_LOCKED` if `enrollment.accessTier === "paid_pass"` OR if any `mission_attempts` row exists for this enrollment (including `in_progress` or `evaluated` diagnostic attempts).
     - Verifies learner does not already have a separate enrollment in the target track (`409 ENROLLMENT_ALREADY_EXISTS`).
     - If target track equals current track, return `200` no-op.
     - Otherwise update `enrollments.careerTrackId`, update `onboardingState.careerTrackSelectedAt = nowIso`, update `intakeProfile.targetRole` if it matched the old track name, and record an operational audit entry if needed. Preserve `intakeProfile`, `intakeDraft`, and `cvAsset` so the learner does not lose onboarding inputs if they go back and change track before starting the test.
   - Update `enrichEnrollments` to include `careerTrack.icon`, `onboardingState`, and `intakeDraft` additively.

#### Database Changes and Relationships

Uses columns added in Phase 01 (`career_tracks.icon`, `career_tracks.level`, `career_tracks.metadata`, `enrollments.onboarding_state`). Enforces `enrollments_user_track_unique` on `(user_id, career_track_id)` for extensible multi-track support.

#### API Endpoints

- `[EXISTING — UPDATE]` `GET /api/v1/career-tracks` — Dynamic paginated search (`?q=` / `?search=`, `?category=`, `?requireQuery=true`, `?selectableOnly=true`, `?page=1&limit=20`).
- `[EXISTING — UPDATE]` `GET /api/v1/career-tracks/:idOrSlug` — Fetch track detail, active pack summary, `assessmentHeadline`, `assessmentAreas[]`, and `skillTree` by UUID or slug.
- `[EXISTING — UPDATE]` `POST /api/v1/enrollments` — Create free enrollment by `careerTrackId` or `careerTrackSlug`.
- `[EXISTING — REUSE]` `GET /api/v1/enrollments/me` — Retrieve learner's existing enrollments (paginated, newest updated first).
- `[EXISTING — REUSE]` `GET /api/v1/enrollments/:id` — Retrieve single enriched enrollment (owner or admin).
- `[NEW]` `PATCH /api/v1/enrollments/:id/career-track` — Switch Career Track on an unlocked free enrollment before the Skill Test starts.

#### Request Parameters, Validation and Response Structures

**Search Request:** `GET /api/v1/career-tracks?q=backend&requireQuery=true&selectableOnly=true&page=1&limit=20`

```json
{
	"success": true,
	"message": "Career tracks fetched successfully.",
	"data": [
		{
			"id": "b7c2e1f0-1234-4a5b-8c9d-0123456789ab",
			"slug": "backend-developer",
			"name": "Backend Developer",
			"title": "Backend Developer",
			"category": "Software Engineering",
			"icon": "server",
			"level": "Entry level",
			"description": "Prepare for Backend Developer interviews covering Node.js, TypeScript, REST APIs, PostgreSQL...",
			"shortDescription": "Build reliable server-side APIs, databases, and secure backend services.",
			"assessmentHeadline": "Check your backend skills",
			"activePack": {
				"id": "a1b2c3d4-0000-4000-8000-000000000001",
				"version": "1.0.0",
				"status": "approved",
				"publishedAt": "2026-01-15T00:00:00.000Z"
			},
			"counts": {
				"skills": 6,
				"topics": 7,
				"concepts": 13,
				"requiredCheckpoints": 5
			}
		}
	],
	"meta": { "page": 1, "limit": 20, "total": 1 }
}
```

**Switch Track Request:** `PATCH /api/v1/enrollments/:id/career-track`

```json
{
	"careerTrackSlug": "frontend-developer"
}
```

**Response (`200 OK`):** Standard `{ success: true, message, data: { enrollment: EnrichedEnrollment } }` with updated `careerTrack`, `careerTrackId`, and `onboardingState.careerTrackSelectedAt`.

#### Authentication and Authorization Requirements

- `GET /api/v1/career-tracks` and `GET /api/v1/career-tracks/:idOrSlug`: `optionalAuth()` — unauthenticated/learners see only `isActive = true`; `platform_admin` may pass `includeInactive=true`.
- `POST /api/v1/enrollments`, `GET /api/v1/enrollments/me`, `PATCH /api/v1/enrollments/:id/career-track`: `requireAuth("learner")` only; `userId` derived strictly from `req.user.id`.
- `PATCH /api/v1/enrollments/:id/career-track`: `requireEnrollment({ paramName: "id" })` prevents IDOR across learners.

#### Business Rules and State Transitions

- Initial onboarding state (`no enrollment`) returns `enrollments = []`; search with `requireQuery=true` and blank query returns `[]` with `total: 0`.
- Selecting a Career Track requires `isActive = true` and an `approved` active Role Knowledge Pack.
- Switching Career Track is permitted **only** while `accessTier = 'free'` and zero `mission_attempts` exist on the enrollment.
- Once a diagnostic attempt starts (Phase 07), Career Track is permanently locked for that enrollment (`409 CAREER_TRACK_LOCKED`).
- Multi-track extensibility: `enrollments` allows multiple rows per user across different `career_track_id`s; free diagnostic quota remains enforced at the learner level in Phases 05/07/08.

#### Error Responses and Edge Cases

| HTTP  | Error Code                    | Trigger                                                                                                       |
| ----- | ----------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `404` | `CAREER_TRACK_NOT_FOUND`      | Unknown UUID/slug or inactive track for non-admin.                                                            |
| `409` | `CAREER_TRACK_NO_ACTIVE_PACK` | Track exists but lacks an approved active Role Knowledge Pack.                                                |
| `409` | `ENROLLMENT_ALREADY_EXISTS`   | Learner already has an enrollment for the target Career Track.                                                |
| `409` | `CAREER_TRACK_LOCKED`         | Attempted to switch track after Skill Test started or paid pass activated.                                    |
| `422` | `VALIDATION_ERROR`            | Neither or both `careerTrackId` and `careerTrackSlug` provided; invalid slug/UUID; invalid pagination params. |
| `403` | `ENROLLMENT_ACCESS_DENIED`    | Learner attempts to view/switch another learner's enrollment.                                                 |

#### AI Dependencies

None.

#### Detailed Implementation Checklist

- [x] Basic `GET /api/v1/career-tracks`, `GET /api/v1/career-tracks/:id` (UUID), `POST /api/v1/enrollments`, `GET /api/v1/enrollments/me`, `GET /api/v1/enrollments/:id` exist.
- [x] Update `listCareerTracksQuerySchema` and `listCareerTracks` to support `q` alias, `requireQuery`, `selectableOnly`, and `category`/`slug` search matching.
- [x] Enrich `CareerTrackListItem` with `icon`, `title`, `level`, `shortDescription`, `assessmentHeadline`.
- [x] Update `GET /api/v1/career-tracks/:id` param schema and `getCareerTrackById` to accept UUID or slug and return `assessmentHeadline` and `assessmentAreas[]`.
- [x] Update `createEnrollmentSchema` and `createEnrollment` to accept `careerTrackId` or `careerTrackSlug` and initialize `onboardingState.careerTrackSelectedAt`.
- [x] Implement `PATCH /api/v1/enrollments/:id/career-track` with diagnostic-start lock enforcement (`409 CAREER_TRACK_LOCKED`).
- [x] Update `enrichEnrollments` to include `careerTrack.icon`, `onboardingState`, and `intakeDraft`.
- [x] Update Admin `createCareerTrackSchema` / `updateCareerTrackSchema` / `createSkillNodeSchema` / `updateSkillNodeSchema` additively for `icon`, `level`, `metadata`, `assessmentAreaKey`.

#### Testing Requirements

- Search with `requireQuery=true` and empty query returns `200` with `data: []` and `meta.total: 0`.
- Search with `?q=Software` matches by category; `?q=Backend` matches by name; `?q=nonexistent` returns empty array.
- `GET /api/v1/career-tracks/backend-developer` and `GET /api/v1/career-tracks/<uuid>` return identical track detail with 6 `assessmentAreas`.
- `POST /api/v1/enrollments` works with `careerTrackSlug` and with `careerTrackId`; sets `onboardingState.careerTrackSelectedAt`.
- `PATCH /api/v1/enrollments/:id/career-track` succeeds before diagnostic start and returns `409 CAREER_TRACK_LOCKED` after diagnostic start.
- Cross-user `PATCH` returns `403 ENROLLMENT_ACCESS_DENIED`.

#### Acceptance Criteria

- Learner can discover tracks via dynamic search without pre-listing roles, preview minimal role info, confirm selection, retrieve existing enrollment on refresh, and switch tracks prior to starting the Skill Test.
- Existing UUID-based Postman requests remain 100% functional.

#### Definition of Done

All checklists complete, tests verified, and `lint:check`, `format:check`, `tsc --noEmit`, `build` pass.

---

### Phase 03 — Learner Profile Completion

#### Objective and Scope

Implement full backend support for Step 02 (**Candidate Profile**) of onboarding, mapping every actual field rendered in `CandidateProfileStep.tsx` (`educationalBackground`, `technicalSkills`, `previousTraining`, `experience`) plus optional Sprint-aligned schedule/goal fields, supporting debounced partial draft autosave, validated completion persistence, `users.profile` synchronization, and onboarding resume state.

#### Current Implementation Status

**UPDATE / EXTEND** — `PATCH /api/v1/enrollments/:id/intake-profile` exists but only accepts Sprint-oriented fields (`targetRole`, `weeklyStudyDays`, `preferredPace`, `selfReportedSkills`, `goals`). `PATCH /api/v1/users/me` exists for account-level updates. Step 02 candidate profile validation, `intakeDraft` autosave, `onboardingState.profileCompletedAt`, and `users.profile` synchronization are **CREATE / UPDATE**.

#### Dependencies and Prerequisites

- **Phase 01** (`enrollments.intake_draft`, `enrollments.onboarding_state`, extended `IntakeProfileJson` and `UserProfileJson`).
- **Phase 02** (enrollment creation and `onboardingState.careerTrackSelectedAt`).

#### Relevant Frontend and Backend Source File Paths

- **Backend (modify):**
  - `src/modules/enrollment/enrollment.validation.ts`
  - `src/modules/enrollment/enrollment.service.ts`
  - `src/modules/enrollment/enrollment.controller.ts`
  - `src/modules/enrollment/enrollment.routes.ts`
  - `src/modules/user/user.validation.ts` _(verify additive `city` / profile fields)_
- **Frontend (read-only reference):**
  - `pathvani-frontend/src/features/learner/onboarding/components/CandidateProfileStep.tsx`
  - `pathvani-frontend/src/features/learner/onboarding/schemas.ts` (`candidateProfileSchema`, `intakeProfileSchema`)
  - `pathvani-frontend/src/api/contracts/learner/enrollment.ts` (`IntakeProfile`)
  - `pathvani-frontend/src/api/clients/learner/enrollment.client.ts`
  - `pathvani-frontend/src/mocks/handlers/learner/enrollment.handler.ts`

#### Existing Functionality to Reuse

- `deduplicateSkills`, `updateIntakeProfile`, `getEnrollmentDetail` (`src/modules/enrollment/enrollment.service.ts`).
- `updateMyProfile` (`src/modules/user/user.service.ts`).
- `requireAuth("learner")` and `requireEnrollment({ paramName: "id" })`.

#### Required Updates and New Implementations

1. **Validation Schemas (`src/modules/enrollment/enrollment.validation.ts`):**
   - Create **`saveIntakeDraftSchema`** (for `PATCH /:id/intake-profile/draft`): allows partial/empty strings during live typing (`educationalBackground?: string (max 160)`, `technicalSkills?: string[] (max 20, each max 80)`, `previousTraining?: string (max 600)`, `experience?: string (max 1000)`, plus optional `educationLevel`, `institution`, `fieldOfStudy`, `currentStatus`, `weeklyHours`, `preferredSchedule`, `preparationPreferences`, `targetRole`, `goals`). Never requires completion minimums so 600ms debounced autosave never fails while the learner is mid-sentence.
   - Update **`updateIntakeProfileSchema`** (for `PUT /:id/intake-profile` and backward-compatible `PATCH /:id/intake-profile`):
     - On `PUT /:id/intake-profile` (explicit Step 02 completion submit): enforce strict required Step 02 rules matching `candidateProfileSchema`:
       - `educationalBackground`: required trimmed string, `min(2)`, `max(160)`
       - `technicalSkills`: required array of trimmed non-empty strings, `min(1)`, `max(20)` (case-insensitive deduplicated server-side; also mirrors into `selfReportedSkills` for backward compatibility!)
       - `previousTraining`: optional/nullable trimmed string, `max(600)`
       - `experience`: optional/nullable trimmed string, `max(1000)`
       - Plus optional/defaulted fields: `educationLevel`, `institution`, `fieldOfStudy`, `currentStatus`, `weeklyHours`, `preferredSchedule`, `preparationPreferences`, `weeklyStudyDays` (`1..7`), `preferredStudyDays` (`1..7[]`), `preferredPace`, `targetRole`, `goals`.
     - Keep `PATCH /:id/intake-profile` supporting partial updates (e.g., Sprint schedule/preferences or Postman partial edits), marking `profileCompletedAt` automatically whenever the resulting merged `intakeProfile` satisfies the completion invariant (`educationalBackground.length >= 2 && technicalSkills.length >= 1`).
2. **Draft Autosave Endpoint & Service (`saveIntakeDraft`):**
   - `PATCH /api/v1/enrollments/:id/intake-profile/draft`: merges sanitized partial draft into `enrollments.intakeDraft`, returns `{ enrollment }` without mutating `onboardingState.profileCompletedAt` or `intakeProfile`.
3. **Transactional Profile Completion & Sync (`completeIntakeProfile` / updated `updateIntakeProfile`):**
   - Inside `db.transaction`:
     - Deduplicate `technicalSkills` (case-insensitively, preserving original casing) and keep `selfReportedSkills` synced to `technicalSkills`.
     - Derive `weeklyStudyDays` and `preferredPace` cleanly from `weeklyHours` if omitted (`under_5 → 3/relaxed`, `5_10 → 4/standard`, `10_15 → 5/standard`, `15_plus → 6/intensive`) so Stage 8 Sprint planner works out of the box!
     - Write merged `intakeProfile`, set `intakeDraft = null`, set `onboardingState.profileCompletedAt = existing ?? nowIso` (preserving original completion timestamp on later edits, or recording `profileUpdatedAt`).
     - Sync shared background fields (`education: educationalBackground`, `existingSkills: technicalSkills`, `previousTraining`, `experienceSummary: experience`, `educationLevel`, `currentStatus`) into `users.profile` so future enrollments or Account Settings see consistent data.
4. **Resume Behavior:**
   - When returning `EnrichedEnrollment`, expose `intakeProfile`, `intakeDraft`, `onboardingState`, and derived `profileCompleted: boolean` so the frontend immediately restores either saved `intakeProfile` or in-progress `intakeDraft` on reload/re-login.

#### Database Changes and Relationships

Uses `enrollments.intake_profile`, `enrollments.intake_draft`, `enrollments.onboarding_state`, and `users.profile` (from Phase 01).

#### API Endpoints

- `[NEW]` `PATCH /api/v1/enrollments/:id/intake-profile/draft` — Debounced partial autosave of Step 02 candidate profile.
- `[NEW]` `PUT /api/v1/enrollments/:id/intake-profile` — Validate and complete Step 02 candidate profile (sets `profileCompletedAt`, clears `intakeDraft`, syncs `users.profile`).
- `[EXISTING — UPDATE]` `PATCH /api/v1/enrollments/:id/intake-profile` — Partial update supporting all new fields while preserving Stage 8 compatibility.
- `[EXISTING — REUSE]` `GET /api/v1/enrollments/:id` — Retrieve persisted profile, draft, and onboarding status on page refresh.

#### Request Parameters, Validation and Response Structures

**Autosave Draft Request:** `PATCH /api/v1/enrollments/:id/intake-profile/draft`

```json
{
	"educationalBackground": "BSc in Computer",
	"technicalSkills": ["TypeScript", "Node.js"],
	"previousTraining": "",
	"experience": ""
}
```

**Complete Profile Request:** `PUT /api/v1/enrollments/:id/intake-profile`

```json
{
	"educationalBackground": "BSc in Computer Science & Engineering",
	"technicalSkills": ["TypeScript", "Node.js", "PostgreSQL", "Express"],
	"previousTraining": "Completed university database systems lab and REST API workshop.",
	"experience": "Built a multi-role campus booking backend with Express and PostgreSQL.",
	"educationLevel": "bachelors",
	"currentStatus": "recent_graduate",
	"weeklyHours": "10_15",
	"preferredSchedule": "flexible",
	"preparationPreferences": ["Hands-on coding practice", "Written feedback"]
}
```

**Response (`200 OK`):**

```json
{
	"success": true,
	"message": "Candidate profile saved successfully.",
	"data": {
		"enrollment": {
			"id": "e1a2b3c4-0000-4000-8000-000000000010",
			"careerTrackId": "b7c2e1f0-1234-4a5b-8c9d-0123456789ab",
			"onboardingState": {
				"careerTrackSelectedAt": "2026-12-19T10:00:00.000Z",
				"profileCompletedAt": "2026-12-19T10:05:00.000Z",
				"cvUploadedAt": null
			},
			"intakeDraft": null,
			"intakeProfile": {
				"educationalBackground": "BSc in Computer Science & Engineering",
				"technicalSkills": ["TypeScript", "Node.js", "PostgreSQL", "Express"],
				"selfReportedSkills": [
					"TypeScript",
					"Node.js",
					"PostgreSQL",
					"Express"
				],
				"previousTraining": "Completed university database systems lab and REST API workshop.",
				"experience": "Built a multi-role campus booking backend with Express and PostgreSQL.",
				"weeklyStudyDays": 5,
				"preferredPace": "standard",
				"targetRole": "Backend Developer"
			}
		}
	}
}
```

#### Authentication and Authorization Requirements

- `requireAuth("learner")` + `requireEnrollment({ paramName: "id" })`.
- Ownership strictly enforced (`req.enrollment.userId === req.user.id`).

#### Business Rules and State Transitions

- `PATCH .../draft` never sets `profileCompletedAt` and never overwrites an already-completed `intakeProfile` until `PUT` is submitted (if learner revisits Step 02 to edit, draft stores unsaved edits safely).
- `PUT .../intake-profile` requires `educationalBackground` (`2..160` chars) and `technicalSkills` (`1..20` unique items); `previousTraining` (`<= 600`) and `experience` (`<= 1000`) are optional.
- Skill tags are deduplicated case-insensitively (`["React", "react"] → ["React"]`).
- Updating profile after onboarding remains allowed for learner context accuracy, while **never** mutating historical diagnostic reports or `score_ledger` entries.
- Completing profile advances onboarding from `profile` → `cv` (or `diagnostic_ready` if CV was already uploaded).

#### Error Responses and Edge Cases

| HTTP  | Error Code                 | Trigger                                                                                                                                                                         |
| ----- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `422` | `VALIDATION_ERROR`         | Missing `educationalBackground` (<2 chars), empty `technicalSkills` (<1 item) or >20 skills, `previousTraining` >600 chars, `experience` >1000 chars, unknown strict body keys. |
| `404` | `ENROLLMENT_NOT_FOUND`     | Invalid or nonexistent enrollment ID.                                                                                                                                           |
| `403` | `ENROLLMENT_ACCESS_DENIED` | Non-owner learner.                                                                                                                                                              |

#### AI Dependencies

None directly; saved `intakeProfile` and synced `users.profile` are fed (PII-redacted) into `diagnostic_skill_gap` in Phase 09 via `buildIntakeSummaryText`.

#### Detailed Implementation Checklist

- [x] `PATCH /api/v1/enrollments/:id/intake-profile` exists for legacy Sprint intake fields.
- [x] Add `saveIntakeDraftSchema` and `completeIntakeProfileSchema` in `src/modules/enrollment/enrollment.validation.ts`.
- [x] Add `PATCH /api/v1/enrollments/:id/intake-profile/draft` route, controller, and `saveIntakeDraft` service method.
- [x] Add `PUT /api/v1/enrollments/:id/intake-profile` route, controller, and transactional `completeIntakeProfile` service method setting `onboardingState.profileCompletedAt`, clearing `intakeDraft`, and syncing `users.profile`.
- [x] Update `PATCH /api/v1/enrollments/:id/intake-profile` to accept all Step 02 + Sprint fields additively and keep `selfReportedSkills` synced with `technicalSkills`.
- [x] Update `diagnose.service.ts` helper (`isProfileCompleted`) to derive completion authoritatively from `onboardingState.profileCompletedAt`.

#### Testing Requirements

- `PATCH .../draft` accepts incomplete input (e.g., 1-char `educationalBackground`, `technicalSkills: []`) and persists `intakeDraft` without setting `profileCompletedAt`.
- `PUT .../intake-profile` rejects missing education or empty skills with `422 VALIDATION_ERROR` and exact field paths.
- Valid `PUT .../intake-profile` deduplicates skills, clears `intakeDraft`, sets `profileCompletedAt`, and syncs `users.profile`.
- Refreshing via `GET /api/v1/enrollments/:id` returns exact saved profile or draft.

#### Acceptance Criteria

- Every single field in `CandidateProfileStep.tsx` round-trips cleanly with exact length/count limits.
- Debounced autosave works reliably and clears upon full submission.
- Stage 8 Sprint planner continues reading `weeklyStudyDays` and `preferredPace` seamlessly.

#### Definition of Done

All checklists complete, tests pass, and `lint:check`, `format:check`, `tsc --noEmit`, `build` pass.

---

### Phase 04 — CV Upload and Management

#### Objective and Scope

Harden and complete temporary CV upload, private authenticated storage, metadata retrieval, replacement, deletion, mandatory expiry tracking, PDF/DOCX text extraction interface, and onboarding/assessment eligibility enforcement.

#### Current Implementation Status

**UPDATE / EXTEND** — `POST /api/v1/diagnose/enrollments/:enrollmentId/cv`, `src/middleware/upload-cv.ts`, and `src/lib/storage/*` (Cloudinary REST + Sandbox adapters, 5 MB limit, magic-byte validation, audio/video ban, mandatory `expiresAt`, `cleanupExpiredCvAssets`) already exist. Missing: `fileSize` & `mimeType` metadata, authenticated private Cloudinary access + signed download URLs, `GET /cv`, `DELETE /cv`, strict PDF/DOCX alignment, PDF/DOCX text extraction adapter interface, and `onboardingState.cvUploadedAt` updates.

#### Dependencies and Prerequisites

- **Phase 01** (`cvAssetJsonSchema` with `fileSize`, `mimeType`, `accessMode`; `enrollments.onboarding_state`).
- **Phase 03** (profile completion state).

#### Relevant Frontend and Backend Source File Paths

- **Backend (modify):**
  - `src/lib/storage/storage.types.ts`
  - `src/lib/storage/cv-storage.service.ts`
  - `src/lib/storage/cloudinary.adapter.ts`
  - `src/lib/storage/sandbox-storage.adapter.ts`
  - `src/lib/storage/cv-text-extractor.ts` _(NEW — pluggable PDF/DOCX plain-text extraction interface + safe built-in fallback without adding unapproved npm dependencies)_
  - `src/middleware/upload-cv.ts`
  - `src/modules/diagnose/diagnose.routes.ts`
  - `src/modules/diagnose/diagnose.controller.ts`
  - `src/modules/diagnose/diagnose.service.ts`
  - `src/modules/diagnose/diagnose.validation.ts`
- **Frontend (read-only reference):**
  - `pathvani-frontend/src/features/learner/onboarding/components/CvUploadStep.tsx`
  - `pathvani-frontend/src/lib/cv-validation.ts`
  - `pathvani-frontend/src/config/learner.ts` (`cvUploadConfig`)
  - `pathvani-frontend/src/mocks/handlers/learner/enrollment.handler.ts` (`uploadCv`, `removeCv`)

#### Existing Functionality to Reuse

- `uploadSingleCv` (`src/middleware/upload-cv.ts`, memory-only Multer, 5 MB limit, audio/video rejection).
- `validateCvBuffer`, `sanitizeCvFileName`, `resolveCvExpiryDate`, `uploadTemporaryCv`, `deleteTemporaryCv`, `cleanupExpiredCvAssets` (`src/lib/storage/cv-storage.service.ts`).
- `CloudinaryStorageAdapter` & `SandboxStorageAdapter` (`src/lib/storage/*`).
- `redactPiiFromText` & `compactCvText` (`src/lib/ai/pii-sanitizer.ts`).

#### Required Updates and New Implementations

1. **Align Allowed File Types & Metadata (`storage.types.ts`, `cv-storage.service.ts`, `upload-cv.ts`):**
   - Align learner CV upload policy to **PDF** (`application/pdf`, `%PDF-` magic bytes) and **DOCX** (`application/vnd.openxmlformats-officedocument.wordprocessingml.document`, ZIP `PK\x03\x04` magic bytes + verify `word/document.xml` entry or valid ZIP structure), max **5 MB**, non-empty, and strictly reject all `audio/*` / `video/*` (`400 MEDIA_STORAGE_FORBIDDEN`).
   - Populate `fileSize: input.buffer.byteLength`, `mimeType`, and `accessMode` (`"authenticated"` for Cloudinary, `"sandbox"` for Sandbox) on returned `CvAssetJson`.
2. **Private Authenticated Storage & Signed Access (`cloudinary.adapter.ts`, `sandbox-storage.adapter.ts`, `storage.types.ts`):**
   - Update `CloudinaryStorageAdapter.uploadCv` to pass `type: "authenticated"` in signed upload parameters so CVs are **never** publicly downloadable via guessable URLs (Doc §12.1, §12.2, §12.7).
   - Add `getSignedDownloadUrl(publicId: string, ttlSeconds?: number): Promise<{ url: string; expiresAt: string }>` to `FileStorageAdapter`:
     - Cloudinary adapter generates a short-lived (default 300s) signed authenticated download URL via Cloudinary's private download signature (`api_key`, `public_id`, `timestamp`, `expires_at`, `signature`).
     - Sandbox adapter returns a local ephemeral token URL with 300s expiry.
   - Update `CloudinaryStorageAdapter.deleteFile` to destroy authenticated raw assets cleanly (with fallback to `type: "upload"` for legacy assets uploaded prior to Phase 04).
   - Never return permanent raw external storage URLs in learner list/overview responses; return safe metadata (`fileName`, `fileSize`, `mimeType`, `uploadedAt`, `expiresAt`) and issue a short-lived signed URL only via `GET .../cv?includeDownloadUrl=true`.
3. **CV Retrieval & Deletion Endpoints (`diagnose.routes.ts`, `.controller.ts`, `.service.ts`):**
   - **`POST /api/v1/diagnose/enrollments/:enrollmentId/cv`** _(existing — update)_:
     - Add dedicated upload rate limiter (`createRateLimiter({ windowMs: 15 * 60 * 1000, max: 20 })`).
     - Persist `cvAsset` + update `onboardingState.cvUploadedAt = cvAsset.uploadedAt`.
     - Replace & delete prior CV asset best-effort, recording `audit_logs` on replacement/upload metadata (never logging file contents or PII).
     - Extract & cache redacted compact CV text (best-effort via `cv-text-extractor.ts`, stored ephemerally in Redis keyed by `pathvani:cv-text:<enrollmentId>` with TTL matching `cvAsset.expiresAt` so raw CV text is never stored permanently in PostgreSQL!).
   - **`GET /api/v1/diagnose/enrollments/:enrollmentId/cv`** _(NEW)_:
     - Returns `cvAsset` metadata (`fileName`, `fileSize`, `mimeType`, `uploadedAt`, `expiresAt`, `isExpired`), plus `downloadUrl` + `downloadUrlExpiresAt` only if `?includeDownloadUrl=true` and asset is not expired.
     - Returns `404 CV_NOT_FOUND` if no CV attached (or `200` with `cv: null` — prefer `200` with `{ cv: null }` on metadata query and `404 CV_NOT_FOUND` when `?includeDownloadUrl=true` and missing/expired!).
   - **`DELETE /api/v1/diagnose/enrollments/:enrollmentId/cv`** _(NEW)_:
     - Deletes file from storage adapter, deletes cached extracted text from Redis, sets `enrollments.cvAsset = null`.
     - **Critical Onboarding Rule (from frontend `enrollment.handler.ts`):** If **no** diagnostic attempt exists yet, also reset `onboardingState.cvUploadedAt = null` (so learner must upload a CV before starting the Skill Test). If a diagnostic attempt already exists, keep `onboardingState.cvUploadedAt` intact so completed onboarding does not regress!
     - Write sanitized `audit_logs` record (`cv.deleted`).
4. **Pluggable CV Text Extractor (`src/lib/storage/cv-text-extractor.ts`):**
   - Define `CvTextExtractor` interface (`extractText(buffer: Buffer, mimeType: AllowedCvMimeType): Promise<string | null>`).
   - Implement safe zero-dependency DOCX XML text extraction using Node's built-in `zlib` (or safe fallback returning `null` if encrypted/complex PDF without external parser; **do not add npm dependencies** without explicit user approval — document optional `pdf-parse` / `mammoth` addition as a future approved dependency if rich PDF parsing is desired!). Always pass extracted text through `redactPiiFromText(compactCvText(...))` and store only in Redis with matching CV expiry TTL.
5. **Onboarding Eligibility Check Helper (`assertOnboardingCompleted`):**
   - Export reusable domain guard checking `onboardingState.careerTrackSelectedAt`, `onboardingState.profileCompletedAt`, and `onboardingState.cvUploadedAt` (plus non-expired CV when diagnostic has not started). Used in Phase 05 overview and enforced in Phase 07 `startOrResumeDiagnostic`.

#### Database Changes and Relationships

Uses `enrollments.cv_asset` (enriched with `fileSize`, `mimeType`, `accessMode`) and `enrollments.onboarding_state` (`cvUploadedAt`) from Phase 01. No additional DDL required.

#### API Endpoints

- `[EXISTING — UPDATE]` `POST /api/v1/diagnose/enrollments/:enrollmentId/cv` — Upload or replace temporary CV (`multipart/form-data`, field `cv`).
- `[NEW]` `GET /api/v1/diagnose/enrollments/:enrollmentId/cv` — Get CV metadata and optional short-lived private signed download URL (`?includeDownloadUrl=true`).
- `[NEW]` `DELETE /api/v1/diagnose/enrollments/:enrollmentId/cv` — Remove temporary CV from storage and enrollment.

#### Request Parameters, Validation and Response Structures

**Upload Request:** `POST /api/v1/diagnose/enrollments/:enrollmentId/cv` (`Content-Type: multipart/form-data`, field `cv`: `.pdf` or `.docx`, <= 5 MB).

**Upload Response (`200 OK`):**

```json
{
	"success": true,
	"message": "CV uploaded and attached to enrollment successfully.",
	"data": {
		"enrollmentId": "e1a2b3c4-0000-4000-8000-000000000010",
		"cv": {
			"fileName": "ariful_backend_cv.pdf",
			"fileSize": 184320,
			"mimeType": "application/pdf",
			"uploadedAt": "2026-12-19T10:06:45.000Z",
			"expiresAt": "2026-12-20T10:06:45.000Z",
			"accessMode": "authenticated"
		},
		"cvAsset": {
			"cloudinaryPublicId": "pathvani/cvs/user_enr_1766138805_a1b2c3",
			"url": "https://sandbox-storage.pathvani.local/...",
			"fileName": "ariful_backend_cv.pdf",
			"fileSize": 184320,
			"mimeType": "application/pdf",
			"uploadedAt": "2026-12-19T10:06:45.000Z",
			"expiresAt": "2026-12-20T10:06:45.000Z",
			"accessMode": "authenticated"
		},
		"onboardingState": {
			"careerTrackSelectedAt": "2026-12-19T10:00:00.000Z",
			"profileCompletedAt": "2026-12-19T10:05:00.000Z",
			"cvUploadedAt": "2026-12-19T10:06:45.000Z"
		},
		"replacedPreviousCv": false,
		"extractedPlainTextCached": true
	}
}
```

_(Note: returning both clean `cv` and additive `cvAsset` preserves backward compatibility with existing Stage 6 Postman scripts while supplying every field the frontend `CvUploadMetadata` contract expects.)_

#### Authentication and Authorization Requirements

- `POST` and `DELETE`: `requireAuth("learner")` + `requireEnrollment({ paramName: "enrollmentId" })`.
- `GET`: `requireAuth("learner", "platform_admin")` + `requireEnrollment({ paramName: "enrollmentId", allowAdmin: true })`.
- Strict user-level isolation: Learner A can never view, download, replace, or delete Learner B's CV (`403 ENROLLMENT_ACCESS_DENIED`).

#### Business Rules and State Transitions

- Mandatory `expiresAt` set on every upload (`DEFAULT_DIAGNOSTIC_CV_RETENTION_HOURS = 24h` for `diagnostic_temp`, configurable via `ai_limits.cvRetentionDays` for `application_cv`).
- Replacing a CV deletes the previous storage object and refreshes `expiresAt` and `onboardingState.cvUploadedAt`.
- Deleting a CV before starting the diagnostic reverts onboarding stage from `diagnostic_ready` → `cv`.
- Deleting a CV after starting/completing the diagnostic removes the file & cached text while keeping `onboardingState.cvUploadedAt` and previously generated reports intact.
- `cleanupExpiredCvAssets()` remains ready for scheduled background cleanup (Doc §11.7).

#### Error Responses and Edge Cases

| HTTP  | Error Code                                              | Trigger                                                                                               |
| ----- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `400` | `MEDIA_STORAGE_FORBIDDEN`                               | Any `audio/*` or `video/*` upload attempt (Doc §12.2).                                                |
| `413` | `FILE_TOO_LARGE`                                        | File > 5 MB.                                                                                          |
| `422` | `CV_FILE_REQUIRED`                                      | Missing `cv` multipart file field.                                                                    |
| `422` | `EMPTY_FILE`                                            | 0-byte file.                                                                                          |
| `422` | `UNSUPPORTED_FILE_TYPE`                                 | File is not PDF or DOCX.                                                                              |
| `422` | `INVALID_CV_FILE_CONTENT`                               | Magic bytes do not match declared PDF/DOCX MIME type (spoofed extension).                             |
| `404` | `CV_NOT_FOUND`                                          | Download requested (`?includeDownloadUrl=true`) or `DELETE` called when no CV exists (or CV expired). |
| `429` | `RATE_LIMIT_EXCEEDED`                                   | Excess upload attempts in 15-minute window.                                                           |
| `502` | `CV_STORAGE_UPLOAD_FAILED` / `CV_STORAGE_DELETE_FAILED` | Storage provider failure.                                                                             |

#### AI Dependencies

Redacted extracted CV text (ephemerally cached in Redis with CV expiry TTL) is supplied as optional context to `diagnostic_skill_gap` in Phase 09. Never sent for model training (Doc §12.7).

#### Detailed Implementation Checklist

- [x] `POST /api/v1/diagnose/enrollments/:enrollmentId/cv`, Multer memory upload, magic-byte check, audio/video ban, Cloudinary/Sandbox adapters, and `cleanupExpiredCvAssets()` exist.
- [x] Restrict learner CV uploads to `.pdf` and `.docx` (<= 5 MB) in `storage.types.ts`, `cv-storage.service.ts`, and `upload-cv.ts`.
- [x] Add `fileSize`, `mimeType`, and `accessMode` to `CvAssetJson` output in `CloudinaryStorageAdapter` and `SandboxStorageAdapter`.
- [x] Update `CloudinaryStorageAdapter` to upload with `type: "authenticated"` and implement `getSignedDownloadUrl()` on `FileStorageAdapter` (Cloudinary + Sandbox).
- [x] Implement `src/lib/storage/cv-text-extractor.ts` (zero-dependency safe extractor interface + Redis TTL cache matching `cvAsset.expiresAt`).
- [x] Add `GET /api/v1/diagnose/enrollments/:enrollmentId/cv` and `DELETE /api/v1/diagnose/enrollments/:enrollmentId/cv` routes, controllers, validations, and service methods.
- [x] Update `uploadDiagnosticCv` to persist `onboardingState.cvUploadedAt`, cache redacted extracted text in Redis, and write sanitized `audit_logs`.
- [x] Add upload rate limiter on `POST .../cv` and implement `assertOnboardingCompleted(enrollment)` helper.

#### Testing Requirements

- Upload valid PDF and valid DOCX via `multipart/form-data` (`cv`); verify `fileSize`, `mimeType`, `expiresAt`, and `onboardingState.cvUploadedAt`.
- Reject `.txt`, `.jpg`, `.mp4`, spoofed `.pdf` (invalid magic bytes), 0-byte file, and >5 MB file with exact status & error codes.
- Replace existing CV and verify old object removed from `sandboxAdapter`.
- `GET .../cv?includeDownloadUrl=true` returns signed short-lived URL for owner and `403` for another learner.
- `DELETE .../cv` clears `cvAsset` and resets `cvUploadedAt` pre-diagnostic, but preserves `cvUploadedAt` post-diagnostic.
- `cleanupExpiredCvAssets()` removes expired CVs and clears DB reference.

#### Acceptance Criteria

- Complete CV lifecycle (upload, validate, preview metadata, private signed download, replace, delete, expiry cleanup) works end-to-end with zero permanent public exposure.
- Onboarding readiness accurately gates Skill Test eligibility on both Profile and CV completion.

#### Definition of Done

All checklists complete, tests pass, and `lint:check`, `format:check`, `tsc --noEmit`, `build` pass.

---

### Phase 05 — My Career Track Overview

#### Objective and Scope

Deliver the unified backend read APIs powering the **My Career Track** landing/overview screen (`/learner/career-track`) and global learner journey bootstrap (`GET /api/v1/learner/journey`), exposing selected Career Track metadata, Profile and CV completion status, dynamic 6-area assessment coverage, expected diagnostic deliverables, server-verified free diagnostic entitlement, and state-driven CTA/action descriptors across all journey stages (`select_track`, `profile`, `cv`, `diagnostic_ready`, `diagnostic_in_progress`, `diagnostic_processing`, `diagnostic_failed`, `diagnosed`, plus preserved paid stages).

#### Current Implementation Status

**CREATE / EXTEND** — `GET /api/v1/diagnose/enrollments/:enrollmentId/status` exists but returns minimal diagnostic status without track coverage areas, learner-level entitlement checks, `analysisStatus`, or journey stage derivation. `GET /api/v1/learner/journey` and `GET /api/v1/enrollments/:enrollmentId/career-track-overview` are **CREATE**.

#### Dependencies and Prerequisites

- **Phases 01, 02, 03, 04** completed.

#### Relevant Frontend and Backend Source File Paths

- **Backend (create/modify):**
  - `src/modules/enrollment/learner-journey.service.ts` _(NEW — canonical stage derivation, free diagnostic entitlement resolver, overview composer)_
  - `src/modules/enrollment/enrollment.routes.ts` _(add `GET /:enrollmentId/career-track-overview`)_
  - `src/modules/enrollment/enrollment.controller.ts`
  - `src/modules/enrollment/learner.routes.ts` _(NEW — mounted at `/api/v1/learner` in `src/app.ts`, exposing `GET /api/v1/learner/journey`)_
  - `src/modules/diagnose/diagnose.service.ts` _(extend `getDiagnosticStatus` with learner-level entitlement, counts, and analysis status)_
  - `src/app.ts` _(mount `/api/v1/learner`)_
- **Frontend (read-only reference):**
  - `pathvani-frontend/src/features/career-tracks/screens/MyCareerTrackScreen.tsx`
  - `pathvani-frontend/src/features/career-tracks/components/AssessmentAreaGrid.tsx`
  - `pathvani-frontend/src/lib/learner-stage.ts` (`deriveLearnerStage`, `hasCompletedOnboarding`)
  - `pathvani-frontend/src/api/contracts/learner/learner.ts` (`LearnerJourney`, `LearnerStage`)
  - `pathvani-frontend/src/api/clients/learner/journey.client.ts`
  - `pathvani-frontend/src/mocks/handlers/learner/journey.handler.ts`

#### Existing Functionality to Reuse

- `listMyEnrollments` & `getEnrollmentDetail` (`src/modules/enrollment/enrollment.service.ts`).
- `getCareerTrackById` (`src/modules/career-track/career-track.service.ts`).
- `getDiagnosticStatus` (`src/modules/diagnose/diagnose.service.ts`).
- `hasActivePaidPass` & `isPassExpired` (`src/middleware/require-enrollment.ts`).

#### Required Updates and New Implementations

1. **Learner-Level Free Diagnostic Entitlement Resolver (`resolveFreeDiagnosticEntitlement(userId, enrollmentId?)`):**
   - Queries `mission_attempts` joined with `quest_missions` (`mission_type = 'diagnostic'`) across **all** enrollments of `userId` (and checks `diagnostic_reports`).
   - Returns:
     - `totalFreeAttemptsAllowed: 1`
     - `freeAttemptsUsed: 0 | 1` (counts `submitted` or `evaluated` diagnostic attempts across all enrollments)
     - `remainingFreeAttempts: 0 | 1`
     - `eligibleForFreeDiagnostic: boolean`
     - `usedOnEnrollmentId: string | null`
     - `reasonCode: "ELIGIBLE" | "ONBOARDING_INCOMPLETE" | "IN_PROGRESS" | "PROCESSING" | "ANALYSIS_FAILED" | "ALREADY_COMPLETED" | "FREE_QUOTA_USED_ON_OTHER_TRACK"`
2. **Server-Side Stage Derivation (`deriveLearnerStage`):**
   - Authoritative server derivation (never client-trusted):
     - No enrollment → `select_track`
     - `!onboardingState.profileCompletedAt` → `profile`
     - `!onboardingState.cvUploadedAt` → `cv`
     - Diagnostic report `analysis_status === "processing"` → `diagnostic_processing`
     - Diagnostic report `analysis_status === "failed"` → `diagnostic_failed`
     - Diagnostic `evaluated` & report `completed`:
       - `accessTier === "free"` → `diagnosed`
       - `accessTier === "paid_pass"` & expired → `paid_expired`
       - `accessTier === "paid_pass"` & active → `paid_active` (or `paid_new` if no `sprint_days` rows exist)
     - Diagnostic attempt `in_progress` → `diagnostic_in_progress`
     - Otherwise → `diagnostic_ready`
3. **State-Driven Action & Deliverables Composer (`GET /api/v1/enrollments/:enrollmentId/career-track-overview`):**
   - Returns:
     - `careerTrack`: `{ id, slug, name, title, category, icon, level, assessmentHeadline, activePackVersion }`
     - `onboarding`: `{ careerTrackSelectedAt, profileCompletedAt, cvUploadedAt, profileComplete, cvUploaded, onboardingCompleted }`
     - `assessmentCoverage`: 6 role-specific `assessmentAreas[]` (`{ id, skillNodeId, title, description, icon }`) dynamically loaded from track/pack DB data
     - `expectedOutcomes`: `[{ id: "skill-gap-report", label: "Skill-Gap Report" }, { id: "initial-skill-map", label: "Initial Skill Map" }, { id: "topics-to-practice", label: "Topics to practice first" }]`
     - `diagnostic`: `{ status, analysisStatus, attemptId, answeredCount, flaggedCount, totalQuestions, startedAt, submittedAt }`
     - `entitlement`: `FreeDiagnosticEntitlement`
     - `recommendedAction`: `{ actionType: "complete_onboarding" | "start_skill_test" | "resume_skill_test" | "view_analysis_status" | "retry_analysis" | "view_results" | "free_quota_used", statusLabel, ctaLabel, enabled }`
4. **Learner Journey Bootstrap (`GET /api/v1/learner/journey`):**
   - Accepts optional `?enrollmentId=<uuid>` (defaults to learner's most recently updated active enrollment, or `null` if none).
   - Returns `learner` safe summary (`id`, `fullName`, `email`, `emailVerified`, `authProvider`, `personal: { phone, city }`), `stage`, `enrollment` (or `null`), `careerTrack` summary (or `null`), `onboarding`, `diagnostic` summary, `entitlement`, and `recommendedAction`.

#### Database Changes and Relationships

Read-only queries across `users`, `enrollments`, `career_tracks`, `role_knowledge_packs`, `skill_nodes`, `quest_missions`, `mission_attempts`, `diagnostic_reports`, and `sprint_days` (count check for `paid_new` vs `paid_active`). No schema changes.

#### API Endpoints

- `[NEW]` `GET /api/v1/learner/journey` — Bootstrap complete learner journey state (works with or without an enrollment).
- `[NEW]` `GET /api/v1/enrollments/:enrollmentId/career-track-overview` — Full My Career Track Overview payload for a specific enrollment.
- `[EXISTING — EXTEND]` `GET /api/v1/diagnose/enrollments/:enrollmentId/status` — Add `analysisStatus`, `analysisStage`, `answeredCount`, `flaggedCount`, `totalQuestions`, `onboardingCompleted`, `entitlement`, `retryEligible`.

#### Request Parameters, Validation and Response Structures

**Response (`200 OK`) — `GET /api/v1/enrollments/:enrollmentId/career-track-overview`:**

```json
{
	"success": true,
	"message": "Career Track overview fetched successfully.",
	"data": {
		"enrollmentId": "e1a2b3c4-0000-4000-8000-000000000010",
		"stage": "diagnostic_in_progress",
		"careerTrack": {
			"id": "b7c2e1f0-1234-4a5b-8c9d-0123456789ab",
			"slug": "backend-developer",
			"name": "Backend Developer",
			"title": "Backend Developer",
			"category": "Software Engineering",
			"icon": "server",
			"assessmentHeadline": "Check your backend skills",
			"activePackVersion": "1.0.0"
		},
		"onboarding": {
			"careerTrackSelectedAt": "2026-12-19T10:00:00.000Z",
			"profileCompletedAt": "2026-12-19T10:05:00.000Z",
			"cvUploadedAt": "2026-12-19T10:06:45.000Z",
			"profileComplete": true,
			"cvUploaded": true,
			"onboardingCompleted": true
		},
		"assessmentCoverage": [
			{
				"id": "nodejs-and-typescript",
				"skillNodeId": "00000000-0000-4000-8000-000000000001",
				"title": "Programming & Node.js",
				"description": "Runtime, async I/O, and TypeScript logic",
				"icon": "code"
			}
		],
		"expectedOutcomes": [
			{ "id": "skill-gap-report", "label": "Skill-Gap Report" },
			{ "id": "initial-skill-map", "label": "Initial Skill Map" },
			{ "id": "topics-to-practice", "label": "Topics to practice first" }
		],
		"diagnostic": {
			"status": "in_progress",
			"analysisStatus": null,
			"attemptId": "att-0000-4000-8000-000000000099",
			"answeredCount": 4,
			"flaggedCount": 1,
			"totalQuestions": 9,
			"startedAt": "2026-12-19T10:15:00.000Z",
			"submittedAt": null
		},
		"entitlement": {
			"totalFreeAttemptsAllowed": 1,
			"freeAttemptsUsed": 0,
			"remainingFreeAttempts": 1,
			"eligibleForFreeDiagnostic": true,
			"usedOnEnrollmentId": null,
			"reasonCode": "IN_PROGRESS"
		},
		"recommendedAction": {
			"actionType": "resume_skill_test",
			"statusLabel": "In progress",
			"ctaLabel": "Resume Skill Test",
			"enabled": true
		}
	}
}
```

#### Authentication and Authorization Requirements

- `GET /api/v1/learner/journey`: `requireAuth("learner")`; if `?enrollmentId` is provided, verify ownership (`403 ENROLLMENT_ACCESS_DENIED` if owned by another user).
- `GET /api/v1/enrollments/:enrollmentId/career-track-overview`: `requireAuth("learner", "platform_admin")` + `requireEnrollment({ paramName: "enrollmentId", allowAdmin: true })`.

#### Business Rules and State Transitions

- All statuses, counts, and eligibility flags are computed strictly server-side from PostgreSQL.
- If a learner's temporary CV has expired _before_ starting the diagnostic, flag `cvUploaded: false` (or `cvExpired: true`) so the overview directs them to re-upload before starting.
- If a free learner completed their 1 free diagnostic on Track A and later inspects Track B, `entitlement.remainingFreeAttempts` MUST be `0`, `eligibleForFreeDiagnostic: false`, and `reasonCode: "FREE_QUOTA_USED_ON_OTHER_TRACK"`.
- Preserves existing paid-stage transitions (`paid_new`, `paid_active`, `paid_expired`) without altering payment or Sprint modules.

#### Error Responses and Edge Cases

| HTTP  | Error Code                               | Trigger                                                                          |
| ----- | ---------------------------------------- | -------------------------------------------------------------------------------- |
| `401` | `UNAUTHENTICATED` / `TOKEN_EXPIRED`      | Missing or expired JWT.                                                          |
| `403` | `FORBIDDEN` / `ENROLLMENT_ACCESS_DENIED` | Non-learner calling `/learner/journey` or non-owner querying another enrollment. |
| `404` | `ENROLLMENT_NOT_FOUND`                   | Explicit `enrollmentId` does not exist.                                          |

#### AI Dependencies

None.

#### Detailed Implementation Checklist

- [x] Basic `GET /api/v1/diagnose/enrollments/:enrollmentId/status` exists.
- [ ] Implement `src/modules/enrollment/learner-journey.service.ts` with `resolveFreeDiagnosticEntitlement`, `deriveLearnerStage`, `getLearnerJourney`, and `getCareerTrackOverview`.
- [ ] Add `GET /api/v1/enrollments/:enrollmentId/career-track-overview` to `enrollment.routes.ts` and `enrollment.controller.ts`.
- [ ] Create `src/modules/enrollment/learner.routes.ts` exposing `GET /api/v1/learner/journey` and mount `/api/v1/learner` in `src/app.ts`.
- [ ] Extend `getDiagnosticStatus` in `src/modules/diagnose/diagnose.service.ts` to include `analysisStatus`, `answeredCount`, `flaggedCount`, `totalQuestions`, `onboardingCompleted`, `entitlement`, and `retryEligible`.

#### Testing Requirements

- New learner with zero enrollments calls `GET /api/v1/learner/journey` → returns `stage: "select_track"`, `enrollment: null`, `entitlement.remainingFreeAttempts: 1`.
- Verify `stage` and `recommendedAction` across every state: `profile`, `cv`, `diagnostic_ready`, `diagnostic_in_progress`, `diagnostic_processing`, `diagnostic_failed`, `diagnosed`.
- Verify free learner with a completed diagnostic on Track A sees `remainingFreeAttempts: 0` on Track B.
- Verify ownership isolation (`403`) when passing another learner's `enrollmentId`.

#### Acceptance Criteria

- My Career Track Overview renders 100% from backend data without frontend hardcoded tracks, coverage areas, or eligibility checks.
- All 3 onboarding states and all 5 diagnostic states (`not_started`, `in_progress`, `processing`, `failed`, `completed`) produce deterministic action metadata.

#### Definition of Done

All checklists complete, tests pass, and `lint:check`, `format:check`, `tsc --noEmit`, `build` pass.

---

### Phase 06 — Skill Test Configuration and Question Preparation

#### Objective and Scope

Implement role-specific Skill Test configuration, approved/versioned Role Knowledge Pack & Scoring Guide linkage, question retrieval/preparation architecture (reusing the unified `quest_missions` engine with `missionType = 'diagnostic'`), LangChain question-preparation service contracts (ready for future live AI drafting without activating providers), versioned `v2.0.0` written-answer diagnostic mission seeds, and strict learner-facing sanitization that never leaks reference answers, required concepts, misconceptions, hints, worked examples, or scoring criteria.

#### Current Implementation Status

**UPDATE / EXTEND** — `quest_missions` (`missionType = 'diagnostic'`), `findApprovedDiagnosticMission`, `sanitizeChallengesForLearner`, `ragService`, and `diagnostic-missions.seed.ts` (`v1.0.0`, 6–7 mixed challenges incl. MCQ) already exist. Missing: `GET .../session` intro configuration endpoint, rich question metadata (`estimatedMinutes`, `timeLimitMinutes`, `instructions`, `topic`, `areaId`, `format`, `scenario`, `code`, `responseSpec`, explicit `skillNodeId`), `v2.0.0` written-answer seeds aligned with the 6 assessment areas, and the typed `diagnostic_question_set` LangChain workflow contract in `PROMPT_REGISTRY`.

#### Dependencies and Prerequisites

- **Phase 01** (`questMissionContentJsonSchema` extensions, `career_tracks.metadata.assessmentAreas`, `skill_nodes.icon`).
- **Phase 02** (active approved Role Knowledge Packs & `getActiveTrackWithPack`).

#### Relevant Frontend and Backend Source File Paths

- **Backend (modify/create):**
  - `src/modules/diagnose/diagnose-config.service.ts` _(NEW — resolves approved diagnostic configuration, maps challenges to `skillNodeId` + `areaId`, sanitizes learner payload)_
  - `src/modules/diagnose/diagnose.routes.ts` _(add `GET /enrollments/:enrollmentId/session`)_
  - `src/modules/diagnose/diagnose.controller.ts`
  - `src/modules/diagnose/diagnose.service.ts`
  - `src/modules/ai-gateway/ai-gateway.validation.ts` _(add `diagnosticQuestionSetOutputSchema`)_
  - `src/modules/ai-gateway/prompts/registry.ts` _(register `diagnostic_question_set` workflow contract + deterministic dev adapter for admin/offline preparation)_
  - `src/db/seeds/diagnostic-missions.seed.ts` _(archive `v1.0.0`, seed `v2.0.0` approved 9-question written diagnostic missions per seeded track)_
- **Frontend (read-only reference):**
  - `pathvani-frontend/src/features/learner/diagnose/screens/DiagnoseIntroScreen.tsx`
  - `pathvani-frontend/src/api/contracts/assessment.ts` (`AssessmentQuestion`, `QuestionFormat`, `ResponseSpec`)
  - `pathvani-frontend/src/api/contracts/learner/diagnostic.ts` (`DiagnosticAssessment`)
  - `pathvani-frontend/src/mocks/data/diagnostics/assessments.ts`
  - `pathvani-frontend/src/mocks/data/diagnostics/track-assessment-builder.ts`

#### Existing Functionality to Reuse

- Unified `quest_missions` table (`missionType = 'diagnostic'`, `reviewStatus = 'approved'`, `packId`, `contentVersion`).
- `getActiveTrackWithPack` (`src/modules/career-track/career-track.service.ts`).
- `findApprovedDiagnosticMission` & `sanitizeChallengesForLearner` (`src/modules/diagnose/diagnose.service.ts`).
- `ragService.retrievePackContext` (`src/modules/ai-gateway/rag.service.ts`) and `aiGatewayService.executeWorkflow` (`src/modules/ai-gateway/ai-gateway.service.ts`).

#### Required Updates and New Implementations

1. **Diagnostic Configuration Resolver (`src/modules/diagnose/diagnose-config.service.ts`):**
   - Resolve the diagnostic mission for an enrollment:
     - **If an attempt already exists:** ALWAYS load the exact `missionId` and `packId` pinned to `mission_attempts` (preserving version consistency even if a newer Role Knowledge Pack or mission version is published later — Doc §8 Feature 4.3, §10.5!).
     - **If no attempt exists yet:** Load the latest `approved` `quest_missions` (`missionType = 'diagnostic'`) matching the track's `activePackId` (verifying `pack.status === 'approved'`).
   - Map every challenge cleanly to its `skillNodeId` (preferring explicit `challenge.skillNodeId`, falling back to `resolveChallengeRootSkill` only for legacy v1.0.0 rows) and `areaId` (matching `career_tracks.metadata.assessmentAreas`).
   - Build strictly sanitized `LearnerDiagnosticAssessment` payload:
     - Include: `id`, `careerTrackId`, `careerTrackSlug`, `title`, `version` (`contentVersion`), `packId`, `packVersion`, `description` (`missionBrief`), `estimatedMinutes` (default `25`), `timeLimitMinutes` (`null` = untimed), `instructions[]`, `questionCount`, `questionFormats[]`, `assessmentAreas[]`, and sanitized `questions[]` (`id`, `questionNumber`, `skillNodeId`, `areaId`, `topic`, `format`, `prompt`, `scenario?`, `code?`, `response: ResponseSpec`, `maxPoints`).
     - **Strictly strip** (whitelist-only projection, never blacklist): `referenceAnswer`, `requiredConcepts`, `commonMisconceptions`, `hint`, `workedExample`, `retryVariantPrompt`, `followUpQuestions`, and `scoringGuide` internal rubric details.
2. **Session Intro Endpoint (`GET /api/v1/diagnose/enrollments/:enrollmentId/session`):**
   - Returns `{ assessment: LearnerDiagnosticAssessment, attempt: LearnerDiagnosticAttemptSummary | null, onboardingCompleted: boolean, entitlement }`.
   - Allows `DiagnoseIntroScreen.tsx` to render "Test at a glance" (`Questions`, `Estimated time`, `Time limit`, `Free attempts`), "How you'll answer" (`questionFormats`), "Before you begin" (`instructions`), and Start/Resume/View Results state without creating a premature attempt!
3. **LangChain Question-Preparation Contract (`ai-gateway`):**
   - Add `diagnosticQuestionSetOutputSchema` in `ai-gateway.validation.ts` matching `questMissionContentJsonSchema` (ensuring any AI-drafted diagnostic mission validates server-side against the exact same schema as curated missions).
   - Register `diagnostic_question_set` workflow (`tier: "reasoning"`, `cacheable: true`, `promptVersion: "1.0.0"`) in `PROMPT_REGISTRY` grounded via `ragService.retrievePackContext` over the active Role Knowledge Pack & Scoring Guide, plus deterministic dev fallback generator.
   - **Governance rule (Doc §8 Feature 4.3, §10.4):** Any AI-generated diagnostic mission is saved in `reviewStatus: "draft"` until reviewed and approved by Platform Admin (`reviewStatus: "approved"`). Learners NEVER receive unapproved AI-generated diagnostic questions directly at test start.
4. **Versioned `v2.0.0` Written-Answer Diagnostic Seeds (`src/db/seeds/diagnostic-missions.seed.ts`):**
   - Do NOT delete existing `v1.0.0` missions (preserve FK integrity for historical attempts). Mark `v1.0.0` `reviewStatus = 'archived'` if present.
   - Seed `v2.0.0` `approved` diagnostic missions for `backend-developer` and `frontend-developer` (9 written-answer questions each covering all 6 `assessmentAreas`, `estimatedMinutes: 25`, `timeLimitMinutes: null`, formats across `short_explanation`, `conceptual_comparison`, `technical_reasoning`, `code_analysis`, `role_scenario`, explicit `skillNodeId` + `areaId` + `responseSpec: { type: "text", placeholder: "Write your answer here...", minWords: 20, maxLength: 2000 }`, plus complete server-side `referenceAnswer`, `requiredConcepts`, `commonMisconceptions`).

#### Database Changes and Relationships

Uses `quest_missions.content` JSONB schema extensions from Phase 01 and `role_knowledge_packs`. No new tables or migrations required.

#### API Endpoints

- `[NEW]` `GET /api/v1/diagnose/enrollments/:enrollmentId/session` — Fetch sanitized Skill Test instructions, question configuration, and existing attempt snapshot (if started).
- `[EXISTING — REUSE]` `POST /api/v1/ai-gateway/rag-preview` (`platform_admin`) — Verify Role Knowledge Pack & Scoring Guide retrieval grounding for a track.

#### Request Parameters, Validation and Response Structures

**Response (`200 OK`) — `GET /api/v1/diagnose/enrollments/:enrollmentId/session`:**

```json
{
	"success": true,
	"message": "Diagnostic session fetched successfully.",
	"data": {
		"assessment": {
			"id": "m2000000-0000-4000-8000-000000000001",
			"careerTrackId": "b7c2e1f0-1234-4a5b-8c9d-0123456789ab",
			"careerTrackSlug": "backend-developer",
			"title": "Backend Developer Skill Test",
			"version": "2.0.0",
			"packId": "a1b2c3d4-0000-4000-8000-000000000001",
			"packVersion": "1.0.0",
			"description": "A baseline assessment covering core backend fundamentals.",
			"estimatedMinutes": 25,
			"timeLimitMinutes": null,
			"instructions": [
				"Work on your own, without AI or outside help.",
				"Your answers save automatically. You can exit and resume.",
				"Review your answers before you submit."
			],
			"questionCount": 9,
			"questionFormats": [
				"short_explanation",
				"conceptual_comparison",
				"technical_reasoning",
				"role_scenario"
			],
			"assessmentAreas": [
				{
					"id": "nodejs-and-typescript",
					"skillNodeId": "00000000-0000-4000-8000-000000000001",
					"title": "Programming & Node.js",
					"description": "Runtime, async I/O, and TypeScript logic",
					"icon": "code"
				}
			],
			"questions": [
				{
					"id": "be-q1",
					"questionNumber": 1,
					"skillNodeId": "00000000-0000-4000-8000-000000000001",
					"areaId": "nodejs-and-typescript",
					"topic": "Input validation & functions",
					"format": "short_explanation",
					"prompt": "Why should a backend function validate input arguments before running business logic? Give a brief example.",
					"response": {
						"type": "text",
						"placeholder": "Write your answer here...",
						"minWords": 20,
						"maxLength": 2000
					}
				}
			]
		},
		"attempt": null,
		"onboardingCompleted": true,
		"entitlement": {
			"totalFreeAttemptsAllowed": 1,
			"freeAttemptsUsed": 0,
			"remainingFreeAttempts": 1,
			"eligibleForFreeDiagnostic": true
		}
	}
}
```

#### Authentication and Authorization Requirements

- `GET /api/v1/diagnose/enrollments/:enrollmentId/session`: `requireAuth("learner")` + `requireEnrollment({ paramName: "enrollmentId" })`.
- Sanitized response MUST NOT contain any rubric/answer fields even for `platform_admin` on learner session endpoints.

#### Business Rules and State Transitions

- Questions MUST come from an `approved` `quest_missions` row (`missionType = 'diagnostic'`) bound to an `approved` `role_knowledge_packs` row.
- Once an attempt is created, subsequent `GET .../session` calls ALWAYS resolve the attempt's pinned `missionId` and `packId` (version immutability across pack upgrades).
- If onboarding is incomplete, `GET .../session` may return `403 ONBOARDING_INCOMPLETE` OR return `onboardingCompleted: false` with `assessment: null` (recommended: return `403 ONBOARDING_INCOMPLETE` with `details` listing missing steps so server enforces onboarding gating strictly and never exposes diagnostic questions prematurely!).

#### Error Responses and Edge Cases

| HTTP  | Error Code                     | Trigger                                                                |
| ----- | ------------------------------ | ---------------------------------------------------------------------- |
| `403` | `ONBOARDING_INCOMPLETE`        | Learner has not completed Profile and/or CV before fetching questions. |
| `404` | `DIAGNOSTIC_MISSION_NOT_FOUND` | Career Track has no `approved` diagnostic mission for its active pack. |
| `409` | `CAREER_TRACK_NO_ACTIVE_PACK`  | Career Track lacks an `approved` active Role Knowledge Pack.           |
| `403` | `ENROLLMENT_ACCESS_DENIED`     | Accessing another learner's session.                                   |

#### AI Dependencies

- Registers `diagnostic_question_set` workflow contract in `src/modules/ai-gateway/prompts/registry.ts` using existing `ragService` and `diagnosticQuestionSetOutputSchema` (Zod).
- Live LLM execution of question generation is **DEFERRED** (Section 12); runtime Skill Test delivery uses approved DB `quest_missions` (`v2.0.0` seeds + Admin CMS) with zero live AI dependency.

#### Detailed Implementation Checklist

- [x] `findApprovedDiagnosticMission`, `sanitizeChallengesForLearner`, and `ragService.retrievePackContext` exist.
- [ ] Create `src/modules/diagnose/diagnose-config.service.ts` with version-pinned mission resolution, explicit `skillNodeId`/`areaId` mapping, and strict whitelist learner question sanitization.
- [ ] Add `GET /api/v1/diagnose/enrollments/:enrollmentId/session` route, controller, and service enforcing `assertOnboardingCompleted`.
- [ ] Add `diagnosticQuestionSetOutputSchema` to `src/modules/ai-gateway/ai-gateway.validation.ts` and register `diagnostic_question_set` workflow in `src/modules/ai-gateway/prompts/registry.ts` with deterministic dev fallback.
- [ ] Update `src/db/seeds/diagnostic-missions.seed.ts` to archive `v1.0.0` safely and seed `v2.0.0` written-answer 9-question diagnostic missions linked to explicit `skillNodeId` and `areaId` values for `backend-developer` and `frontend-developer`.

#### Testing Requirements

- Verify `GET .../session` returns `403 ONBOARDING_INCOMPLETE` when Profile or CV is missing.
- Verify response JSON contains ZERO occurrences of `referenceAnswer`, `requiredConcepts`, `commonMisconceptions`, `hint`, `workedExample`, or `scoringGuide`.
- Verify pinning: start an attempt under `v2.0.0`, publish a newer `v2.1.0` mission, and assert `GET .../session` still serves `v2.0.0` for that attempt.
- Verify `diagnostic-missions.seed.ts` runs idempotently without deleting historical `v1.0.0` rows.

#### Acceptance Criteria

- Every question delivered matches the frontend `AssessmentQuestion` contract (`id`, `skillNodeId`, `areaId`, `topic`, `format`, `prompt`, `response`).
- Reference answers and evaluation rubrics are strictly server-only.
- Pack version and content version remain immutable for started attempts.

#### Definition of Done

All checklists complete, seeds verified, tests pass, and `lint:check`, `format:check`, `tsc --noEmit`, `build` pass.

---

### Phase 07 — Skill Test Execution

#### Objective and Scope

Implement the full interactive Skill Test execution lifecycle: creating or resuming the single free diagnostic attempt, serving role-specific questions, saving written answers (and clearing erased answers), debounced autosave, **Skip**, **Flag for review**, Question Navigator index persistence, **Save & Exit**, refresh recovery, and preventing duplicate attempts or conflicting concurrent updates.

#### Current Implementation Status

**UPDATE / EXTEND** — `POST /api/v1/diagnose/enrollments/:enrollmentId/start` and `PATCH /api/v1/diagnose/enrollments/:enrollmentId/draft` already exist. Gaps: `start` does not check onboarding completion or learner-level free diagnostic quota; `draft` rejects empty `responses`, does not support structured `ResponseMap`, lacks `flaggedQuestionIds`, `currentIndex`, `lastSavedAt`, answer clearing, and optimistic concurrency (`version`).

#### Dependencies and Prerequisites

- **Phase 01** (`mission_attempts.flagged_question_ids`, `current_question_index`, `last_saved_at`, `version`).
- **Phase 04** (`assertOnboardingCompleted`).
- **Phase 05** (`resolveFreeDiagnosticEntitlement`).
- **Phase 06** (`diagnose-config.service.ts` sanitized assessment delivery).

#### Relevant Frontend and Backend Source File Paths

- **Backend (modify):**
  - `src/modules/diagnose/diagnose.validation.ts`
  - `src/modules/diagnose/diagnose.service.ts`
  - `src/modules/diagnose/diagnose.controller.ts`
  - `src/modules/diagnose/diagnose.routes.ts`
- **Frontend (read-only reference):**
  - `pathvani-frontend/src/features/assessment/screens/AssessmentPlayerScreen.tsx`
  - `pathvani-frontend/src/features/assessment/hooks/use-assessment-player.ts`
  - `pathvani-frontend/src/features/assessment/components/QuestionRenderer.tsx`
  - `pathvani-frontend/src/features/assessment/components/QuestionNavigator.tsx`
  - `pathvani-frontend/src/features/assessment/lib.ts`
  - `pathvani-frontend/src/mocks/handlers/learner/diagnostic.handler.ts`

#### Existing Functionality to Reuse

- `startOrResumeDiagnostic`, `saveDiagnosticDraft`, `findDiagnosticAttemptForEnrollment`, `isPgUniqueViolation` (`src/modules/diagnose/diagnose.service.ts`).
- `requireAuth("learner")` and `requireEnrollment({ paramName: "enrollmentId" })`.

#### Required Updates and New Implementations

1. **Harden `POST /api/v1/diagnose/enrollments/:enrollmentId/start`:**
   - Execute inside a concurrency-safe guard (e.g., PostgreSQL transaction with `pg_advisory_xact_lock(hashtext(userId))` or `SELECT ... FOR UPDATE` on the user/enrollment row) to prevent race conditions from double-clicks or multiple tabs!
   - Enforce **onboarding prerequisites**: call `assertOnboardingCompleted(enrollment)` → `403 ONBOARDING_INCOMPLETE` if Profile or CV is incomplete.
   - Check existing diagnostic attempt on this enrollment:
     - If `status === 'in_progress'`: resume cleanly (`200 OK`, `resumed: true`) returning pinned sanitized assessment + full attempt state (`responses`, `flaggedQuestionIds`, `currentIndex`, `lastSavedAt`, `version`, `startedAt`).
     - If `status === 'submitted'` or `'evaluated'`: reject with `409 DIAGNOSTIC_ALREADY_COMPLETED`.
   - Enforce **learner-level free diagnostic entitlement (Doc §5.1)**: if `enrollment.accessTier === 'free'` and `userId` already has any `submitted`/`evaluated` diagnostic attempt on _another_ enrollment, reject with `403 FREE_DIAGNOSTIC_ENTITLEMENT_EXHAUSTED`.
   - Insert `mission_attempts` (`attemptNumber: 1`, `status: 'in_progress'`, `currentStage: 'challenge'`, `flaggedQuestionIds: []`, `currentQuestionIndex: 0`, `lastSavedAt: now`, `version: 1`, pinned `missionId` and `packId`). Return `201 Created` (`resumed: false`).
2. **Upgrade `PATCH /api/v1/diagnose/enrollments/:enrollmentId/draft`:**
   - Update `saveDiagnosticDraftBodySchema`:
     - Accept **either** frontend structured `ResponseMap` (`Record<questionId, { questionId, type: "text", text: string (max 4000), updatedAt? } | { questionId, type: "single_choice", optionId: string, updatedAt? }>`) **or** legacy `Record<questionId, string>` (normalized internally into a canonical response map so both frontend and legacy Postman clients work!).
     - Allow `responses` to be **optional** or `{}` when learner only toggles a flag (`flaggedQuestionIds`), navigates (`currentIndex`), skips a question, or clears a previously typed answer (empty/whitespace text deletes the key from `responses` cleanly so skipped/erased answers count as unanswered!).
     - Accept `flaggedQuestionIds?: string[]` (validated against `validQuestionIds`, deduplicated).
     - Accept `currentIndex?: number` (integer, bounded `0 .. totalQuestions - 1`).
     - Accept `currentStage?: "brief" | "challenge" | "review"` and optional `savedState?: Record<string, unknown>`.
     - Accept optional `expectedVersion?: number` (optimistic concurrency guard: `WHERE id = $1 AND status = 'in_progress' AND version = $expectedVersion`, incrementing `version = version + 1`; if 0 rows updated while attempt is still `in_progress`, throw `409 DRAFT_VERSION_CONFLICT` with latest server version/state!).
     - Require at least one updatable field (`responses`, `flaggedQuestionIds`, `currentIndex`, `currentStage`, or `savedState`).
   - Update `lastSavedAt = new Date()` on every save and return `{ attemptId, status, currentStage, currentIndex, flaggedQuestionIds, answeredCount, flaggedCount, totalQuestions, responses, lastSavedAt, version, updatedAt }`.
   - Explicitly support **Save & Exit** (client flushes final `PATCH .../draft` before navigating away; subsequent `GET .../session` or `POST .../start` restores exact `responses`, `flaggedQuestionIds`, and `currentIndex`).

#### Database Changes and Relationships

Reads/writes `mission_attempts` (`responses`, `flagged_question_ids`, `current_question_index`, `last_saved_at`, `version`, `current_stage`, `saved_state`). Enforces unique `(enrollment_id, mission_id, attempt_number)` + transaction advisory lock against duplicate attempts.

#### API Endpoints

- `[EXISTING — UPDATE]` `POST /api/v1/diagnose/enrollments/:enrollmentId/start` — Start single free diagnostic attempt (`201`) or resume existing in-progress attempt (`200`).
- `[EXISTING — UPDATE]` `PATCH /api/v1/diagnose/enrollments/:enrollmentId/draft` — Autosave responses, skip, flag/unflag, update `currentIndex`, Save & Exit, with optimistic concurrency control.
- `[EXISTING — REUSE]` `GET /api/v1/diagnose/enrollments/:enrollmentId/session` — Refresh recovery returning pinned questions + saved draft state.

#### Request Parameters, Validation and Response Structures

**Draft Autosave Request:** `PATCH /api/v1/diagnose/enrollments/:enrollmentId/draft`

```json
{
	"responses": {
		"be-q1": {
			"questionId": "be-q1",
			"type": "text",
			"text": "Validating inputs at the API boundary prevents corrupted state and rejects malformed data before business rules run.",
			"updatedAt": "2026-12-19T10:20:00.000Z"
		}
	},
	"flaggedQuestionIds": ["be-q4"],
	"currentIndex": 2,
	"currentStage": "challenge",
	"expectedVersion": 3
}
```

**Draft Autosave Response (`200 OK`):**

```json
{
	"success": true,
	"message": "Diagnostic draft saved successfully.",
	"data": {
		"attemptId": "att-0000-4000-8000-000000000099",
		"status": "in_progress",
		"currentStage": "challenge",
		"currentIndex": 2,
		"flaggedQuestionIds": ["be-q4"],
		"answeredCount": 1,
		"flaggedCount": 1,
		"totalQuestions": 9,
		"responses": {
			"be-q1": {
				"questionId": "be-q1",
				"type": "text",
				"text": "Validating inputs at the API boundary prevents corrupted state and rejects malformed data before business rules run.",
				"updatedAt": "2026-12-19T10:20:00.000Z"
			}
		},
		"lastSavedAt": "2026-12-19T10:20:01.120Z",
		"version": 4,
		"updatedAt": "2026-12-19T10:20:01.120Z"
	}
}
```

#### Authentication and Authorization Requirements

- `requireAuth("learner")` + `requireEnrollment({ paramName: "enrollmentId" })`.
- Attempt must belong to `req.enrollment.id` and `req.user.id`.

#### Business Rules and State Transitions

- `diagnostic_ready → diagnostic_in_progress` occurs on first `POST .../start`, locking the enrollment's Career Track.
- Skipping a question leaves its key absent from `responses` and advances `currentIndex`.
- Clearing an answer (sending `""` or whitespace-only string for `questionId`) removes that key from persisted `responses` and decrements `answeredCount`.
- Flagging (`flaggedQuestionIds`) is independent of whether the question is answered or unanswered.
- No hints, worked examples, correctness checks, or XP are granted during diagnostic execution (`usedHint = false`, `usedWorkedExample = false`, `usedReview = false`, `isIndependent = true`, `xpAwarded = 0`).
- Once `status !== 'in_progress'`, every `PATCH .../draft` call fails with `409 DIAGNOSTIC_ALREADY_COMPLETED`.

#### Error Responses and Edge Cases

| HTTP  | Error Code                              | Trigger                                                                                 |
| ----- | --------------------------------------- | --------------------------------------------------------------------------------------- |
| `403` | `ONBOARDING_INCOMPLETE`                 | Profile or CV not completed prior to starting Skill Test.                               |
| `403` | `FREE_DIAGNOSTIC_ENTITLEMENT_EXHAUSTED` | Free learner already consumed their 1 free diagnostic on another enrollment.            |
| `404` | `DIAGNOSTIC_NOT_STARTED`                | `PATCH .../draft` called before `POST .../start`.                                       |
| `409` | `DIAGNOSTIC_ALREADY_COMPLETED`          | `POST .../start` or `PATCH .../draft` called after attempt submitted/evaluated.         |
| `409` | `DRAFT_VERSION_CONFLICT`                | Stale `expectedVersion` sent from an outdated browser tab.                              |
| `422` | `INVALID_CHALLENGE_ID`                  | Unknown question ID in `responses` or `flaggedQuestionIds`.                             |
| `422` | `VALIDATION_ERROR`                      | Answer exceeds max length (4000 chars), negative `currentIndex`, or no fields provided. |

#### AI Dependencies

None during test execution.

#### Detailed Implementation Checklist

- [x] `POST .../start` and `PATCH .../draft` baseline implementations exist.
- [ ] Add advisory/row lock concurrency safety, `assertOnboardingCompleted`, and learner-level free entitlement check to `startOrResumeDiagnostic`.
- [ ] Update `saveDiagnosticDraftBodySchema` to accept structured `ResponseMap` + legacy string map, optional `responses`, `flaggedQuestionIds`, `currentIndex`, `expectedVersion`.
- [ ] Update `saveDiagnosticDraft` to support answer clearing (whitespace → delete), flag persistence, `currentIndex` clamping, `lastSavedAt`, and optimistic `version` increment (`409 DRAFT_VERSION_CONFLICT`).
- [ ] Ensure `startOrResumeDiagnostic` and `GET .../session` return consistent resumed state (`responses`, `flaggedQuestionIds`, `currentIndex`, `lastSavedAt`, `version`).

#### Testing Requirements

- Two concurrent `POST .../start` requests for the same learner create exactly 1 attempt (one `201`, one `200` resumed, zero 500s).
- `PATCH .../draft` with only `{ flaggedQuestionIds: ["be-q2"], currentIndex: 1 }` succeeds without requiring `responses`.
- Clearing an answered question via empty string decrements `answeredCount` and removes the key.
- Sending stale `expectedVersion` returns `409 DRAFT_VERSION_CONFLICT`.
- Refresh recovery (`GET .../session` after `Save & Exit`) returns identical answers, flags, and `currentIndex`.

#### Acceptance Criteria

- Complete player flow (start, answer, skip, flag, navigate, autosave, save & exit, reload resume) persists cleanly in PostgreSQL with zero duplicate attempts or lost edits.

#### Definition of Done

All checklists complete, tests pass, and `lint:check`, `format:check`, `tsc --noEmit`, `build` pass.

---

### Phase 08 — Review and Final Submission

#### Objective and Scope

Implement the pre-submission Review Summary endpoint, pre-submission answer editing flow, atomic and idempotent final submission permitting unanswered questions, permanent post-submission immutability, and strict atomic enforcement of the single free diagnostic entitlement.

#### Current Implementation Status

**UPDATE / CREATE** — `POST /api/v1/diagnose/enrollments/:enrollmentId/submit` exists but currently **blocks** partial submissions (`422 INCOMPLETE_DIAGNOSTIC_RESPONSES`), lacks an atomic `submitted` lock prior to AI invocation, lacks idempotency on duplicate retries, and lacks a `GET .../review` endpoint.

#### Dependencies and Prerequisites

- **Phase 01** (`diagnostic_reports` table with `UNIQUE (attempt_id)` and `UNIQUE (enrollment_id)`).
- **Phase 07** (Skill Test execution and draft persistence).

#### Relevant Frontend and Backend Source File Paths

- **Backend (modify):**
  - `src/modules/diagnose/diagnose.routes.ts` _(add `GET /enrollments/:enrollmentId/review`)_
  - `src/modules/diagnose/diagnose.controller.ts`
  - `src/modules/diagnose/diagnose.service.ts`
  - `src/modules/diagnose/diagnose.validation.ts`
- **Frontend (read-only reference):**
  - `pathvani-frontend/src/features/assessment/components/AssessmentReviewSummary.tsx`
  - `pathvani-frontend/src/features/assessment/components/ConfirmSubmissionDialog.tsx`
  - `pathvani-frontend/src/features/assessment/screens/AssessmentPlayerScreen.tsx`
  - `pathvani-frontend/src/mocks/handlers/learner/diagnostic.handler.ts`

#### Existing Functionality to Reuse

- `submitDiagnosticAssessment` route wiring and `requireEnrollment`.
- `saveDiagnosticDraft` (Phase 07) for editing/answering individual questions directly from the Review Summary screen.

#### Required Updates and New Implementations

1. **Review Summary Endpoint (`GET /api/v1/diagnose/enrollments/:enrollmentId/review`):**
   - Loads the in-progress diagnostic attempt and pinned mission questions.
   - Computes server-side review summary:
     - `attemptId`, `status`, `version`, `totalQuestions`, `answeredCount`, `unansweredCount`, `flaggedCount`
     - `unansweredQuestionNumbers: number[]` (1-indexed)
     - `flaggedQuestionNumbers: number[]` (1-indexed)
     - `questions: Array<{ questionNumber, questionId, topic, areaId, answered: boolean, flagged: boolean, answerPreview: string | null }>`
     - `canSubmit: true`, `warningMessage` (matching frontend confirmation notice: one free attempt, no post-submission edits or retakes).
   - Rejects with `404 DIAGNOSTIC_NOT_STARTED` if no attempt exists, or `409 DIAGNOSTIC_ALREADY_COMPLETED` if already submitted.
2. **Atomic, Idempotent Final Submission (`POST /api/v1/diagnose/enrollments/:enrollmentId/submit`):**
   - Update `submitDiagnosticBodySchema`:
     - Optional `responses` (same normalized union as Phase 07 draft), optional `flaggedQuestionIds`, optional `confirmFinalSubmission?: boolean`, optional `cvText` (non-production/test override only, ignored in production in favor of server-side extracted CV text).
     - **Remove** `INCOMPLETE_DIAGNOSTIC_RESPONSES` check — **allow submitting with 0..N answered questions!**
   - Add submit rate limiter (`createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 })`).
   - **Step 1 — Atomic Lock Transaction (`db.transaction`):**
     - Acquire `pg_advisory_xact_lock(hashtext(enrollment.userId))` to prevent a free learner from simultaneously submitting two diagnostics across two enrollments/tabs!
     - Re-verify learner-level free diagnostic entitlement (`403 FREE_DIAGNOSTIC_ENTITLEMENT_EXHAUSTED` if already consumed on another enrollment).
     - Check attempt status:
       - If already `evaluated` (report `completed`) AND client sends an idempotent retry (or same attempt): return `409 ATTEMPT_ALREADY_SUBMITTED` (with `reportAvailable: true` metadata) so frontend redirects cleanly to `/learner/diagnose/report` without duplicating work!
       - If already `submitted` and `diagnostic_reports.analysis_status === 'processing'`: return `202 Accepted` with current `analysisStatus: "processing"` (idempotent against double-clicks/network retries!).
       - If already `submitted` and `diagnostic_reports.analysis_status === 'failed'`: direct caller to `POST .../retry-analysis` (`409 ANALYSIS_FAILED_USE_RETRY`).
     - Merge any final submitted `responses` & `flaggedQuestionIds` (sanitizing unknown IDs with `422 INVALID_CHALLENGE_ID` and discarding blank whitespace answers).
     - Compute `answeredCount`, `totalQuestions`, `skippedQuestionNumbers`.
     - Atomically update `mission_attempts` (`WHERE id = $attemptId AND status = 'in_progress'`): set `status = 'submitted'`, `currentStage = 'submitted'`, `responses = finalResponses`, `flaggedQuestionIds`, `submittedAt = now`, `lastSavedAt = now`, `version = version + 1`.
     - Insert `diagnostic_reports` row (`status: 'processing'`, `analysisStage: 'answers_received'`, `answeredCount`, `totalQuestions`, `skippedQuestionNumbers`, pinned `packId`, `packVersion`, `scoringGuideRef`).
     - Commit Transaction 1! **From this exact millisecond onward, answers are permanently immutable and the free diagnostic attempt is atomically committed.**
   - **Step 2 — Trigger Phase 09 AI Analysis Orchestrator:**
     - Invoke Phase 09's `runDiagnosticAnalysis(reportId)` (synchronously within the request timeout or asynchronously with `analysis-status` polling — recommended: execute `runDiagnosticAnalysis` directly after Transaction 1 commits so successful dev/fast evaluations return `200 OK` with the completed report directly for seamless UX, while any AI timeout/failure catches cleanly, marks `diagnostic_reports.analysis_status = 'failed'`, and returns `502` / `503` with `retryEligible: true` without losing the submitted attempt!).

#### Database Changes and Relationships

Writes `mission_attempts` (`status = 'submitted'`, `submitted_at`, final `responses`, `flagged_question_ids`) and inserts `diagnostic_reports` (`analysis_status = 'processing'`, unique on `attempt_id` and `enrollment_id`).

#### API Endpoints

- `[NEW]` `GET /api/v1/diagnose/enrollments/:enrollmentId/review` — Pre-submission review table and counts.
- `[EXISTING — UPDATE]` `POST /api/v1/diagnose/enrollments/:enrollmentId/submit` — Atomic, idempotent final submission permitting unanswered questions and triggering Phase 09 analysis.

#### Request Parameters, Validation and Response Structures

**Review Response (`200 OK`) — `GET /api/v1/diagnose/enrollments/:enrollmentId/review`:**

```json
{
	"success": true,
	"message": "Diagnostic review summary fetched successfully.",
	"data": {
		"attemptId": "att-0000-4000-8000-000000000099",
		"status": "in_progress",
		"version": 6,
		"totalQuestions": 9,
		"answeredCount": 7,
		"unansweredCount": 2,
		"flaggedCount": 1,
		"unansweredQuestionNumbers": [5, 8],
		"flaggedQuestionNumbers": [4],
		"canSubmit": true,
		"questions": [
			{
				"questionNumber": 1,
				"questionId": "be-q1",
				"topic": "Input validation & functions",
				"areaId": "nodejs-and-typescript",
				"answered": true,
				"flagged": false
			},
			{
				"questionNumber": 5,
				"questionId": "be-q5",
				"topic": "API pagination",
				"areaId": "rest-apis-and-express",
				"answered": false,
				"flagged": false
			}
		]
	}
}
```

**Submit Request:** `POST /api/v1/diagnose/enrollments/:enrollmentId/submit`

```json
{
	"responses": {
		"be-q1": {
			"questionId": "be-q1",
			"type": "text",
			"text": "...",
			"updatedAt": "2026-12-19T10:20:00.000Z"
		}
	},
	"flaggedQuestionIds": ["be-q4"]
}
```

#### Authentication and Authorization Requirements

- `requireAuth("learner")` + `requireEnrollment({ paramName: "enrollmentId" })`.

#### Business Rules and State Transitions

- Unanswered questions are explicitly allowed on submission and recorded in `skipped_question_numbers`.
- Editing any answer from the Review screen uses `PATCH .../draft` while `status === 'in_progress'`.
- Immediately upon Transaction 1 commit (`status = 'submitted'`), all future `PATCH .../draft` calls fail with `409 ATTEMPT_ALREADY_SUBMITTED` / `DIAGNOSTIC_ALREADY_COMPLETED`.
- Concurrent double-submit clicks cannot create two `diagnostic_reports` or write duplicate `score_ledger` entries (`diagnostic_reports_attempt_unique` + `WHERE status = 'in_progress'` + advisory lock).
- A free learner submitting on Track A cannot submit a second free diagnostic on Track B (`403 FREE_DIAGNOSTIC_ENTITLEMENT_EXHAUSTED`).

#### Error Responses and Edge Cases

| HTTP  | Error Code                              | Trigger                                                                                               |
| ----- | --------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `403` | `FREE_DIAGNOSTIC_ENTITLEMENT_EXHAUSTED` | Free learner already consumed their free diagnostic on another enrollment.                            |
| `404` | `DIAGNOSTIC_NOT_STARTED`                | Review or submit called with no active attempt.                                                       |
| `409` | `DIAGNOSTIC_ALREADY_COMPLETED`          | Attempt already evaluated (report ready).                                                             |
| `409` | `ANALYSIS_FAILED_USE_RETRY`             | Attempt already submitted, prior AI analysis failed; client must call `retry-analysis`.               |
| `422` | `INVALID_CHALLENGE_ID`                  | Unknown question ID in submitted `responses` or `flaggedQuestionIds`.                                 |
| `502` | `DIAGNOSTIC_ANALYSIS_FAILED`            | Attempt committed (`submitted`), but AI evaluation failed (response indicates `retryEligible: true`). |

#### AI Dependencies

Hands off committed `diagnostic_reports` (`processing`) to Phase 09's AI diagnostic analysis orchestrator.

#### Detailed Implementation Checklist

- [x] Basic `POST .../submit` route exists.
- [ ] Implement `GET /api/v1/diagnose/enrollments/:enrollmentId/review` route, controller, and `getDiagnosticReviewSummary` service.
- [ ] Remove mandatory all-answers rejection (`INCOMPLETE_DIAGNOSTIC_RESPONSES`) from `submitDiagnosticAssessment`.
- [ ] Implement atomic Transaction 1 lock (`pg_advisory_xact_lock`, `status = 'submitted'`, insert `diagnostic_reports` in `processing` state) before invoking AI evaluation.
- [ ] Handle concurrent/duplicate submit calls idempotently (`202` if `processing`, `409` if already `completed`/`failed`).
- [ ] Add rate limiter on `POST .../submit`.

#### Testing Requirements

- `GET .../review` accurately lists answered, unanswered, and flagged questions; editing via `PATCH .../draft` updates review counts immediately.
- Submitting with 0 answered questions, partial answered questions (e.g., 7/9), and all answered questions (9/9) all commit `status = 'submitted'` cleanly.
- Post-submission `PATCH .../draft` returns `409`.
- Two concurrent `POST .../submit` requests produce exactly 1 `diagnostic_reports` row and zero duplicate side effects.
- Free learner with two enrollments cannot submit two free diagnostics concurrently or sequentially.

#### Acceptance Criteria

- Review summary matches the exact answered/unanswered/flagged breakdown shown in `AssessmentReviewSummary.tsx` and `ConfirmSubmissionDialog.tsx`.
- Submission is atomic, idempotent, immutable post-submit, and enforces the 1-free-diagnostic rule at the learner level.

#### Definition of Done

All checklists complete, tests pass, and `lint:check`, `format:check`, `tsc --noEmit`, `build` pass.

---

### Phase 09 — AI Diagnostic Analysis Architecture

#### Objective and Scope

Upgrade the existing LangChain AI Gateway and diagnostic evaluation pipeline to evaluate submitted answers against approved Role Knowledge Packs and Scoring Guides, strictly treat unanswered questions as unassessed, manage `processing` / `completed` / `failed` analysis states with safe retry (never consuming another free attempt or duplicating reports/ledger rows), enforce fail-closed production safety so development mock adapters can NEVER run silently in production, and atomically persist evaluation evidence, `diagnostic_reports`, `mission_attempts.aiEvaluation`, and assessed-only `score_ledger` entries.

#### Current Implementation Status

**UPDATE / EXTEND** — `aiGatewayService`, `ragService`, `usageLimiterService`, `ai-model.factory.ts`, `pii-sanitizer.ts`, `token-budget.ts`, and `diagnostic_skill_gap` (`v1.0.0`) already exist. Critical gaps to fix: (1) `ai-model.factory.ts` silently falls back to `sandbox` in `production` when API keys are missing; (2) `diagnostic_skill_gap` schema (`v1.0.0`) lacks per-question evidence, 4-quadrant `findings`, structured `priorities`, and unanswered-question separation; (3) no `analysis-status` or `retry-analysis` endpoints; (4) `diagnose.service.ts` currently seeds `overallScore` onto unassessed skills.

#### Dependencies and Prerequisites

- **Phase 01** (`diagnostic_reports` table).
- **Phase 04** (redacted CV text cache in Redis).
- **Phase 06** (Role Knowledge Pack + Scoring Guide + v2.0.0 questions).
- **Phase 08** (atomic `submitted` lock + `diagnostic_reports` created in `processing`).

#### Relevant Frontend and Backend Source File Paths

- **Backend (modify/create):**
  - `src/lib/ai/ai-model.factory.ts` _(fail-closed production guard + `generatorMode`)_
  - `src/modules/ai-gateway/ai-gateway.validation.ts` _(add `diagnosticSkillGapV2OutputSchema`)_
  - `src/modules/ai-gateway/prompts/registry.ts` _(upgrade `diagnostic_skill_gap` to `v2.0.0` prompt + deterministic dev adapter)_
  - `src/modules/ai-gateway/ai-gateway.service.ts` _(expose `generatorMode` in `ExecuteWorkflowMetadata`)_
  - `src/modules/diagnose/diagnose-analysis.service.ts` _(NEW — analysis orchestrator, status tracking, server-side validation, retry recovery, atomic report + ledger persistence)_
  - `src/modules/diagnose/diagnose.routes.ts` _(add `GET .../analysis-status` & `POST .../retry-analysis`)_
  - `src/modules/diagnose/diagnose.controller.ts`
  - `src/modules/diagnose/diagnose.service.ts`
- **Frontend (read-only reference):**
  - `pathvani-frontend/src/features/assessment/components/AssessmentAnalysisScreen.tsx`
  - `pathvani-frontend/src/mocks/engines/report-generator.ts`

#### Existing Functionality to Reuse

- `aiGatewayService.executeWorkflow` (`src/modules/ai-gateway/ai-gateway.service.ts`) — quota enforcement, DB-only Role Knowledge Pack RAG, prompt-cache message order, `initChatModel`, `withStructuredOutput` + schema retry, `audit_logs` recording.
- `ragService.retrievePackContext`, `redactPiiFromText`, `compactCvText`, `truncateToTokenBudget`.
- `scoreLedgerService.appendLedgerEntry` & `recalculateEnrollmentScoring` (`src/modules/scoring/*`).

#### Required Updates and New Implementations

1. **Production Fail-Closed AI Safety Guard (`src/lib/ai/ai-model.factory.ts`):**
   - In `resolveAiConfig()`:
     - If `config.NODE_ENV === "production"` and resolved provider is `"sandbox"` (whether explicit `AI_PROVIDER=sandbox` or `AI_PROVIDER=auto` with neither `GOOGLE_API_KEY` nor `OPENAI_API_KEY`), throw `AppError(503, "AI_PROVIDER_NOT_CONFIGURED", "Live AI provider credentials are required in production. Development sandbox AI adapters are disabled in production.")`.
     - Add explicit `generatorMode: "live_ai" | "dev_deterministic_adapter"` to `ResolvedAiConfig` and `ExecuteWorkflowMetadata`.
   - Ensure `getGatewayStatus()` exposes `generatorMode` and `sandboxAllowed: env.NODE_ENV !== "production"`.
2. **Upgrade `diagnostic_skill_gap` Contract (`v2.0.0`, `ai-gateway.validation.ts` & `registry.ts`):**
   - **Input (`DiagnosticSkillGapInput`):**
     - `careerTrackTitle`, `intakeSummary?`, `cvText?`
     - `assessmentAreas: Array<{ id, skillNodeId, title, description }>`
     - `answeredQuestions: Array<{ questionId, questionNumber, skillNodeId, areaId, topic, prompt, learnerAnswer, referenceAnswer, requiredConcepts[], commonMisconceptions[] }>`
     - `unansweredQuestions: Array<{ questionId, questionNumber, skillNodeId, areaId, topic }>`
   - **Special Zero-Answers Fast Path (`answeredQuestions.length === 0`):**
     - Do **not** waste an LLM call when the learner submitted 0 answers! Deterministically produce the validated empty-submission report (`overallScore: null`, all skills/areas `not_assessed`, clear neutral notice explaining no answers were submitted and unanswered items are not treated as incorrect, zero `score_ledger` rows written).
   - **Structured Output (`diagnosticSkillGapV2OutputSchema`):**
     - `overallScore: z.number().min(0).max(100)`
     - `summary: z.string().min(1).max(600)`
     - `questionEvaluations: z.array(z.object({ questionId, questionNumber, skillNodeId: z.uuid(), areaId, score: 0..100, correctlyExplained: string[], missingOrIncorrect: string[], strengthNote, improvementNote, communicationNote, referenceExplanation }))`
     - `findings: { strengths, needsImprovement, missingConcept, communication }` — each `{ headline, detail, questionNumbers: number[] }`
     - `priorities: z.array(z.object({ skillNodeId: z.uuid(), areaId, title, whatToImprove, whyItMatters, practiceNext, questionNumbers: number[] })).max(5)`
     - `skillSeedScores: z.record(z.uuid(), z.number().min(0).max(100))`
     - Legacy compatibility fields (`strength`, `improvementPoint`, `correctlyExplained`, `missingOrIncorrect`, `referenceExplanation`, `strengths`, `weakConcepts`, `missingKnowledge`, `communicationNotes`, `recommendedPriorities`) so `mission_attempts.aiEvaluation` remains 100% compatible with Stage 8 Sprint!
   - **Prompt Fairness & Grounding Rules (`v2.0.0`):**
     - Evaluate strictly against Role Knowledge Pack, Scoring Guide (4 levels: `0 / 33.33 / 66.67 / 100`), and semantic technical accuracy (accept technically valid alternative wording — Doc §8 Feature 4.6).
     - Explicitly forbid grading or penalizing `unansweredQuestions`.
     - Communication notes MUST cite strictly observable written clarity/structure/reasoning in submitted answers — NEVER emotion, personality, or demographic inference (Doc §12.4).
   - **Deterministic Development-Only Adapter (`sandboxGenerator`):**
     - Runs behind the exact same `aiGatewayService.executeWorkflow` interface in `development`/`test`.
     - Computes deterministic per-question scores via `computeKeywordOverlapScore` + reasoning/example depth checks, never grades unanswered questions, aggregates per-area & per-skill scores cleanly, constructs 4-quadrant `findings`, builds ranked `priorities` (excluding unassessed areas), and returns strictly valid `diagnosticSkillGapV2OutputSchema` JSON.
3. **Diagnostic Analysis Orchestrator (`src/modules/diagnose/diagnose-analysis.service.ts`):**
   - `runDiagnosticAnalysis(params: { enrollment, attempt, reportId, isRetry })`:
     - Updates `diagnostic_reports.analysis_stage = 'evaluating_responses'` (and on retry increments `analysis_attempts`, clears `last_error_code`/`last_error_message`, sets `analysis_status = 'processing'`).
     - Fetches redacted CV text from Redis cache (if present & unexpired) + builds redacted `intakeSummary`.
     - Calls `aiGatewayService.executeWorkflow({ workflow: "diagnostic_skill_gap", ... })` (skipping quota on internal admin test only; enforcing learner quota normally).
     - **Server-side post-validation & invariant sanitization (never blindly trust LLM output!):**
       - Verify every `questionEvaluations[].questionId` belongs to `answeredQuestionIds` (drop any hallucinated evaluation for an unanswered question!).
       - Verify every `skillSeedScores` key belongs to `assessedRootSkillIds` (strictly strip any unassessed skill UUID so unassessed skills NEVER receive a fake score!).
       - Recompute/verify `skillMapNodes` (Phase 11), `unassessedAreas`, `unassessedReportNote`, `unassessedRankingNote`, and `priorities` ranking (Phase 12) deterministically from validated `questionEvaluations` + `role_knowledge_packs` weights!
     - **Atomic Finalization Transaction (`db.transaction`):**
       - Guard against duplicate completion/ledger writes: re-check `diagnostic_reports` row with `FOR UPDATE` (`if report.analysisStatus === 'completed' || report.ledgerSeededAt !== null` → abort duplicate write and return existing completed report!).
       - Update `diagnostic_reports`: `analysisStatus = 'completed'`, `analysisStage = 'completed'`, `generatorMode`, `aiProvider`, `aiModel`, `promptVersion`, `overallScore`, `summary`, `findings`, `questionFeedback`, `skillAssessments`, `skillMapNodes`, `unassessedAreas`, `unassessedReportNote`, `unassessedRankingNote`, `priorities`, `legacySkillGapReport`, `ledgerSeededAt = now`, `analysisCompletedAt = now`.
       - Update `mission_attempts`: `status = 'evaluated'`, `currentStage = 'completed'`, `score`, `passed`, `aiEvaluation` (backward-compatible with Stage 8 Sprint).
       - Append `score_ledger` (`eventType: 'diagnostic'`) **ONLY for assessed root skills** (`Object.entries(sanitizedAssessedSkillScores)`), pinning `configId`, `packId`, `missionAttemptId`, and `evidence.calculationInputs.generatorMode`.
       - Call `recalculateEnrollmentScoring(enrollment.id, { asOfDate: now, dbOrTx: tx })`.
     - **Failure Handling (`catch`):**
       - Mark `diagnostic_reports` as `analysisStatus = 'failed'`, `lastErrorCode`, `lastErrorMessage` (sanitized, no stack traces or secrets).
       - Keep `mission_attempts.status = 'submitted'` (preserving every answer and preventing edits!).
       - Write `audit_logs` (`category: 'ai_gateway'`, `action: 'diagnose.analysis_failed'`).
       - Throw `AppError(502, "DIAGNOSTIC_ANALYSIS_FAILED", "We saved your Skill Test answers, but analysis could not complete right now. Please retry analysis.", [{ path: "retryEligible", message: "true" }])`.
4. **Status Polling & Safe Retry Endpoints:**
   - `GET /api/v1/diagnose/enrollments/:enrollmentId/analysis-status` — returns `{ attemptId, reportId, analysisStatus, analysisStage, analysisAttempts, answeredCount, totalQuestions, retryEligible, generatorMode, error: analysisStatus === 'failed' ? { code, message } : null, reportAvailable }`.
   - `POST /api/v1/diagnose/enrollments/:enrollmentId/retry-analysis` — rate-limited (`5 / 15m`); acquires `FOR UPDATE` lock on `diagnostic_reports`; ONLY allowed when `analysis_status === 'failed'` and `mission_attempts.status === 'submitted'` (`409 ANALYSIS_ALREADY_COMPLETED` if `completed`, `409 ANALYSIS_IN_PROGRESS` if `processing`, `404` if not submitted); runs `runDiagnosticAnalysis({ isRetry: true })` without consuming another free attempt or creating duplicate reports/ledger rows.

#### Database Changes and Relationships

Reads/writes `diagnostic_reports`, `mission_attempts`, `score_ledger` (append-only), `enrollments` (derived caches via `recalculateEnrollmentScoring`), and `audit_logs`.

#### API Endpoints

- `[NEW]` `GET /api/v1/diagnose/enrollments/:enrollmentId/analysis-status` — Inspect real-time analysis status (`processing`, `completed`, `failed`) and active analysis stage.
- `[NEW]` `POST /api/v1/diagnose/enrollments/:enrollmentId/retry-analysis` — Retry failed diagnostic analysis using preserved submitted responses without consuming another free attempt.
- `[EXISTING — REUSE]` `GET /api/v1/ai-gateway/usage` & `GET /api/v1/ai-gateway/status` — Quota visibility and admin provider status.

#### Request Parameters, Validation and Response Structures

**Analysis Status Response (`200 OK`) — `GET .../analysis-status`:**

```json
{
	"success": true,
	"message": "Diagnostic analysis status fetched successfully.",
	"data": {
		"attemptId": "att-0000-4000-8000-000000000099",
		"reportId": "rep-0000-4000-8000-000000000055",
		"analysisStatus": "failed",
		"analysisStage": "evaluating_responses",
		"analysisAttempts": 1,
		"answeredCount": 7,
		"totalQuestions": 9,
		"retryEligible": true,
		"reportAvailable": false,
		"error": {
			"code": "AI_OUTPUT_VALIDATION_FAILED",
			"message": "AI response failed server-side schema validation. Please retry."
		}
	}
}
```

#### Authentication and Authorization Requirements

- `GET .../analysis-status`: `requireAuth("learner", "platform_admin")` + `requireEnrollment({ paramName: "enrollmentId", allowAdmin: true })`.
- `POST .../retry-analysis`: `requireAuth("learner")` + `requireEnrollment({ paramName: "enrollmentId" })`.

#### Business Rules and State Transitions

- `processing → completed`: writes immutable report + `score_ledger` + `enrollments.skill_map` atomically once (`ledger_seeded_at IS NULL` guard).
- `processing → failed → processing → completed`: retry never consumes another free attempt and never writes duplicate ledger entries.
- `completed` is terminal: `POST .../retry-analysis` returns `409 ANALYSIS_ALREADY_COMPLETED`.
- Unanswered questions NEVER enter `questionEvaluations` as graded items and NEVER generate `score_ledger` entries.
- In `NODE_ENV=production`, `dev_deterministic_adapter` is strictly impossible to invoke.

#### Error Responses and Edge Cases

| HTTP  | Error Code                                                   | Trigger                                                                  |
| ----- | ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `404` | `DIAGNOSTIC_NOT_SUBMITTED`                                   | `analysis-status` or `retry-analysis` called before submission.          |
| `409` | `ANALYSIS_ALREADY_COMPLETED`                                 | Retry attempted on an already completed report.                          |
| `409` | `ANALYSIS_IN_PROGRESS`                                       | Retry attempted while analysis is already `processing`.                  |
| `429` | `AI_USAGE_LIMIT_EXCEEDED` / `RATE_LIMIT_EXCEEDED`            | Learner exceeded hourly/daily AI quota or retry rate limit.              |
| `502` | `DIAGNOSTIC_ANALYSIS_FAILED` / `AI_OUTPUT_VALIDATION_FAILED` | Provider timeout, network failure, or malformed JSON output after retry. |
| `503` | `AI_PROVIDER_NOT_CONFIGURED`                                 | Production environment running without live AI provider credentials.     |

#### AI Dependencies

- Core LangChain workflow `diagnostic_skill_gap` (`promptVersion: "2.0.0"`, `tier: "reasoning"`), grounded via `ragService.retrievePackContext`.
- **Development/Test:** Uses deterministic `sandboxGenerator` (`generatorMode: "dev_deterministic_adapter"`) without requiring API keys or paid requests.
- **Live Provider Verification:** **DEFERRED** to Section 12.

#### Detailed Implementation Checklist

- [x] Existing `aiGatewayService`, `ragService`, `usageLimiterService`, `pii-sanitizer`, `token-budget`, and `diagnostic_skill_gap` (`v1.0.0`) exist.
- [ ] Add fail-closed production guard (`NODE_ENV === "production"` blocks sandbox) and `generatorMode` to `src/lib/ai/ai-model.factory.ts` and `ai-gateway.service.ts`.
- [ ] Add `diagnosticSkillGapV2OutputSchema` to `src/modules/ai-gateway/ai-gateway.validation.ts`.
- [ ] Upgrade `diagnostic_skill_gap` in `src/modules/ai-gateway/prompts/registry.ts` to `v2.0.0` (answered vs unanswered separation, per-question evaluations, 4-quadrant findings, structured priorities, deterministic dev adapter).
- [ ] Implement `src/modules/diagnose/diagnose-analysis.service.ts` with zero-answers fast path, strict server-side post-validation of assessed `skillNodeId`s, atomic report + `score_ledger` + `recalculateEnrollmentScoring` commit, and failure/retry state transitions.
- [ ] Add `GET .../analysis-status` and `POST .../retry-analysis` routes, controllers, and rate limiter.
- [ ] Preserve `mission_attempts.aiEvaluation.skillGapReport` backward compatibility for Stage 8 Sprint planner.

#### Testing Requirements

- Simulate `NODE_ENV=production` without API keys → assert `503 AI_PROVIDER_NOT_CONFIGURED` (never falls back to sandbox).
- Simulate AI failure during `POST .../submit` → assert attempt stays `submitted`, report becomes `failed`, zero `score_ledger` rows written; then call `POST .../retry-analysis` → succeeds, transitions to `completed`, writes exact assessed `score_ledger` rows once, and `freeAttemptsUsed` remains `1`.
- Verify second `POST .../retry-analysis` returns `409 ANALYSIS_ALREADY_COMPLETED` and writes zero additional ledger rows.
- Submit with 2 skipped questions (spanning 1 entire assessment area) → verify skipped questions are absent from `questionEvaluations` and that skipped skill has zero `score_ledger` rows.
- Verify deterministic dev adapter produces identical outputs for identical inputs and records `generatorMode: "dev_deterministic_adapter"` and `audit_logs` (`category: 'ai_gateway'`).

#### Acceptance Criteria

- Analysis pipeline cleanly handles `processing`, `completed`, `failed`, and idempotent retry without losing answers, double-consuming free attempts, or duplicating reports/ledger entries.
- Development testing works end-to-end with deterministic AI fixtures while production is fail-closed against mock AI.

#### Definition of Done

All checklists complete, tests pass, and `lint:check`, `format:check`, `tsc --noEmit`, `build` pass.

---

### Phase 10 — AI Skill-Gap Report

#### Objective and Scope

Deliver the persisted, structured **AI Skill-Gap Report** contract and retrieval endpoint powering Tab 1 (`SkillGapReportTab.tsx`) of `/learner/diagnose/report`, surfacing existing strengths, weak technical concepts, missing knowledge, strictly observable written communication weaknesses, answer-specific evidence and feedback, unassessed area notices, and full traceability to the Role Knowledge Pack and diagnostic evaluation.

#### Current Implementation Status

**UPDATE / EXTEND** — `GET /api/v1/diagnose/enrollments/:enrollmentId/report` already exists, returning legacy flat arrays (`skillGapReport.strengths[]`, `weakConcepts[]`, etc.). Updating it to read from `diagnostic_reports` and expose the rich 4-quadrant `findings`, `questionFeedback[]`, `skills[]` (with concept notes), `unassessedAreas[]`, `unassessedReportNote`, and `generatorMode` (while keeping legacy fields intact) is **UPDATE / EXTEND**.

#### Dependencies and Prerequisites

- **Phase 01** (`diagnostic_reports` table).
- **Phase 09** (validated evaluation persistence into `diagnostic_reports`).

#### Relevant Frontend and Backend Source File Paths

- **Backend (modify):**
  - `src/modules/diagnose/diagnose.service.ts` (`getDiagnosticReport`)
  - `src/modules/diagnose/diagnose-report.mapper.ts` _(NEW — pure mapper formatting persisted `diagnostic_reports` into the unified API contract + backward-compatible legacy fields)_
  - `src/modules/diagnose/diagnose.controller.ts`
  - `src/modules/diagnose/diagnose.routes.ts`
- **Frontend (read-only reference):**
  - `pathvani-frontend/src/features/learner/diagnose/screens/SkillGapReportScreen.tsx`
  - `pathvani-frontend/src/features/learner/diagnose/components/SkillGapReportTab.tsx`
  - `pathvani-frontend/src/api/contracts/learner/diagnostic.ts` (`SkillGapReport`, `SkillGapFinding`, `SkillAssessment`, `UnassessedAreaNotice`)
  - `pathvani-frontend/src/mocks/engines/report-generator.ts`

#### Existing Functionality to Reuse

- `GET /api/v1/diagnose/enrollments/:enrollmentId/report` route & `requireEnrollment({ allowAdmin: true })`.
- `INITIAL_ESTIMATE_DISCLAIMER` & `getEnrollmentReadiness` baseline summary.

#### Required Updates and New Implementations

1. **Report Mapper (`src/modules/diagnose/diagnose-report.mapper.ts`):**
   - Reads the immutable persisted `diagnostic_reports` row (`analysis_status === 'completed'`) plus track metadata and live readiness baseline.
   - Constructs all 4 frontend quadrant cards (`findings`):
     - `findings.strengths`: `{ kind: "strengths", label: "Your strengths", headline, detail, questionNumbers[] }`
     - `findings.needsImprovement`: `{ kind: "needs_improvement", label: "Needs improvement", headline, detail, questionNumbers[] }`
     - `findings.missingConcept`: `{ kind: "missing_concept", label: "Missing concept", headline, detail, questionNumbers[] }`
     - `findings.communication`: `{ kind: "communication", label: "Communication", headline, detail, questionNumbers[] }` — strictly observable written communication quality (clarity, reasoning structure, examples).
   - Includes **answer-specific evidence & feedback (`questionFeedback[]`)**: ordered 1..N across all diagnostic questions, showing `{ questionNumber, questionId, topic, skillNodeId, areaId, status: "assessed" | "unassessed", score: number | null, correctlyExplained[], missingOrIncorrect[], strengthNote, improvementNote, communicationNote, referenceExplanation }` (for `unassessed` questions: `score: null`, neutral note `"No response submitted, so this question was not assessed."`, zero reference answer leakage if undesired or concise educational reference).
   - Includes **unassessed notices**: `answeredCount`, `totalQuestions`, `skippedQuestionNumbers[]`, `unassessedAreas[]` (`{ areaId, areaTitle, questionNumbers[] }`), `unassessedReportNote` (e.g., `"Databases was not assessed because question 4 was skipped."`, or `null` if all areas were assessed).
   - Preserves **legacy backward-compatible fields** additively: `evaluation`, `skillGapReport` (`strengths[]`, `weakConcepts[]`, `missingKnowledge[]`, `communicationNotes[]`, `recommendedPriorities[]`, `skillSeedScores`), `initialSkillMap`, `readinessBaseline`, `recommendedJourney`, `cvAsset`.
2. **Update `getDiagnosticReport` (`diagnose.service.ts`):**
   - Query `diagnostic_reports` by `enrollmentId`:
     - If no report exists: `404 DIAGNOSTIC_REPORT_NOT_FOUND` (differentiating not started vs in progress).
     - If `analysis_status === 'processing'`: return `409 DIAGNOSTIC_ANALYSIS_IN_PROGRESS` (or prompt client to poll `analysis-status`).
     - If `analysis_status === 'failed'`: return `409 DIAGNOSTIC_ANALYSIS_FAILED` with `retryEligible: true` so client knows to call `retry-analysis`.
     - If `analysis_status === 'completed'`: return mapped report (`200 OK`) including `isInitialEstimate: true`, `status: "initial_estimate"`, `disclaimer`, `generatorMode`, `packId`, `packVersion`, `completedAt`, `generatedAt`.
   - Ensure strict **legacy fallback**: if a pre-Phase-09 `mission_attempts` row has `status = 'evaluated'` without a `diagnostic_reports` row, adapt it cleanly in memory without mutating historical DB records.

#### Database Changes and Relationships

Reads `diagnostic_reports`, `mission_attempts`, `career_tracks`, `role_knowledge_packs`, `skill_nodes`, and `enrollments`. Report rows are immutable once `analysis_status = 'completed'`.

#### API Endpoints

- `[EXISTING — UPDATE]` `GET /api/v1/diagnose/enrollments/:enrollmentId/report` — Retrieve full persisted AI Skill-Gap Report (supporting shared results Tabs 1, 2, and 3).

#### Request Parameters, Validation and Response Structures

**Response (`200 OK`) — `GET /api/v1/diagnose/enrollments/:enrollmentId/report` (excerpt showing Tab 1 & shared fields):**

```json
{
	"success": true,
	"message": "Diagnostic Skill-Gap Report fetched successfully.",
	"data": {
		"id": "rep-0000-4000-8000-000000000055",
		"enrollmentId": "e1a2b3c4-0000-4000-8000-000000000010",
		"attemptId": "att-0000-4000-8000-000000000099",
		"careerTrack": {
			"id": "b7c2e1f0-1234-4a5b-8c9d-0123456789ab",
			"name": "Backend Developer",
			"title": "Backend Developer",
			"slug": "backend-developer",
			"icon": "server",
			"packId": "a1b2c3d4-0000-4000-8000-000000000001",
			"packVersion": "1.0.0"
		},
		"status": "initial_estimate",
		"isInitialEstimate": true,
		"generatorMode": "dev_deterministic_adapter",
		"disclaimer": "This diagnostic result is an initial baseline estimate used to seed your Skill Map and Mastery starting point. It is not a professionally verified assessment or Readiness Passport.",
		"answeredCount": 7,
		"totalQuestions": 9,
		"skippedQuestionNumbers": [4, 7],
		"overallScore": 68.5,
		"summary": "Based on 7 of 9 answers, REST APIs & Express is your strongest area so far, while Authentication & Security needs the most attention.",
		"completedAt": "2026-12-19T10:35:00.000Z",
		"generatedAt": "2026-12-19T10:35:04.200Z",
		"findings": {
			"strengths": {
				"kind": "strengths",
				"label": "Your strengths",
				"headline": "REST API design and status codes",
				"detail": "In questions 3 and 5, you clearly explained HTTP 201 semantics and cursor vs offset pagination trade-offs.",
				"questionNumbers": [3, 5]
			},
			"needsImprovement": {
				"kind": "needs_improvement",
				"label": "Needs improvement",
				"headline": "Resource ownership checks",
				"detail": "In question 6, you checked user roles but did not explain verifying order ownership against the authenticated user ID.",
				"questionNumbers": [6]
			},
			"missingConcept": {
				"kind": "missing_concept",
				"label": "Missing concept",
				"headline": "Event loop blocking mitigation",
				"detail": "In question 9, you did not cover offloading CPU-bound work to worker threads or background queues.",
				"questionNumbers": [9]
			},
			"communication": {
				"kind": "communication",
				"label": "Communication",
				"headline": "Explain trade-offs concisely",
				"detail": "In question 2, structure your HTTP request lifecycle step-by-step from middleware through response serialization.",
				"questionNumbers": [2]
			}
		},
		"unassessedAreas": [
			{
				"areaId": "postgresql-and-sql",
				"areaTitle": "PostgreSQL & SQL",
				"questionNumbers": [4, 7]
			}
		],
		"unassessedReportNote": "PostgreSQL & SQL was not assessed because questions 4 and 7 were skipped.",
		"unassessedRankingNote": "PostgreSQL & SQL was left out of this ranking because questions 4 and 7 were unanswered.",
		"questionFeedback": [
			{
				"questionNumber": 1,
				"questionId": "be-q1",
				"topic": "Input validation & functions",
				"skillNodeId": "00000000-0000-4000-8000-000000000001",
				"areaId": "nodejs-and-typescript",
				"status": "assessed",
				"score": 78,
				"correctlyExplained": ["Boundary validation prevents invalid state"],
				"missingOrIncorrect": ["Concrete validation failure example"],
				"strengthNote": "Clearly articulated failing fast before business logic.",
				"improvementNote": "Include a concrete example of rejected input.",
				"communicationNote": "Clear and structured explanation.",
				"referenceExplanation": "Validating inputs early rejects malformed payloads before business rules execute..."
			}
		],
		"skillMapNodes": [],
		"priorities": [],
		"skillGapReport": {
			"strengths": ["REST API design and status codes"],
			"weakConcepts": ["Resource ownership checks"],
			"missingKnowledge": ["Event loop blocking mitigation"],
			"communicationNotes": [
				"In question 2, structure your HTTP request lifecycle step-by-step..."
			],
			"recommendedPriorities": [
				"Strengthen Authentication and Security ownership checks"
			],
			"skillSeedScores": {}
		}
	}
}
```

#### Authentication and Authorization Requirements

- `requireAuth("learner", "platform_admin")` + `requireEnrollment({ paramName: "enrollmentId", allowAdmin: true })`.
- Strict learner isolation: Learner B receives `403 ENROLLMENT_ACCESS_DENIED`.

#### Business Rules and State Transitions

- Report is read-only and immutable once generated; subsequent fetches return the exact same persisted `diagnostic_reports` content (never regenerating AI output on `GET`).
- Communication feedback MUST remain constructive, non-shaming, and strictly grounded in observable written answers (Doc §12.4–§12.5).
- Unassessed areas MUST be surfaced clearly in `unassessedAreas[]` and `unassessedReportNote`, never labeled as weak or incorrect.
- `findings`, `questionFeedback`, `skills`, `skillMapNodes`, and `priorities` MUST all derive from the single persisted evaluation record so all 3 tabs are guaranteed mutually consistent.

#### Error Responses and Edge Cases

| HTTP  | Error Code                        | Trigger                                            |
| ----- | --------------------------------- | -------------------------------------------------- |
| `404` | `DIAGNOSTIC_REPORT_NOT_FOUND`     | Diagnostic not started or still `in_progress`.     |
| `409` | `DIAGNOSTIC_ANALYSIS_IN_PROGRESS` | Submission is currently `processing`.              |
| `409` | `DIAGNOSTIC_ANALYSIS_FAILED`      | Prior AI analysis failed; includes retry guidance. |
| `403` | `ENROLLMENT_ACCESS_DENIED`        | Accessing another learner's report.                |

#### AI Dependencies

Reads validated structured outputs produced by Phase 09 (`diagnostic_skill_gap` v2.0.0); zero AI calls on `GET .../report`.

#### Detailed Implementation Checklist

- [x] Basic `GET /api/v1/diagnose/enrollments/:enrollmentId/report` route exists.
- [ ] Create `src/modules/diagnose/diagnose-report.mapper.ts` mapping `diagnostic_reports` to the complete report payload (`findings`, `questionFeedback`, `skills`, `unassessedAreas`, `unassessedReportNote`, plus legacy compatibility fields).
- [ ] Update `getDiagnosticReport` in `diagnose.service.ts` to read from `diagnostic_reports`, distinguish `processing` vs `failed` vs `completed`, and support legacy pre-Phase-09 evaluated attempts cleanly.
- [ ] Verify every finding references valid `questionNumbers` from answered questions only (or handles 0-answered edge case neutrally).

#### Testing Requirements

- Verify `GET .../report` returns `404` pre-submit, `409` while `processing`/`failed`, and `200` once `completed`.
- Verify all 4 `findings` cards (`strengths`, `needsImprovement`, `missingConcept`, `communication`) and `questionFeedback[]` match submitted answers and never score skipped questions.
- Verify repeated `GET .../report` calls return identical data with zero AI Gateway invocations.
- Verify 0-answered submission returns neutral non-shaming report explaining all areas are unassessed.

#### Acceptance Criteria

- Tab 1 (`SkillGapReportTab.tsx`) renders directly from `GET .../report` with zero mock data or client-side heuristics.
- Legacy consumers (`sprint-planner.service.ts` and existing Postman scripts) continue parsing `skillGapReport` without breakage.

#### Definition of Done

All checklists complete, tests pass, and `lint:check`, `format:check`, `tsc --noEmit`, `build` pass.

---

### Phase 11 — Initial Skill Map

#### Objective and Scope

Deliver the **Initial Skill Map** powering both Tab 2 (`InitialSkillMapTab.tsx` — visual 3-branch × 2-node role skill tree) of `/learner/diagnose/report` and the full hierarchical Skill Map (`/learner/skill-map`, `Skill → Topic (Chapter) → Concept`), integrating seamlessly with the existing Scoring Engine (`mastery.service.ts`, `score-ledger.service.ts`, `scoring.service.ts`), applying the 5 official statuses (`not_assessed`, `needs_improvement`, `developing`, `proficient`, `mastered`), capping diagnostic-only estimates below `mastered`, leaving unassessed skills strictly as `not_assessed`, and preserving strict separation from professional Mentor verification.

#### Current Implementation Status

**UPDATE / EXTEND** — `src/modules/scoring/mastery.service.ts`, `score-ledger.service.ts`, `scoring.service.ts`, and `GET /api/v1/scoring/enrollments/:enrollmentId/progress` already compute Mastery, Skill Freshness, and hierarchical Skill Maps from append-only `score_ledger` rows. Gaps: (1) `mapMasteryScoreToStatus` currently awards `mastered` at `>= 80` even when a skill's only evidence is a `diagnostic` baseline estimate; (2) no visual `skillMapNodes[]` (6 ordered role areas with `icon`, `proficiency`, `estimate`, `questionNumbers`, `answeredQuestionNumbers`, `unassessedQuestionNumbers`) is persisted or returned; (3) no dedicated `GET /api/v1/diagnose/enrollments/:enrollmentId/skill-map` endpoint.

#### Dependencies and Prerequisites

- **Phase 01** (`skill_nodes.icon`, `career_tracks.metadata.assessmentAreas`, `diagnostic_reports.skill_map_nodes`).
- **Phase 09** (assessed-only `diagnostic` `score_ledger` seeding and `recalculateEnrollmentScoring`).
- **Phase 10** (`diagnose-report.mapper.ts`).

#### Relevant Frontend and Backend Source File Paths

- **Backend (modify/create):**
  - `src/modules/scoring/mastery.service.ts` _(update `mapMasteryScoreToStatus` with diagnostic-only `mastered` cap)_
  - `src/modules/scoring/scoring.service.ts` _(verify `getEnrollmentProgress` reflects diagnostic-only status cap & `not_assessed` skills)_
  - `src/modules/diagnose/diagnose-skill-map.service.ts` _(NEW — constructs visual `skillMapNodes[]` + topic/concept hierarchy synchronized with `mastery.service.ts`)_
  - `src/modules/diagnose/diagnose-analysis.service.ts` _(persist `skill_map_nodes` & `skill_assessments` into `diagnostic_reports`)_
  - `src/modules/diagnose/diagnose.routes.ts` _(add `GET /enrollments/:enrollmentId/skill-map`)_
  - `src/modules/diagnose/diagnose.controller.ts`
- **Frontend (read-only reference):**
  - `pathvani-frontend/src/features/learner/diagnose/components/InitialSkillMapTab.tsx`
  - `pathvani-frontend/src/features/learner/diagnose/proficiency.ts`
  - `pathvani-frontend/src/features/learner/scoring/screens/SkillMapScreen.tsx`
  - `pathvani-frontend/src/api/contracts/learner/diagnostic.ts` (`InitialSkillMapNode`, `ProficiencyLevel`)
  - `pathvani-frontend/src/api/contracts/learner/scoring.ts` (`SkillMapResponse`, `SkillProgress`)

#### Existing Functionality to Reuse

- `calculateMasteryAndFreshness`, `computeBestOfLastAverage`, `computeFreshnessInterval`, `mapMasteryScoreToStatus` (`src/modules/scoring/mastery.service.ts`).
- `appendLedgerEntry`, `resolveEffectiveLedgerEntries` (`src/modules/scoring/score-ledger.service.ts`).
- `recalculateEnrollmentScoring`, `getEnrollmentProgress`, `getEnrollmentReadiness` (`src/modules/scoring/scoring.service.ts`).
- `GET /api/v1/scoring/enrollments/:enrollmentId/progress`, `/readiness`, `/ledger`.

#### Required Updates and New Implementations

1. **Update `mapMasteryScoreToStatus` (`src/modules/scoring/mastery.service.ts`):**
   - Track per-skill `hasNonDiagnosticEvidence: boolean` (true whenever at least one eligible mastery ledger entry has `eventType IN ('quest_mission', 'chapter_checkpoint', 'daily_quest', 'mentor_scorecard')`).
   - Status mapping rules:
     - `assessmentsCount === 0` → `"not_assessed"`
     - `effectiveMastery < 40` → `"needs_improvement"`
     - `effectiveMastery < 60` → `"developing"`
     - `effectiveMastery < 80` → `"proficient"`
     - `effectiveMastery >= 80` → `hasNonDiagnosticEvidence ? "mastered" : "proficient"` _(diagnostic baseline alone never awards `"mastered"`, per Doc §8 Feature 2 Step 5 & §4.10 and frontend `report-generator.ts`!)_
   - Also allow optional threshold alignment via active `configurations` (`freshness_rules` / `scoring_weights`) without hardcoding magic rules outside the scoring service.
2. **Visual Initial Skill Map Builder (`src/modules/diagnose/diagnose-skill-map.service.ts`):**
   - For each configured role assessment area (ordered `1..6` from `career_tracks.metadata.assessmentAreas`, falling back to root `skill_nodes`):
     - Collect all diagnostic questions matching `area.id` (or `area.skillNodeId`).
     - Split into `questionNumbers`, `answeredQuestionNumbers`, `unassessedQuestionNumbers`.
     - If `answeredQuestionNumbers.length === 0`: emit `{ areaId, skillNodeId, title, icon, proficiency: "not_assessed", estimate: null, questionNumbers, answeredQuestionNumbers: [], unassessedQuestionNumbers }`.
     - If answered: compute average validated diagnostic score (`0..100`), map status via the shared `mapMasteryScoreToStatus(score, answeredCount, { hasNonDiagnosticEvidence: false })` (guaranteed `needs_improvement | developing | proficient`), and emit `{ areaId, skillNodeId, title, icon, proficiency, estimate, questionNumbers, answeredQuestionNumbers, unassessedQuestionNumbers }`.
   - Build full `skillTree` (`Career Track → Skill → Topic (Chapter) → Concept`) merging live `getEnrollmentProgress` Mastery/Freshness metrics with diagnostic initial estimates, clearly flagging `isInitialEstimate: true`, `mentorVerified: false`, and `mentorStatus: "pending"`.
3. **Expose Dedicated Initial Skill Map Endpoint (`GET /api/v1/diagnose/enrollments/:enrollmentId/skill-map`):**
   - Returns:
     - `careerTrack`: `{ id, slug, name, title, icon, packId, packVersion }`
     - `isInitialEstimate: true`, `disclaimer`
     - `verificationBoundary`: `{ mentorStatus: "pending", isProfessionallyVerified: false, qualifyingProfessionalInterviews: 0 }`
     - `skillMapNodes[]`: ordered 6-node visual tree list directly powering `InitialSkillMapTab.tsx` (grouped into 3 columns × 2 nodes on desktop, vertical branch list on mobile)
     - `hierarchy[]`: full `Skill → Topic → Concept` tree aligned with `GET /api/v1/scoring/enrollments/:enrollmentId/progress`
     - `summary`: `{ overallMastery, assessedAreasCount, totalAreasCount, unassessedAreasCount }`
   - Include the identical `skillMapNodes[]` inside `GET /api/v1/diagnose/enrollments/:enrollmentId/report` so shared-tab switching requires zero conflicting payloads.

#### Database Changes and Relationships

Uses `diagnostic_reports.skill_map_nodes`, `enrollments.skill_map`, `score_ledger` (`event_type = 'diagnostic'`), and `skill_nodes`. Zero additional DDL required.

#### API Endpoints

- `[NEW]` `GET /api/v1/diagnose/enrollments/:enrollmentId/skill-map` — Retrieve Initial Skill Map visual tree + hierarchical Mastery breakdown.
- `[EXISTING — UPDATE]` `GET /api/v1/diagnose/enrollments/:enrollmentId/report` — Populates `skillMapNodes[]` and `skills[]` consistently with `GET .../skill-map`.
- `[EXISTING — REUSE]` `GET /api/v1/scoring/enrollments/:enrollmentId/progress` — Returns synchronized hierarchical Skill Map, Mastery, strengths, weaknesses, and freshness indicators.

#### Request Parameters, Validation and Response Structures

**Response (`200 OK`) — `GET /api/v1/diagnose/enrollments/:enrollmentId/skill-map`:**

```json
{
	"success": true,
	"message": "Initial Skill Map fetched successfully.",
	"data": {
		"enrollmentId": "e1a2b3c4-0000-4000-8000-000000000010",
		"attemptId": "att-0000-4000-8000-000000000099",
		"careerTrack": {
			"id": "b7c2e1f0-1234-4a5b-8c9d-0123456789ab",
			"slug": "backend-developer",
			"name": "Backend Developer",
			"title": "Backend Developer",
			"icon": "server",
			"packId": "a1b2c3d4-0000-4000-8000-000000000001",
			"packVersion": "1.0.0"
		},
		"isInitialEstimate": true,
		"disclaimer": "This map is an initial estimate based on your Skill Test, not a professionally verified assessment.",
		"verificationBoundary": {
			"mentorStatus": "pending",
			"isProfessionallyVerified": false,
			"qualifyingProfessionalInterviews": 0
		},
		"summary": {
			"overallMastery": 54.17,
			"assessedAreasCount": 5,
			"totalAreasCount": 6,
			"unassessedAreasCount": 1
		},
		"skillMapNodes": [
			{
				"areaId": "nodejs-and-typescript",
				"skillNodeId": "00000000-0000-4000-8000-000000000001",
				"title": "Programming & Node.js",
				"icon": "code",
				"proficiency": "proficient",
				"estimate": 78,
				"questionNumbers": [1, 9],
				"answeredQuestionNumbers": [1, 9],
				"unassessedQuestionNumbers": []
			},
			{
				"areaId": "postgresql-and-sql",
				"skillNodeId": "00000000-0000-4000-8000-000000000003",
				"title": "PostgreSQL & SQL",
				"icon": "database",
				"proficiency": "not_assessed",
				"estimate": null,
				"questionNumbers": [4, 7],
				"answeredQuestionNumbers": [],
				"unassessedQuestionNumbers": [4, 7]
			}
		],
		"hierarchy": []
	}
}
```

#### Authentication and Authorization Requirements

- `requireAuth("learner", "platform_admin")` + `requireEnrollment({ paramName: "enrollmentId", allowAdmin: true })`.

#### Business Rules and State Transitions

- All 5 official `SkillMapStatus` values are supported (`not_assessed`, `needs_improvement`, `developing`, `proficient`, `mastered`), with `mastered` unreachable from diagnostic evidence alone.
- Every assessed root skill writes exactly 1 append-only `diagnostic` entry to `score_ledger`; skipped root skills write 0 entries and stay `not_assessed` with `estimate: null`.
- `recalculateEnrollmentScoring` persists `enrollments.skill_map`, `preMentorScore`, and `readinessScore` caches without creating any parallel scoring system.
- `Mentor Score` remains `null` (`status: "pending"`) and `verifiedJobsUnlocked` / `mockInterviewUnlocked` remain `false` after Diagnose alone.
- `XP` remains `0` (`xpAwarded = 0`); XP and Readiness Score stay strictly separated (Doc §8 Feature 7.13).

#### Error Responses and Edge Cases

| HTTP  | Error Code                                                       | Trigger                                |
| ----- | ---------------------------------------------------------------- | -------------------------------------- |
| `404` | `DIAGNOSTIC_REPORT_NOT_FOUND`                                    | Diagnostic not completed yet.          |
| `409` | `DIAGNOSTIC_ANALYSIS_IN_PROGRESS` / `DIAGNOSTIC_ANALYSIS_FAILED` | Report still processing or failed.     |
| `403` | `ENROLLMENT_ACCESS_DENIED`                                       | Accessing another learner's Skill Map. |

#### AI Dependencies

Consumes validated per-question and per-skill diagnostic scores from Phase 09; zero AI calls on `GET .../skill-map`.

#### Detailed Implementation Checklist

- [x] `mastery.service.ts`, `score-ledger.service.ts`, `scoring.service.ts`, and `GET /api/v1/scoring/enrollments/:enrollmentId/progress` exist.
- [ ] Update `mapMasteryScoreToStatus` in `src/modules/scoring/mastery.service.ts` to require non-diagnostic evidence before awarding `"mastered"` (capping diagnostic-only skills at `"proficient"`).
- [ ] Create `src/modules/diagnose/diagnose-skill-map.service.ts` to build 6-node visual `skillMapNodes[]` and full hierarchical tree synchronized with `mastery.service.ts`.
- [ ] Wire `skillMapNodes` persistence into Phase 09's `diagnose-analysis.service.ts` and `diagnose-report.mapper.ts`.
- [ ] Add `GET /api/v1/diagnose/enrollments/:enrollmentId/skill-map` route and controller.
- [ ] Verify `GET /api/v1/scoring/enrollments/:enrollmentId/progress` and `GET /api/v1/diagnose/enrollments/:enrollmentId/skill-map` report matching proficiency statuses for every assessed and unassessed skill.

#### Testing Requirements

- Submit high-scoring diagnostic answers (e.g., 92/100 on a skill) → verify `score_ledger` stores `92.000`, `enrollments.skill_map` status is `"proficient"` (NOT `"mastered"`), and `mentor.status === "pending"`.
- Submit diagnostic skipping all questions in one area → verify that node has `proficiency: "not_assessed"`, `estimate: null`, and zero `score_ledger` rows for that skill.
- Verify `GET .../skill-map` returns 6 ordered `skillMapNodes` matching `career_tracks.metadata.assessmentAreas` and matches `GET .../report`'s `skillMapNodes` byte-for-byte.

#### Acceptance Criteria

- Tab 2 (`InitialSkillMapTab.tsx`) and `/learner/skill-map` (`SkillMapScreen.tsx`) display consistent statuses backed by the single append-only `score_ledger` and `mastery.service.ts`.
- Diagnostic estimates are unmistakably distinguished from Mentor-verified credentials.

#### Definition of Done

All checklists complete, tests pass, and `lint:check`, `format:check`, `tsc --noEmit`, `build` pass.

---

### Phase 12 — Recommended Preparation Priorities

#### Objective and Scope

Deliver evidence-based, deterministically ranked **Recommended Preparation Priorities** powering Tab 3 (`PreparationPrioritiesTab.tsx`) of `/learner/diagnose/report`, explaining why each topic matters for the selected Career Track, what specifically to improve based on submitted answers, and concrete actionable practice steps — strictly excluding unassessed areas from false weakness rankings, maintaining 100% consistency with Tab 1 (Skill-Gap Report) and Tab 2 (Initial Skill Map), and supporting seamless navigation across shared results tabs and back to My Career Track.

#### Current Implementation Status

**UPDATE / CREATE** — Existing `diagnose.service.ts` only returns flat strings (`skillGapReport.recommendedPriorities: string[]` and `recommendedJourney.nextSteps: string[]`). Structured ranked priority objects (`id`, `rank`, `skillNodeId`, `areaId`, `title`, `whatToImprove`, `whyItMatters`, `practiceNext`, `questionNumbers[]`), deterministic ranking verification, `unassessedRankingNote`, and `GET /api/v1/diagnose/enrollments/:enrollmentId/priorities` are **CREATE / UPDATE**.

#### Dependencies and Prerequisites

- **Phase 09** (validated per-question evaluations & AI priority candidates).
- **Phase 10** (Skill-Gap Report findings & `unassessedAreas`).
- **Phase 11** (Initial Skill Map & Role Knowledge Pack skill weights / must-have flags).

#### Relevant Frontend and Backend Source File Paths

- **Backend (modify/create):**
  - `src/modules/diagnose/diagnose-priorities.service.ts` _(NEW — deterministic evidence-based priority ranker, validation against unassessed areas, actionable practice formatter)_
  - `src/modules/diagnose/diagnose-analysis.service.ts` _(persist ranked `priorities[]` & `unassessed_ranking_note` into `diagnostic_reports`)_
  - `src/modules/diagnose/diagnose-report.mapper.ts` _(expose identical `priorities[]` & `unassessedRankingNote` in `GET .../report`)_
  - `src/modules/diagnose/diagnose.routes.ts` _(add `GET /enrollments/:enrollmentId/priorities`)_
  - `src/modules/diagnose/diagnose.controller.ts`
- **Frontend (read-only reference):**
  - `pathvani-frontend/src/features/learner/diagnose/components/PreparationPrioritiesTab.tsx`
  - `pathvani-frontend/src/features/learner/diagnose/screens/SkillGapReportScreen.tsx`
  - `pathvani-frontend/src/api/contracts/learner/diagnostic.ts` (`PreparationRecommendation`)
  - `pathvani-frontend/src/mocks/engines/report-generator.ts` (`buildPriorities`, `buildUnassessedNotices`)

#### Existing Functionality to Reuse

- `role_knowledge_packs.skillWeights`, `role_knowledge_packs.mustHaveSkillIds`, and `skill_nodes.isMustHave` (`src/db/schema/career-track.ts`).
- `buildRecommendedJourney` (`src/modules/diagnose/diagnose.service.ts`) — preserved additively for backward compatibility.
- Shared `diagnostic_reports` persistence table (Phase 01/09).

#### Required Updates and New Implementations

1. **Deterministic Evidence-Based Priority Ranker (`src/modules/diagnose/diagnose-priorities.service.ts`):**
   - Takes validated `questionEvaluations[]` (answered only), `findings`, `skillMapNodes[]`, `unassessedAreas[]`, `role_knowledge_packs` (`skillWeights`, `mustHaveSkillIds`), and AI-suggested `priorities[]` from Phase 09.
   - **Strict Ranking & Filtering Invariants:**
     1. **Exclude unassessed areas:** Filter out any AI-proposed priority referencing an `areaId` or `skillNodeId` that had `0` answered questions!
     2. **Empty-submission edge case:** If `answeredCount === 0`, return `priorities: []` and `unassessedRankingNote: "No topics were ranked because all questions were left unanswered."`.
     3. **Evidence-based composite ranking score** for assessed skills/topics (selecting top 3–5 distinct topics, default 3 matching `PreparationPrioritiesTab.tsx`):
        - Lowest assessed diagnostic score (`100 - score`) has highest weight (Doc §8 Feature 3: _"Weak skills receive higher preparation priority."_).
        - Role essentiality boost for `isMustHave` / high `skillWeights` from the active Role Knowledge Pack.
        - Alignment boost for questions highlighted in `findings.needsImprovement`, `findings.missingConcept`, and terse `findings.communication` so Tab 1 and Tab 3 always reinforce the same top weaknesses!
     4. **Required fields per `PreparationRecommendation`:**
        - `id` (stable deterministic ID, e.g., `rec-<questionId>` or `rec-<areaId>-<rank>`)
        - `rank` (`1`, `2`, `3`, ...)
        - `skillNodeId` (UUID)
        - `areaId` (string matching `InitialSkillMapNode.areaId`)
        - `title` (concise topic/skill title)
        - `whatToImprove` (specific gap grounded in submitted answer evidence)
        - `whyItMatters` (role-specific importance grounded in the Career Track's Role Knowledge Pack)
        - `practiceNext` (concrete, actionable next study/practice task for the `"Try this"` block)
        - `questionNumbers` (`number[]` referencing the exact answered question(s))
        - `isMustHave` (`boolean`)
     5. **Unassessed Ranking Notice:** Generate concise `unassessedRankingNote` whenever `unassessedAreas.length > 0` (e.g., `"PostgreSQL & SQL was left out of this ranking because questions 4 and 7 were unanswered."`, or `null` when all areas were assessed).
   - Also keep `legacy_skill_gap_report.recommendedPriorities` (`string[]`) populated from `priorities.map(p => `${p.title}: ${p.practiceNext}`)` so Stage 8 Sprint generation remains seamlessly fed!
2. **Expose Dedicated Priorities Endpoint (`GET /api/v1/diagnose/enrollments/:enrollmentId/priorities`):**
   - Returns `{ enrollmentId, attemptId, reportId, careerTrack, generatedAt, priorities[], unassessedAreas[], unassessedRankingNote, returnToOverview: { stage: "diagnosed", enrollmentId } }`.
   - Guarantee `GET .../report` and `GET .../priorities` return the exact same persisted `priorities[]` and `unassessedRankingNote` from `diagnostic_reports`.

#### Database Changes and Relationships

Reads/writes `diagnostic_reports.priorities` and `diagnostic_reports.unassessed_ranking_note` (created in Phase 01). No new DDL required.

#### API Endpoints

- `[NEW]` `GET /api/v1/diagnose/enrollments/:enrollmentId/priorities` — Retrieve ranked preparation priorities and unassessed ranking note.
- `[EXISTING — UPDATE]` `GET /api/v1/diagnose/enrollments/:enrollmentId/report` — Includes identical `priorities[]` and `unassessedRankingNote` for shared-tab rendering without extra round trips.

#### Request Parameters, Validation and Response Structures

**Response (`200 OK`) — `GET /api/v1/diagnose/enrollments/:enrollmentId/priorities`:**

```json
{
	"success": true,
	"message": "Recommended preparation priorities fetched successfully.",
	"data": {
		"enrollmentId": "e1a2b3c4-0000-4000-8000-000000000010",
		"attemptId": "att-0000-4000-8000-000000000099",
		"reportId": "rep-0000-4000-8000-000000000055",
		"careerTrack": {
			"id": "b7c2e1f0-1234-4a5b-8c9d-0123456789ab",
			"slug": "backend-developer",
			"title": "Backend Developer",
			"packVersion": "1.0.0"
		},
		"generatedAt": "2026-12-19T10:35:04.200Z",
		"priorities": [
			{
				"id": "rec-be-q6",
				"rank": 1,
				"skillNodeId": "00000000-0000-4000-8000-000000000004",
				"areaId": "auth-and-security",
				"title": "Resource ownership & authorization",
				"whatToImprove": "Your answer in question 6 checked user roles but missed verifying that the requested order belongs to the authenticated user.",
				"whyItMatters": "Object-level authorization (preventing IDOR) is a must-have Backend Developer competency evaluated in technical interviews.",
				"practiceNext": "Write an Express middleware check comparing req.user.id with order.userId and trace both 401 and 403 outcomes.",
				"questionNumbers": [6],
				"isMustHave": true
			},
			{
				"id": "rec-be-q9",
				"rank": 2,
				"skillNodeId": "00000000-0000-4000-8000-000000000001",
				"areaId": "nodejs-and-typescript",
				"title": "Node.js concurrency & event loop",
				"whatToImprove": "In question 9, you identified blocking behavior but did not explain offloading CPU-heavy tasks.",
				"whyItMatters": "Understanding single-threaded event loop contention prevents production API timeouts.",
				"practiceNext": "Compare worker threads, background job queues, and non-blocking I/O in a 3-sentence summary with one example.",
				"questionNumbers": [9],
				"isMustHave": true
			}
		],
		"unassessedAreas": [
			{
				"areaId": "postgresql-and-sql",
				"areaTitle": "PostgreSQL & SQL",
				"questionNumbers": [4, 7]
			}
		],
		"unassessedRankingNote": "PostgreSQL & SQL was left out of this ranking because questions 4 and 7 were unanswered."
	}
}
```

#### Authentication and Authorization Requirements

- `requireAuth("learner", "platform_admin")` + `requireEnrollment({ paramName: "enrollmentId", allowAdmin: true })`.

#### Business Rules and State Transitions

- Priorities are ranked `1..N` strictly from **assessed** skills/questions; unassessed areas are never ranked as priorities and are disclosed via `unassessedRankingNote`.
- Top priority (`rank === 1`) aligns with the weakest assessed must-have/primary gap surfaced in Tab 1 (`findings.needsImprovement`) and Tab 2 (`skillMapNodes`).
- Returning to `/learner/career-track` (`GET /api/v1/learner/journey` & `GET /api/v1/enrollments/:id/career-track-overview`) immediately shows `stage: "diagnosed"`, `statusLabel: "Completed"`, `remainingFreeAttempts: 0`, and CTA `"View Results"`.
- Recommendations never imply that paid features (Sprint, Career Quest, Mock Interviews) are unlocked for free learners; free learners see actionable self-study practice suggestions and overview next steps (Doc §5.1).

#### Error Responses and Edge Cases

| HTTP  | Error Code                                                       | Trigger                                 |
| ----- | ---------------------------------------------------------------- | --------------------------------------- |
| `404` | `DIAGNOSTIC_REPORT_NOT_FOUND`                                    | Diagnostic not completed yet.           |
| `409` | `DIAGNOSTIC_ANALYSIS_IN_PROGRESS` / `DIAGNOSTIC_ANALYSIS_FAILED` | Report still processing or failed.      |
| `403` | `ENROLLMENT_ACCESS_DENIED`                                       | Accessing another learner's priorities. |

#### AI Dependencies

Uses validated AI priority candidates from Phase 09, filtered and deterministically ranked server-side against Role Knowledge Pack weights and assessed question evidence; zero AI calls on `GET .../priorities`.

#### Detailed Implementation Checklist

- [ ] Create `src/modules/diagnose/diagnose-priorities.service.ts` implementing deterministic ranking, unassessed area exclusion, `unassessedRankingNote` generation, and legacy string projection.
- [ ] Integrate priority ranker into Phase 09's `diagnose-analysis.service.ts` so `diagnostic_reports.priorities` is saved atomically with the report.
- [ ] Expose `priorities[]` and `unassessedRankingNote` in `diagnose-report.mapper.ts` (`GET .../report`).
- [ ] Add `GET /api/v1/diagnose/enrollments/:enrollmentId/priorities` route and controller.
- [ ] Cross-check consistency across `GET .../report`, `GET .../skill-map`, `GET .../priorities`, and `GET /api/v1/learner/journey`.

#### Testing Requirements

- Verify `rank: 1` corresponds to the lowest-scoring assessed must-have skill and matches `findings.needsImprovement` / `skillMapNodes`.
- Verify an area with all questions skipped NEVER appears in `priorities[]` and ALWAYS generates a clear `unassessedRankingNote`.
- Verify 0-answered submission yields `priorities: []` and the empty-submission ranking notice.
- Verify `GET .../priorities` and `GET .../report` return identical `priorities[]` arrays.

#### Acceptance Criteria

- Tab 3 (`PreparationPrioritiesTab.tsx`) renders directly from backend data with numbered `01`, `02`, `03` priorities, `"Try this"` guidance, and clean navigation back to Initial Skill Map or My Career Track.
- All 3 results tabs (`report`, `skill-map`, `priorities`) are 100% consistent with one another and with `GET /api/v1/scoring/enrollments/:id/progress`.

#### Definition of Done

All checklists complete, tests pass, and `lint:check`, `format:check`, `tsc --noEmit`, `build` pass.

---

### Phase 13 — Backend API Readiness and Validation

#### Objective and Scope

Deliver complete end-to-end automated integration tests, security/ownership isolation verification, concurrency & failure-recovery verification, migration & seed integrity checks, updated Postman collection, and the final frontend-to-backend API contract mapping proving the entire **My Career Track & Free Diagnose** backend is production-structured and ready for frontend integration and subsequent manual Live AI Provider testing.

#### Current Implementation Status

**CREATE** — `package.json` currently has a placeholder `"test"` script (`exit 1`) and zero automated test files. `pathvani.postman_collection.json` reflects pre-Phase-01 Stage 6 endpoints and must be updated.

#### Dependencies and Prerequisites

- **Phases 01 through 12** completed and compiling cleanly.
- Approval check per [AGENTS.md §2–§3](./AGENTS.md): before modifying `package.json` to wire `"test"` or add any test library, ask the user (using Node's built-in `node:test` + `node:assert/strict` + existing `tsx` avoids adding any new npm packages!).

#### Relevant Frontend and Backend Source File Paths

- **Backend (create/modify):**
  - `src/__tests__/my-career-track-journey.test.ts` _(NEW — full E2E learner journey integration suite using `node:test` + `tsx` against Express app / test DB)_
  - `src/__tests__/diagnose-security-concurrency.test.ts` _(NEW — RBAC, IDOR isolation, 1-free-attempt concurrency, draft version conflict, AI failure/retry, production fail-closed AI guard)_
  - `src/__tests__/scoring-diagnostic-integration.test.ts` _(NEW — Score Ledger append-only integrity, `not_assessed` exclusion, `mastered` cap on diagnostic-only evidence, Stage 7/8 backward compatibility)_
  - `pathvani.postman_collection.json` _(update Diagnose, Enrollments, Career Tracks, and add Learner Journey folder)_
  - `package.json` _(only after user approval: wire `"test"` script to run `node:test` via `tsx`)_
- **Frontend (read-only contract verification):**
  - `pathvani-frontend/src/api/clients/career-track.client.ts`
  - `pathvani-frontend/src/api/clients/learner/enrollment.client.ts`
  - `pathvani-frontend/src/api/clients/learner/diagnostic.client.ts`
  - `pathvani-frontend/src/api/clients/learner/journey.client.ts`
  - `pathvani-frontend/src/api/clients/learner/scoring.client.ts`

#### Existing Functionality to Reuse

- `src/app.ts` (Express app exportable without binding a port for clean HTTP integration tests).
- `src/lib/storage/sandbox-storage.adapter.ts` (`sandboxAdapter.clearAll()` for clean test isolation).
- Deterministic dev AI adapter (`AI_PROVIDER=sandbox` under `NODE_ENV=test`).
- Existing seed runners (`foundation.seed.ts`, `career-tracks.seed.ts`, `diagnostic-missions.seed.ts`, `src/utils/seed.ts`).

#### Required Updates and New Implementations

1. **End-to-End Learner Journey Test Suite (`my-career-track-journey.test.ts`):**
   - Full sequential flow with deterministic dev AI adapter (`AI_PROVIDER=sandbox`, `STORAGE_PROVIDER=sandbox`):
     1. Register/verify or authenticate Learner A → `GET /api/v1/learner/journey` returns `stage: "select_track"`, `enrollment: null`.
     2. `GET /api/v1/career-tracks?q=&requireQuery=true` returns `[]`; `?q=backend&requireQuery=true` returns Backend Developer; `?q=nonexistent` returns `[]`.
     3. `POST /api/v1/enrollments` (`careerTrackSlug: "frontend-developer"`) → switch via `PATCH /api/v1/enrollments/:id/career-track` to `"backend-developer"` → verify `stage: "profile"`.
     4. `PATCH .../intake-profile/draft` (partial) → verify `profileCompletedAt === null` → `PUT .../intake-profile` (complete) → verify `intakeDraft === null`, `profileCompletedAt` set, `users.profile` synced, `stage: "cv"`.
     5. `POST .../cv` (valid PDF) → `GET .../cv?includeDownloadUrl=true` → `DELETE .../cv` (verify reverts to `stage: "cv"`) → `POST .../cv` (valid DOCX) → verify `stage: "diagnostic_ready"`.
     6. `GET /api/v1/enrollments/:id/career-track-overview` → verify 6 `assessmentAreas`, 3 deliverables, `remainingFreeAttempts: 1`, `actionType: "start_skill_test"`.
     7. `GET .../session` → verify zero `referenceAnswer` / `requiredConcepts` / `commonMisconceptions` leakage.
     8. `POST .../start` → verify `201`, `stage: "diagnostic_in_progress"`, and track switch now fails with `409 CAREER_TRACK_LOCKED`.
     9. `PATCH .../draft` (answer 7 of 9 questions, leave 2 questions covering 1 area blank, flag 1 question, set `currentIndex: 4`) → reload via `GET .../session` → verify full refresh recovery.
     10. `GET .../review` → verify `answeredCount: 7`, `unansweredCount: 2`, `flaggedCount: 1`.
     11. `POST .../submit` → verify `status: "evaluated"`, `diagnostic_reports.analysis_status === "completed"`, `generatorMode === "dev_deterministic_adapter"`.
     12. Verify `GET .../report`, `GET .../skill-map`, `GET .../priorities`, `GET /api/v1/scoring/enrollments/:id/progress`, `GET /api/v1/scoring/enrollments/:id/ledger`, and `GET /api/v1/learner/journey` (`stage: "diagnosed"`, `remainingFreeAttempts: 0`) are 100% mutually consistent.
2. **Security, Isolation, Concurrency & Failure-Recovery Tests (`diagnose-security-concurrency.test.ts`):**
   - **IDOR Isolation (Doc §12.1):** Learner B gets `403 ENROLLMENT_ACCESS_DENIED` on every enrollment, CV, session, draft, review, submit, retry, report, skill-map, and priorities endpoint belonging to Learner A.
   - **RBAC:** Mentor and Recruiter tokens receive `403 FORBIDDEN` on learner onboarding/diagnose endpoints; unauthenticated requests receive `401 UNAUTHENTICATED`.
   - **Onboarding Gate:** Attempting `GET .../session` or `POST .../start` before Profile or CV completion fails with `403 ONBOARDING_INCOMPLETE`.
   - **1-Free-Diagnostic Learner Quota:** Learner A completes diagnostic on Track 1, creates enrollment on Track 2, completes onboarding on Track 2, calls `POST .../start` → rejected with `403 FREE_DIAGNOSTIC_ENTITLEMENT_EXHAUSTED`.
   - **Post-Submission Immutability:** `PATCH .../draft` after submit returns `409 DIAGNOSTIC_ALREADY_COMPLETED`.
   - **Concurrency:** Parallel `POST .../start`, stale `expectedVersion` on `PATCH .../draft` (`409 DRAFT_VERSION_CONFLICT`), and parallel `POST .../submit` produce zero duplicate attempts, reports, or ledger entries.
   - **AI Failure & Safe Retry:** Inject transient AI error on submit → attempt locks as `submitted`, report marks `failed`, zero ledger rows written → call `POST .../retry-analysis` → succeeds, writes report & assessed ledger rows once, `freeAttemptsUsed` stays `1`, subsequent retry returns `409 ANALYSIS_ALREADY_COMPLETED`.
   - **Production Fail-Closed AI Guard:** Under `NODE_ENV=production` with no API keys (or `AI_PROVIDER=sandbox`), `resolveAiConfig()` throws `503 AI_PROVIDER_NOT_CONFIGURED`.
   - **File Security:** Audio/video upload returns `400 MEDIA_STORAGE_FORBIDDEN`, spoofed magic bytes return `422 INVALID_CV_FILE_CONTENT`, >5 MB returns `413 FILE_TOO_LARGE`.
3. **Database, Seed & Postman Updates:**
   - Run `npm run db:check` and fresh-DB `npm run db:migrate` + all 3 seed scripts (`foundation`, `career-tracks`, `diagnostic-missions`) twice to prove idempotency.
   - Update `pathvani.postman_collection.json` with all new/updated endpoints (`GET /learner/journey`, `GET /enrollments/:id/career-track-overview`, `PATCH /enrollments/:id/career-track`, `PATCH /enrollments/:id/intake-profile/draft`, `PUT /enrollments/:id/intake-profile`, `GET/DELETE /diagnose/enrollments/:id/cv`, `GET .../session`, `GET .../review`, `GET .../analysis-status`, `POST .../retry-analysis`, `GET .../skill-map`, `GET .../priorities`).
4. **Final Frontend-to-Backend Integration Contract Mapping (Hand-off Notes for Frontend):**
   Document exact frontend client updates required when switching `pathvani-frontend` from mock mode (`isMockMode = false`) to live backend REST APIs:
   - `career-track.client.ts`: keep `/api/v1/career-tracks?q=...&requireQuery=true` and `/api/v1/career-tracks/:slug` (now directly supported!).
   - `enrollment.client.ts`: resolve `enrollmentId` from `GET /api/v1/learner/journey`; route track selection to `POST /api/v1/enrollments` (initial) or `PATCH /api/v1/enrollments/:id/career-track` (switch); route draft/save to `PATCH /api/v1/enrollments/:id/intake-profile/draft` and `PUT /api/v1/enrollments/:id/intake-profile`; update `uploadCv` to send `FormData` (`cv` file field) to `POST /api/v1/diagnose/enrollments/:id/cv` and `removeCv` to `DELETE /api/v1/diagnose/enrollments/:id/cv`.
   - `diagnostic.client.ts`: route to `/api/v1/diagnose/enrollments/:id/{session,start,draft,review,submit,analysis-status,retry-analysis,report,skill-map,priorities}`.
   - `journey.client.ts`: `GET /api/v1/learner/journey` works directly!

#### Database Changes and Relationships

None (verification of Phase 01–12 integrity and migrations only).

#### API Endpoints

Validates every `[EXISTING — REUSE]`, `[EXISTING — UPDATE]`, `[EXISTING — EXTEND]`, and `[NEW]` endpoint listed in Section 7.

#### Request Parameters, Validation and Response Structures

Verify every endpoint strictly adheres to the standard envelope `{ success: true, message, data?, meta? }` / `{ success: false, message, error: { code, details? } }` and zero sensitive fields (`passwordHash`, tokens, `referenceAnswer`, raw internal errors) leak in any response.

#### Authentication and Authorization Requirements

Verified across all 4 roles (`learner`, `mentor`, `recruiter`, `platform_admin`) plus unauthenticated callers.

#### Business Rules and State Transitions

Verified against every invariant in Section 1.3 and Section 5.

#### Error Responses and Edge Cases

Every documented HTTP status (`400`, `401`, `403`, `404`, `409`, `413`, `422`, `429`, `502`, `503`) and `UPPER_SNAKE_CASE` error code asserted in automated tests.

#### AI Dependencies

- Tests run cleanly using `AI_PROVIDER=sandbox` (`dev_deterministic_adapter`) under `NODE_ENV=test` with zero paid external API calls.
- Live AI provider connectivity remains explicitly **DEFERRED** to Section 12.

#### Detailed Implementation Checklist

- [ ] Request user approval before modifying `package.json` `"test"` script (per [AGENTS.md §2–§3](./AGENTS.md)).
- [ ] Implement `src/__tests__/my-career-track-journey.test.ts` (full end-to-end journey).
- [ ] Implement `src/__tests__/diagnose-security-concurrency.test.ts` (auth, IDOR, quotas, concurrency, failure/retry, fail-closed production AI guard, CV security).
- [ ] Implement `src/__tests__/scoring-diagnostic-integration.test.ts` (append-only ledger, `not_assessed`, diagnostic `proficient` cap, Stage 7/8 compatibility).
- [ ] Verify clean DB migration (`npm run db:check`, `npm run db:migrate`) and idempotent seeding (`foundation`, `career-tracks`, `diagnostic-missions`).
- [ ] Update `pathvani.postman_collection.json` with complete My Career Track & Free Diagnose folder/requests and test assertions.
- [ ] Document remaining external integration dependencies (Cloudinary production credentials, Redis production instance, SMTP provider, Live AI Provider keys in Section 12).
- [ ] Run final verification gates: `npm run lint:check`, `npm run format:check`, `npx tsc --noEmit`, `npm run build`, and test suite.

#### Testing Requirements

100% pass rate across all 3 automated test suites plus manual Postman collection walkthrough on local PostgreSQL + Redis + Sandbox Storage + Deterministic Dev AI Adapter.

#### Acceptance Criteria

- Every screen from Step 01 (Career Track Search) through Tab 3 (Recommended Preparation Priorities) and returning to My Career Track has verified, tested, contract-compliant backend APIs.
- Zero broken Stage 0–8 features (Auth, Users, Configs, Audit Logs, Batches, Payments, Sprint, Scoring).
- Remaining external dependencies (Cloudinary live, Live AI providers) are clearly isolated behind adapters with fail-closed production guards.

#### Definition of Done

All automated tests pass, Postman collection updated, `db:check` passes, and `lint:check`, `format:check`, `tsc --noEmit`, `build` exit 0 with zero errors.

---

## 11. Phase Progress Tracker

Status below reflects **verified source-code inspection** of `pathvani-backend` (no item is marked completed unless verified directly in code):

| Phase        | Title                                             | Verified Status                           | Audit Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------ | ------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Phase 01** | Database and Domain Foundation                    | **Completed**                             | Additive columns/indexes on `career_tracks`, `skill_nodes`, `enrollments`, and `mission_attempts`; `diagnostic_reports` table, enums, unique indexes, Zod contracts, and relations created; migration `0002_melted_slayback.sql` generated, checked, and applied; `career-tracks.seed.ts` updated and verified idempotent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Phase 02** | Career Track Discovery and Selection              | **Completed**                             | Added `?q=`, `requireQuery`, `selectableOnly`, category/slug search, additive list/detail fields (`title`, `icon`, `level`, `shortDescription`, `assessmentHeadline`, `assessmentAreas[]`), UUID-or-slug detail lookup, admin metadata fields, slug-based enrollment creation with `onboardingState`, and `PATCH /api/v1/enrollments/:id/career-track` pre-diagnostic switching with `409 CAREER_TRACK_LOCKED` enforcement.                                                                                                                                                                                                                                                                                                                                                                            |
| **Phase 03** | Learner Profile Completion                        | **Completed**                             | Added `PATCH /api/v1/enrollments/:id/intake-profile/draft`, `PUT /api/v1/enrollments/:id/intake-profile`, enriched `PATCH /api/v1/enrollments/:id/intake-profile`, case-insensitive skill deduplication, `weeklyHours`→Sprint schedule derivation, `onboardingState.profileCompletedAt`, `users.profile` sync, `profileCompleted` on enriched enrollments, and authoritative `isProfileCompleted` in `diagnose.service.ts`.                                                                                                                                                                                                                                                                                                                                                                            |
| **Phase 04** | CV Upload and Management                          | **Completed**                             | Restricted CV uploads to PDF and DOCX (<= 5 MB) with magic-byte + DOCX ZIP `word/document.xml` validation; enriched `CvAssetJson` (`fileSize`, `mimeType`, `accessMode`, `extractedTextCacheKey`, `extractedTextDigest`); switched Cloudinary uploads to `type: "authenticated"` with legacy-compatible destroy and added short-lived `getSignedDownloadUrl()` on Cloudinary and Sandbox adapters; added zero-dependency pluggable `cv-text-extractor.ts` with PII redaction and Redis TTL cache (`pathvani:cv-text:<enrollmentId>`); added `GET /cv` and `DELETE /cv` endpoints, upload rate limiter, `onboardingState.cvUploadedAt` updates (with pre- vs post-diagnostic delete rules), sanitized `audit_logs`, and reusable `assertOnboardingCompleted` / `getOnboardingCompletionStatus` helpers. |
| **Phase 05** | My Career Track Overview                          | **Not Started (Partial Status Endpoint)** | Minimal `GET .../status` exists; `GET /api/v1/learner/journey`, `GET /api/v1/enrollments/:id/career-track-overview`, learner-level free entitlement resolver, and stage derivation pending.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Phase 06** | Skill Test Configuration and Question Preparation | **Partial — Update Required**             | Unified `quest_missions` (`diagnostic`), `sanitizeChallengesForLearner`, `ragService`, and v1.0.0 seeds exist; `GET .../session`, v2.0.0 written seeds, explicit `skillNodeId`/`areaId`, and `diagnostic_question_set` contract pending.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Phase 07** | Skill Test Execution                              | **Partial — Update Required**             | `POST .../start` and basic `PATCH .../draft` exist; onboarding & learner-quota guards, `flaggedQuestionIds`, `currentIndex`, answer clearing, structured `ResponseMap`, and optimistic `version` lock pending.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Phase 08** | Review and Final Submission                       | **Partial — Update Required**             | `POST .../submit` exists but rejects unanswered questions and lacks atomic pre-AI lock; `GET .../review`, partial-answer acceptance, and idempotent atomic lock pending.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Phase 09** | AI Diagnostic Analysis Architecture               | **Partial — Update Required**             | LangChain AI Gateway, RAG, quota limiter, PII sanitizer, and `diagnostic_skill_gap` v1.0.0 exist; fail-closed production guard, v2.0.0 prompt/schema, `processing`/`completed`/`failed` lifecycle, `analysis-status`, and `retry-analysis` pending.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Phase 10** | AI Skill-Gap Report                               | **Partial — Update Required**             | Legacy `GET .../report` exists; `diagnostic_reports` persistence, 4-quadrant `findings`, `questionFeedback[]`, and `unassessedReportNote` pending.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Phase 11** | Initial Skill Map                                 | **Partial — Update Required**             | Scoring Engine & `score_ledger` exist; diagnostic-only `proficient` status cap in `mastery.service.ts`, 6-node visual `skillMapNodes[]`, `not_assessed` exclusion, and `GET .../skill-map` pending.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Phase 12** | Recommended Preparation Priorities                | **Not Started (Flat Strings Only)**       | Only flat string arrays exist; deterministic evidence-based priority ranker, structured `priorities[]`, `unassessedRankingNote`, and `GET .../priorities` pending.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Phase 13** | Backend API Readiness and Validation              | **Not Started**                           | No automated test suite (`npm test` exits 1); Postman collection requires Phase 01–12 update.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Deferred** | Live AI Provider Integration                      | **DEFERRED**                              | LangChain `initChatModel` wired for `google-genai` and `openai`; API keys unconfigured and live E2E verification intentionally postponed to manual testing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

---

## 12. Deferred Milestone — Live AI Provider Integration

> [!NOTE]
> **Intentionally Deferred:** This milestone will be executed manually **after** Phases 01–13 pass with deterministic development adapters. Do **not** configure API keys, activate live providers, or trigger paid LLM calls during Phases 01–13.

### 12.1 Existing Provider Integration Status

- **Installed Packages (`package.json`):** `langchain` (`^1.6.11`), `@langchain/core` (`^1.5.4`), `@langchain/google-genai` (`^2.3.9`), `@langchain/openai` (`^1.8.8`).
- **Model Factory (`src/lib/ai/ai-model.factory.ts`):** Already wired with `initChatModel(modelName, providerFields)`, supporting:
  - `google-genai` defaults: `fast = gemini-2.5-flash-lite`, `standard = gemini-2.5-flash`, `reasoning = gemini-2.5-pro` (`maxOutputTokens`, `timeout`, `maxRetries: 1`).
  - `openai` defaults: `fast = gpt-4o-mini`, `standard = gpt-4o-mini`, `reasoning = gpt-4o` (`maxTokens`, `timeout`, `maxRetries: 1`, `modelKwargs: { store: false }` per Doc §12.7).
- **Gateway Orchestration (`src/modules/ai-gateway/ai-gateway.service.ts`):** Already wired for `model.withStructuredOutput(definition.outputSchema, { includeRaw: true, name })`, single automatic JSON-repair retry, token/cache metric extraction (`extractTokenUsage`), Redis quota & caching, and sanitized `audit_logs`.
- **Current Blocker:** Live API credentials (`GOOGLE_API_KEY` / `OPENAI_API_KEY`) have not been provisioned, and live model response accuracy/latency/schema adherence have not yet been manually validated.

### 12.2 Required Configuration & Environment Variables

Refer to `.env.example` and `src/config/index.ts` (never commit `.env`):

| Variable                                                           | Purpose                                 | Recommended Live Test / Production Value                                              |
| ------------------------------------------------------------------ | --------------------------------------- | ------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                         | Runtime mode & sandbox guard            | `production` (blocks sandbox) or `development` with explicit live provider            |
| `AI_PROVIDER`                                                      | Primary provider selector               | `google-genai` or `openai` (never `sandbox` in production)                            |
| `GOOGLE_API_KEY`                                                   | Gemini API key (when `google-genai`)    | Provisioned via secure secret manager / local `.env`                                  |
| `OPENAI_API_KEY`                                                   | OpenAI API key (when `openai`)          | Provisioned via secure secret manager / local `.env`                                  |
| `AI_MODEL_FAST` / `AI_MODEL_STANDARD` / `AI_MODEL_REASONING`       | Optional model overrides per tier       | Leave unset for factory defaults or pin vetted model IDs                              |
| `AI_TEMPERATURE`                                                   | Sampling determinism                    | `0.2` (default; keep low for consistent scoring)                                      |
| `AI_TIMEOUT_MS`                                                    | Hard provider timeout                   | `30000`–`60000` ms (tune for reasoning tier latency)                                  |
| `AI_RESPONSE_CACHE_TTL_SECONDS`                                    | Redis cache TTL for cacheable workflows | `3600` (default)                                                                      |
| `LANGSMITH_TRACING` / `LANGSMITH_API_KEY` / `LANGSMITH_REDACT_PII` | Opt-in observability                    | Keep `LANGSMITH_TRACING=false` unless needed; ALWAYS keep `LANGSMITH_REDACT_PII=true` |

### 12.3 Manual Verification Checklist (When Ready for Live Testing)

- [ ] **LangChain Model Initialization:** Verify `GET /api/v1/ai-gateway/status` (as `platform_admin`) reports `isSandbox: false`, `generatorMode: "live_ai"`, expected `provider`, and tier models without throwing initialization errors.
- [ ] **Role Knowledge Pack Retrieval Verification:** Run `POST /api/v1/ai-gateway/rag-preview` for `backend-developer` and `frontend-developer`; confirm retrieved `packId`, `packVersion`, 4-level `scoringGuide`, skill hierarchy, and token count stay within `maxContextTokens` (1800).
- [ ] **Real Diagnostic Evaluation (`diagnostic_skill_gap` v2.0.0):** Submit 3 test cases against the live model:
  1. Strong comprehensive answers (9/9) → confirm valid `diagnosticSkillGapV2OutputSchema`, accurate per-question scores, `proficient` cap (never `mastered`), and grounded findings citing real question numbers.
  2. Mixed/weak + terse answers with 2 skipped questions → confirm skipped questions are excluded from grading, unassessed area stays `not_assessed` with zero ledger rows, communication finding stays constructive and strictly observable (zero emotion/personality inference), and ranked priorities match weakest assessed must-have skills.
  3. Technically valid alternative phrasing (semantic equivalence check, Doc §8 Feature 4.6) → confirm model grades accuracy fairly rather than demanding verbatim keyword matches.
- [ ] **Real Question Generation Contract (`diagnostic_question_set`):** Trigger admin test preview for a Career Track; verify generated questions conform to `diagnosticQuestionSetOutputSchema`, align to Role Knowledge Pack concepts, avoid verbatim copying, and save strictly as `reviewStatus: "draft"`.
- [ ] **Structured Output & Schema Repair:** Confirm `withStructuredOutput` parses cleanly on first attempt and logs accurate `inputTokens`, `outputTokens`, `cachedInputTokens`, and `latencyMs` in `audit_logs` (`category: 'ai_gateway'`).
- [ ] **Failure Handling, Timeouts & Quota Monitoring:** Test low `AI_TIMEOUT_MS` (e.g., `1000` ms) to confirm `diagnostic_reports` transitions cleanly to `failed` while preserving `mission_attempts.status = 'submitted'`, then restore timeout and confirm `POST .../retry-analysis` recovers without consuming another free attempt. Confirm `GET /api/v1/ai-gateway/usage` increments hourly/daily counters accurately and enforces `429 AI_USAGE_LIMIT_EXCEEDED`.
- [ ] **Privacy & Data-Training Compliance (Doc §12.7):** Confirm provider API tier/account settings explicitly disable training on API inputs/outputs, `modelKwargs.store = false` (OpenAI), and `audit_logs` contain zero raw CV text, emails, phone numbers, or JWTs.
- [ ] **Production Sandbox Lockout Verification:** Boot app with `NODE_ENV=production` and `AI_PROVIDER=sandbox` (and with `AI_PROVIDER=auto` + empty API keys); confirm every AI evaluation fails closed with `503 AI_PROVIDER_NOT_CONFIGURED` and NEVER returns deterministic development mock data.

---

## 13. Final Backend Readiness Checklist

Before declaring the **My Career Track & Free Diagnose** backend complete and ready for frontend integration:

### Functional & Domain Completeness

- [ ] Search-first Career Track discovery works with empty initial state (`requireQuery=true`), pagination, empty results, category/name/slug search, and UUID/slug detail lookup.
- [ ] Learner Profile Step 02 supports all 4 UI fields (`educationalBackground`, `technicalSkills`, `previousTraining`, `experience`), debounced draft autosave, validation, `profileCompletedAt`, and `users.profile` synchronization.
- [ ] CV management supports PDF/DOCX upload (`multipart/form-data`), magic-byte validation, `fileSize`/`mimeType` metadata, private authenticated storage + short-lived signed download URLs, replacement, deletion, mandatory `expiresAt`, and `cleanupExpiredCvAssets()`.
- [ ] My Career Track Overview & `GET /api/v1/learner/journey` drive every onboarding and diagnostic stage authoritatively from PostgreSQL.
- [ ] Skill Test session serves version-pinned, role-specific questions with zero leakage of reference answers, required concepts, misconceptions, hints, or rubrics.
- [ ] Skill Test execution supports written answers, answer clearing, autosave, Skip, Flag for review, Question Navigator resume, Save & Exit, and optimistic concurrency locking.
- [ ] Review & Submission supports partial/unanswered submissions, atomic post-submission immutability, idempotency, and learner-level 1-free-diagnostic enforcement.
- [ ] AI Diagnostic Analysis supports `processing`/`completed`/`failed` states, safe retry without consuming another attempt, unassessed question exclusion, Zod validation, and deterministic development-only testing.
- [ ] Skill-Gap Report (4 findings + answer-specific evidence), Initial Skill Map (6-node visual tree + full hierarchy + `proficient` diagnostic cap + append-only `score_ledger`), and Recommended Preparation Priorities (ranked, excluding unassessed areas) are persisted immutably and mutually consistent.

### Security, Integrity & Non-Regression

- [ ] User-level data isolation (IDOR checks) verified across all endpoints (Doc §12.1).
- [ ] Production fail-closed guard verified: development mock AI adapter cannot run in `NODE_ENV=production`.
- [ ] Zero audio/video upload allowed (`400 MEDIA_STORAGE_FORBIDDEN`); zero emotion/facial/personality inference in prompts or schemas (Doc §12.2, §12.4).
- [ ] Score Ledger remains strictly append-only; no `UPDATE` or `DELETE` on `score_ledger`.
- [ ] Existing Stage 0–8 modules (`auth`, `user`, `configuration`, `audit-log`, `career-track`, `batch`, `enrollment`, `scoring`, `payment`, `sprint`) remain fully operational with zero breaking response changes.

### Engineering Quality Gates

- [ ] `npm run db:check` passes; `npm run db:migrate` applies cleanly on fresh and populated databases.
- [ ] Seed scripts (`foundation.seed.ts`, `career-tracks.seed.ts`, `diagnostic-missions.seed.ts`) are idempotent.
- [ ] `pathvani.postman_collection.json` updated with all new/updated endpoints.
- [ ] All automated integration & unit test suites pass.
- [ ] `npm run lint:check` passes with 0 errors.
- [ ] `npm run format:check` passes with 0 diffs.
- [ ] `npx tsc --noEmit` passes with 0 errors.
- [ ] `npm run build` succeeds cleanly.
