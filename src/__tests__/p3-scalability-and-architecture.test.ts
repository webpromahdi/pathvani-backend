import "./helpers/test-env.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import express from "express";
import type { Enrollment } from "../db/schema/enrollment.js";
import type { MissionGeneration } from "../db/schema/quest-mission.js";
import { createRateLimiter } from "../middleware/rate-limiter.js";
import { requestIdMiddleware } from "../middleware/request-id.js";
import { SQUAD_ROOM_AVAILABLE } from "../modules/batch/batch.service.js";
import {
	getActiveMissionGenerationCount,
	isMissionGenerationStale,
	trackMissionGenerationPromise,
	waitForActiveMissionGenerations,
} from "../modules/career-quest/career-quest-ai.service.js";
import {
	clearConfigurationCache,
	getCachedActiveConfigurationForTest,
	setCachedActiveConfigurationForTest,
	type TypedConfiguration,
} from "../modules/configuration/configuration.service.js";
import { DEFAULT_CONFIGURATION_PAYLOADS } from "../modules/configuration/configuration.validation.js";
import {
	buildBulkPausedSprintDayRows,
	buildPauseQuotaSummary,
} from "../modules/sprint/sprint-pause.service.js";
import { logger } from "../utils/logger.js";

function makeEnrollment(overrides: Partial<Enrollment> = {}): Enrollment {
	const now = new Date("2026-12-20T06:00:00.000Z");
	return {
		id: "e3000000-0000-4000-8000-000000000001",
		userId: "u3000000-0000-4000-8000-000000000001",
		careerTrackId: "c3000000-0000-4000-8000-000000000001",
		batchId: null,
		batchJoinedAt: null,
		squadId: null,
		accessTier: "paid_pass",
		status: "active",
		passStartedAt: new Date("2026-12-01T00:00:00.000Z"),
		passExpiresAt: new Date("2027-03-01T00:00:00.000Z"),
		sprintSetupCompletedAt: new Date("2026-12-01T01:00:00.000Z"),
		pendingScheduleChange: null,
		intakeProfile: {
			weeklyStudyDays: 5,
			preferredPace: "standard",
			selfReportedSkills: [],
		},
		intakeDraft: null,
		onboardingState: {
			careerTrackSelectedAt: null,
			profileCompletedAt: null,
			cvUploadedAt: null,
		},
		preMentorScore: "55.00",
		mentorScore: null,
		readinessScore: "55.00",
		mockInterviewUnlocked: true,
		verifiedJobsUnlocked: false,
		verifiedJobsEverUnlocked: false,
		xpTotal: 0,
		practiceCredits: 3,
		currentStreak: 0,
		longestStreak: 0,
		skillMap: {},
		achievements: [],
		cvAsset: null,
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
}

function makePauseLimitsConfig(): TypedConfiguration<"pause_limits"> {
	const now = new Date("2026-12-01T00:00:00.000Z");
	return {
		id: "cfg-pause-1",
		configType: "pause_limits",
		version: 1,
		careerTrackId: null,
		payload: DEFAULT_CONFIGURATION_PAYLOADS.pause_limits,
		isActive: true,
		createdBy: null,
		effectiveFrom: now,
		createdAt: now,
		updatedAt: now,
	};
}

test("F-22: buildPauseQuotaSummary uses preloaded pauses and pauseLimitsConfig without querying DB", async () => {
	const enrollment = makeEnrollment();
	const pauseLimitsConfig = makePauseLimitsConfig();
	const summary = await buildPauseQuotaSummary(
		enrollment,
		[],
		new Date("2026-12-20T06:00:00.000Z"),
		[],
		pauseLimitsConfig,
	);
	assert.equal(
		summary.config.limits.maxSelfDeclaredExamPauseDaysPerPass,
		pauseLimitsConfig.payload.maxSelfDeclaredExamPauseDaysPerPass,
	);
	assert.equal(summary.todayDate, "2026-12-20");
});

test("F-22: buildBulkPausedSprintDayRows builds one row per date preserving existing notes", () => {
	const enrollment = makeEnrollment();
	const existingNotesByDate = new Map<string, string | null>([
		["2026-12-21", "existing note"],
	]);

	const rows = buildBulkPausedSprintDayRows({
		enrollment,
		dates: ["2026-12-21", "2026-12-22"],
		dayType: "exam_pause",
		pauseStatus: "self_declared",
		pauseReviewRequestId: null,
		pauseRecordId: "pause-123",
		scoreConfigId: "score-cfg-1",
		note: null,
		existingNotesByDate,
	});

	assert.equal(rows.length, 2);
	assert.equal(rows[0]?.calendarDate, "2026-12-21");
	assert.equal(rows[0]?.note, "existing note");
	assert.equal(rows[0]?.pauseRecordId, "pause-123");
	assert.equal(rows[1]?.calendarDate, "2026-12-22");
	assert.equal(rows[1]?.note, null);
	assert.equal(rows[1]?.plannedTasks.length, 0);
});

function makeMissionGeneration(
	overrides: Partial<MissionGeneration> = {},
): MissionGeneration {
	const now = new Date("2026-12-20T06:00:00.000Z");
	return {
		id: "mg-1",
		enrollmentId: "e3000000-0000-4000-8000-000000000001",
		userId: "u3000000-0000-4000-8000-000000000001",
		careerTrackId: "c3000000-0000-4000-8000-000000000001",
		packId: null,
		packVersion: null,
		skillNodeId: null,
		chapterNodeId: null,
		conceptNodeId: null,
		missionType: "standard",
		difficulty: "beginner",
		targetMissionId: null,
		status: "generating",
		stage: "generating_challenges",
		idempotencyKey: null,
		promptVersion: null,
		aiProvider: null,
		aiModel: null,
		generatorMode: "deterministic_fallback",
		retrievedChunkRefs: [],
		validationReport: {},
		errorCode: null,
		errorMessage: null,
		startedAt: now,
		completedAt: null,
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
}

test("F-26: isMissionGenerationStale flags non-terminal rows past threshold and ignores fresh/terminal rows", () => {
	const now = new Date("2026-12-20T06:10:00.000Z");
	const staleUpdated = new Date("2026-12-20T06:00:00.000Z");
	const freshUpdated = new Date("2026-12-20T06:09:00.000Z");

	assert.equal(
		isMissionGenerationStale(
			makeMissionGeneration({ status: "generating", updatedAt: staleUpdated }),
			now,
			180_000,
		),
		true,
	);
	assert.equal(
		isMissionGenerationStale(
			makeMissionGeneration({ status: "queued", updatedAt: staleUpdated }),
			now,
			180_000,
		),
		true,
	);
	assert.equal(
		isMissionGenerationStale(
			makeMissionGeneration({ status: "generating", updatedAt: freshUpdated }),
			now,
			180_000,
		),
		false,
	);
	assert.equal(
		isMissionGenerationStale(
			makeMissionGeneration({ status: "completed", updatedAt: staleUpdated }),
			now,
			180_000,
		),
		false,
	);
	assert.equal(
		isMissionGenerationStale(
			makeMissionGeneration({ status: "failed", updatedAt: staleUpdated }),
			now,
			180_000,
		),
		false,
	);
});

test("F-26: trackMissionGenerationPromise tracks in-flight count and waitForActiveMissionGenerations drains it", async () => {
	assert.equal(getActiveMissionGenerationCount(), 0);
	let resolveWork: (() => void) | undefined;
	const deferred = new Promise<void>((resolve) => {
		resolveWork = resolve;
	});
	trackMissionGenerationPromise(deferred);
	assert.equal(getActiveMissionGenerationCount(), 1);

	let waited = false;
	const drainPromise = waitForActiveMissionGenerations(2_000).then(() => {
		waited = true;
	});
	assert.equal(waited, false);
	resolveWork?.();
	await drainPromise;
	assert.equal(waited, true);
	assert.equal(getActiveMissionGenerationCount(), 0);
});

test("F-32: logger emits valid single-line JSON with timestamp, level, message, and metadata", () => {
	const originalLog = console.log;
	const originalWarn = console.warn;
	const originalError = console.error;
	const captured: string[] = [];
	console.log = (...args: unknown[]) => captured.push(String(args[0]));
	console.warn = (...args: unknown[]) => captured.push(String(args[0]));
	console.error = (...args: unknown[]) => captured.push(String(args[0]));
	try {
		logger.info("request handled", { requestId: "req-1", statusCode: 200 });
		logger.warn("slow query", { durationMs: 250 });
		logger.error("boom", { code: "INTERNAL_SERVER_ERROR" });
	} finally {
		console.log = originalLog;
		console.warn = originalWarn;
		console.error = originalError;
	}

	assert.equal(captured.length, 3);
	const infoObj = JSON.parse(captured[0] ?? "{}") as Record<string, unknown>;
	assert.equal(infoObj.level, "info");
	assert.equal(infoObj.message, "request handled");
	assert.equal(infoObj.requestId, "req-1");
	assert.equal(infoObj.statusCode, 200);
	assert.equal(typeof infoObj.timestamp, "string");

	const warnObj = JSON.parse(captured[1] ?? "{}") as Record<string, unknown>;
	assert.equal(warnObj.level, "warn");
	const errorObj = JSON.parse(captured[2] ?? "{}") as Record<string, unknown>;
	assert.equal(errorObj.level, "error");
});

test("F-32: requestIdMiddleware propagates safe X-Request-Id, replaces unsafe ones, and rate limiter enforces limits offline", async () => {
	const testApp = express();
	testApp.use(requestIdMiddleware);
	testApp.use(
		createRateLimiter({ windowMs: 60_000, max: 2, prefix: "p3test" }),
	);
	testApp.get("/ping", (_req, res) => {
		res.status(200).json({ ok: true, requestId: res.locals.requestId });
	});

	const server = http.createServer(testApp);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		const addr = server.address();
		assert.ok(addr && typeof addr !== "string");
		const baseUrl = `http://127.0.0.1:${addr.port}`;

		const r1 = await fetch(`${baseUrl}/ping`, {
			headers: { "X-Request-Id": "safe-req_123:abc" },
		});
		assert.equal(r1.status, 200);
		assert.equal(r1.headers.get("x-request-id"), "safe-req_123:abc");

		const r2 = await fetch(`${baseUrl}/ping`, {
			headers: { "X-Request-Id": "bad header with spaces!" },
		});
		assert.equal(r2.status, 200);
		const generatedId = r2.headers.get("x-request-id");
		assert.ok(generatedId && generatedId !== "bad header with spaces!");

		const r3 = await fetch(`${baseUrl}/ping`);
		assert.equal(r3.status, 429);
		assert.ok(r3.headers.get("x-request-id"));
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("F-05: configuration cache returns cached entry within 60s TTL and clears on invalidation", () => {
	clearConfigurationCache();
	const cfg = makePauseLimitsConfig();
	setCachedActiveConfigurationForTest("pause_limits", null, cfg, 1_000);

	assert.equal(
		getCachedActiveConfigurationForTest("pause_limits", null, 30_000)?.id,
		cfg.id,
	);
	assert.equal(
		getCachedActiveConfigurationForTest("pause_limits", null, 61_001),
		undefined,
	);

	setCachedActiveConfigurationForTest("pause_limits", null, cfg, 100_000);
	clearConfigurationCache("pause_limits");
	assert.equal(
		getCachedActiveConfigurationForTest("pause_limits", null, 105_000),
		undefined,
	);
});

test("F-33/F-14: career-quest.controller has no direct DB imports, sprint.service has no jobs imports, and SQUAD_ROOM_AVAILABLE is centralized", () => {
	assert.equal(SQUAD_ROOM_AVAILABLE, false);

	const controllerSource = fs.readFileSync(
		path.resolve("src/modules/career-quest/career-quest.controller.ts"),
		"utf8",
	);
	assert.equal(controllerSource.includes("../../db/"), false);
	assert.equal(controllerSource.includes("getDb("), false);

	const sprintServiceSource = fs.readFileSync(
		path.resolve("src/modules/sprint/sprint.service.ts"),
		"utf8",
	);
	assert.equal(sprintServiceSource.includes("../../jobs/"), false);
});
