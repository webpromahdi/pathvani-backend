import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
	buildExpiredCvCleanupRunKey,
	EXPIRED_CV_CLEANUP_JOB_NAME,
	expiredCvCleanupJobDefinition,
} from "../jobs/expired-cv-cleanup.job.js";
import { REGISTERED_JOBS, triggerExpiredCvCleanup } from "../jobs/index.js";
import { closeRedis } from "../lib/redis.js";
import {
	cacheExtractedCvText,
	getCachedCvText,
} from "../lib/storage/cv-text-extractor.js";
import { purgeSingleExpiredCvRow } from "../lib/storage/cv-storage.service.js";
import { SandboxStorageAdapter } from "../lib/storage/sandbox-storage.adapter.js";
import { AppError } from "../utils/app-error.js";

test("F-15: expired_cv_cleanup job is registered in REGISTERED_JOBS with hourly Asia/Dhaka schedule", () => {
	assert.equal(typeof triggerExpiredCvCleanup, "function");
	const registered = REGISTERED_JOBS.find(
		(job) => job.jobName === EXPIRED_CV_CLEANUP_JOB_NAME,
	);
	assert.ok(
		registered,
		"expired_cv_cleanup must be registered in src/jobs/index.ts REGISTERED_JOBS",
	);
	assert.equal(registered, expiredCvCleanupJobDefinition);

	// Hourly key in Asia/Dhaka (UTC+6): 2026-12-27T18:15:00Z -> 2026-12-28T00 in Dhaka
	const runKey = buildExpiredCvCleanupRunKey(
		new Date("2026-12-27T18:15:00.000Z"),
	);
	assert.equal(runKey, "expired_cv_cleanup:2026-12-28T00");

	assert.equal(
		expiredCvCleanupJobDefinition.shouldRunOnTick({
			dateKey: "2026-12-28",
			mondayDateKey: "2026-12-28",
			isoWeekday: 1,
			hour: 0,
			minute: 15,
		}),
		true,
	);
	assert.equal(
		expiredCvCleanupJobDefinition.shouldRunOnTick({
			dateKey: "2026-12-28",
			mondayDateKey: "2026-12-28",
			isoWeekday: 1,
			hour: 0,
			minute: 16,
		}),
		false,
	);
});

test("F-15: purgeSingleExpiredCvRow removes expired file, clears cached CV text, nulls DB cvAsset, and logs non-PII audit", async () => {
	const adapter = new SandboxStorageAdapter();
	const uploadedAt = new Date("2026-12-01T00:00:00.000Z");
	const expiresAt = new Date("2026-12-10T00:00:00.000Z");
	const uploaded = await adapter.uploadCv({
		folder: "pathvani/cvs",
		publicId: "expired_cv_test_1",
		sanitizedFileName: "secret_learner_resume.pdf",
		buffer: Buffer.from("%PDF-1.4\nexpired test cv"),
		mimeType: "application/pdf",
		purpose: "diagnostic_temp",
		uploadedAt,
		expiresAt,
	});
	const enrollmentId = "e1000000-0000-4000-8000-000000000099";
	const cached = await cacheExtractedCvText(
		enrollmentId,
		"Extracted CV text for cleanup test",
		new Date(Date.now() + 60_000),
	);
	assert.equal(adapter.hasFile(uploaded.cloudinaryPublicId), true);
	assert.ok(await getCachedCvText(enrollmentId, cached.cacheKey));

	let clearedEnrollmentId: string | null = null;
	const auditEntries: Array<{
		action: string;
		metadata?: Record<string, unknown>;
	}> = [];

	await purgeSingleExpiredCvRow(
		{
			id: enrollmentId,
			cvAsset: { ...uploaded, extractedTextCacheKey: cached.cacheKey },
		},
		{
			adapter,
			clearEnrollmentCvAsset: async (id) => {
				clearedEnrollmentId = id;
			},
			recordPurgeAudit: async (entry) => {
				auditEntries.push(entry);
			},
		},
	);

	assert.equal(adapter.hasFile(uploaded.cloudinaryPublicId), false);
	assert.equal(await getCachedCvText(enrollmentId, cached.cacheKey), null);
	assert.equal(clearedEnrollmentId, enrollmentId);
	const auditEntry = auditEntries[0];
	assert.ok(auditEntry);
	assert.equal(auditEntry.action, "cv.expired_purged");
	// Ensure no filename/PII is leaked in audit metadata
	const serializedMeta = JSON.stringify(auditEntry.metadata ?? {});
	assert.equal(serializedMeta.includes("secret_learner_resume.pdf"), false);
});

test("F-15: purgeSingleExpiredCvRow treats already-missing storage objects (404 / not found) idempotently on retry", async () => {
	const enrollmentId = "e1000000-0000-4000-8000-000000000100";
	let dbCleared = false;

	await purgeSingleExpiredCvRow(
		{
			id: enrollmentId,
			cvAsset: {
				cloudinaryPublicId: "pathvani/cvs/already_deleted",
				url: "https://sandbox-storage.pathvani.local/already_deleted",
				fileName: "resume.pdf",
				fileSize: 128,
				mimeType: "application/pdf",
				accessMode: "authenticated",
				uploadedAt: "2026-12-01T00:00:00.000Z",
				expiresAt: "2026-12-10T00:00:00.000Z",
			},
		},
		{
			adapter: {
				deleteFile: async () => {
					throw new AppError(404, "CV_STORAGE_NOT_FOUND", "Resource not found");
				},
			},
			clearEnrollmentCvAsset: async () => {
				dbCleared = true;
			},
			recordPurgeAudit: async () => {},
		},
	);

	assert.equal(dbCleared, true);
});

after(async () => {
	await closeRedis();
});
