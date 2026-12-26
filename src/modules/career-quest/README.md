# Feature 4 — Learn and Practice: Career Quest Backend Documentation & Frontend Integration Handoff

Production backend implementation for **Feature 4 (Career Quest)** in Pathvani (`src/modules/career-quest/`).

---

## 1. Architecture Overview

Career Quest is implemented as a cohesive feature module under `src/modules/career-quest/` extending Pathvani's existing Express 5, TypeScript 7, Drizzle ORM (PostgreSQL), Redis, LangChain + AI Gateway, Scoring, and Sprint infrastructure without duplicating any scoring, mastery, or sprint systems.

### Module Structure

| File                              | Responsibility                                                                                                                                                                                                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `career-quest.routes.ts`          | Express router mounted at `/api/v1/career-quest` with JWT auth, enrollment ownership isolation, paid-pass / read-only expiry gating, Zod request validation, and rate limiting.                                                                                    |
| `career-quest.controller.ts`      | Thin HTTP handlers delegating to services and emitting standard `{ success, message, data, meta }` envelopes via `sendResponse`.                                                                                                                                   |
| `career-quest.validation.ts`      | Strict Zod 4 schemas for params, query filters, pagination, and discriminated challenge responses (`single_choice`, `multiple_choice`, `text`, `code_response`).                                                                                                   |
| `career-quest.config.ts`          | Loads active versioned configuration bundles (`career_quest_rules`, `xp_caps`, `ai_limits`, `scoring_weights`, `unlock_thresholds`, `freshness_rules`) with safe defaults.                                                                                         |
| `career-quest.types.ts`           | Shared TypeScript DTO contracts across all 8 screens and 5 Mission Player stages.                                                                                                                                                                                  |
| `career-quest-serializer.ts`      | Learner-safe serializer stripping all protected answer keys (`correctOptionId`, `correctOptionIds`, `referenceAnswer`, `conceptCriteria`, `requiredConcepts`, unrevealed `hint`/`workedExample`, `simplerPractice.correctOptionId`/`explanation`, `retryVariant`). |
| `career-quest-validator.ts`       | Semantic and business-rule validator beyond Zod (option integrity, `maxPoints` normalization to 100, Jaccard prompt deduplication, verified RKP provenance URL filtering, non-technical/shaming/emotion-inference rejection).                                      |
| `career-quest-ai.service.ts`      | Controlled multi-step AI workflow orchestrator using `aiGatewayService` + scoped DB-only `ragService`, supporting sync & async (`202 Accepted`) generation, bounded repair retries, equivalent retry variant generation, and hybrid deterministic + AI evaluation. |
| `career-quest-attempt.service.ts` | Unified Quest Mission Engine serving `standard`, `chapter_checkpoint`, `daily_quest`, and `review` missions across all 5 player stages (`brief -> discover -> challenge -> feedback -> summary`).                                                                  |
| `career-quest-catalog.service.ts` | Dynamic, career-track-agnostic builders for Overview, searchable/paginated Mission Catalog, Skill Detail + History, Chapter Detail, enriched Skill Map, and Career Road + Achievements.                                                                            |
| `career-quest-daily.service.ts`   | Race-safe, batch-scoped Asia/Dhaka Daily Quest resolver/generator and answer-free shareable result card builder.                                                                                                                                                   |
| `career-quest-review.service.ts`  | Targeted Review Queue engine syncing diagnostic, mission, checkpoint, skill freshness, and peer/mentor scorecard weaknesses with configurable spaced repetition and `enrollments.skillMap` dual-sync.                                                              |
| `career-quest-xp.service.ts`      | Append-only `xp_events` award engine enforcing idempotency, daily XP cap, per-mission repeat caps, single Daily Quest XP/day, and Career Road level calculation (strictly separate from `score_ledger`).                                                           |
| `career-quest-admin.service.ts`   | Platform Admin mission inspection, generation, and review/approval workflow with immutable `audit_logs`.                                                                                                                                                           |

---

## 2. Database Schema & Migration Changes

Migration: **`drizzle/0006_stale_doctor_strange.sql`** (additive only; zero destructive DDL).

### Extended Existing Tables

- `configurations` (`config_type` enum): Added `"career_quest_rules"` storing versioned pass thresholds, spaced-repetition intervals (`[1, 3, 7, 14, 30]`), consecutive mastery passes (`3`), `autoApproveValidatedRkpMissions`, challenge count defaults, and 6 Career Road milestones.
- `quest_missions`: Added `chapter_node_id`, `concept_node_id`, `prerequisite_chapter_node_id`, `sort_order`, `estimated_minutes`, `pass_threshold`, `restricts_assistance_during_attempt`, `pack_version`, `scoring_guide_ref`, `prompt_version`, `ai_provider`, `ai_model`, `validation_status`, `generated_by_user_id`, `reviewed_by_user_id`, `reviewed_at`, `review_note`, `generation_metadata`, plus chapter/concept indexes and a track-scoped Daily Quest partial unique index (`quest_missions_daily_track_date_unique`).
- `mission_attempts`: Added `pack_version`, `content_version`, `scoring_config_id`, `parent_attempt_id`, `retry_challenge_overrides`, `used_simpler_practice`, `is_equivalent_retry`, `assistance_events`, `xp_cap_note`, `submission_idempotency_key`, plus partial unique index `mission_attempts_enrollment_idem_unique`.

### New Tables

1. `mission_generations`: Tracks sync/async AI mission generation lifecycle (`queued -> planning -> retrieving -> generating -> validating -> completed | failed`), RKP provenance (`pack_id`, `pack_version`, `retrieved_chunk_refs`), `validation_report`, error diagnostics, and `idempotency_key`.
2. `targeted_review_items`: Persistent spaced-repetition review queue per `(enrollment_id, concept_node_id)` / `(enrollment_id, skill_node_id)` with `source`, `priority`, `reason`, `status` (`due | upcoming | completed`), `scheduled_for`, `interval_days`, `consecutive_passes`, and `history[]`.
3. `xp_events`: Immutable append-only XP reward ledger strictly separated from `score_ledger`, enforcing `UNIQUE(idempotency_key)` and `UNIQUE(enrollment_id, attempt_id)`.

---

## 3. Access Control & Subscription Matrix

Every learner endpoint enforces JWT authentication (`requireAuth`), enrollment ownership (`requireEnrollment`, returning `403 ENROLLMENT_ACCESS_DENIED` on cross-user access), and tier rules:

| Access Group                                                                                                                                           | Free Tier (`accessTier = "free"`)                     | Active 3-Month Pass               | Expired 3-Month Pass                                  | Platform Admin |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | --------------------------------- | ----------------------------------------------------- | -------------- |
| Skill Map & Career Road (`GET .../skill-map`, `GET .../career-road`)                                                                                   | `200 OK` (read-only preview, `canStartOrEdit: false`) | `200 OK` (`canStartOrEdit: true`) | `200 OK` (read-only history, `canStartOrEdit: false`) | `200 OK`       |
| Career Quest Read Endpoints (`overview`, `missions`, `skills`, `chapters`, `daily-quest`, `review-queue`, `attempts`, `generations`)                   | `403 PAID_PASS_REQUIRED`                              | `200 OK` (`canStartOrEdit: true`) | `200 OK` (read-only preserved history per Doc §7.17)  | `200 OK`       |
| Career Quest Write Endpoints (`generate`, `attempts`, `draft`, `assistance`, `simpler-practice/check`, `evaluate`, `submit`, `review-queue/:id/start`) | `403 PAID_PASS_REQUIRED`                              | `200` / `201` / `202`             | `403 PASS_EXPIRED`                                    | Learner-only   |
| Admin Content Endpoints (`/admin/missions*`)                                                                                                           | `403`                                                 | `403`                             | `403`                                                 | `200` / `201`  |

---

## 4. Complete API Endpoint Inventory

Base path: `/api/v1/career-quest` (plus additive filter on `/api/v1/scoring`).

### Learner Read Endpoints

| Method | Path                                                            | Query / Params                                                                                                                                      | Purpose                                                                                                                                                                                                 |
| ------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/enrollments/:enrollmentId/overview`                           | —                                                                                                                                                   | Personalized Career Quest dashboard (Screen 1): track, progress, continue/recommended mission, today's Sprint tasks, Daily Quest, due reviews, skills, Career Road, streak, achievements, unlock gates. |
| `GET`  | `/enrollments/:enrollmentId/missions`                           | `page`, `limit`, `search`, `skillNodeId`, `chapterNodeId`, `missionType`, `difficulty`, `status` (`all\|available\|in_progress\|completed\|locked`) | Paginated, searchable mission catalog.                                                                                                                                                                  |
| `GET`  | `/enrollments/:enrollmentId/skills/:skillRef`                   | `skillRef` (UUID or slug)                                                                                                                           | Skill Detail (Screen 2): mastery, freshness, skill switcher (`availableSkills`), chapters, missions, checkpoints, due reviews.                                                                          |
| `GET`  | `/enrollments/:enrollmentId/skills/:skillRef/history`           | `page`, `limit`                                                                                                                                     | Skill-specific `score_ledger` evidence & `mission_attempts` history.                                                                                                                                    |
| `GET`  | `/enrollments/:enrollmentId/chapters/:chapterId`                | —                                                                                                                                                   | Chapter Detail (Screen 3): concepts, missions, checkpoint availability & weekly quota, lock state, due reviews.                                                                                         |
| `GET`  | `/enrollments/:enrollmentId/missions/:missionId`                | —                                                                                                                                                   | Unified Mission Player session: learner-safe Brief, Discover, answer-stripped Challenges, active/latest attempt, history, lock state, checkpoint quota, next mission.                                   |
| `GET`  | `/enrollments/:enrollmentId/attempts/:attemptId`                | —                                                                                                                                                   | Specific attempt detail, saved draft, revealed assistance, and finalized Mission Summary.                                                                                                               |
| `GET`  | `/enrollments/:enrollmentId/daily-quest`                        | —                                                                                                                                                   | Today's Asia/Dhaka Batch-scoped (or track fallback) Daily Quest and completion status.                                                                                                                  |
| `GET`  | `/enrollments/:enrollmentId/daily-quest/share-card`             | —                                                                                                                                                   | Answer-free shareable Daily Quest result card (`409 DAILY_QUEST_NOT_COMPLETED` before completion).                                                                                                      |
| `GET`  | `/enrollments/:enrollmentId/review-queue`                       | `page`, `limit`, `status` (`all\|due\|upcoming\|completed`), `source`, `skillNodeId`                                                                | Targeted Review Queue (Screen 4): synced weak concepts across diagnostics, missions, checkpoints, freshness, and interviews.                                                                            |
| `GET`  | `/enrollments/:enrollmentId/review-queue/:reviewItemId/history` | —                                                                                                                                                   | Spaced-repetition review history for a single review item.                                                                                                                                              |
| `GET`  | `/enrollments/:enrollmentId/generations/:generationId`          | —                                                                                                                                                   | Poll status of sync/async AI mission generation (`queued\|planning\|retrieving\|generating\|validating\|completed\|failed`).                                                                            |
| `GET`  | `/enrollments/:enrollmentId/skill-map`                          | `status`, `search`                                                                                                                                  | Enriched Skill Map (Screen 7) reusing `scoringService.getEnrollmentProgress`, adding weak/unassessed concepts, freshness status, mission counts, and recommended missions.                              |
| `GET`  | `/enrollments/:enrollmentId/career-road`                        | —                                                                                                                                                   | Career Road & Achievements (Screen 8): XP total, daily cap, milestones, `xp_events`, 7-day strip, permanent achievements.                                                                               |
| `GET`  | `/api/v1/scoring/enrollments/:enrollmentId/ledger` _(additive)_ | `eligibility` (`all\|eligible\|assisted_or_info`), `eventType`, `skillNodeId`, `from`, `to`, `page`, `limit`                                        | Existing append-only Score Ledger extended with `eligibility` filter & `isMasteryEligible` flag (Screen 6).                                                                                             |

### Learner Action / Mutation Endpoints

| Method  | Path                                                                              | Request Body / Headers                                                                                                                                                | Status                                        | Purpose                                                                                                                                                                              |
| ------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST`  | `/enrollments/:enrollmentId/missions/generate`                                    | `{ skillNodeId?, chapterNodeId?, conceptNodeId?, missionType?, difficulty?, challengeCount?, idempotencyKey?, forceNew?, async? }`, optional `Idempotency-Key` header | `200` (reused) / `201` (sync) / `202` (async) | Generate RKP-grounded mission via AI Gateway + semantic validator.                                                                                                                   |
| `POST`  | `/enrollments/:enrollmentId/missions/:missionId/attempts`                         | `{ mode: "start_or_resume" \| "equivalent_retry", parentAttemptId? }`                                                                                                 | `200` (resumed) / `201` (new)                 | Start/resume attempt or launch an Equivalent Retry with freshly generated challenge variants.                                                                                        |
| `PATCH` | `/enrollments/:enrollmentId/attempts/:attemptId/draft`                            | `{ expectedVersion?, currentStage?, currentQuestionIndex?, responses?, flaggedQuestionIds?, savedState? }`                                                            | `200`                                         | Autosave / Save & Exit with optimistic concurrency (`409 ATTEMPT_VERSION_CONFLICT`) and immutability protection (`409 CHALLENGE_ALREADY_EVALUATED`).                                 |
| `POST`  | `/enrollments/:enrollmentId/attempts/:attemptId/assistance`                       | `{ type: "back_to_discover" \| "hint" \| "review" \| "worked_example" \| "simpler_practice", challengeId? }`                                                          | `200`                                         | Record Need Help action, permanently mark `isIndependent = false` for learning assistance, and return revealed hint/example/answer-stripped warm-up. Blocked (`403`) on Checkpoints. |
| `POST`  | `/enrollments/:enrollmentId/attempts/:attemptId/simpler-practice/check`           | `{ challengeId, selectedOptionId }`                                                                                                                                   | `200`                                         | Server-side check of simpler practice warm-up so `correctOptionId` never leaks.                                                                                                      |
| `POST`  | `/enrollments/:enrollmentId/attempts/:attemptId/challenges/:challengeId/evaluate` | `{ response: ChallengeResponsePayload }`                                                                                                                              | `200`                                         | Mid-mission challenge submission & Immediate Feedback (locks challenge response idempotently).                                                                                       |
| `POST`  | `/enrollments/:enrollmentId/attempts/:attemptId/submit`                           | `{ responses?, elapsedSeconds?, idempotencyKey? }`, optional `Idempotency-Key` header                                                                                 | `200`                                         | Transactional idempotent finalization: Score Ledger, Freshness restore, XP award, Review Queue update, Sprint sync, Readiness & Achievements recalculation, and Mission Summary.     |
| `POST`  | `/enrollments/:enrollmentId/review-queue/:reviewItemId/start`                     | —                                                                                                                                                                     | `200` / `201`                                 | Resolve/generate Targeted Review mission for a queued concept and open an attempt.                                                                                                   |

### Platform Admin Endpoints

| Method  | Path                                | Request Body / Query                                                                                                               | Purpose                                                                                         |
| ------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `GET`   | `/admin/missions`                   | `page`, `limit`, `careerTrackId`, `missionType`, `reviewStatus`, `validationStatus`                                                | Paginated admin mission review queue with full RKP metadata & validation reports.               |
| `POST`  | `/admin/missions/generate`          | `{ careerTrackId, skillNodeId?, chapterNodeId?, conceptNodeId?, missionType?, difficulty?, challengeCount?, approveImmediately? }` | Admin-triggered RKP mission generation (audit-logged).                                          |
| `PATCH` | `/admin/missions/:missionId/review` | `{ reviewStatus: "reviewed" \| "approved" \| "archived", reviewNote? }`                                                            | Approve/review/archive generated missions (rejects approving failed validations; audit-logged). |

---

## 5. Discriminated Challenge Response Formats

All challenge submissions (`evaluate` and `submit`) strictly validate against `challengeResponsePayloadSchema`:

```json
// 1. Single Choice
{ "mode": "single_choice", "selectedOptionId": "a" }

// 2. Multiple Choice
{ "mode": "multiple_choice", "selectedOptionIds": ["a", "b"] }

// 3. Free-Text Technical Reasoning
{ "mode": "text", "answerText": "Fit preprocessing scalers strictly inside each training fold..." }

// 4. Static Code Analysis / Debugging (never executed server-side)
{
  "mode": "code_response",
  "code": "const pipe = make_pipeline(StandardScaler(), model);",
  "explanation": "Prevents validation fold statistics from leaking into training."
}
```

### Example: Finalize Attempt (`POST .../attempts/:attemptId/submit`) Response

```json
{
	"success": true,
	"message": "Mission attempt submitted",
	"data": {
		"attempt": {
			"id": "uuid",
			"attemptNumber": 1,
			"status": "evaluated",
			"currentStage": "summary",
			"isIndependent": true,
			"isScoringEligible": true,
			"score": 88.5,
			"passed": true,
			"xpAwarded": 50,
			"xpCapNote": null,
			"evaluation": {
				"score": 88.5,
				"passed": true,
				"technicalAccuracyLabel": "Strong understanding",
				"evidenceStatusLabel": "Counts toward Mastery & Readiness Score",
				"perChallenge": []
			}
		},
		"scoring": {
			"recordedToScoreLedger": true,
			"scoreLedgerEntryId": "uuid",
			"freshnessRestored": false,
			"masteryDelta": {
				"before": 52,
				"after": 71.2,
				"overallBefore": 44,
				"overallAfter": 49.6
			},
			"readinessDelta": {
				"before": 32.1,
				"after": 36.4,
				"preMentorBefore": 32.1,
				"preMentorAfter": 36.4,
				"mockInterviewUnlocked": false,
				"newlyUnlockedMockInterview": false
			}
		},
		"xp": {
			"awarded": 50,
			"baseXp": 50,
			"capApplied": false,
			"capReason": null,
			"xpTotal": 200,
			"dailyXpEarned": 50,
			"dailyXpCap": 300,
			"levelBefore": 2,
			"levelAfter": 2
		},
		"achievements": { "newlyEarned": [], "totalEarned": 2 },
		"chapterProgress": {
			"chapterNodeId": "uuid",
			"completedMissions": 2,
			"totalMissions": 3,
			"checkpointAvailable": true,
			"checkpointPassed": false,
			"chapterCompleted": false
		},
		"sprintSync": {
			"synced": true,
			"calendarDate": "2026-12-26",
			"isActiveDay": true,
			"newlyQualifiedActiveDay": true,
			"currentStreak": 3,
			"longestStreak": 5
		},
		"reviewUpdates": [],
		"nextRecommendedMission": { "id": "uuid", "title": "..." }
	}
}
```

---

## 6. Mission Lifecycle & State Transitions

```mermaid
stateDiagram-v2
    [*] --> brief: POST /missions/:id/attempts (start_or_resume)
    [*] --> challenge: POST /missions/:id/attempts (equivalent_retry)
    brief --> discover: PATCH /attempts/:id/draft
    discover --> challenge: PATCH /attempts/:id/draft
    challenge --> discover: POST /attempts/:id/assistance (back_to_discover)
    challenge --> challenge: POST /attempts/:id/assistance (hint / worked_example / simpler_practice)
    challenge --> feedback: POST /attempts/:id/challenges/:challengeId/evaluate
    feedback --> challenge: PATCH /attempts/:id/draft (next challenge)
    challenge --> summary: POST /attempts/:id/submit
    feedback --> summary: POST /attempts/:id/submit
    summary --> [*]
```

---

## 7. AI Generation & Evaluation Architecture

Registered in `src/modules/ai-gateway/prompts/registry.ts` (all version `1.0.0`, PII-sanitized, prompt-injection isolated via `<learner_response>` tags, bounded 3-attempt exponential backoff + AbortSignal timeout):

1. `career_quest_discover` (`tier: "standard"`, `cacheable: true`): Generates `Mission Brief` + `Discover the Concept` grounded in scoped `role_knowledge_chunks` (`concept_record`, `workplace_task`, `common_misconceptions`) and verified `pack.provenance`.
2. `career_quest_challenges` (`tier: "reasoning"`, `cacheable: false`): Generates original multi-format challenges avoiding `excludedPrompts`, grounded in `interview_question`, `workplace_task`, `assessment_fixture`, and `scoring_guide`.
3. `career_quest_retry_variant` (`tier: "standard"`, `cacheable: false`): Generates equivalent retry challenges testing the exact same learning objective and `requiredConcepts` with fresh prompts/scenarios/options.
4. `career_quest_evaluate_challenge` (`tier: "standard"`, `cacheable: false`): Evaluates `text` and `code_response` submissions statically against Reference Answer + Concept Criteria + Scoring Guide, accepting technically valid alternative explanations. Never fabricates passing results on AI provider errors (`502 AI_OUTPUT_VALIDATION_FAILED`).

---

## 8. Stable Error Codes

| HTTP  | Error Code                                                                                                                                                                                                 | Trigger                                                                                          |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `401` | `UNAUTHENTICATED`                                                                                                                                                                                          | Missing or invalid JWT access token.                                                             |
| `403` | `ENROLLMENT_ACCESS_DENIED`                                                                                                                                                                                 | Attempted access to another learner's enrollment.                                                |
| `403` | `PAID_PASS_REQUIRED`                                                                                                                                                                                       | Free-tier learner accessing Career Quest endpoints.                                              |
| `403` | `PASS_EXPIRED`                                                                                                                                                                                             | Expired paid-pass learner attempting any Career Quest mutation.                                  |
| `403` | `MISSION_LOCKED`                                                                                                                                                                                           | Prerequisite Chapter Checkpoint or chapter standard mission not yet completed.                   |
| `403` | `ASSISTANCE_RESTRICTED_FOR_CHECKPOINT`                                                                                                                                                                     | Requesting hint/worked example/simpler practice/review during a Chapter Checkpoint.              |
| `403` | `MISSION_TRACK_MISMATCH`                                                                                                                                                                                   | Accessing a mission belonging to a different Career Track.                                       |
| `404` | `MISSION_NOT_FOUND` / `ATTEMPT_NOT_FOUND` / `CHALLENGE_NOT_FOUND` / `CHAPTER_NODE_NOT_FOUND` / `SKILL_NODE_NOT_FOUND` / `REVIEW_ITEM_NOT_FOUND` / `MISSION_GENERATION_NOT_FOUND` / `DAILY_QUEST_NOT_FOUND` | Missing resource or cross-enrollment attempt/generation lookup.                                  |
| `409` | `ATTEMPT_ALREADY_FINALIZED`                                                                                                                                                                                | Editing, requesting assistance, or evaluating an already-submitted attempt.                      |
| `409` | `ATTEMPT_VERSION_CONFLICT`                                                                                                                                                                                 | Stale `expectedVersion` during concurrent multi-tab autosave.                                    |
| `409` | `CHALLENGE_ALREADY_EVALUATED`                                                                                                                                                                              | Attempting to overwrite an already-evaluated challenge via draft save.                           |
| `409` | `DAILY_QUEST_NOT_COMPLETED`                                                                                                                                                                                | Requesting Daily Quest share card before completing today's Daily Quest.                         |
| `409` | `ACTIVITY_REQUIRES_OWNING_MODULE`                                                                                                                                                                          | Attempting to forge a Career Quest Sprint task directly via `POST /api/v1/sprints/.../activity`. |
| `422` | `VALIDATION_ERROR` / `CHALLENGE_RESPONSE_MODE_MISMATCH` / `INCOMPLETE_MISSION_RESPONSES` / `INVALID_CHOICE_OPTION` / `MISSION_VALIDATION_FAILED` / `CANNOT_APPROVE_INVALID_MISSION`                        | Input or semantic validation failure.                                                            |
| `429` | `CHECKPOINT_WEEKLY_LIMIT_REACHED`                                                                                                                                                                          | Exceeded `ai_limits.checkpointMaxAttemptsPerWeek` on a Chapter Checkpoint.                       |
| `502` | `AI_OUTPUT_VALIDATION_FAILED` / `RETRY_VARIANT_VALIDATION_FAILED`                                                                                                                                          | Live AI provider timeout or invalid structured output after bounded retries.                     |

---

## 9. Screen-to-API Coverage Matrix (Frontend Integration Handoff)

| #   | Frontend Screen / Component (`pathvani-frontend`)                                                                                                           | Existing Dummy Source                                               | Live Backend Endpoint(s)                                                                                                                                                                                                                                                                                                                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `CareerQuestOverviewScreen` (`ContinueLearningCard`, `LearningPathSection`, `DailyQuestCard`, `TargetedReviewCard`, `CareerRoadCard`)                       | `career-quest.handler.ts` (`GET /api/v1/career-quest`)              | `GET /api/v1/career-quest/enrollments/:enrollmentId/overview`, `GET .../daily-quest`, `GET .../daily-quest/share-card`                                                                                                                                                                                                                                 |
| 2   | `SkillDetailScreen` (`SkillPathwayChapterList`, `SkillProgressSidebar`)                                                                                     | `career-quest.handler.ts` (`GET /api/v1/career-quest/skills/:slug`) | `GET /api/v1/career-quest/enrollments/:enrollmentId/skills/:skillRef`, `GET .../skills/:skillRef/history`                                                                                                                                                                                                                                              |
| 3   | `ChapterDetailScreen`                                                                                                                                       | `career-quest.handler.ts` (`GET /api/v1/career-quest/chapters/:id`) | `GET /api/v1/career-quest/enrollments/:enrollmentId/chapters/:chapterId`, `POST .../missions/generate`                                                                                                                                                                                                                                                 |
| 4   | `ReviewQueueScreen`                                                                                                                                         | `career-quest.handler.ts` (`GET /api/v1/career-quest/review-queue`) | `GET /api/v1/career-quest/enrollments/:enrollmentId/review-queue`, `POST .../review-queue/:reviewItemId/start`, `GET .../review-queue/:reviewItemId/history`                                                                                                                                                                                           |
| 5   | `QuestMissionPlayer` (`MissionBriefStage`, `MissionDiscoverStage`, `MissionChallengeStage`, `MissionFeedbackStage`, `MissionSummaryStage`, `NeedHelpSheet`) | `career-quest.handler.ts` + `mission-evaluator.ts`                  | `GET .../missions/:missionId`, `POST .../missions/:missionId/attempts`, `PATCH .../attempts/:attemptId/draft`, `POST .../attempts/:attemptId/assistance`, `POST .../attempts/:attemptId/simpler-practice/check`, `POST .../attempts/:attemptId/challenges/:challengeId/evaluate`, `POST .../attempts/:attemptId/submit`, `GET .../attempts/:attemptId` |
| 6   | `ReadinessScreen` & `ScoreLedgerScreen`                                                                                                                     | `scoring.handler.ts`                                                | `GET /api/v1/scoring/enrollments/:enrollmentId/readiness`, `GET /api/v1/scoring/enrollments/:enrollmentId/ledger?eligibility=...`                                                                                                                                                                                                                      |
| 7   | `SkillMapScreen` (`SkillMapCanvas`, `SkillMapInspector`)                                                                                                    | `scoring.handler.ts` (`GET /api/v1/scoring/skill-map`)              | `GET /api/v1/career-quest/enrollments/:enrollmentId/skill-map?status=...&search=...` (or `/api/v1/scoring/enrollments/:enrollmentId/progress`)                                                                                                                                                                                                         |
| 8   | `AchievementsScreen` & `CareerRoadCard`                                                                                                                     | `scoring.handler.ts` (`GET /api/v1/scoring/achievements`)           | `GET /api/v1/career-quest/enrollments/:enrollmentId/career-road`                                                                                                                                                                                                                                                                                       |

---

## 10. Identified Frontend Gaps & Integration Notes (For Next Phase)

No files inside `pathvani-frontend` were modified during this task. During read-only inspection, the following integration adjustments were identified for the upcoming frontend integration phase:

1. **Enrollment-Scoped URL Paths**: `src/api/clients/learner/career-quest.client.ts` and `scoring.client.ts` currently omit `/enrollments/:enrollmentId` (e.g., calling `/api/v1/career-quest`). Update client URLs to include the active learner `enrollmentId` (`/api/v1/career-quest/enrollments/${enrollmentId}/...`), matching `diagnose`, `sprints`, `payments`, and `scoring`.
2. **Simpler Practice Answer Check (`NeedHelpSheet.tsx`)**: The prototype component checks `simplerChoice === simplerPractice.correctOptionId` in the browser. Because the backend strictly strips `simplerPractice.correctOptionId` to prevent answer leakage, update `NeedHelpSheet.tsx` to call `POST .../attempts/:attemptId/simpler-practice/check` with `{ challengeId, selectedOptionId }` and render the server's `{ isCorrect, explanation }`.
3. **Response Mode Inference (`MissionChallengeStage.tsx`)**: The prototype inspects `correctOptionId` / `correctOptionIds` to infer `effectiveMode`, falling back to `challenge.responseMode`. Since the backend strips answer keys, ensure `MissionChallengeStage.tsx` reads `challenge.responseMode` directly (already supported via fallback) and submits the discriminated `{ mode, ... }` payload to `evaluate` and `submit`.
4. **Free-Tier `403 PAID_PASS_REQUIRED` Handling (`QuestAccessGate.tsx`)**: Mock handlers returned `200 OK` with `accessMode: "locked_preview"` for free learners, whereas the production backend enforces Doc §5.1 server-side by returning `403 PAID_PASS_REQUIRED` on Career Quest endpoints (while allowing `200 OK` read-only on `/skill-map` and `/career-road`). Map `403 PAID_PASS_REQUIRED` to the `QuestAccessGate` upgrade prompt, and map `accessState.isPassExpired === true` (`200 OK`) to read-only expired mode.
5. **Async Generation Polling UI**: When launching a chapter/concept that has no generated mission yet, call `POST .../missions/generate` (optionally with `async: true` and an `Idempotency-Key` header) and poll `GET .../generations/:generationId` until `status === "completed"` to show live generation progress stages (`planning -> retrieving -> generating -> validating`).
6. **Remove Prototype Simulation Flags**: Remove `isPrototypeSimulated` and local `mission-evaluator.ts` / `review-queue-engine.ts` / `scoring-engine.ts` mock evaluations once wired to the live backend endpoints.
7. **Sprint Launch Links**: Backend `sprint-scheduler.helper.ts` now emits `/learner/career-quest/missions/:missionId` with `availableInCurrentPhase: true` whenever an approved mission matches a Sprint slot, enabling direct one-click launch from `SprintActivityList.tsx`.

---

## 11. Background Jobs & Seeding

- **Daily Maintenance Job**: `src/jobs/career-quest-daily-maintenance.job.ts` (`career_quest_daily_maintenance`, 00:08 Asia/Dhaka) promotes due `targeted_review_items` and enqueues `skill_freshness` review targets for decayed skills across active paid enrollments.
- **Starter Mission Seeder**: `npx tsx src/db/seeds/career-quest.seed.ts [--track=<slug>] [--chapters=<n>]` idempotently generates approved starter missions and Chapter Checkpoints from any active Career Track's PostgreSQL Role Knowledge Pack.
