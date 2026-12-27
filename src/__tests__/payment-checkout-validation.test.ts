import "./helpers/test-env.js";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { subscriptionPlansPayloadSchema } from "../modules/configuration/configuration.validation.js";
import {
	getPassPlansQuerySchema,
	initiatePassCheckoutSchema,
	reviewRiskPaymentSchema,
	verifyPaymentSchema,
} from "../modules/payment/payment.validation.js";

let server: import("node:http").Server | undefined;
let baseUrl = "";
let dbReady = false;

before(async () => {
	process.env.NODE_ENV = "test";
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
	const { probeTestDatabase } = await import("./helpers/test-env.js");
	dbReady = await probeTestDatabase();
});

after(async () => {
	if (server) {
		await new Promise<void>((resolve, reject) =>
			server?.close((error) => (error ? reject(error) : resolve())),
		);
	}
	const { closeDb } = await import("../db/index.js");
	await closeDb();
});

test("subscriptionPlansPayloadSchema populates additive defaults on legacy v1 rows", () => {
	const parsed = subscriptionPlansPayloadSchema.parse({
		threeMonthPass: {
			durationDays: 90,
			pricePoisha: 299900,
			currency: "BDT",
			maxProInterviewsTotal: 13,
			maxProInterviewsPerWeek: 1,
			interviewDurationMinutes: 10,
			refundCutoffCompletedProInterviews: 3,
		},
	});
	assert.equal(parsed.threeMonthPass.planName, "3-Month Pass");
	assert.equal(parsed.threeMonthPass.durationMonths, 3);
	assert.equal(parsed.threeMonthPass.isIllustrative, true);
	assert.equal(parsed.threeMonthPass.pricePoisha, 299900);
});

test("getPassPlansQuerySchema supports careerTrackId or careerTrackSlug and rejects both", () => {
	const idOnly = getPassPlansQuerySchema.safeParse({
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
	});
	assert.equal(idOnly.success, true);

	const slugOnly = getPassPlansQuerySchema.safeParse({
		careerTrackSlug: "backend-developer",
	});
	assert.equal(slugOnly.success, true);

	const both = getPassPlansQuerySchema.safeParse({
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		careerTrackSlug: "backend-developer",
	});
	assert.equal(both.success, false);
});

test("initiatePassCheckoutSchema defaults provider to sslcommerz, requires terms, and rejects price tampering", () => {
	const validDefault = initiatePassCheckoutSchema.safeParse({
		enrollmentId: "e1000000-0000-4000-8000-000000000001",
		acknowledgedTerms: true,
	});
	assert.equal(validDefault.success, true);
	if (validDefault.success) {
		assert.equal(validDefault.data.provider, "sslcommerz");
	}

	const missingTerms = initiatePassCheckoutSchema.safeParse({
		enrollmentId: "e1000000-0000-4000-8000-000000000001",
		acknowledgedTerms: false,
	});
	assert.equal(missingTerms.success, false);

	const tamperedPrice = initiatePassCheckoutSchema.safeParse({
		enrollmentId: "e1000000-0000-4000-8000-000000000001",
		acknowledgedTerms: true,
		amountPoisha: 100,
	});
	assert.equal(tamperedPrice.success, false);
});

test("GET /api/v1/payments/plans returns config-backed offer by slug and rejects conflicting params", async (t) => {
	if (!dbReady) {
		t.skip("Local PostgreSQL not available");
		return;
	}
	const res = await fetch(
		`${baseUrl}/api/v1/payments/plans?careerTrackSlug=backend-developer`,
	);
	assert.equal(res.status, 200);
	const body = (await res.json()) as {
		success: boolean;
		data: {
			careerTrackSlug: string | null;
			planName: string;
			durationMonths: number;
			pricePoisha: number;
			currency: string;
			paymentGateway: string;
			autoRenewal: boolean;
			isTestMode: boolean;
			benefits: Array<{ id: string; label: string }>;
			serviceConditions: string[];
			refundPolicyDisclosure: string;
		};
	};
	assert.equal(body.success, true);
	assert.equal(body.data.careerTrackSlug, "backend-developer");
	assert.equal(body.data.planName, "3-Month Pass");
	assert.equal(body.data.durationMonths, 3);
	assert.equal(body.data.currency, "BDT");
	assert.equal(body.data.paymentGateway, "SSLCommerz");
	assert.equal(body.data.autoRenewal, false);
	assert.ok(body.data.pricePoisha > 0);
	assert.ok(body.data.benefits.length >= 7);
	assert.ok(body.data.serviceConditions.length >= 2);
	assert.ok(body.data.refundPolicyDisclosure.length > 10);

	const conflictRes = await fetch(
		`${baseUrl}/api/v1/payments/plans?careerTrackId=c1000000-0000-4000-8000-000000000001&careerTrackSlug=backend-developer`,
	);
	assert.equal(conflictRes.status, 422);
});

test("verifyPaymentSchema allows empty body without forcing completed outcome and reviewRiskPaymentSchema validates decisions", () => {
	const emptyVerify = verifyPaymentSchema.safeParse({});
	assert.equal(emptyVerify.success, true);
	if (emptyVerify.success) {
		assert.equal(emptyVerify.data.outcome, undefined);
	}

	const validRisk = reviewRiskPaymentSchema.safeParse({
		decision: "approve",
		resolutionNote: "Verified customer identity with gateway team.",
	});
	assert.equal(validRisk.success, true);

	const invalidRisk = reviewRiskPaymentSchema.safeParse({
		decision: "approve",
		resolutionNote: "ok",
	});
	assert.equal(invalidRisk.success, false);
});

test("SSLCommerz IPN rejects forged verify_sign with 400, callback redirects to /learner/subscription, and risk-review enforces auth", async () => {
	const forgedIpn = await fetch(`${baseUrl}/api/v1/payments/sslcommerz/ipn`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			tran_id: "PVN-FORGED-001",
			status: "VALID",
			verify_key: "tran_id,status",
			verify_sign: "00000000000000000000000000000000",
		}),
	});
	assert.equal(forgedIpn.status, 400);
	const forgedBody = (await forgedIpn.json()) as {
		success: boolean;
		error: { code: string };
	};
	assert.equal(forgedBody.success, false);
	assert.equal(forgedBody.error.code, "INVALID_IPN_SIGNATURE");

	const callbackRes = await fetch(
		`${baseUrl}/api/v1/payments/sslcommerz/callback?tranId=PVN-UNKNOWN-999&status=fail`,
		{ redirect: "manual" },
	);
	assert.equal(callbackRes.status, 302);
	const location = callbackRes.headers.get("location") ?? "";
	assert.ok(
		location.includes("/learner/subscription?"),
		`Expected callback redirect to /learner/subscription, got ${location}`,
	);
	assert.ok(location.includes("callbackStatus=error"));

	const unauthRisk = await fetch(
		`${baseUrl}/api/v1/payments/p1000000-0000-4000-8000-000000000001/risk-review`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				decision: "approve",
				resolutionNote: "Verified manually",
			}),
		},
	);
	assert.equal(unauthRisk.status, 401);
});
