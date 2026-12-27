import "./helpers/test-env.js";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import { users } from "../db/schema/auth.js";
import { batches } from "../db/schema/batch.js";
import {
	careerTracks,
	roleKnowledgePacks,
	skillNodes,
} from "../db/schema/career-track.js";
import { enrollments } from "../db/schema/enrollment.js";
import {
	missionAttempts,
	missionGenerations,
	questMissions,
	targetedReviewItems,
	xpEvents,
} from "../db/schema/quest-mission.js";
import { scoreLedger } from "../db/schema/scoring.js";
import { sprintDays } from "../db/schema/sprint.js";
import { careerQuestAttemptService } from "../modules/career-quest/career-quest-attempt.service.js";
import { careerQuestDailyService } from "../modules/career-quest/career-quest-daily.service.js";
import { careerQuestReviewService } from "../modules/career-quest/career-quest-review.service.js";
import { getEnrollmentProgress } from "../modules/scoring/scoring.service.js";
import { sprintActivityService } from "../modules/sprint/sprint-activity.service.js";
import { AppError } from "../utils/app-error.js";
import { getDhakaDateString } from "../utils/dhaka-date.js";

let dbReady = false;
const createdUserIds: string[] = [];
const createdEnrollmentIds: string[] = [];
const createdBatchIds: string[] = [];
const createdMissionIds: string[] = [];

before(async () => {
	process.env.NODE_ENV = "test";
	process.env.ENABLE_BACKGROUND_JOBS = "false";
	delete process.env.AI_CUSTOM_PROVIDER;
	process.env.AI_PROVIDER = "sandbox";
	process.env.STORAGE_PROVIDER = "sandbox";
	process.env.JWT_ACCESS_SECRET ??= "test-access-secret";
	process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";
	process.env.REDIS_HOST ??= "127.0.0.1";
	process.env.SMTP_USERNAME ??= "test";
	process.env.SMTP_PASSWORD ??= "test";
	process.env.EMAIL_SENDER ??= "test@example.com";

	const { probeTestDatabase } = await import("./helpers/test-env.js");
	dbReady = await probeTestDatabase();
});

after(async () => {
	if (dbReady) {
		const { getDb } = await import("../db/index.js");
		const db = getDb();
		if (createdEnrollmentIds.length > 0) {
			await db
				.delete(xpEvents)
				.where(inArray(xpEvents.enrollmentId, createdEnrollmentIds));
			await db
				.delete(targetedReviewItems)
				.where(inArray(targetedReviewItems.enrollmentId, createdEnrollmentIds));
			await db
				.delete(scoreLedger)
				.where(inArray(scoreLedger.enrollmentId, createdEnrollmentIds));
			await db
				.delete(sprintDays)
				.where(inArray(sprintDays.enrollmentId, createdEnrollmentIds));
			await db
				.delete(missionGenerations)
				.where(inArray(missionGenerations.enrollmentId, createdEnrollmentIds));
			await db
				.delete(missionAttempts)
				.where(inArray(missionAttempts.enrollmentId, createdEnrollmentIds));
			await db
				.delete(enrollments)
				.where(inArray(enrollments.id, createdEnrollmentIds));
		}
		if (createdMissionIds.length > 0) {
			await db
				.delete(missionGenerations)
				.where(inArray(missionGenerations.targetMissionId, createdMissionIds));
			await db
				.delete(questMissions)
				.where(inArray(questMissions.id, createdMissionIds));
		}
		if (createdBatchIds.length > 0) {
			await db.delete(batches).where(inArray(batches.id, createdBatchIds));
		}
		if (createdUserIds.length > 0) {
			await db.delete(users).where(inArray(users.id, createdUserIds));
		}
	}
	const { closeDb } = await import("../db/index.js");
	const { closeRedis } = await import("../lib/redis.js");
	await Promise.allSettled([closeRedis(), closeDb()]);
});

test("unified Quest Mission Engine: all 4 challenge formats, drafts, concurrency, assistance vs independence, retries, checkpoints, Daily Quest, Review Queue, XP caps, Score Ledger, and Sprint sync", async (t) => {
	if (!dbReady) {
		t.skip("Local PostgreSQL not available");
		return;
	}

	const { getDb } = await import("../db/index.js");
	const db = getDb();
	const suffix = crypto.randomUUID().slice(0, 8);
	const now = new Date();
	const futureExpiry = new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000);

	// Use machine-learning-engineer track (distinct from backend-developer)
	const [track] = await db
		.select()
		.from(careerTracks)
		.where(eq(careerTracks.slug, "machine-learning-engineer"))
		.limit(1);
	assert.ok(track?.activePackId, "Expected machine-learning-engineer track");

	const [pack] = await db
		.select()
		.from(roleKnowledgePacks)
		.where(eq(roleKnowledgePacks.id, track.activePackId))
		.limit(1);
	assert.ok(pack);

	const trackNodes = await db
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.careerTrackId, track.id));
	const rootSkill = trackNodes.find((n) => n.nodeType === "skill");
	assert.ok(rootSkill);
	const chapterTopic = trackNodes.find(
		(n) =>
			n.nodeType === "topic" &&
			n.parentId === rootSkill.id &&
			n.isCheckpointRequired,
	);
	assert.ok(chapterTopic);
	const conceptNode = trackNodes.find(
		(n) => n.nodeType === "concept" && n.parentId === chapterTopic.id,
	);
	assert.ok(conceptNode);

	// Create 2 learners in the same Batch
	const [batch] = await db
		.insert(batches)
		.values({
			careerTrackId: track.id,
			name: `CQ Test Batch ${suffix}`,
			code: `CQ-${suffix}`,
			startDate: getDhakaDateString(now),
			status: "open",
		})
		.returning();
	assert.ok(batch);
	createdBatchIds.push(batch.id);

	const [learnerA, learnerB] = await db
		.insert(users)
		.values([
			{
				email: `cq-eng-a-${suffix}@example.com`,
				passwordHash: "hash",
				fullName: "Learner Alpha",
				role: "learner",
				status: "active",
				emailVerifiedAt: now,
			},
			{
				email: `cq-eng-b-${suffix}@example.com`,
				passwordHash: "hash",
				fullName: "Learner Beta",
				role: "learner",
				status: "active",
				emailVerifiedAt: now,
			},
		])
		.returning();
	assert.ok(learnerA && learnerB);
	createdUserIds.push(learnerA.id, learnerB.id);

	const [enrollmentA, enrollmentB] = await db
		.insert(enrollments)
		.values([
			{
				userId: learnerA.id,
				careerTrackId: track.id,
				batchId: batch.id,
				accessTier: "paid_pass",
				status: "active",
				passStartedAt: now,
				passExpiresAt: futureExpiry,
			},
			{
				userId: learnerB.id,
				careerTrackId: track.id,
				batchId: batch.id,
				accessTier: "paid_pass",
				status: "active",
				passStartedAt: now,
				passExpiresAt: futureExpiry,
			},
		])
		.returning();
	assert.ok(enrollmentA && enrollmentB);
	createdEnrollmentIds.push(enrollmentA.id, enrollmentB.id);

	// Create an approved 4-format standard mission (single_choice, multiple_choice, text, code_response)
	const [fourFormatMission] = await db
		.insert(questMissions)
		.values({
			careerTrackId: track.id,
			packId: pack.id,
			packVersion: pack.version,
			skillNodeId: rootSkill.id,
			chapterNodeId: chapterTopic.id,
			conceptNodeId: conceptNode.id,
			missionType: "standard",
			difficulty: "intermediate",
			title: `All 4 Formats Mission ${suffix}`,
			estimatedMinutes: 15,
			passThreshold: 70,
			restrictsAssistanceDuringAttempt: false,
			validationStatus: "passed",
			reviewStatus: "approved",
			maxPoints: "100.00",
			maxXp: 60,
			content: {
				briefHeadline: "Test all 4 Career Quest challenge formats",
				missionBrief:
					"Demonstrate accuracy across single choice, multi-select, written reasoning, and static code review.",
				discoverStage: {
					definition: "Cross-validation prevents data leakage and overfitting.",
					keyPrinciples: [
						"Fit scalers only on training folds.",
						"Hold out a separate test set for final reporting.",
					],
					terminology: [],
					terminologyItems: [
						{
							term: "Data Leakage",
							meaning: "Using validation/test statistics during training.",
						},
					],
					commonMisconceptions: [
						"Normalizing the full dataset before splitting is harmless.",
					],
					recommendedResources: [],
				},
				challenges: [
					{
						id: "c1-single",
						shortTitle: "Preventing leakage",
						challengeType: "conceptual",
						responseMode: "single_choice",
						prompt: "When should feature scaling be fit in a CV pipeline?",
						choiceOptions: [
							{ id: "a", label: "Inside each training fold only" },
							{ id: "b", label: "Once on the entire dataset before splitting" },
							{ id: "c", label: "Only on the test split" },
						],
						correctOptionId: "a",
						referenceAnswer:
							"Fit preprocessing strictly inside training folds.",
						requiredConcepts: ["training fold", "data leakage"],
						commonMisconceptions: [],
						hint: "Prevent test distribution statistics from influencing training.",
						workedExample: "Use sklearn Pipeline inside cross_val_score.",
						simplerPractice: {
							prompt:
								"Should test set mean/std be used to scale training data?",
							options: [
								{ id: "a", label: "No — that causes data leakage." },
								{ id: "b", label: "Yes — always scale globally." },
							],
							correctOptionId: "a",
							explanation:
								"Using test statistics leaks future information into training.",
						},
						followUpQuestions: [],
						maxPoints: 25,
					},
					{
						id: "c2-multi",
						shortTitle: "Valid safeguards",
						challengeType: "comparison",
						responseMode: "multiple_choice",
						prompt: "Select ALL practices that prevent evaluation leakage.",
						choiceOptions: [
							{ id: "a", label: "Keep a locked holdout test split" },
							{ id: "b", label: "Fit imputers inside Pipeline" },
							{
								id: "c",
								label: "Tune hyperparameters directly on the test set",
							},
						],
						correctOptionIds: ["a", "b"],
						referenceAnswer:
							"Lock the test split and wrap all preprocessing inside the CV pipeline.",
						requiredConcepts: ["holdout split", "pipeline"],
						commonMisconceptions: [],
						hint: "Never tune hyperparameters on the final test set.",
						workedExample: "Use nested CV or a dedicated validation split.",
						followUpQuestions: [],
						maxPoints: 25,
					},
					{
						id: "c3-text",
						shortTitle: "Explain bias-variance",
						challengeType: "reasoning",
						responseMode: "text",
						prompt:
							"Explain data leakage in cross-validation and how pipelines prevent it.",
						referenceAnswer:
							"Data leakage occurs when validation or test statistics influence preprocessing like scaling or imputation, inflating CV scores. Wrapping transformers in a Pipeline fits them inside each training fold only.",
						requiredConcepts: ["data leakage", "training fold", "pipeline"],
						conceptCriteria: [
							{ label: "Data leakage", signals: ["leakage", "leak"] },
							{ label: "Training fold", signals: ["fold", "train"] },
							{ label: "Pipeline", signals: ["pipeline", "scaler", "fit"] },
						],
						commonMisconceptions: [],
						hint: "Mention fitting transformers per fold.",
						workedExample:
							"Pipeline([('scaler', StandardScaler()), ('clf', ...)])",
						followUpQuestions: [],
						maxPoints: 25,
					},
					{
						id: "c4-code",
						shortTitle: "Fix Python CV leakage",
						challengeType: "debugging",
						responseMode: "code_response",
						prompt:
							"Fix the Python snippet so scaling does not leak across folds.",
						codeStarter:
							"X_scaled = StandardScaler().fit_transform(X)\ncross_val_score(model, X_scaled, y)",
						codeLanguage: "python",
						referenceAnswer:
							"pipe = make_pipeline(StandardScaler(), model)\ncross_val_score(pipe, X, y)",
						requiredConcepts: ["pipeline", "training fold"],
						conceptCriteria: [
							{ label: "Pipeline", signals: ["pipeline", "make_pipeline"] },
							{ label: "Fold isolation", signals: ["cross_val_score", "fit"] },
						],
						commonMisconceptions: [],
						hint: "Wrap StandardScaler and model inside make_pipeline.",
						workedExample:
							"make_pipeline fits StandardScaler inside each fold.",
						followUpQuestions: [],
						maxPoints: 25,
					},
				],
			},
		})
		.returning();
	assert.ok(fourFormatMission);
	createdMissionIds.push(fourFormatMission.id);

	// 1. Start attempt -> Draft save -> Optimistic concurrency 409 -> Assistance marks non-independent!
	const started1 = await careerQuestAttemptService.startOrResumeAttempt(
		enrollmentA,
		learnerA.id,
		fourFormatMission.id,
		{ mode: "start_or_resume" },
	);
	assert.equal(started1.resumed, false);
	assert.equal(started1.attempt.isIndependent, true);
	assert.equal(started1.attempt.version, 1);

	const resumed1 = await careerQuestAttemptService.startOrResumeAttempt(
		enrollmentA,
		learnerA.id,
		fourFormatMission.id,
		{ mode: "start_or_resume" },
	);
	assert.equal(resumed1.resumed, true);
	assert.equal(resumed1.attempt.id, started1.attempt.id);

	// Save draft advances version 1 -> 2
	const savedDraft = await careerQuestAttemptService.saveAttemptDraft(
		enrollmentA,
		started1.attempt.id,
		{
			expectedVersion: 1,
			currentStage: "challenge",
			currentQuestionIndex: 0,
			responses: {
				"c1-single": { mode: "single_choice", selectedOptionId: "a" },
			},
		},
	);
	assert.equal(savedDraft.version, 2);

	// Stale expectedVersion -> 409 ATTEMPT_VERSION_CONFLICT
	await assert.rejects(
		() =>
			careerQuestAttemptService.saveAttemptDraft(
				enrollmentA,
				started1.attempt.id,
				{ expectedVersion: 1, currentStage: "challenge" },
			),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 409 &&
			err.code === "ATTEMPT_VERSION_CONFLICT",
	);

	// Request Hint + Simpler Practice -> permanently marks attempt assisted (isIndependent = false)
	const hintRes = await careerQuestAttemptService.recordAttemptAssistance(
		enrollmentA,
		started1.attempt.id,
		{ type: "hint", challengeId: "c1-single" },
	);
	assert.equal(hintRes.attempt.isIndependent, false);
	assert.equal(hintRes.attempt.usedHint, true);
	assert.ok(hintRes.revealedContent.hint);

	const simplerCheck =
		await careerQuestAttemptService.checkSimplerPracticeAnswer(
			enrollmentA,
			started1.attempt.id,
			{ challengeId: "c1-single", selectedOptionId: "a" },
		);
	assert.equal(simplerCheck.isCorrect, true);
	assert.ok(simplerCheck.explanation.length > 5);

	// Evaluate c1-single mid-mission -> Immediate Feedback + immutable (cannot overwrite via draft)
	const evalC1 = await careerQuestAttemptService.evaluateAttemptChallenge(
		enrollmentA,
		learnerA.id,
		started1.attempt.id,
		"c1-single",
		{ response: { mode: "single_choice", selectedOptionId: "a" } },
	);
	assert.equal(evalC1.evaluation.resultStatus, "correct");
	assert.equal(evalC1.assessmentEligibility.isIndependent, false);
	assert.equal(evalC1.assessmentEligibility.willCountTowardMastery, false);

	await assert.rejects(
		() =>
			careerQuestAttemptService.saveAttemptDraft(
				enrollmentA,
				started1.attempt.id,
				{
					responses: {
						"c1-single": { mode: "single_choice", selectedOptionId: "b" },
					},
				},
			),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 409 &&
			err.code === "CHALLENGE_ALREADY_EVALUATED",
	);

	// Submit assisted attempt -> passes, awards reduced XP, writes ZERO Mastery score_ledger entries!
	const assistedSummary = await careerQuestAttemptService.submitMissionAttempt(
		enrollmentA,
		learnerA.id,
		started1.attempt.id,
		{
			responses: {
				"c2-multi": { mode: "multiple_choice", selectedOptionIds: ["a", "b"] },
				"c3-text": {
					mode: "text",
					answerText:
						"Data leakage happens when scaling fits on the full dataset instead of each training fold. Putting the scaler in a Pipeline prevents leakage.",
				},
				"c4-code": {
					mode: "code_response",
					code: "pipe = make_pipeline(StandardScaler(), model)\ncross_val_score(pipe, X, y)",
					explanation: "Fits scaler inside each CV training fold.",
				},
			},
			elapsedSeconds: 720,
		},
	);
	assert.equal(assistedSummary.attempt.passed, true);
	assert.equal(assistedSummary.attempt.isIndependent, false);
	assert.equal(assistedSummary.attempt.isScoringEligible, false);
	assert.equal(assistedSummary.scoring.recordedToScoreLedger, false);
	assert.ok(assistedSummary.xp.awarded > 0 && assistedSummary.xp.awarded < 60);
	assert.equal(assistedSummary.xp.capApplied, true);
	assert.equal(assistedSummary.sprintSync.synced, true);
	assert.equal(assistedSummary.sprintSync.isActiveDay, true);

	// Reload enrollmentA after XP update
	const [freshEnrollmentA1] = await db
		.select()
		.from(enrollments)
		.where(eq(enrollments.id, enrollmentA.id))
		.limit(1);
	assert.ok(freshEnrollmentA1);

	// 2. Start Equivalent Retry -> fresh prompts + independent -> writes Mastery score_ledger + repeat XP cap!
	const retryStart = await careerQuestAttemptService.startOrResumeAttempt(
		freshEnrollmentA1,
		learnerA.id,
		fourFormatMission.id,
		{ mode: "equivalent_retry", parentAttemptId: started1.attempt.id },
	);
	assert.equal(retryStart.attempt.isEquivalentRetry, true);
	assert.equal(retryStart.attempt.isIndependent, true);
	assert.equal(retryStart.attempt.parentAttemptId, started1.attempt.id);
	assert.notEqual(
		retryStart.mission.challenges[0]?.prompt,
		fourFormatMission.content.challenges[0]?.prompt,
		"Equivalent retry must generate a different prompt than the original",
	);

	// Fetch exact retry overrides from DB to submit correct independent answers
	const [retryAttemptRow] = await db
		.select()
		.from(missionAttempts)
		.where(eq(missionAttempts.id, retryStart.attempt.id))
		.limit(1);
	assert.ok(retryAttemptRow);
	const ov1 = retryAttemptRow.retryChallengeOverrides["c1-single"];
	const ov2 = retryAttemptRow.retryChallengeOverrides["c2-multi"];
	assert.ok(ov1?.correctOptionId);
	assert.ok(ov2?.correctOptionIds);

	const indepSummary = await careerQuestAttemptService.submitMissionAttempt(
		freshEnrollmentA1,
		learnerA.id,
		retryStart.attempt.id,
		{
			responses: {
				"c1-single": {
					mode: "single_choice",
					selectedOptionId: ov1.correctOptionId,
				},
				"c2-multi": {
					mode: "multiple_choice",
					selectedOptionIds: ov2.correctOptionIds,
				},
				"c3-text": {
					mode: "text",
					answerText:
						"To prevent data leakage we isolate preprocessing inside each training fold using a Pipeline and evaluate edge cases cleanly.",
				},
				"c4-code": {
					mode: "code_response",
					code: "def run(items):\n  if not items: return []\n  return [i for i in items if i is not None] # pipeline training fold guard",
					explanation:
						"Validates null entries and preserves pipeline training fold isolation.",
				},
			},
			elapsedSeconds: 600,
		},
	);
	assert.equal(indepSummary.attempt.isIndependent, true);
	assert.equal(indepSummary.attempt.isScoringEligible, true);
	assert.equal(indepSummary.scoring.recordedToScoreLedger, true);
	assert.ok(indepSummary.scoring.scoreLedgerEntryId);
	// Repeat completion XP cap (since mission was already passed on attempt 1)
	assert.equal(indepSummary.xp.capApplied, true);
	assert.ok(indepSummary.xp.awarded <= 10);

	// 3. Unapproved (draft) mission MUST NEVER contribute to Mastery score_ledger!
	const [draftMission] = await db
		.insert(questMissions)
		.values({
			careerTrackId: track.id,
			packId: pack.id,
			packVersion: pack.version,
			skillNodeId: rootSkill.id,
			chapterNodeId: chapterTopic.id,
			missionType: "standard",
			difficulty: "beginner",
			title: `Draft Unapproved Mission ${suffix}`,
			passThreshold: 70,
			validationStatus: "passed",
			reviewStatus: "draft",
			maxPoints: "100.00",
			maxXp: 40,
			content: {
				missionBrief: "Unapproved draft mission.",
				challenges: [
					{
						id: "draft-q1",
						challengeType: "conceptual",
						responseMode: "single_choice",
						prompt: "Pick A.",
						choiceOptions: [
							{ id: "a", label: "Correct" },
							{ id: "b", label: "Wrong" },
							{ id: "c", label: "Wrong 2" },
						],
						correctOptionId: "a",
						referenceAnswer: "A is correct.",
						requiredConcepts: ["draft test"],
						commonMisconceptions: [],
						followUpQuestions: [],
						maxPoints: 100,
					},
				],
			},
		})
		.returning();
	assert.ok(draftMission);
	createdMissionIds.push(draftMission.id);

	const draftStart = await careerQuestAttemptService.startOrResumeAttempt(
		freshEnrollmentA1,
		learnerA.id,
		draftMission.id,
		{ mode: "start_or_resume" },
	);
	const draftSubmit = await careerQuestAttemptService.submitMissionAttempt(
		freshEnrollmentA1,
		learnerA.id,
		draftStart.attempt.id,
		{
			responses: {
				"draft-q1": { mode: "single_choice", selectedOptionId: "a" },
			},
		},
	);
	assert.equal(draftSubmit.attempt.passed, true);
	assert.equal(draftSubmit.attempt.isScoringEligible, false);
	assert.equal(draftSubmit.scoring.recordedToScoreLedger, false);

	// 4. Chapter Checkpoint: assistance restricted, weekly attempt cap, independent pass updates topic checkpoint!
	const [checkpointMission] = await db
		.insert(questMissions)
		.values({
			careerTrackId: track.id,
			packId: pack.id,
			packVersion: pack.version,
			skillNodeId: rootSkill.id,
			chapterNodeId: chapterTopic.id,
			missionType: "chapter_checkpoint",
			difficulty: "intermediate",
			title: `Chapter Checkpoint: ${chapterTopic.name} ${suffix}`,
			passThreshold: 70,
			restrictsAssistanceDuringAttempt: true,
			validationStatus: "passed",
			reviewStatus: "approved",
			maxPoints: "100.00",
			maxXp: 100,
			content: {
				missionBrief: "Independent Chapter Checkpoint assessment.",
				challenges: [
					{
						id: "cp-q1",
						challengeType: "conceptual",
						responseMode: "single_choice",
						prompt: "Which split verifies final generalization?",
						choiceOptions: [
							{ id: "a", label: "Unseen holdout test split" },
							{ id: "b", label: "Training split" },
							{ id: "c", label: "Duplicate rows" },
						],
						correctOptionId: "a",
						referenceAnswer:
							"Evaluate final model on the unseen holdout test split.",
						requiredConcepts: ["holdout split"],
						commonMisconceptions: [],
						hint: "Hidden hint",
						followUpQuestions: [],
						maxPoints: 100,
					},
				],
			},
		})
		.returning();
	assert.ok(checkpointMission);
	createdMissionIds.push(checkpointMission.id);

	const cpStart = await careerQuestAttemptService.startOrResumeAttempt(
		freshEnrollmentA1,
		learnerA.id,
		checkpointMission.id,
		{ mode: "start_or_resume" },
	);

	// Assistance MUST be rejected with 403 ASSISTANCE_RESTRICTED_FOR_CHECKPOINT
	await assert.rejects(
		() =>
			careerQuestAttemptService.recordAttemptAssistance(
				freshEnrollmentA1,
				cpStart.attempt.id,
				{ type: "hint", challengeId: "cp-q1" },
			),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 403 &&
			err.code === "ASSISTANCE_RESTRICTED_FOR_CHECKPOINT",
	);

	// Fail attempt 1 -> schedules Targeted Review item, does NOT erase prior completed mission!
	const cpFail = await careerQuestAttemptService.submitMissionAttempt(
		freshEnrollmentA1,
		learnerA.id,
		cpStart.attempt.id,
		{
			responses: {
				"cp-q1": { mode: "single_choice", selectedOptionId: "b" },
			},
		},
	);
	assert.equal(cpFail.attempt.passed, false);
	assert.equal(cpFail.reviewUpdates.length, 1);
	assert.equal(cpFail.reviewUpdates[0]?.action, "scheduled");

	// Pass attempt 2 (automatically generates equivalent retry!) -> marks topic checkpoint PASSED in Scoring!
	const cpRetry = await careerQuestAttemptService.startOrResumeAttempt(
		freshEnrollmentA1,
		learnerA.id,
		checkpointMission.id,
		{ mode: "start_or_resume" },
	);
	assert.equal(cpRetry.attempt.isEquivalentRetry, true);
	const [cpRetryRow] = await db
		.select()
		.from(missionAttempts)
		.where(eq(missionAttempts.id, cpRetry.attempt.id))
		.limit(1);
	const cpCorrectId =
		cpRetryRow?.retryChallengeOverrides["cp-q1"]?.correctOptionId ?? "a";

	const cpPass = await careerQuestAttemptService.submitMissionAttempt(
		freshEnrollmentA1,
		learnerA.id,
		cpRetry.attempt.id,
		{
			responses: {
				"cp-q1": { mode: "single_choice", selectedOptionId: cpCorrectId },
			},
		},
	);
	assert.equal(cpPass.attempt.passed, true);
	assert.equal(cpPass.chapterProgress?.checkpointPassed, true);
	assert.equal(cpPass.reviewUpdates[0]?.action, "advanced");

	// Confirm Scoring module reflects the passed Chapter Checkpoint directly from score_ledger!
	const [freshEnrollmentA2] = await db
		.select()
		.from(enrollments)
		.where(eq(enrollments.id, enrollmentA.id))
		.limit(1);
	assert.ok(freshEnrollmentA2);
	const progressAfterCp = await getEnrollmentProgress(freshEnrollmentA2);
	const scoredSkill = progressAfterCp.skillMap.skills.find(
		(s) => s.skillNodeId === rootSkill.id,
	);
	const scoredTopic = scoredSkill?.topics.find(
		(tp) => tp.topicNodeId === chapterTopic.id,
	);
	assert.equal(scoredTopic?.checkpointPassed, true);

	// 3rd attempt succeeds, 4th attempt hits weekly checkpoint limit (default 3/week) -> 429!
	const cp3 = await careerQuestAttemptService.startOrResumeAttempt(
		freshEnrollmentA2,
		learnerA.id,
		checkpointMission.id,
		{ mode: "equivalent_retry" },
	);
	await careerQuestAttemptService.submitMissionAttempt(
		freshEnrollmentA2,
		learnerA.id,
		cp3.attempt.id,
		{
			responses: {
				"cp-q1": { mode: "single_choice", selectedOptionId: "b" },
			},
		},
	);
	await assert.rejects(
		() =>
			careerQuestAttemptService.startOrResumeAttempt(
				freshEnrollmentA2,
				learnerA.id,
				checkpointMission.id,
				{ mode: "equivalent_retry" },
			),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 429 &&
			err.code === "CHECKPOINT_WEEKLY_LIMIT_REACHED",
	);

	// 5. Batch-scoped Daily Quest shared identically by Learner A & Learner B + answer-free share card
	const dqA = await careerQuestDailyService.getDailyQuestForEnrollment(
		freshEnrollmentA2,
		learnerA.id,
		now,
	);
	const dqB = await careerQuestDailyService.getDailyQuestForEnrollment(
		enrollmentB,
		learnerB.id,
		now,
	);
	assert.ok(dqA.mission && dqB.mission);
	createdMissionIds.push(dqA.mission.id);
	assert.equal(
		dqA.mission.id,
		dqB.mission.id,
		"Batchmates must share the exact same Daily Quest for the Asia/Dhaka day",
	);

	// Learner B completes Daily Quest and fetches share card (zero leaked prompts/answers)
	const [dqMissionRow] = await db
		.select()
		.from(questMissions)
		.where(eq(questMissions.id, dqB.mission.id))
		.limit(1);
	assert.ok(dqMissionRow);
	const dqStartB = await careerQuestAttemptService.startOrResumeAttempt(
		enrollmentB,
		learnerB.id,
		dqMissionRow.id,
		{ mode: "start_or_resume" },
	);
	const dqResponses: Record<
		string,
		| { mode: "single_choice"; selectedOptionId: string }
		| { mode: "multiple_choice"; selectedOptionIds: string[] }
		| { mode: "text"; answerText: string }
		| { mode: "code_response"; code: string }
	> = {};
	for (const ch of dqMissionRow.content.challenges) {
		if (ch.responseMode === "single_choice" && ch.correctOptionId) {
			dqResponses[ch.id] = {
				mode: "single_choice",
				selectedOptionId: ch.correctOptionId,
			};
		} else if (ch.responseMode === "multiple_choice" && ch.correctOptionIds) {
			dqResponses[ch.id] = {
				mode: "multiple_choice",
				selectedOptionIds: ch.correctOptionIds,
			};
		} else if (ch.responseMode === "code_response") {
			dqResponses[ch.id] = {
				mode: "code_response",
				code: `// ${ch.requiredConcepts.join(" ")}\nreturn validate(input);`,
			};
		} else {
			dqResponses[ch.id] = {
				mode: "text",
				answerText: `Applying ${ch.requiredConcepts.join(", ")} cleanly prevents production edge-case defects.`,
			};
		}
	}
	const dqSubB = await careerQuestAttemptService.submitMissionAttempt(
		enrollmentB,
		learnerB.id,
		dqStartB.attempt.id,
		{ responses: dqResponses },
	);
	assert.ok(dqSubB.xp.awarded > 0);

	// Second Daily Quest completion same day yields 0 XP (single daily claim cap)
	const dqStartB2 = await careerQuestAttemptService.startOrResumeAttempt(
		enrollmentB,
		learnerB.id,
		dqMissionRow.id,
		{ mode: "equivalent_retry" },
	);
	const [dqRow2] = await db
		.select()
		.from(missionAttempts)
		.where(eq(missionAttempts.id, dqStartB2.attempt.id))
		.limit(1);
	const dqResponses2: typeof dqResponses = {};
	for (const ch of dqMissionRow.content.challenges) {
		const ov = dqRow2?.retryChallengeOverrides[ch.id];
		if ((ov?.responseMode ?? ch.responseMode) === "single_choice") {
			dqResponses2[ch.id] = {
				mode: "single_choice",
				selectedOptionId: ov?.correctOptionId ?? ch.correctOptionId ?? "a",
			};
		} else {
			dqResponses2[ch.id] = {
				mode: "text",
				answerText: `Independent explanation covering ${ch.requiredConcepts.join(", ")} and trade-offs.`,
			};
		}
	}
	const dqSubB2 = await careerQuestAttemptService.submitMissionAttempt(
		enrollmentB,
		learnerB.id,
		dqStartB2.attempt.id,
		{ responses: dqResponses2 },
	);
	assert.equal(dqSubB2.xp.awarded, 0);
	assert.equal(dqSubB2.xp.capApplied, true);

	const shareCard = await careerQuestDailyService.getDailyQuestShareCard(
		enrollmentB,
		now,
	);
	assert.equal(shareCard.missionTitle, dqMissionRow.title);
	assert.equal("challenges" in shareCard, false);
	assert.equal("referenceAnswer" in shareCard, false);

	// 6. Targeted Review Queue: assisted pass retains schedule; independent pass advances it!
	const reviewQueueA = await careerQuestReviewService.getTargetedReviewQueue(
		freshEnrollmentA2,
		{ page: 1, limit: 20, status: "all" },
		now,
	);
	assert.ok(reviewQueueA.items.length >= 1);

	const assistedReviewUpdates =
		await careerQuestReviewService.applyAttemptToTargetedReview({
			enrollment: freshEnrollmentA2,
			missionId: checkpointMission.id,
			missionType: "review",
			skillNodeId: rootSkill.id,
			chapterNodeId: chapterTopic.id,
			conceptNodeId: null,
			attemptId: started1.attempt.id,
			score: 90,
			passed: true,
			isIndependent: false,
			isScoringEligible: false,
			occurredAt: now,
		});
	assert.equal(assistedReviewUpdates[0]?.action, "retained_assisted");

	// 7. Sprint anti-forging guard: direct client call cannot manually complete a live Career Quest Sprint task!
	const todayDhaka = getDhakaDateString(now);
	const fakeTaskId = crypto.randomUUID();
	await db
		.update(sprintDays)
		.set({
			plannedTasks: [
				{
					id: fakeTaskId,
					taskType: "quest_mission",
					title: fourFormatMission.title,
					referenceId: fourFormatMission.id,
					completed: false,
					availableInCurrentPhase: true,
					status: "planned",
				},
			],
		})
		.where(
			and(
				eq(sprintDays.enrollmentId, enrollmentA.id),
				eq(sprintDays.calendarDate, todayDhaka),
			),
		);

	await assert.rejects(
		() =>
			sprintActivityService.recordPreparationActivity({
				enrollmentId: enrollmentA.id,
				userId: learnerA.id,
				calendarDate: todayDhaka,
				completedTaskId: fakeTaskId,
				source: "sprint_task",
				blockDeferredTasks: true,
			}),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 409 &&
			err.code === "ACTIVITY_REQUIRES_OWNING_MODULE",
	);
});
