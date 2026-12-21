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
import { auditLogs, reviewRequests } from "../db/schema/governance.js";
import { payments } from "../db/schema/payment.js";
import { scoreLedger } from "../db/schema/scoring.js";
import { addCalendarMonthsInDhaka } from "../utils/dhaka-date.js";
import { createAccessToken } from "../utils/jwt.js";

let server: import("node:http").Server | undefined;
let baseUrl = "";
let dbReady = false;

const createdUserIds: string[] = [];
const createdEnrollmentIds: string[] = [];
const createdPaymentIds: string[] = [];
const createdBatchIds: string[] = [];

before(async () => {
	process.env.NODE_ENV = "test";
	process.env.ENABLE_BACKGROUND_JOBS = "false";
	process.env.AI_PROVIDER = "sandbox";
	process.env.STORAGE_PROVIDER = "sandbox";
	process.env.PAYMENT_PROVIDER_MODE = "sandbox";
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
				.delete(scoreLedger)
				.where(inArray(scoreLedger.enrollmentId, createdEnrollmentIds));
			await db
				.delete(payments)
				.where(inArray(payments.enrollmentId, createdEnrollmentIds));
			await db
				.delete(reviewRequests)
				.where(inArray(reviewRequests.targetId, createdEnrollmentIds));
		}
		if (createdPaymentIds.length > 0) {
			await db
				.delete(reviewRequests)
				.where(inArray(reviewRequests.targetId, createdPaymentIds));
		}
		if (createdUserIds.length > 0) {
			await db
				.delete(auditLogs)
				.where(inArray(auditLogs.actorUserId, createdUserIds));
		}
		if (createdEnrollmentIds.length > 0) {
			await db
				.delete(enrollments)
				.where(inArray(enrollments.id, createdEnrollmentIds));
		}
		if (createdBatchIds.length > 0) {
			await db.delete(batches).where(inArray(batches.id, createdBatchIds));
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

async function seedUserAndEnrollment(role: "learner" | "platform_admin") {
	const { getDb } = await import("../db/index.js");
	const db = getDb();
	const suffix = crypto.randomUUID().slice(0, 8);
	const userRows = await db
		.insert(users)
		.values({
			fullName: `Payment Test ${role} ${suffix}`,
			email: `paytest-${role}-${suffix}@pathvani.test`,
			role,
			status: "active",
			authProvider: "credential",
			emailVerifiedAt: new Date(),
		})
		.returning();
	const user = userRows[0];
	assert.ok(user);
	createdUserIds.push(user.id);

	const token = createAccessToken({ userId: user.id, role: user.role });

	if (role !== "learner") {
		return { user, token, enrollment: null, careerTrack: null };
	}

	const trackRows = await db
		.select()
		.from(careerTracks)
		.where(eq(careerTracks.slug, "backend-developer"))
		.limit(1);
	const careerTrack = trackRows[0];
	assert.ok(careerTrack);

	const enrollRows = await db
		.insert(enrollments)
		.values({
			userId: user.id,
			careerTrackId: careerTrack.id,
			accessTier: "free",
			status: "active",
		})
		.returning();
	const enrollment = enrollRows[0];
	assert.ok(enrollment);
	createdEnrollmentIds.push(enrollment.id);

	return { user, token, enrollment, careerTrack };
}

test("checkout lifecycle: risk_hold -> admin approve activates 3-calendar-month pass, idempotent re-verify, active-pass 409, expiry preservation & repurchase", async (t) => {
	if (!dbReady) {
		t.skip("Local PostgreSQL not available");
		return;
	}

	const { token: learnerToken, enrollment } =
		await seedUserAndEnrollment("learner");
	const { token: adminToken } = await seedUserAndEnrollment("platform_admin");
	assert.ok(enrollment);

	// 1. Free learner subscription status allows purchase
	const subFreeRes = await fetch(
		`${baseUrl}/api/v1/payments/enrollments/${enrollment.id}/subscription`,
		{ headers: { Authorization: `Bearer ${learnerToken}` } },
	);
	assert.equal(subFreeRes.status, 200);
	const subFreeBody = (await subFreeRes.json()) as {
		success: boolean;
		data: {
			canPurchaseNewPass: boolean;
			canRepurchasePass: boolean;
			accessTier: string;
			activePlanOffer: { pricePoisha: number; durationMonths: number };
		};
	};
	assert.equal(subFreeBody.success, true);
	assert.equal(subFreeBody.data.canPurchaseNewPass, true);
	assert.equal(subFreeBody.data.accessTier, "free");
	assert.equal(subFreeBody.data.activePlanOffer.durationMonths, 3);

	// 2. Checkout with client price tampering is rejected with 422
	const tamperRes = await fetch(`${baseUrl}/api/v1/payments/checkout`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${learnerToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			enrollmentId: enrollment.id,
			acknowledgedTerms: true,
			amountPoisha: 100,
		}),
	});
	assert.equal(tamperRes.status, 422);

	// 3. Valid checkout initiation with idempotency key (sandbox mode)
	const idemKey = `pay-idem-${crypto.randomUUID()}`;
	const initRes = await fetch(`${baseUrl}/api/v1/payments/checkout`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${learnerToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			enrollmentId: enrollment.id,
			provider: "manual_sandbox",
			acknowledgedTerms: true,
			idempotencyKey: idemKey,
		}),
	});
	assert.equal(initRes.status, 201);
	const initBody = (await initRes.json()) as {
		success: boolean;
		data: {
			payment: { id: string; amountPoisha: number; status: string };
			checkout: {
				gatewayUrl: string;
				sandboxVerificationToken?: string;
				reusedExistingPending: boolean;
			};
		};
	};
	const paymentId = initBody.data.payment.id;
	createdPaymentIds.push(paymentId);
	assert.equal(
		initBody.data.payment.amountPoisha,
		subFreeBody.data.activePlanOffer.pricePoisha,
	);
	assert.equal(initBody.data.payment.status, "pending");
	assert.ok(initBody.data.checkout.gatewayUrl.length > 0);

	// 4. Same idempotency key replays existing checkout cleanly (200)
	const replayRes = await fetch(`${baseUrl}/api/v1/payments/checkout`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${learnerToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			enrollmentId: enrollment.id,
			provider: "manual_sandbox",
			acknowledgedTerms: true,
			idempotencyKey: idemKey,
		}),
	});
	assert.equal(replayRes.status, 200);
	const replayBody = (await replayRes.json()) as {
		data: {
			payment: { id: string };
			checkout: { reusedExistingPending: boolean };
		};
	};
	assert.equal(replayBody.data.payment.id, paymentId);
	assert.equal(replayBody.data.checkout.reusedExistingPending, true);

	// 5. Different idempotency key while pending exists returns 409 PENDING_PAYMENT_EXISTS
	const dupPendingRes = await fetch(`${baseUrl}/api/v1/payments/checkout`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${learnerToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			enrollmentId: enrollment.id,
			provider: "manual_sandbox",
			acknowledgedTerms: true,
			idempotencyKey: `other-${crypto.randomUUID()}`,
		}),
	});
	assert.equal(dupPendingRes.status, 409);
	const dupPendingBody = (await dupPendingRes.json()) as {
		error: { code: string };
	};
	assert.equal(dupPendingBody.error.code, "PENDING_PAYMENT_EXISTS");

	// 6. Trigger risk_hold -> holds pending without activating pass
	const riskVerifyRes = await fetch(
		`${baseUrl}/api/v1/payments/${paymentId}/verify`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				sandboxToken: initBody.data.checkout.sandboxVerificationToken,
				outcome: "risk_hold",
			}),
		},
	);
	assert.equal(riskVerifyRes.status, 200);
	const riskVerifyBody = (await riskVerifyRes.json()) as {
		data: {
			outcome: string;
			passActivated: boolean;
			payment: { status: string; riskReviewRequired: boolean };
		};
	};
	assert.equal(riskVerifyBody.data.outcome, "under_review");
	assert.equal(riskVerifyBody.data.passActivated, false);
	assert.equal(riskVerifyBody.data.payment.status, "pending");
	assert.equal(riskVerifyBody.data.payment.riskReviewRequired, true);

	// 7. Admin approves risk-held payment -> activates 3 calendar months & places in open Batch
	const riskApproveRes = await fetch(
		`${baseUrl}/api/v1/payments/${paymentId}/risk-review`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${adminToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				decision: "approve",
				resolutionNote: "Verified sandbox risk-held payment manually.",
			}),
		},
	);
	assert.equal(riskApproveRes.status, 200);
	const riskApproveBody = (await riskApproveRes.json()) as {
		data: {
			decision: string;
			payment: {
				status: string;
				activatedAt: string | null;
				expiresAt: string | null;
			};
			enrollment: {
				accessTier: string;
				status: string;
				passStartedAt: string;
				passExpiresAt: string;
				batchId: string | null;
			};
			batchPlacement: { batch: { id: string } };
		};
	};
	assert.equal(riskApproveBody.data.decision, "approved");
	assert.equal(riskApproveBody.data.payment.status, "completed");
	assert.equal(riskApproveBody.data.enrollment.accessTier, "paid_pass");
	assert.equal(riskApproveBody.data.enrollment.status, "active");
	assert.ok(riskApproveBody.data.enrollment.batchId);

	// Verify exact 3-calendar-month Asia/Dhaka expiry match
	const startedAt = new Date(riskApproveBody.data.enrollment.passStartedAt);
	const expectedExpiry = addCalendarMonthsInDhaka(startedAt, 3);
	const actualExpiry = new Date(riskApproveBody.data.enrollment.passExpiresAt);
	assert.equal(actualExpiry.toISOString(), expectedExpiry.toISOString());

	// 8. Repeated verification returns idempotently (alreadySettled: true)
	const reVerifyRes = await fetch(
		`${baseUrl}/api/v1/payments/${paymentId}/verify`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({}),
		},
	);
	assert.equal(reVerifyRes.status, 200);
	const reVerifyBody = (await reVerifyRes.json()) as {
		data: { alreadySettled: boolean; outcome: string };
	};
	assert.equal(reVerifyBody.data.alreadySettled, true);
	assert.equal(reVerifyBody.data.outcome, "completed");

	// 9. Active paid pass blocks overlapping repurchase (409 ACTIVE_PASS_ALREADY_EXISTS)
	const overlapRes = await fetch(`${baseUrl}/api/v1/payments/checkout`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${learnerToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			enrollmentId: enrollment.id,
			provider: "manual_sandbox",
			acknowledgedTerms: true,
		}),
	});
	assert.equal(overlapRes.status, 409);
	const overlapBody = (await overlapRes.json()) as { error: { code: string } };
	assert.equal(overlapBody.error.code, "ACTIVE_PASS_ALREADY_EXISTS");

	// 10. Simulate elapsed pass -> lazy expiry sync preserves history & enables repurchase
	const { getDb } = await import("../db/index.js");
	const db = getDb();
	const pastExpiry = new Date(Date.now() - 24 * 60 * 60 * 1000);
	await db
		.update(enrollments)
		.set({
			passExpiresAt: pastExpiry,
			readinessScore: "92.00",
			verifiedJobsUnlocked: true,
			verifiedJobsEverUnlocked: true,
			achievements: [
				{
					code: "test_ach",
					category: "readiness",
					title: "Test Milestone",
					earnedAt: new Date().toISOString(),
					passportEligible: true,
				},
			],
		})
		.where(eq(enrollments.id, enrollment.id));

	const expiredSubRes = await fetch(
		`${baseUrl}/api/v1/payments/enrollments/${enrollment.id}/subscription`,
		{ headers: { Authorization: `Bearer ${learnerToken}` } },
	);
	assert.equal(expiredSubRes.status, 200);
	const expiredSubBody = (await expiredSubRes.json()) as {
		data: {
			enrollmentStatus: string;
			isPassExpired: boolean;
			daysRemaining: number;
			canRepurchasePass: boolean;
			scorePreservation: {
				scoreDecaySuspended: boolean;
				achievementsCount: number;
			};
			preservedOnExpiry: {
				scoreHistoryPreserved: boolean;
				verifiedJobsEligible: boolean;
			};
		};
	};
	assert.equal(expiredSubBody.data.enrollmentStatus, "expired");
	assert.equal(expiredSubBody.data.isPassExpired, true);
	assert.equal(expiredSubBody.data.daysRemaining, 0);
	assert.equal(expiredSubBody.data.canRepurchasePass, true);
	assert.ok(expiredSubBody.data.scorePreservation.achievementsCount >= 1);
	assert.equal(expiredSubBody.data.scorePreservation.scoreDecaySuspended, true);
	assert.equal(
		expiredSubBody.data.preservedOnExpiry.scoreHistoryPreserved,
		true,
	);

	// 11. Repurchase after expiry succeeds cleanly and reactivates enrollment
	const repurchaseRes = await fetch(`${baseUrl}/api/v1/payments/checkout`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${learnerToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			enrollmentId: enrollment.id,
			provider: "manual_sandbox",
			acknowledgedTerms: true,
		}),
	});
	assert.equal(repurchaseRes.status, 201);
	const repurchaseBody = (await repurchaseRes.json()) as {
		data: {
			payment: { id: string };
			checkout: { sandboxVerificationToken?: string };
		};
	};
	createdPaymentIds.push(repurchaseBody.data.payment.id);

	// Cancel first, verify cancelledByUser & pass stays expired, then retry and complete
	const cancelRes = await fetch(
		`${baseUrl}/api/v1/payments/${repurchaseBody.data.payment.id}/verify`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				sandboxToken: repurchaseBody.data.checkout.sandboxVerificationToken,
				outcome: "cancelled",
			}),
		},
	);
	assert.equal(cancelRes.status, 200);
	const cancelBody = (await cancelRes.json()) as {
		data: {
			outcome: string;
			passActivated: boolean;
			payment: { status: string; cancelledByUser: boolean };
		};
	};
	assert.equal(cancelBody.data.outcome, "cancelled");
	assert.equal(cancelBody.data.passActivated, false);
	assert.equal(cancelBody.data.payment.status, "failed");
	assert.equal(cancelBody.data.payment.cancelledByUser, true);

	// Retry repurchase & complete
	const retryRes = await fetch(`${baseUrl}/api/v1/payments/checkout`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${learnerToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			enrollmentId: enrollment.id,
			provider: "manual_sandbox",
			acknowledgedTerms: true,
		}),
	});
	assert.equal(retryRes.status, 201);
	const retryBody = (await retryRes.json()) as {
		data: {
			payment: { id: string };
			checkout: { sandboxVerificationToken?: string };
		};
	};
	createdPaymentIds.push(retryBody.data.payment.id);

	const completeRes = await fetch(
		`${baseUrl}/api/v1/payments/${retryBody.data.payment.id}/verify`,
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${learnerToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				sandboxToken: retryBody.data.checkout.sandboxVerificationToken,
				outcome: "completed",
			}),
		},
	);
	assert.equal(completeRes.status, 200);
	const completeBody = (await completeRes.json()) as {
		data: { passActivated: boolean; enrollment: { status: string } };
	};
	assert.equal(completeBody.data.passActivated, true);
	assert.equal(completeBody.data.enrollment.status, "active");
});
