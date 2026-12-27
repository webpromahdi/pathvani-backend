import "./helpers/test-env.js";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { users } from "../db/schema/auth.js";
import { careerTracks, skillNodes } from "../db/schema/career-track.js";
import {
	missionGenerations,
	questMissions,
} from "../db/schema/quest-mission.js";
import { aiGatewayService } from "../modules/ai-gateway/ai-gateway.service.js";
import type {
	CareerQuestChallengesOutput,
	CareerQuestDiscoverOutput,
} from "../modules/ai-gateway/ai-gateway.validation.js";
import { careerQuestAiService } from "../modules/career-quest/career-quest-ai.service.js";
import { serializeMissionForLearner } from "../modules/career-quest/career-quest-serializer.js";
import {
	validateAndNormalizeGeneratedMission,
	validateRetryVariant,
} from "../modules/career-quest/career-quest-validator.js";
import { AppError } from "../utils/app-error.js";

let dbReady = false;
const createdUserIds: string[] = [];
const createdMissionIds: string[] = [];
const createdGenerationIds: string[] = [];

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
		if (createdGenerationIds.length > 0) {
			await db
				.delete(missionGenerations)
				.where(inArray(missionGenerations.id, createdGenerationIds));
		}
		if (createdMissionIds.length > 0) {
			await db
				.delete(questMissions)
				.where(inArray(questMissions.id, createdMissionIds));
		}
		if (createdUserIds.length > 0) {
			await db.delete(users).where(inArray(users.id, createdUserIds));
		}
	}
	const { closeDb } = await import("../db/index.js");
	const { closeRedis } = await import("../lib/redis.js");
	await Promise.allSettled([closeRedis(), closeDb()]);
});

function makeValidDiscover(): CareerQuestDiscoverOutput {
	return {
		title: "SQL Query Optimization Essentials",
		briefHeadline: "Analyze execution plans and index selectivity",
		missionBrief:
			"Practice inspecting query execution plans and designing composite indexes for analytical queries.",
		workplaceContext:
			"A reporting query slows down during end-of-month billing; you must diagnose full table scans.",
		expectedOutcome:
			"Explain index ordering, filter selectivity, and why functions on indexed columns prevent index use.",
		learningOutcomes: [
			"Identify full table scans in execution plans.",
			"Select proper composite index column order.",
		],
		discoverStage: {
			definition:
				"Query optimization uses database statistics and indexes to reduce disk I/O and CPU cost.",
			conceptCards: [
				{
					title: "Composite Index Order",
					summary:
						"Equality filters belong before range filters to preserve leftmost prefix pruning.",
				},
				{
					title: "Sargable Predicates",
					summary:
						"Avoid wrapping indexed columns in functions so the planner can use B-tree ranges.",
				},
			],
			workedExample: {
				scenario:
					"Replace WHERE YEAR(created_at) = 2026 with a range predicate on created_at.",
				highlights: ["Allows B-tree range scan instead of sequential scan."],
			},
			keyPrinciples: [
				"Always inspect EXPLAIN ANALYZE before adding indexes.",
				"Consider write amplification alongside read speedups.",
			],
			terminologyItems: [
				{
					term: "Selectivity",
					meaning: "Ratio of distinct values to total rows in a column.",
				},
			],
			commonMisconceptions: [
				"Adding an index on every column makes all queries faster.",
			],
			whenUsed:
				"When troubleshooting slow read queries in production databases.",
			interviewAngle:
				"Interviewers probe how composite index column order affects range scans.",
			recommendedResources: [
				{
					title: "Official Docs",
					url: "https://www.postgresql.org/docs/current/indexes.html",
				},
				{
					title: "Unverified Random Blog",
					url: "https://unverified.example.invalid/post",
				},
			],
		},
		sourceChunkCodes: ["CONCEPT-001"],
	};
}

function makeValidChallenges(): CareerQuestChallengesOutput {
	return {
		challenges: [
			{
				id: "ch-sc",
				shortTitle: "Selectivity choice",
				challengeType: "conceptual",
				responseMode: "single_choice",
				prompt:
					"Which predicate allows PostgreSQL to use a standard B-tree index on created_at?",
				choiceOptions: [
					{
						id: "a",
						label: "created_at >= '2026-01-01' AND created_at < '2026-02-01'",
					},
					{ id: "b", label: "EXTRACT(YEAR FROM created_at) = 2026" },
					{ id: "c", label: "CAST(created_at AS TEXT) LIKE '2026%'" },
				],
				correctOptionId: "a",
				referenceAnswer:
					"Range predicates keep the column sargable so the B-tree index can be traversed.",
				takeawayTip: "Keep indexed columns bare on one side of comparisons.",
				requiredConcepts: ["sargable predicate", "B-tree range scan"],
				conceptCriteria: [
					{ label: "Sargable predicate", signals: ["sargable", "range"] },
				],
				commonMisconceptions: [],
				hint: "Check which predicate avoids transforming the indexed column.",
				workedExample: "Rewrite date truncation into half-open range bounds.",
				simplerPractice: {
					prompt:
						"Does wrapping an indexed column in LOWER() break a plain B-tree lookup?",
					options: [
						{
							id: "a",
							label: "Yes, unless a matching functional index exists.",
						},
						{ id: "b", label: "No, plain indexes ignore functions." },
						{ id: "c", label: "Only on integer columns." },
					],
					correctOptionId: "a",
					explanation:
						"A plain B-tree indexes raw values, not transformed output.",
				},
				followUpQuestions: [],
				sourceChunkCodes: ["CONCEPT-001"],
				maxPoints: 30,
			},
			{
				id: "ch-mc",
				shortTitle: "Index trade-offs",
				challengeType: "comparison",
				responseMode: "multiple_choice",
				prompt:
					"Select ALL valid trade-offs to weigh before creating a new composite index.",
				choiceOptions: [
					{ id: "a", label: "Additional write overhead on INSERT and UPDATE" },
					{ id: "b", label: "Extra disk storage and buffer pool memory" },
					{
						id: "c",
						label: "Indexes automatically eliminate all SQL injection",
					},
					{
						id: "d",
						label: "Column order matching equality before range filters",
					},
				],
				correctOptionIds: ["a", "b", "d"],
				referenceAnswer:
					"Indexes add write overhead and storage cost while requiring leftmost prefix ordering.",
				takeawayTip:
					"Balance read latency wins against write and storage overhead.",
				requiredConcepts: ["write overhead", "leftmost prefix"],
				conceptCriteria: [
					{ label: "Write overhead", signals: ["write", "insert", "update"] },
				],
				commonMisconceptions: [],
				hint: "Think about what happens during writes and storage allocation.",
				workedExample:
					"Compare index maintenance cost on high-write event tables.",
				followUpQuestions: [],
				sourceChunkCodes: ["CONCEPT-001"],
				maxPoints: 30,
			},
			{
				id: "ch-code",
				shortTitle: "Fix SQL predicate",
				challengeType: "debugging",
				responseMode: "code_response",
				prompt:
					"Rewrite the non-sargable SQL query so it can use an index on orders(customer_id, created_at).",
				codeStarter:
					"SELECT id FROM orders WHERE customer_id = $1 AND DATE(created_at) = '2026-03-10';",
				codeLanguage: "sql",
				referenceAnswer:
					"SELECT id FROM orders WHERE customer_id = $1 AND created_at >= '2026-03-10' AND created_at < '2026-03-11';",
				takeawayTip:
					"Replace DATE(col) equality with half-open timestamp bounds.",
				requiredConcepts: ["half-open range", "composite index"],
				conceptCriteria: [
					{ label: "Half-open range", signals: [">=", "<", "2026-03-11"] },
				],
				commonMisconceptions: [],
				hint: "Use >= start of day and < next day.",
				workedExample: "Timestamp ranges allow index-only scans.",
				followUpQuestions: [],
				sourceChunkCodes: ["CONCEPT-001"],
				maxPoints: 20,
			},
		],
		scoringGuideRef: "rkp:data-analyst:v1",
		technicalVersion: "2026.2",
	};
}

test("semantic validator normalizes points to 100, filters unverified URLs, and rejects invalid/duplicate/disallowed AI output", () => {
	const discover = makeValidDiscover();
	const challengesOutput = makeValidChallenges();

	// 1. Valid output passes, normalizes maxPoints (30+30+20 = 80 -> sums to 100), and filters unverified URL
	const ok = validateAndNormalizeGeneratedMission({
		discover,
		challengesOutput,
		allowedProvenance: [
			{
				sourceUrl: "https://www.postgresql.org/docs/current/indexes.html",
				publisher: "PostgreSQL",
				sourceType: "official_docs",
				verificationStatus: "verified",
				lastReviewedAt: "2026-01-01T00:00:00Z",
			},
		],
		existingPrompts: [],
		retrievedChunkCodes: new Set(["CONCEPT-001"]),
		estimatedMinutes: 12,
	});
	assert.equal(ok.valid, true);
	assert.ok(ok.normalizedContent);
	const sumPoints = ok.normalizedContent.challenges.reduce(
		(acc, ch) => acc + ch.maxPoints,
		0,
	);
	assert.equal(sumPoints, 100);
	assert.equal(
		ok.normalizedContent.discoverStage?.recommendedResources.length,
		1,
	);
	assert.equal(
		ok.normalizedContent.discoverStage?.recommendedResources[0]?.url,
		"https://www.postgresql.org/docs/current/indexes.html",
	);

	// 2. Invalid correctOptionId is rejected
	const badChoice = makeValidChallenges();
	const firstBadChallenge = badChoice.challenges[0];
	assert.ok(firstBadChallenge);
	firstBadChallenge.correctOptionId = "z";
	const badChoiceRes = validateAndNormalizeGeneratedMission({
		discover,
		challengesOutput: badChoice,
		allowedProvenance: [],
		existingPrompts: [],
		retrievedChunkCodes: new Set(["CONCEPT-001"]),
		estimatedMinutes: 12,
	});
	assert.equal(badChoiceRes.valid, false);
	assert.ok(
		badChoiceRes.issues.some((i) => i.code === "INVALID_CORRECT_OPTION_ID"),
	);

	// 3. Duplicate prompt against existing track prompts is rejected
	const firstChallenge = challengesOutput.challenges[0];
	assert.ok(firstChallenge);
	const dupRes = validateAndNormalizeGeneratedMission({
		discover,
		challengesOutput,
		allowedProvenance: [],
		existingPrompts: [firstChallenge.prompt],
		retrievedChunkCodes: new Set(["CONCEPT-001"]),
		estimatedMinutes: 12,
	});
	assert.equal(dupRes.valid, false);
	assert.ok(dupRes.issues.some((i) => i.code === "DUPLICATE_EXISTING_PROMPT"));

	// 4. Disallowed emotion/personality inference language is rejected (Doc §12.4)
	const badLangDiscover = makeValidDiscover();
	badLangDiscover.missionBrief =
		"This mission uses emotion recognition and facial expression scoring to evaluate your personality trait.";
	const badLangRes = validateAndNormalizeGeneratedMission({
		discover: badLangDiscover,
		challengesOutput,
		allowedProvenance: [],
		existingPrompts: [],
		retrievedChunkCodes: new Set(["CONCEPT-001"]),
		estimatedMinutes: 12,
	});
	assert.equal(badLangRes.valid, false);
	assert.ok(badLangRes.issues.some((i) => i.code === "DISALLOWED_LANGUAGE"));

	// 5. Retry variant repeating original prompt or changing responseMode is rejected
	const samePromptRetry = validateRetryVariant({
		originalPrompt: firstChallenge.prompt,
		expectedResponseMode: "single_choice",
		variant: {
			prompt: firstChallenge.prompt,
			responseMode: "single_choice",
			choiceOptions: firstChallenge.choiceOptions,
			correctOptionId: "a",
			referenceAnswer: "Range predicate preserves index usability.",
			requiredConcepts: ["sargable predicate"],
			conceptCriteria: [{ label: "Sargable", signals: ["range"] }],
		},
	});
	assert.equal(samePromptRetry.valid, false);
	assert.ok(samePromptRetry.issues.some((i) => i.code === "RETRY_TOO_SIMILAR"));
});

test("learner-safe mission serializer strips all protected answer keys, rubrics, and unrevealed assistance", () => {
	const validated = validateAndNormalizeGeneratedMission({
		discover: makeValidDiscover(),
		challengesOutput: makeValidChallenges(),
		allowedProvenance: [],
		existingPrompts: [],
		retrievedChunkCodes: new Set(["CONCEPT-001"]),
		estimatedMinutes: 12,
	});
	assert.ok(validated.normalizedContent);

	const fakeMission = {
		id: crypto.randomUUID(),
		careerTrackId: crypto.randomUUID(),
		packId: crypto.randomUUID(),
		skillNodeId: null,
		chapterNodeId: null,
		conceptNodeId: null,
		prerequisiteChapterNodeId: null,
		batchId: null,
		missionType: "standard" as const,
		difficulty: "intermediate" as const,
		title: "SQL Query Optimization Essentials",
		questDate: null,
		sortOrder: 1,
		estimatedMinutes: 12,
		passThreshold: 70,
		restrictsAssistanceDuringAttempt: false,
		contentVersion: "1.0.0",
		packVersion: "1.0.0",
		scoringGuideRef: "rkp:data-analyst:v1",
		promptVersion: "1.0.0",
		aiProvider: "sandbox",
		aiModel: "sandbox-reasoning",
		validationStatus: "passed",
		reviewStatus: "approved" as const,
		generatedByUserId: null,
		reviewedByUserId: null,
		reviewedAt: null,
		reviewNote: null,
		maxPoints: "100.00",
		maxXp: 50,
		content: validated.normalizedContent,
		generationMetadata: {
			retrievedChunkRefs: [],
			validationIssues: [],
			repairAttempts: 0,
		},
		createdAt: new Date(),
		updatedAt: new Date(),
	};

	const serialized = serializeMissionForLearner({ mission: fakeMission });
	const json = JSON.stringify(serialized);
	for (const forbiddenKey of [
		"correctOptionId",
		"correctOptionIds",
		"referenceAnswer",
		"conceptCriteria",
		"requiredConcepts",
		"retryVariant",
	]) {
		assert.equal(
			json.includes(`"${forbiddenKey}"`),
			false,
			`Forbidden key ${forbiddenKey} leaked into learner mission payload`,
		);
	}
	assert.equal(serialized.challenges[0]?.revealedHint, null);
	assert.equal(serialized.challenges[0]?.revealedWorkedExample, null);
	assert.equal(serialized.challenges[0]?.revealedSimplerPractice, null);
	assert.equal(serialized.challenges[0]?.hasHint, true);
	assert.equal(serialized.challenges[0]?.hasSimplerPractice, true);
});

test("career-track-agnostic RKP mission generation works across distinct tracks (backend, data-analyst, ui-ux-designer) and handles AI failure cleanly", async (t) => {
	if (!dbReady) {
		t.skip("Local PostgreSQL not available");
		return;
	}

	const { getDb } = await import("../db/index.js");
	const db = getDb();
	const suffix = crypto.randomUUID().slice(0, 8);

	const [actor] = await db
		.insert(users)
		.values({
			email: `cq-ai-test-${suffix}@example.com`,
			passwordHash: "hash",
			fullName: "CQ AI Test User",
			role: "platform_admin",
			status: "active",
			emailVerifiedAt: new Date(),
		})
		.returning();
	assert.ok(actor);
	createdUserIds.push(actor.id);

	const targetSlugs = ["backend-developer", "data-analyst", "ui-ux-designer"];
	const tracks = await db
		.select()
		.from(careerTracks)
		.where(inArray(careerTracks.slug, targetSlugs));

	assert.ok(
		tracks.length >= 2,
		"Expected multiple distinct Career Tracks in DB for career-track-agnostic testing",
	);

	for (const track of tracks) {
		if (!track.activePackId) {
			continue;
		}
		const nodes = await db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, track.id));
		const concept = nodes.find((n) => n.nodeType === "concept");
		assert.ok(concept, `Expected concept node in ${track.slug}`);

		const idemKey = `test-gen-${track.slug}-${suffix}`;
		const generated = await careerQuestAiService.generateCareerQuestMission({
			actorUserId: actor.id,
			careerTrackId: track.id,
			conceptNodeId: concept.id,
			missionType: "standard",
			difficulty: "advanced",
			challengeCount: 3,
			idempotencyKey: idemKey,
			forceNew: true,
			skipQuotaCheck: true,
		});

		createdGenerationIds.push(generated.generation.id);
		assert.ok(generated.mission);
		createdMissionIds.push(generated.mission.id);

		assert.equal(generated.generation.status, "completed");
		assert.equal(generated.mission.careerTrackId, track.id);
		assert.equal(generated.mission.packId, track.activePackId);
		assert.ok(generated.mission.packVersion);
		assert.ok(generated.mission.promptVersion);
		assert.equal(generated.mission.validationStatus, "passed");
		assert.equal(generated.mission.content.challenges.length, 3);

		// Verify track-appropriate challenge formats (UI/UX never requires code_response; data-analyst uses SQL)
		const modes = generated.mission.content.challenges.map(
			(c) => c.responseMode,
		);
		if (track.slug === "ui-ux-designer") {
			assert.equal(modes.includes("code_response"), false);
		} else if (track.slug === "data-analyst") {
			const codeChallenge = generated.mission.content.challenges.find(
				(c) => c.responseMode === "code_response",
			);
			assert.equal(codeChallenge?.codeLanguage, "sql");
		}

		// Idempotent replay returns exact same mission without creating duplicate rows
		const replay = await careerQuestAiService.generateCareerQuestMission({
			actorUserId: actor.id,
			careerTrackId: track.id,
			conceptNodeId: concept.id,
			missionType: "standard",
			idempotencyKey: idemKey,
			forceNew: true,
			skipQuotaCheck: true,
		});
		assert.equal(replay.reusedExisting, true);
		assert.equal(replay.mission?.id, generated.mission.id);
	}

	// Verify AI timeout / failure recovery: never fabricates a passing mission!
	const firstTrack = tracks[0];
	assert.ok(firstTrack);
	const originalExecute = aiGatewayService.executeWorkflow;
	try {
		aiGatewayService.executeWorkflow = (async () => {
			throw new AppError(
				502,
				"AI_OUTPUT_VALIDATION_FAILED",
				"Simulated AI provider timeout / schema failure",
			);
		}) as typeof aiGatewayService.executeWorkflow;

		await assert.rejects(
			() =>
				careerQuestAiService.generateCareerQuestMission({
					actorUserId: actor.id,
					careerTrackId: firstTrack.id,
					missionType: "standard",
					forceNew: true,
					skipQuotaCheck: true,
				}),
			(err: unknown) =>
				err instanceof AppError &&
				err.statusCode === 502 &&
				err.code === "AI_OUTPUT_VALIDATION_FAILED",
		);

		// Verify the failed generation record was persisted with status = 'failed'
		const failedRows = await db
			.select()
			.from(missionGenerations)
			.where(eq(missionGenerations.userId, actor.id));
		const failedGen = failedRows.find((g) => g.status === "failed");
		assert.ok(failedGen, "Expected failed mission_generations audit record");
		createdGenerationIds.push(failedGen.id);
		assert.equal(failedGen.errorCode, "AI_OUTPUT_VALIDATION_FAILED");
		assert.equal(failedGen.targetMissionId, null);
	} finally {
		aiGatewayService.executeWorkflow = originalExecute;
	}
});
