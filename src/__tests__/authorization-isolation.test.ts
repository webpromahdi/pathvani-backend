import "dotenv/config";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { users } from "../db/schema/auth.js";
import { careerTracks } from "../db/schema/career-track.js";
import { enrollments } from "../db/schema/enrollment.js";
import { payments } from "../db/schema/payment.js";
import { getDhakaDateString } from "../utils/dhaka-date.js";
import { createAccessToken } from "../utils/jwt.js";

let server: import("node:http").Server | undefined;
let baseUrl = "";
let dbReady = false;

const createdUserIds: string[] = [];
const createdEnrollmentIds: string[] = [];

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
				.delete(payments)
				.where(inArray(payments.enrollmentId, createdEnrollmentIds));
			await db
				.delete(enrollments)
				.where(inArray(enrollments.id, createdEnrollmentIds));
		}
		if (createdUserIds.length > 0) {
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

test("security & RBAC matrix enforces 401 unauthenticated, 403 cross-learner ownership, 403 unpaid/expired tier gating, and 403 non-admin blocks", async (t) => {
	if (!dbReady) {
		t.skip("Local PostgreSQL not available");
		return;
	}

	const { getDb } = await import("../db/index.js");
	const db = getDb();
	const suffix = crypto.randomUUID().slice(0, 8);
	const now = new Date();
	const todayDhaka = getDhakaDateString(now);

	const trackRows = await db
		.select()
		.from(careerTracks)
		.where(eq(careerTracks.slug, "backend-developer"))
		.limit(1);
	const track = trackRows[0];
	assert.ok(track);

	const makeActor = async (
		tag: string,
		role: "learner" | "platform_admin",
		tier?: "free" | "paid_active" | "paid_expired",
	) => {
		const uRows = await db
			.insert(users)
			.values({
				fullName: `AuthZ ${tag} ${suffix}`,
				email: `authz-${tag}-${suffix}@pathvani.test`,
				role,
				status: "active",
				authProvider: "credential",
				emailVerifiedAt: now,
			})
			.returning();
		const user = uRows[0];
		assert.ok(user);
		createdUserIds.push(user.id);
		const token = createAccessToken({ userId: user.id, role });

		if (!tier) {
			return { user, token, enrollment: null };
		}

		const eRows = await db
			.insert(enrollments)
			.values({
				userId: user.id,
				careerTrackId: track.id,
				accessTier: tier === "free" ? "free" : "paid_pass",
				status: tier === "paid_expired" ? "expired" : "active",
				passStartedAt:
					tier === "free"
						? null
						: new Date(now.getTime() - 95 * 24 * 60 * 60 * 1000),
				passExpiresAt:
					tier === "free"
						? null
						: tier === "paid_active"
							? new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000)
							: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000),
			})
			.returning();
		const enrollment = eRows[0];
		assert.ok(enrollment);
		createdEnrollmentIds.push(enrollment.id);
		return { user, token, enrollment };
	};

	const paidA = await makeActor("paidA", "learner", "paid_active");
	const freeB = await makeActor("freeB", "learner", "free");
	const expiredC = await makeActor("expiredC", "learner", "paid_expired");
	assert.ok(paidA.enrollment && freeB.enrollment && expiredC.enrollment);

	const paymentRows = await db
		.insert(payments)
		.values({
			userId: paidA.user.id,
			enrollmentId: paidA.enrollment.id,
			paymentType: "pass_purchase",
			provider: "manual_sandbox",
			providerRef: `PVN-AUTHZ-${suffix}`,
			amountPoisha: 299900,
			currency: "BDT",
			status: "pending",
			metadata: {},
		})
		.returning();
	const paymentA = paymentRows[0];
	assert.ok(paymentA);

	const fakeUuid = "00000000-0000-4000-8000-000000000099";

	// 1. Unauthenticated callers receive 401 on every protected route
	const unauthChecks: Array<[string, string]> = [
		["GET", `/api/v1/enrollments/${paidA.enrollment.id}/career-track-overview`],
		["POST", "/api/v1/payments/checkout"],
		["GET", `/api/v1/payments/${paymentA.id}`],
		["GET", "/api/v1/batches/me"],
		["GET", `/api/v1/batches/enrollments/${paidA.enrollment.id}`],
		["GET", `/api/v1/sprints/enrollments/${paidA.enrollment.id}/preferences`],
		["GET", `/api/v1/sprints/enrollments/${paidA.enrollment.id}/current`],
		[
			"GET",
			`/api/v1/sprints/enrollments/${paidA.enrollment.id}/generations/latest`,
		],
		[
			"POST",
			`/api/v1/sprints/enrollments/${paidA.enrollment.id}/pauses/resume`,
		],
		["POST", "/api/v1/sprints/admin/rollover"],
		["POST", "/api/v1/payments/admin/sync-expired-passes"],
		["POST", "/api/v1/payments/admin/reconcile-pending"],
	];
	for (const [method, path] of unauthChecks) {
		const res = await fetch(`${baseUrl}${path}`, { method });
		assert.equal(res.status, 401, `Expected 401 on unauth ${method} ${path}`);
	}

	// 2. Cross-learner isolation: freeB cannot access paidA's enrollment, batch, payment, or sprint
	const crossChecks: Array<[string, string, unknown?]> = [
		["GET", `/api/v1/enrollments/${paidA.enrollment.id}/career-track-overview`],
		["GET", `/api/v1/payments/enrollments/${paidA.enrollment.id}/subscription`],
		["GET", `/api/v1/payments/${paymentA.id}`],
		["POST", `/api/v1/payments/${paymentA.id}/verify`, {}],
		["GET", `/api/v1/batches/enrollments/${paidA.enrollment.id}`],
		["GET", `/api/v1/sprints/enrollments/${paidA.enrollment.id}/preferences`],
		["GET", `/api/v1/sprints/enrollments/${paidA.enrollment.id}/current`],
		[
			"GET",
			`/api/v1/sprints/enrollments/${paidA.enrollment.id}/generations/latest`,
		],
		[
			"POST",
			`/api/v1/sprints/enrollments/${paidA.enrollment.id}/pauses/${fakeUuid}/resume`,
			{},
		],
	];
	for (const [method, path, payload] of crossChecks) {
		const res: Response = await fetch(`${baseUrl}${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${freeB.token}`,
				...(payload !== undefined
					? { "Content-Type": "application/json" }
					: {}),
			},
			...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
		});
		assert.equal(
			res.status,
			403,
			`Expected 403 on cross-learner ${method} ${path}`,
		);
	}

	// 3. Server-side paid-tier gating: freeB AND expiredC blocked (403) on all Sprint mutations
	const sprintMutations = (
		enrollmentId: string,
	): Array<[string, string, unknown]> => [
		[
			"PUT",
			`/api/v1/sprints/enrollments/${enrollmentId}/preferences`,
			{
				preferredStudyDays: [1, 3, 5],
				dailyMinutes: 45,
				preferredPace: "standard",
				preparationGoal: "balanced",
			},
		],
		["POST", `/api/v1/sprints/enrollments/${enrollmentId}/generate`, {}],
		[
			"PATCH",
			`/api/v1/sprints/enrollments/${enrollmentId}/schedule`,
			{
				preferredStudyDays: [1, 3, 5],
				applyToCurrentWeek: false,
				applyToNextWeek: true,
			},
		],
		[
			"POST",
			`/api/v1/sprints/enrollments/${enrollmentId}/activity`,
			{ focusedMinutesDelta: 15 },
		],
		[
			"POST",
			`/api/v1/sprints/enrollments/${enrollmentId}/pauses`,
			{ reasonType: "examination", startDate: todayDhaka, endDate: todayDhaka },
		],
		[
			"POST",
			`/api/v1/sprints/enrollments/${enrollmentId}/extended-pauses`,
			{
				startDate: todayDhaka,
				endDate: todayDhaka,
				pauseCategory: "medical",
				reason: "Medical recovery break exceeding normal limit.",
			},
		],
		["POST", `/api/v1/sprints/enrollments/${enrollmentId}/pauses/resume`, {}],
	];

	for (const [method, path, payload] of sprintMutations(freeB.enrollment.id)) {
		const res: Response = await fetch(`${baseUrl}${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${freeB.token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(payload),
		});
		assert.equal(
			res.status,
			403,
			`Expected 403 for free learner on ${method} ${path}`,
		);
	}

	for (const [method, path, payload] of sprintMutations(
		expiredC.enrollment.id,
	)) {
		const res: Response = await fetch(`${baseUrl}${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${expiredC.token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(payload),
		});
		assert.equal(
			res.status,
			403,
			`Expected 403 for expired learner on ${method} ${path}`,
		);
	}

	// Expired learner CAN still read historical GET /current with isReadOnly: true (Doc §7.17)
	const expiredReadRes = await fetch(
		`${baseUrl}/api/v1/sprints/enrollments/${expiredC.enrollment.id}/current`,
		{ headers: { Authorization: `Bearer ${expiredC.token}` } },
	);
	assert.equal(expiredReadRes.status, 200);
	const expiredReadBody = (await expiredReadRes.json()) as {
		data: { isReadOnly: boolean; accessState: { isPassExpired: boolean } };
	};
	assert.equal(expiredReadBody.data.isReadOnly, true);
	assert.equal(expiredReadBody.data.accessState.isPassExpired, true);

	// 4. Non-admin learner blocked (403) from all Platform Admin routes
	const adminRoutes: Array<[string, string, unknown]> = [
		[
			"POST",
			`/api/v1/payments/${paymentA.id}/risk-review`,
			{ decision: "approve", resolutionNote: "Unauthorized attempt" },
		],
		["POST", "/api/v1/payments/admin/sync-expired-passes", {}],
		["POST", "/api/v1/payments/admin/reconcile-pending", {}],
		["POST", "/api/v1/sprints/admin/rollover", {}],
		[
			"POST",
			`/api/v1/sprints/admin/extended-pauses/${fakeUuid}/review`,
			{ decision: "approved", resolutionNote: "Unauthorized attempt" },
		],
	];
	for (const [method, path, payload] of adminRoutes) {
		const res: Response = await fetch(`${baseUrl}${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${paidA.token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(payload),
		});
		assert.equal(
			res.status,
			403,
			`Expected 403 for learner on admin ${method} ${path}`,
		);
	}
});
