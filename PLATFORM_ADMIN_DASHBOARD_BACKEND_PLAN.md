# Platform Admin Dashboard Backend Implementation Plan

> **For agentic workers:** Executed inline via TDD (`superpowers:test-driven-development` + `superpowers:executing-plans` + `superpowers:verification-before-completion`).

**Goal:** Deliver the complete, production-grade Platform Admin Dashboard backend REST API suite across all eight administrative screens of Pathvani while preserving existing contracts, single-tenant architecture, append-only scoring/financial ledgers, and user-level data isolation.

**Architecture:** We reuse and extend existing domain modules (`user`, `batch`, `enrollment`, `career-track`, `career-quest`, `interview`, `sprint`, `payment`, `scoring`, `configuration`, `audit-log`) and introduce a cohesive `src/modules/admin/` aggregation and governance module mounted at `/api/v1/admin` for cross-cutting administrative screens (Overview, Users/Mentors governance, Batch Analytics, Squad & Interview Monitoring, Content & Question Bank governance, Centralized Reviews/Fraud/Credential Revocation, Financial Analytics & Mentor Payouts, and Settings/Notifications). All routes strictly enforce `requireAuth("platform_admin")`, Zod 4 request validation at the route boundary, transactional consistency, and non-PII `audit_logs` entries.

**Tech Stack:** Node.js, Express 5, TypeScript 7 (`strict`, `noUncheckedIndexedAccess`, ESM `.js` imports), PostgreSQL (`pg`) + Drizzle ORM (`drizzle-kit`), Zod 4, Node native test runner (`tsx --test`). Zero new npm dependencies required.

**Spec Authority:** `AGENTS.md` and `pathvani-project-document.md` (Doc §1–§16, excluding Recruiter/Job Portal/separate Batch Admin/Leaderboard per scope boundaries).

---

## 1. Global Constraints & Domain Invariants

1. **Single-Tenant Platform Admin Scope (Doc §1, §6.3, §8 Feature 1):** Pathvani itself is the centralized institution. Exclude Recruiter Company verification, Job Posting approval, separate Batch Admin role, and public Leaderboards from new endpoints while keeping existing enum values intact for backward compatibility.
2. **Backend Authorization & Validation (Doc §5.1, §12.1, §12.7):** Every admin endpoint requires `requireAuth("platform_admin")` and strict Zod validation (`validateRequest`) on `params`, `query`, and `body`. Never trust client-supplied `actorUserId` or `role`.
3. **Privacy & Non-Recording Invariants (Doc §6.7, §12.1, §12.2, §12.4):**
   - No interview audio/video recordings exist or may be referenced.
   - Learner `privateObserverNotes` (`peer_room_participants`) and candidate-only `privateDeliveryFeedback` (`scorecards`) are **never** exposed in admin monitoring payloads.
   - Never return password hashes, verification/invite token hashes, raw secrets, or sensitive gateway credentials.
   - Never use emotion recognition, facial analysis, or personality inference.
4. **Append-Only Ledgers & Historical Traceability (Doc §7.15, §10.2, §10.5):**
   - `score_ledger`, `xp_events`, `audit_logs`, `practice_credit_ledger`, and `scorecards` are append-only (enforced by PostgreSQL triggers).
   - Scorecard disputes/corrections append superseding `scorecards` (`supersedes_id`) + `scorecard_correction` ledger rows and trigger `recalculateEnrollmentScoring`.
   - Approved/archived Role Knowledge Packs (`role_knowledge_packs`) are immutable (`409 PACK_IMMUTABLE`); updates publish new versions.
   - Configuration updates (`configurations`) publish new incremented versions (`version + 1`) and deactivate prior active rows atomically.
   - Readiness Passports (`readiness_passports`) are revoked (`status = 'revoked'`), never deleted.
5. **Preserved Core Workflows:**
   - Automatic role-based open Batch placement on 3-Month Pass settlement (`placeEnrollmentInOpenBatch`) remains untouched.
   - Manual learner reassignment (`assignEnrollmentToBatch`) enforces active paid pass, matching Career Track, target capacity, clears `squadId` across Batches, and self-heals `full`/`open` Batch status.
   - Extended pauses suspend Freshness decay and exclude planned Consistency days without extending `passExpiresAt`; pass extensions run through `extendEnrollmentSubscription`.

---

## 2. Gap Analysis (Existing vs. Required Across 8 Screens)

| Screen | Existing Reusable Capabilities | Identified Gaps to Implement |
| --- | --- | --- |
| **1. Overview** | Underlying tables (`users`, `enrollments`, `batches`, `mock_interviews`, `peer_interview_rooms`, `review_requests`, `payments`, `background_job_runs`) | Dedicated Overview endpoints: Dashboard KPI summary, active learners by Career Track, Asia/Dhaka enrollment & pass conversion trends, today's peer + pro interviews, pending review counts/preview, and actionable administrative attention items (near-full batches, expiring mentor calibrations, risk-held payments, failed AI analyses/jobs, uncalibrated mentors). |
| **2. Users** | `GET /api/v1/users`, `POST /api/v1/users` (provision mentor/admin), `PATCH /api/v1/users/:id/status`, `PUT /api/v1/interviews/admin/mentors/:userId/profile`, `POST /api/v1/interviews/admin/mentors/:userId/calibration` | Admin learner 360° detail & progress view; dedicated Mentor directory & detail view (combining `users.mentorProfile`, `mentor_profiles`, slots, calibration scorecards, interview counts); Mentor screening/verification decision workflow (`pending`/`in_review`/`approved`/`rejected`/`suspended` + linked `mentor_screening` review requests); Mentor/Admin invite resend & token rotation; Admin account directory & forced session revocation. |
| **3. Batches** | `GET/POST /api/v1/batches`, `GET/PATCH /api/v1/batches/:id`, `PATCH /api/v1/enrollments/:id/batch` | Paginated/filterable Batch membership & capacity API; Batch progress analytics; Batch Skill-Gap Heatmap (aggregated skill mastery statuses & average scores across enrolled learners); Batch Career Quest progress (mission completions, checkpoint pass rates, XP, active streaks); Readiness Score & Pre-Mentor distribution histograms; Learners Requiring Support detector (low consistency, stalled readiness, failed checkpoints, overdue reviews, low practice credits). |
| **4. Interviews** | `POST /api/v1/interviews/admin/rooms` (bulk peer rooms), `POST /api/v1/interviews/admin/interviews/:interviewId/issue-redo` (pro redo) | Admin Squad Room CRUD (`squads` table: create, list by batch, update status/capacity, view squad members); Scheduled Peer Room list/detail/cancel; Room participants & attendance view; Room turn schedule inspection; Live/historical Peer Interview monitoring & Peer Participation analytics; Professional Interview admin list/detail & redo support for both peer makeup offers and pro interviews; Mentor Capacity & Utilization planner (Doc §9.6: `Eligible Learners × Weekly Frequency × 10 min` vs. open/booked mentor slots). |
| **5. Tracks & Content** | `GET/POST/PATCH /api/v1/career-tracks`, `POST/PATCH/DELETE .../skill-nodes`, `GET/POST/PATCH .../packs`, `rkp-markdown.parser.ts` + `rkp-ingestion.service.ts`, `GET/POST/PATCH /api/v1/career-quest/admin/missions*` | Dedicated Chapter & Checkpoint management view/toggle; Single RKP detail with chunk counts & provenance; HTTP endpoints for RKP Markdown dry-run validation and atomic versioned RKP import; Question Bank management API (`role_knowledge_chunks` where `section_type = 'interview_question'` — list/filter/search, create, versioned update/archive in draft packs); Scoring Guide inspection & draft-pack update API; AI Content single mission detail & generation queue inspection. |
| **6. Reviews** | `POST /api/v1/interviews/admin/disputes/:reviewRequestId/resolve`, `GET/POST /api/v1/sprints/admin/extended-pauses*`, `POST /api/v1/payments/:id/risk-review` | Centralized Review Queue API across all non-recruitment review types (`mentor_screening`, `score_dispute`, `extended_pause`, `subscription_extension`, `technical_issue`, `content_moderation`, `fraud_investigation`, `user_report`, `payment_risk_review`); Technical Issue review & resolution (`interview_issue_reports` -> dismiss, review, or issue pro redo / peer makeup offer); Content Moderation review API (flag/archive/approve missions or chunks); Fraud Investigation API (automated anti-collusion signals: reciprocal high peer ratings, partner-cap hits, risk-held payments + case creation/resolution + Readiness Passport revocation); Review Evidence & Decision History API (linking review requests, audit logs, superseding scorecards, and ledger corrections). |
| **7. Payments & Passes** | `GET /api/v1/payments`, `GET /api/v1/payments/:id`, `POST /api/v1/payments/:id/verify`, `POST /api/v1/payments/admin/reconcile-pending`, `POST /api/v1/payments/:id/risk-review`, `POST /api/v1/payments/:id/refund`, `POST /api/v1/payments/enrollments/:enrollmentId/extend`, `POST /api/v1/payments/admin/sync-expired-passes` | Financial Summary KPIs (gross pass revenue, refunds, mentor payouts, net revenue in poisha & BDT, active passes, pending/risk-held counts); Revenue Analytics time-series & provider breakdown (`bkash`, `nagad`, `card`, `sslcommerz`, `manual_sandbox`); Admin Subscriptions & Passes directory (filter by active/expiring/expired, batch, track); Centralized Refunds queue API; Dedicated Subscription Pricing read/publish API (wrapping versioned `subscription_plans`); Mentor Compensation & Staged Payout API (versioned `mentor_compensation` rate config, unsettled completed mentor interviews calculation, and transactional `mentor_payout` payment settlement). |
| **8. Settings** | `GET /api/v1/configurations/active`, `GET/POST /api/v1/configurations`, `GET /api/v1/audit-logs` | Domain-focused Settings endpoints for Scoring Configuration (`scoring_weights`, `freshness_rules`), Eligibility & Unlock Thresholds (`unlock_thresholds`), Preparation & Interview Rules (`pause_limits`, `practice_credits`, `career_quest_rules`, `xp_caps`, `ai_limits`, `mentor_compensation`), Configuration Version History & diff metadata, Role & Permission Matrix + Admin Role governance API, Enhanced Audit Logs filtering/summary, and persisted Administrative Notifications API (`admin_notifications` table: list, unread count, mark read/dismiss, and rule-based alert sync). |

---

## 3. Database Changes & PostgreSQL Design

Following `postgresql-table-design` and `AGENTS.md`:
- **No destructive DDL.** All changes are additive and generated via `npm run db:generate`.
- **Enum Extensions:**
  1. `config_type`: add `"mentor_compensation"` and `"admin_notification_rules"`.
  2. `review_request_type`: add `"technical_issue"`, `"content_moderation"`, and `"fraud_investigation"`.
- **New Table: `admin_notifications` (`src/db/schema/governance.ts`):**
  - `id`: `uuid` PK (`defaultRandom()`)
  - `recipient_user_id`: `uuid` nullable FK -> `users.id` (`ON DELETE CASCADE`) — `NULL` means broadcast to all `platform_admin` users; set UUID targets a specific admin.
  - `severity`: `pgEnum("admin_notification_severity", ["info", "warning", "critical"])` (`NOT NULL`, default `"info"`)
  - `category`: `varchar("category", { length: 64 })` (`NOT NULL`) — e.g., `"review_queue"`, `"batch_capacity"`, `"mentor_calibration"`, `"payment_risk"`, `"fraud_alert"`, `"system_health"`
  - `title`: `varchar("title", { length: 200 })` (`NOT NULL`)
  - `message`: `text("message")` (`NOT NULL`)
  - `target_type`: `varchar("target_type", { length: 64 })`
  - `target_id`: `uuid("target_id")`
  - `dedupe_key`: `varchar("dedupe_key", { length: 160 })` (unique nullable index with `WHERE dedupe_key IS NOT NULL` for idempotent alert generation)
  - `metadata`: `jsonb("metadata")` (`NOT NULL`, default `'{}'::jsonb`)
  - `is_read`: `boolean("is_read")` (`NOT NULL`, default `false`)
  - `read_at`: `timestamp("read_at", { withTimezone: true })`
  - `read_by_user_id`: `uuid("read_by_user_id")` FK -> `users.id` (`ON DELETE SET NULL`)
  - `created_at`, `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - **Indexes:**
    - `admin_notifications_dedupe_key_unique` unique partial index on `(dedupe_key) WHERE dedupe_key IS NOT NULL`
    - `admin_notifications_read_severity_created_idx` on `(is_read, severity, created_at)`
    - `admin_notifications_recipient_read_idx` on `(recipient_user_id, is_read)`
    - `admin_notifications_target_idx` on `(target_type, target_id)`
    - `admin_notifications_read_by_idx` on `(read_by_user_id)` (FK index!)

---

## 4. Finalized API Inventory (Reused, Extended & Newly Implemented)

All endpoints return the standard Pathvani envelope (`{ success, message, data, meta? }` / `{ success: false, message, error: { code, details? } }`) and enforce `requireAuth("platform_admin")` on administrative routes.

### Screen 1: Overview (`/api/v1/admin/overview/*`)
- **NEW** `GET /api/v1/admin/overview/summary` — Dashboard Summary API (total/active learners, active 3-Month Passes, active batches, calibrated mentors, today's interviews, open review queue total, 30-day revenue BDT/poisha, issued Readiness Passports).
- **NEW** `GET /api/v1/admin/overview/active-learners-by-track` — Active Learners by Career Track API (free vs. paid_pass vs. expired enrollments, average Pre-Mentor & Readiness Scores, mock interview unlock count per Career Track).
- **NEW** `GET /api/v1/admin/overview/enrollment-trends` — Enrollment Trends API (Asia/Dhaka daily/weekly bucketed new enrollments, diagnostic completions, and paid pass activations over configurable `days` window).
- **NEW** `GET /api/v1/admin/overview/todays-interviews` — Today's Interviews API (Asia/Dhaka today's scheduled/live/completed Peer Interview Rooms and Professional Mock Interviews with attendance & status summary).
- **NEW** `GET /api/v1/admin/overview/pending-reviews` — Pending Reviews API (counts by `requestType` + oldest/highest-priority open items excluding out-of-scope recruitment items by default).
- **NEW** `GET /api/v1/admin/overview/attention-items` — Administrative Attention Items API (batches >= 85% capacity, mentors with expiring/expired calibration within 14 days, risk-held payments, open technical failure reports, failed diagnostic/mission generations).

### Screen 2: Users (`/api/v1/users/*` + `/api/v1/admin/users/*` + `/api/v1/admin/mentors/*`)
- **REUSED** `GET /api/v1/users` — Paginated User Management list (`role`, `status`, `search`).
- **REUSED** `POST /api/v1/users` — Provision Mentor / Platform Admin account with email invite link (`mustChangePassword: true`).
- **REUSED** `PATCH /api/v1/users/:id/status` — Suspend / reactivate / soft-delete user with last-admin protection & session revocation.
- **NEW** `GET /api/v1/admin/users/:userId` — Detailed User & Account Profile API (includes enrollments, audit summary, session revocation state).
- **NEW** `GET /api/v1/admin/users/:userId/learner-progress` — Learner Details and Progress API (enrollments, diagnostic status/summary, Readiness & Pre-Mentor breakdown, Skill Map summary, Sprint consistency/pause state, Peer & Mentor interview counts, Passport status).
- **NEW** `GET /api/v1/admin/mentors` — Mentor Management Directory API (filter by `screeningStatus`, `calibrationStatus`, `careerTrackId`, `isActive`, `search`; merges `users` + `mentor_profiles` + slot & completed interview counts).
- **NEW** `GET /api/v1/admin/mentors/:userId` — Mentor Detail API (profile, screening state, calibration history scorecards, upcoming availability slots, completed interview metrics, payout summary).
- **REUSED** `PUT /api/v1/interviews/admin/mentors/:userId/profile` — Upsert Mentor specialization tracks, weekly capacity & profile (also aliased/delegated cleanly).
- **NEW** `PATCH /api/v1/admin/mentors/:userId/screening` — Mentor Screening and Verification API (update `screeningStatus` across `pending` | `in_review` | `approved` | `rejected` | `suspended`, sync `mentor_profiles.isActive`, resolve any open `mentor_screening` review request, write audit log).
- **REUSED** `POST /api/v1/interviews/admin/mentors/:userId/calibration` — Record Mentor Calibration scorecard & validity window; **NEW** `GET /api/v1/admin/mentors/:userId/calibrations` — List mentor calibration history.
- **NEW** `POST /api/v1/admin/users/:userId/resend-invite` — Mentor / Admin Invitation Resend API (rotates `inviteTokenHash` & 7-day `inviteExpiresAt` for `pending_invite` accounts and sends templated invite email).
- **NEW** `GET /api/v1/admin/admins` & `POST /api/v1/admin/users/:userId/revoke-sessions` — Admin Account and Access Management API (list Platform Admin accounts with activity metadata; force-revoke active JWT/refresh sessions for any user except self-lockout).

### Screen 3: Batches (`/api/v1/batches/*` + `/api/v1/enrollments/:id/batch` + `/api/v1/admin/batches/*`)
- **REUSED** `GET /api/v1/batches`, `POST /api/v1/batches`, `GET /api/v1/batches/:id`, `PATCH /api/v1/batches/:id` — Batch Management API.
- **REUSED** `PATCH /api/v1/enrollments/:id/batch` — Learner Reassignment API (`batchId` manual move or `autoPlace: true` automatic role-based placement).
- **NEW** `GET /api/v1/admin/batches/:batchId/members` — Batch Membership and Capacity API (paginated, searchable, sortable member roster with squad assignment, pass expiry, Pre-Mentor/Readiness scores, streak, practice credits, and capacity utilization summary).
- **NEW** `GET /api/v1/admin/batches/:batchId/analytics/progress` — Batch Progress Analytics API (onboarding & diagnostic completion rate, active Sprint rate, average Mastery/Consistency/Peer/Mentor scores, gate unlock funnel).
- **NEW** `GET /api/v1/admin/batches/:batchId/analytics/skill-gap-heatmap` — Skill-Gap Heatmap API (matrix of Career Track root Skills & Chapters vs. Batch learner counts across `not_assessed`, `needs_improvement`, `developing`, `proficient`, `mastered` + mean mastery & must-have flag counts).
- **NEW** `GET /api/v1/admin/batches/:batchId/analytics/career-quest` — Career Quest Progress API (missions completed, independent vs. assisted ratio, Chapter Checkpoint pass rates per chapter, Daily Quest participation, Targeted Review backlog).
- **NEW** `GET /api/v1/admin/batches/:batchId/analytics/readiness-distribution` — Readiness Distribution API (bucketed histograms for Pre-Mentor Score 0–60 and Readiness Score 0–100 relative to active `unlock_thresholds` 51/60, 90/100, 95/100).
- **NEW** `GET /api/v1/admin/batches/:batchId/learners-requiring-support` — Learners Requiring Support API (identifies at-risk learners with explicit reason codes: `LOW_STREAK_INACTIVE`, `CHECKPOINT_REPEATED_FAILURE`, `OVERDUE_REVIEWS`, `LOW_PRACTICE_CREDITS`, `PRE_MENTOR_STALLED`, `PASS_EXPIRING_SOON`).

### Screen 4: Interviews (`/api/v1/interviews/admin/*` + `/api/v1/admin/interviews/*`)
- **NEW** `GET /api/v1/admin/interviews/squads`, `POST /api/v1/admin/interviews/squads`, `GET /api/v1/admin/interviews/squads/:squadId`, `PATCH /api/v1/admin/interviews/squads/:squadId` — Squad Room Management API (Admin-created <=6-member Discord-style Squads per Batch, member roster, capacity/status management).
- **REUSED** `POST /api/v1/interviews/admin/rooms` — Bulk Room Scheduling API (creates scheduled 6-seat peer rooms with RKP question banks); **NEW** `POST /api/v1/admin/interviews/peer-rooms/bulk-schedule` (enhanced bulk scheduler supporting multi-squad/time-grid expansion + audit logging).
- **NEW** `GET /api/v1/admin/interviews/peer-rooms` & `PATCH /api/v1/admin/interviews/peer-rooms/:roomId` — Peer Interview Monitoring & Room Management API (filter by batch, squad, track, status, date range; cancel unused/open rooms safely).
- **NEW** `GET /api/v1/admin/interviews/peer-rooms/:roomId/participants` — Room Participants and Attendance API (seat numbers, lobby readiness, live connection status, heartbeats, deliberate leaves, makeup offers — strictly excluding `privateObserverNotes`).
- **NEW** `GET /api/v1/admin/interviews/peer-rooms/:roomId/turns` — Interview Turn Schedule API (revision history, turn pairings, completion timestamps, scored vs. unscored fallback status, scorecard submission flags — excluding live answer keys for in-progress rooms if needed or showing metadata safely).
- **NEW** `GET /api/v1/admin/interviews/professional` & `GET /api/v1/admin/interviews/professional/:interviewId` — Professional Interview Management API (paginated bookings/sessions across mentors & tracks, attendance timestamps, scorecard summary excluding `privateDeliveryFeedback`).
- **REUSED** `POST /api/v1/interviews/admin/interviews/:interviewId/issue-redo` & **NEW** `POST /api/v1/admin/interviews/technical-issues/:issueReportId/redo` — Technical Failure and Redo API (handles both Professional Mock Interview `tech_failure_redo` quota release and Peer Interview `peer_makeup_offers` issuance + `interview_issue_reports` status update).
- **NEW** `GET /api/v1/admin/interviews/analytics/peer-participation` — Peer Participation Analytics API (completion rate, no-show/absence rate, role-swap balance, unscored fallback rate, practice credit health, AI feedback quality average).
- **NEW** `GET /api/v1/admin/interviews/analytics/mentor-capacity` — Mentor Capacity and Utilization API (implements Doc §9.6 formula: `eligibleLearners × maxProInterviewsPerWeek × interviewDurationMinutes` required minutes vs. active calibrated mentors' `weeklyCapacity` and open/booked `mentor_availability_slots` per Career Track).

### Screen 5: Tracks & Content (`/api/v1/career-tracks/*` + `/api/v1/career-quest/admin/*` + `/api/v1/admin/content/*`)
- **REUSED** `GET/POST/PATCH /api/v1/career-tracks` & `GET /api/v1/career-tracks/:id` — Career Track Management API.
- **REUSED** `POST/PATCH/DELETE /api/v1/career-tracks/:trackId/skill-nodes*` — Curriculum and Skill Hierarchy API.
- **NEW** `GET /api/v1/admin/content/tracks/:trackId/chapters` & `PATCH /api/v1/admin/content/tracks/:trackId/chapters/:topicNodeId/checkpoint` — Chapter and Checkpoint Management API (lists all `topic` chapters with linked missions, checkpoint mission counts, `isCheckpointRequired` status, and updates checkpoint requirements/thresholds).
- **REUSED** `GET/POST/PATCH /api/v1/career-tracks/:trackId/packs*` & **NEW** `GET /api/v1/admin/content/packs/:packId` — Role Knowledge Pack Management API (includes chunk breakdown by `sectionType`, token totals, skill weights, must-have skills, provenance).
- **NEW** `POST /api/v1/admin/content/packs/validate` & `POST /api/v1/admin/content/packs/import` — Knowledge Pack Import, Validation and Versioning API (validates raw RKP Markdown structure, scoring guide, skills/concepts/questions/provenance without writing on `validate`, and atomically ingests versioned pack via `ingestParsedRoleKnowledgePack` + audit log on `import`, enforcing `409 PACK_IMMUTABLE` on approved versions).
- **NEW** `GET /api/v1/admin/content/questions`, `POST /api/v1/admin/content/packs/:packId/questions`, `PATCH /api/v1/admin/content/packs/:packId/questions/:chunkId` — Question Bank Management API (manages `interview_question` chunks in `role_knowledge_chunks` with skill/concept/difficulty/roleRelevance/reviewStatus filtering; mutations strictly restricted to `draft`/`reviewed` packs to preserve `approved` pack immutability).
- **NEW** `GET /api/v1/admin/content/tracks/:trackId/scoring-guide` & `PUT /api/v1/admin/content/packs/:packId/scoring-guide` — Scoring Guide Management API (inspects active track Scoring Guide & updates 4-level rubric/criteria weights on mutable draft packs).
- **REUSED** `GET /api/v1/career-quest/admin/missions`, `POST /api/v1/career-quest/admin/missions/generate`, `PATCH /api/v1/career-quest/admin/missions/:missionId/review` & **NEW** `GET /api/v1/admin/content/missions/:missionId` + `GET /api/v1/admin/content/mission-generations` — AI Content Review and Publication API.

### Screen 6: Reviews (`/api/v1/admin/reviews/*` + `/api/v1/admin/passports/*`)
- **NEW** `GET /api/v1/admin/reviews` — Centralized Review Queue API (paginated, filterable by `requestType`, `status`, `assignedAdminId`, `submittedByUserId`, `search`; excludes `job_approval`, `recruiter_verification`, `job_report` unless explicitly queried, keeping focus on in-scope admin operations).
- **NEW** `PATCH /api/v1/admin/reviews/:reviewRequestId/assign` — Claim or assign a review ticket (`in_review`, `assignedAdminId`).
- **REUSED** `POST /api/v1/interviews/admin/disputes/:reviewRequestId/resolve` — Interview Dispute Resolution API (dismiss or append superseding Scorecard + Score Ledger correction).
- **NEW** `GET /api/v1/admin/reviews/technical-issues` & `POST /api/v1/admin/reviews/technical-issues/:issueReportId/resolve` — Technical Issue Review API (reviews `interview_issue_reports`, syncs linked `review_requests`, optionally issues pro redo or peer makeup offer).
- **REUSED** `GET /api/v1/sprints/admin/extended-pauses` & `POST /api/v1/sprints/admin/extended-pauses/:reviewRequestId/review` — Extended Pause Approval API.
- **NEW** `POST /api/v1/admin/reviews/content-moderation` & `POST /api/v1/admin/reviews/content-moderation/:reviewRequestId/resolve` — Content Moderation API (flags/moderates `quest_mission` or `role_knowledge_chunk` items, archiving invalid/flagged content and logging moderation decisions).
- **NEW** `GET /api/v1/admin/reviews/fraud-alerts`, `POST /api/v1/admin/reviews/fraud-investigations`, `POST /api/v1/admin/reviews/fraud-investigations/:reviewRequestId/resolve` — Fraud Investigation API (detects reciprocal high peer scorecards >= 90 between repeated pairs, same-partner cap collisions, and risk-held payments; resolves investigations with account suspension, practice credit adjustment, or Readiness Passport revocation).
- **NEW** `GET /api/v1/admin/passports` & `POST /api/v1/admin/passports/:passportId/revoke` — Credential Revocation API (lists issued Readiness Passports and revokes invalid/fraudulent Passports with mandatory `revocationReason` and `credential_revocation` audit log, never deleting rows per Doc §8.4).
- **NEW** `GET /api/v1/admin/reviews/:reviewRequestId` — Review Evidence and Decision History API (returns full review ticket, submitter/target entity snapshot, linked scorecards/corrections/pauses/payments, and chronological `audit_logs` decision trail).

### Screen 7: Payments & Passes (`/api/v1/payments/*` + `/api/v1/admin/payments/*`)
- **NEW** `GET /api/v1/admin/payments/financial-summary` — Financial Summary API (gross pass sales, total refunds, mentor payouts, net revenue in poisha & BDT, active/expired passes, pending & risk-held payment counts).
- **NEW** `GET /api/v1/admin/payments/revenue-analytics` — Revenue Analytics API (Asia/Dhaka daily/monthly time series of pass purchases, refunds, mentor payouts, and breakdown by payment provider & Career Track).
- **REUSED** `GET /api/v1/payments` & `GET /api/v1/payments/:id` — Transaction Management API.
- **REUSED** `POST /api/v1/payments/:id/verify`, `POST /api/v1/payments/admin/reconcile-pending`, `POST /api/v1/payments/:id/risk-review` — Payment Verification and Reconciliation API.
- **NEW** `GET /api/v1/admin/payments/subscriptions` — Subscription and Pass Management API (paginated paid/expired enrollments with remaining days, pro interviews used vs. 13 cap, batch assignment, extension history); **REUSED** `POST /api/v1/payments/enrollments/:enrollmentId/extend` & `POST /api/v1/payments/admin/sync-expired-passes`.
- **NEW** `GET /api/v1/admin/payments/refunds` — Refund Queue API (lists pending/approved/rejected refund requests with pro-interview cutoff eligibility metadata); **REUSED** `POST /api/v1/payments/:id/refund`.
- **NEW** `GET /api/v1/admin/payments/subscription-pricing` & `PUT /api/v1/admin/payments/subscription-pricing` — Subscription Pricing API (reads & publishes versioned `subscription_plans` configuration globally or per Career Track).
- **NEW** `GET /api/v1/admin/payments/mentor-payouts/summary`, `GET /api/v1/admin/payments/mentor-payouts`, `POST /api/v1/admin/payments/mentor-payouts` — Mentor Compensation and Payout API (calculates earned compensation in BDT poisha per completed qualifying professional Mock Interview using versioned `mentor_compensation` config + quality incentives, prevents double-paying settled interviews via metadata/audit linkage, and records staged `mentor_payout` transactions in `payments`).

### Screen 8: Settings (`/api/v1/configurations/*` + `/api/v1/audit-logs` + `/api/v1/admin/settings/*`)
- **NEW** `GET /api/v1/admin/settings/scoring` & `PUT /api/v1/admin/settings/scoring` — Scoring Configuration API (manages versioned `scoring_weights` 45/15/40 or 60/0/40 and `freshness_rules`).
- **NEW** `GET /api/v1/admin/settings/thresholds` & `PUT /api/v1/admin/settings/thresholds` — Eligibility and Unlock Threshold API (manages versioned `unlock_thresholds`: 51/60 Pre-Mentor, checkpoints requirement, 3 qualifying interviews, 95/90 Verified Jobs thresholds, Passport validity).
- **NEW** `GET /api/v1/admin/settings/rules` & `PUT /api/v1/admin/settings/rules` — Preparation and Interview Rules API (manages versioned `pause_limits`, `practice_credits`, `career_quest_rules`, `xp_caps`, `ai_limits`, `mentor_compensation`).
- **REUSED** `GET /api/v1/configurations` & **NEW** `GET /api/v1/admin/settings/version-history` — Configuration Version History API (enriched with creator name/email, active status, scope, and version lineage).
- **NEW** `GET /api/v1/admin/settings/roles-permissions` — Role and Permission Management API (returns canonical RBAC capability matrix for `learner`, `mentor`, `platform_admin`, `recruiter`, active user counts per role, and admin account governance summary).
- **REUSED** `GET /api/v1/audit-logs` & **NEW** `GET /api/v1/admin/settings/audit-logs/summary` — Audit Logs API (category counts, recent sensitive security/score_correction/credential_revocation actions).
- **NEW** `GET /api/v1/admin/settings/notifications`, `POST /api/v1/admin/settings/notifications/sync`, `PATCH /api/v1/admin/settings/notifications/:notificationId/read`, `POST /api/v1/admin/settings/notifications/read-all` — Administrative Notifications API (persisted operational alerts in `admin_notifications` with idempotent sync from live platform attention conditions + versioned `admin_notification_rules` thresholds).

---

## 5. Module Ownership & File Structure

```text
src/
├── db/
│   ├── schema/
│   │   ├── governance.ts                 # Extend reviewRequestTypeEnum + add adminNotifications table
│   │   └── scoring.ts                    # Extend configTypeEnum (mentor_compensation, admin_notification_rules)
│   └── relations.ts                      # Add adminNotificationsRelations
├── modules/
│   ├── configuration/
│   │   └── configuration.validation.ts   # Add mentorCompensation & adminNotificationRules schemas + defaults
│   └── admin/
│       ├── admin.routes.ts               # Mounts all 8 screen routers under /api/v1/admin (all requireAuth("platform_admin"))
│       ├── admin.validation.ts           # Shared & per-screen strict Zod 4 schemas
│       ├── admin.controller.ts           # Thin Express 5 HTTP controllers using sendResponse
│       ├── admin-overview.service.ts     # Screen 1: Overview aggregations & attention items
│       ├── admin-users.service.ts        # Screen 2: Learner progress 360, Mentor screening/directory, Invites, Admin access
│       ├── admin-batches.service.ts      # Screen 3: Members/capacity, Progress, Skill-Gap Heatmap, Quest, Distribution, At-Risk
│       ├── admin-interviews.service.ts   # Screen 4: Squad CRUD, Peer monitoring, Pro management, Redos, Peer & Mentor capacity analytics
│       ├── admin-content.service.ts      # Screen 5: Chapters/checkpoints, RKP validate/import, Question Bank CRUD, Scoring Guides
│       ├── admin-reviews.service.ts      # Screen 6: Unified review queue, Tech issues, Moderation, Fraud detection, Passport revocation
│       ├── admin-payments.service.ts     # Screen 7: Financial summary, Revenue trends, Subscriptions, Refunds queue, Pricing, Mentor payouts
│       └── admin-settings.service.ts     # Screen 8: Domain config facades, Version history, RBAC matrix, Audit summary, Admin notifications
└── __tests__/
    ├── admin-overview-users.test.ts      # Unit + HTTP security/validation tests for Screens 1 & 2
    ├── admin-batches-interviews.test.ts  # Unit + HTTP tests for Screens 3 & 4 (heatmap, distribution, mentor capacity, support rules)
    ├── admin-content-reviews.test.ts     # Unit + HTTP tests for Screens 5 & 6 (RKP validate, question bank immutability, fraud signals, passport revocation)
    └── admin-payments-settings.test.ts   # Unit + HTTP tests for Screens 7 & 8 (financial math, mentor payout idempotency, settings versioning, notifications)
```

---

## 6. Review Focus & Critical Edge Cases Covered by Tests

1. **Non-Admin & Unauthenticated Isolation:** Every `/api/v1/admin/*` route must reject unauthenticated requests with `401` and `learner`/`mentor`/`recruiter` tokens with `403 FORBIDDEN`.
2. **Privacy Strip on Admin Interview & Scorecard Views:** Admin inspection of Peer Room participants and Professional/Peer Scorecards must never leak `privateObserverNotes` or `privateDeliveryFeedback`.
3. **Immutability of Approved Role Knowledge Packs & Append-Only Ledgers:** Creating or editing Question Bank chunks or Scoring Guides on an `approved` or `archived` pack must fail with `409 PACK_IMMUTABLE`; Readiness Passports must transition to `revoked` (never `DELETE`), and Score Ledger / Scorecards must never be mutated in place.
4. **Mentor Payout Double-Settlement Prevention:** Settling mentor compensation for completed qualifying `mock_interviews` must deterministically exclude interviews already covered by a `pending` or `completed` `mentor_payout` transaction and reject zero-interview payout requests with `409 NO_ELIGIBLE_INTERVIEWS_FOR_PAYOUT`.
5. **Mentor Capacity Formula & Batch Support Heuristics:** Mentor capacity planning must follow Doc §9.6 (`eligibleLearners * weeklyInterviews * durationMinutes`) without division-by-zero when zero mentors are calibrated, and Batch Skill-Gap Heatmap / Readiness Distribution must handle empty batches and unassessed skills cleanly without treating `not_assessed` as `0%` weakness.

---

## 7. Testing & Verification Strategy

1. **Strict TDD Cycle:** For each phase, write unit tests (pure calculation helpers, domain invariants, Zod boundary schemas) and HTTP security/route tests first, watch them fail (`RED`), implement minimal clean service/controller/route logic (`GREEN`), and refactor cleanly.
2. **Graceful Offline + DB-Backed Execution:** Follow `src/__tests__/helpers/test-env.ts` conventions—unit tests and HTTP 401/validation boundary tests run unconditionally offline, while DB-dependent integration tests probe `probeTestDatabase()` and execute against `_test` PostgreSQL databases when available.
3. **Mandatory Final Gates (in order per `AGENTS.md`):**
   - `npm run db:check`
   - `npm run lint:check`
   - `npm run format:check`
   - `npx tsc --noEmit`
   - `npm run build`
   - `npm test`
