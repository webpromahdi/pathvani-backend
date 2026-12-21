import "dotenv/config";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { users } from "../db/schema/auth.js";
import { batches } from "../db/schema/batch.js";
import { careerTracks } from "../db/schema/career-track.js";
import { enrollments } from "../db/schema/enrollment.js";
import { auditLogs } from "../db/schema/governance.js";
import { placeEnrollmentInOpenBatch } from "../modules/batch/batch.service.js";
import {
	addCalendarMonthsToDateKey,
	getDhakaDateString,
} from "../utils/dhaka-date.js";
import { createAccessToken } from "../utils/jwt.js";

let server: import("node:http").Server | undefined;
let baseUrl = "";
let dbReady = false;

const createdUserIds: string[] = [];
const createdEnrollmentIds: string[] = [];
const createdBatchIds: string[] = [];
let createdTrackId: string | null = null;

before(async () => {
	process.env.NODE_ENV = "test";
	process.env.ENABLE_BACKGROUND_JOBS = "false";
	process.env.AI_PROVIDER = "sandbox";
	process.env.STORAGE_PROVIDER = "sandbox";
	process.env.DATABASE_URL ??=
		"postgresql://test:test@127.0.0.1:5432/pathvani_test";
	process.env.JWT_ACCESS_SECRET ??= "test-access-secret";
	process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";
	process.env.REDIS_HOST ??= "127.0.0.1";
	process.env.SMTP_USERNAME ??= "test";
	process.env.SMTP_PASSWORD ??= "test";
	process.env.EMAIL_SENDER ??= "test@example.com";

	const { default: app } = await import("../app.js");
	server = app.listen(0);
	await new Promise<void>((resolve) => server?.once("listening", resolve));
	const address = server.address() as AddressInfo;
	baseUrl = `http://127.0.0.1:${address.port}`;

	try {
		const { getPool } = await import("../db/index.js");
		await getPool().query("SELECT 1");
		dbReady = true;
	} catch {
		dbReady = false;
	}
});

after(async () => {
	if (dbReady) {
		const { getDb } = await import("../db/index.js");
		const db = getDb();
		if (createdEnrollmentIds.length > 0) {
			await db
				.delete(auditLogs)
				.where(inArray(auditLogs.targetId, createdEnrollmentIds));
			await db
				.delete(enrollments)
				.where(inArray(enrollments.id, createdEnrollmentIds));
		}
		if (createdTrackId) {
			await db.delete(batches).where(eq(batches.careerTrackId, createdTrackId));
			await db.delete(careerTracks).where(eq(careerTracks.id, createdTrackId));
		} else if (createdBatchIds.length > 0) {
			await db.delete(batches).where(inArray(batches.id, createdBatchIds));
		}
		if (createdUserIds.length > 0) {
			await db
				.delete(auditLogs)
				.where(inArray(auditLogs.actorUserId, createdUserIds));
			await db.delete(users).where(inArray(users.id, createdUserIds));
		}
	}

	if (server) {
		await new Promise<void>((resolve, reject) =>
			server?.close((error) => (error ? reject(error) : resolve())),
		);
	}
	const { closeDb } = await import("../db/index.js");
	const { closeRedis } = await import("../lib/redis.js");
	await Promise.allSettled([closeRedis(), closeDb()]);
});

test("concurrent auto-placement serializes at capacity boundary, creates single overflow batch with +3m endDate, and serves zero-PII LearnerBatchView", async (t) => {
	if (!dbReady) {
		t.skip("Local PostgreSQL not available");
		return;
	}

	const { getDb } = await import("../db/index.js");
	const db = getDb();
	const suffix = crypto.randomUUID().slice(0, 8);
	const todayDhaka = getDhakaDateString(new Date());

	// Isolated temporary Career Track + capacity-2 open Batch (never mutates seeded tracks!)
	const trackRows = await db
		.insert(careerTracks)
		.values({
			slug: `test-batch-track-${suffix}`,
			name: `Batch Test Track ${suffix}`,
			category: "Testing",
			description: "Temporary test track for concurrent batch placement.",
		})
		.returning();
	const track = trackRows[0];
	assert.ok(track);
	createdTrackId = track.id;

	const batchRows = await db
		.insert(batches)
		.values({
			careerTrackId: track.id,
			name: `Initial Cap-2 Batch ${suffix}`,
			code: `TST-CAP2-${suffix.toUpperCase()}`,
			capacity: 2,
			startDate: todayDhaka,
			endDate: addCalendarMonthsToDateKey(todayDhaka, 3),
			status: "open",
		})
		.returning();
	const initialBatch = batchRows[0];
	assert.ok(initialBatch);
	createdBatchIds.push(initialBatch.id);

	const makeLearner = async (
		tag: string,
		options: { paid: boolean; prePlacedBatchId?: string },
	) => {
		const uRows = await db
			.insert(users)
			.values({
				fullName: `Batch Learner ${tag} ${suffix}`,
				email: `batch-${tag}-${suffix}@pathvani.test`,
				role: "learner",
				status: "active",
				authProvider: "credential",
				emailVerifiedAt: new Date(),
			})
			.returning();
		const user = uRows[0];
		assert.ok(user);
		createdUserIds.push(user.id);

		const eRows = await db
			.insert(enrollments)
			.values({
				userId: user.id,
				careerTrackId: track.id,
				batchId: options.prePlacedBatchId ?? null,
				batchJoinedAt: options.prePlacedBatchId ? new Date() : null,
				accessTier: options.paid ? "paid_pass" : "free",
				status: "active",
				passStartedAt: options.paid ? new Date() : null,
				passExpiresAt: options.paid
					? new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)
					: null,
			})
			.returning();
		const enrollment = eRows[0];
		assert.ok(enrollment);
		createdEnrollmentIds.push(enrollment.id);

		return {
			user,
			enrollment,
			token: createAccessToken({ userId: user.id, role: "learner" }),
		};
	};

	// Pre-fill initialBatch to 1/2
	await makeLearner("prefill", {
		paid: true,
		prePlacedBatchId: initialBatch.id,
	});

	// Two concurrent paid activations racing for the last slot in initialBatch
	const learnerA = await makeLearner("raceA", { paid: true });
	const learnerB = await makeLearner("raceB", { paid: true });
	const freeLearner = await makeLearner("free", { paid: false });

	const [resA, resB] = await Promise.all([
		placeEnrollmentInOpenBatch({
			enrollmentId: learnerA.enrollment.id,
			actorUserId: learnerA.user.id,
		}),
		placeEnrollmentInOpenBatch({
			enrollmentId: learnerB.enrollment.id,
			actorUserId: learnerB.user.id,
		}),
	]);

	// One filled the last slot of initialBatch, the other triggered exactly one overflow batch!
	assert.notEqual(resA.batch.id, resB.batch.id);
	const allTrackBatches = await db
		.select()
		.from(batches)
		.where(eq(batches.careerTrackId, track.id));
	assert.equal(allTrackBatches.length, 2);

	const updatedInitial = allTrackBatches.find((b) => b.id === initialBatch.id);
	const overflowBatch = allTrackBatches.find((b) => b.id !== initialBatch.id);
	assert.ok(updatedInitial);
	assert.ok(overflowBatch);
	assert.equal(updatedInitial.status, "full");
	assert.equal(overflowBatch.status, "open");
	assert.equal(overflowBatch.capacity, 60);
	assert.equal(
		overflowBatch.endDate,
		addCalendarMonthsToDateKey(overflowBatch.startDate, 3),
	);

	// Duplicate placement call is idempotent
	const idempotentAgain = await placeEnrollmentInOpenBatch({
		enrollmentId: learnerA.enrollment.id,
		actorUserId: learnerA.user.id,
	});
	assert.equal(idempotentAgain.alreadyPlaced, true);
	assert.equal(idempotentAgain.batch.id, resA.batch.id);

	// Learner Batch API returns non-PII LearnerBatchView + joinedAt
	const batchApiRes = await fetch(
		`${baseUrl}/api/v1/batches/enrollments/${learnerA.enrollment.id}`,
		{ headers: { Authorization: `Bearer ${learnerA.token}` } },
	);
	assert.equal(batchApiRes.status, 200);
	const batchApiBody = (await batchApiRes.json()) as {
		success: boolean;
		data: {
			batch: Record<string, unknown> & {
				id: string;
				enrolledCount: number;
				capacity: number;
				joinedAt: string | null;
			};
		};
	};
	assert.equal(batchApiBody.success, true);
	assert.equal(batchApiBody.data.batch.id, resA.batch.id);
	assert.ok(batchApiBody.data.batch.joinedAt);
	// Strictly zero peer PII keys
	assert.equal("members" in batchApiBody.data.batch, false);
	assert.equal("learners" in batchApiBody.data.batch, false);
	assert.equal("emails" in batchApiBody.data.batch, false);

	// GET /api/v1/batches/me works for placed learner
	const myBatchRes = await fetch(`${baseUrl}/api/v1/batches/me`, {
		headers: { Authorization: `Bearer ${learnerA.token}` },
	});
	assert.equal(myBatchRes.status, 200);

	// Free unplaced learner receives { batch: null }
	const freeBatchRes = await fetch(
		`${baseUrl}/api/v1/batches/enrollments/${freeLearner.enrollment.id}`,
		{ headers: { Authorization: `Bearer ${freeLearner.token}` } },
	);
	assert.equal(freeBatchRes.status, 200);
	const freeBatchBody = (await freeBatchRes.json()) as {
		data: { batch: null };
	};
	assert.equal(freeBatchBody.data.batch, null);

	// Cross-learner ownership check returns 403
	const crossRes = await fetch(
		`${baseUrl}/api/v1/batches/enrollments/${learnerA.enrollment.id}`,
		{ headers: { Authorization: `Bearer ${learnerB.token}` } },
	);
	assert.equal(crossRes.status, 403);
});
