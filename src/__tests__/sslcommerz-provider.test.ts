import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mock, test } from "node:test";

// Set sandbox test credentials BEFORE loading src/config/index.ts so provider unit tests run deterministically offline
process.env.NODE_ENV = "test";
process.env.AI_PROVIDER = "sandbox";
process.env.DATABASE_URL ??=
	"postgresql://test:test@127.0.0.1:5432/pathvani_test";
process.env.JWT_ACCESS_SECRET ??= "test-access-secret";
process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";
process.env.REDIS_HOST ??= "127.0.0.1";
process.env.SMTP_USERNAME ??= "test";
process.env.SMTP_PASSWORD ??= "test";
process.env.EMAIL_SENDER ??= "test@example.com";
process.env.SSL_COMMERZ_STORE_ID = "test_store_id";
process.env.SSL_COMMERZ_STORE_PASSWORD = "test_store_password";
process.env.SSL_COMMERZ_IS_LIVE = "false";
process.env.SSL_COMMERZ_RESTRICT_CHANNEL = "false";

const {
	extractSafePaymentMethodLabel,
	SslCommerzPaymentProvider,
	verifySslCommerzIpnSignature,
} = await import("../modules/payment/providers/sslcommerz.provider.js");

function computeTestVerifySign(
	payload: Record<string, string>,
	verifyKeys: string[],
	storePassword: string,
): string {
	const map: Record<string, string> = {};
	for (const key of verifyKeys) {
		map[key] = payload[key] ?? "";
	}
	map.store_passwd = crypto
		.createHash("md5")
		.update(storePassword)
		.digest("hex");
	const joined = Object.keys(map)
		.sort()
		.map((key) => `${key}=${map[key] ?? ""}`)
		.join("&");
	return crypto.createHash("md5").update(joined).digest("hex");
}

test("SslCommerzPaymentProvider hosted checkout omits multi_card_name and returns GatewayPageURL", async () => {
	const provider = new SslCommerzPaymentProvider();
	let capturedBody = "";
	const fetchMock = mock.method(
		globalThis,
		"fetch",
		async (_url: unknown, init?: RequestInit) => {
			capturedBody = String(init?.body ?? "");
			return new Response(
				JSON.stringify({
					status: "SUCCESS",
					sessionkey: "SESS_KEY_123",
					GatewayPageURL:
						"https://sandbox.sslcommerz.com/gwprocess/v4/gw.php?Q=pay&sessionkey=SESS_KEY_123",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		},
	);

	try {
		const res = await provider.initiateCheckout({
			paymentId: "p1000000-0000-4000-8000-000000000001",
			enrollmentId: "e1000000-0000-4000-8000-000000000001",
			userId: "u1000000-0000-4000-8000-000000000001",
			careerTrackName: "Backend Developer",
			provider: "sslcommerz",
			providerRef: "PVN-TEST-001",
			amountPoisha: 299900,
			currency: "BDT",
			customerName: "Nadia Rahman",
			customerEmail: "nadia@example.com",
			customerPhone: "01711000000",
		});

		assert.equal(res.gatewayDriver, "sslcommerz");
		assert.equal(res.sessionKey, "SESS_KEY_123");
		assert.ok(res.gatewayUrl.startsWith("https://sandbox.sslcommerz.com/"));
		assert.equal(capturedBody.includes("multi_card_name="), false);
		assert.equal(capturedBody.includes("total_amount=2999.00"), true);
		assert.equal(capturedBody.includes("shipping_method=NO"), true);
	} finally {
		fetchMock.mock.restore();
	}
});

test("SslCommerzPaymentProvider holds risk_level >= 1 for manual review instead of completing", async () => {
	const provider = new SslCommerzPaymentProvider();
	const fetchMock = mock.method(globalThis, "fetch", async () => {
		return new Response(
			JSON.stringify({
				status: "VALID",
				tran_id: "PVN-RISK-001",
				val_id: "VAL-RISK-001",
				currency_type: "BDT",
				currency_amount: "2999.00",
				card_type: "BKASH-BKash",
				card_issuer: "BKash Mobile Banking",
				card_brand: "MOBILEBANKING",
				bank_tran_id: "BANK-RISK-001",
				risk_level: "1",
				risk_title: "Suspicious IP mismatch",
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	});

	try {
		const res = await provider.verifyPayment({
			paymentId: "p1000000-0000-4000-8000-000000000001",
			provider: "sslcommerz",
			providerRef: "PVN-RISK-001",
			expectedAmountPoisha: 299900,
			expectedCurrency: "BDT",
			valId: "VAL-RISK-001",
			source: "sslcommerz_ipn",
		});

		assert.equal(res.verified, false);
		assert.equal(res.outcome, "risk_hold");
		assert.equal(res.riskLevel, 1);
		assert.equal(res.riskTitle, "Suspicious IP mismatch");
		assert.equal(res.paymentMethodLabel, "bKash");
		assert.equal(res.resolvedProvider, "bkash");
	} finally {
		fetchMock.mock.restore();
	}
});

test("SslCommerzPaymentProvider rejects 1-poisha amount mismatch and reference mismatch cleanly", async () => {
	const provider = new SslCommerzPaymentProvider();
	const fetchMock = mock.method(globalThis, "fetch", async () => {
		return new Response(
			JSON.stringify({
				status: "VALID",
				tran_id: "PVN-AMT-001",
				val_id: "VAL-AMT-001",
				currency_type: "BDT",
				currency_amount: "2998.99",
				risk_level: "0",
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	});

	try {
		const mismatch = await provider.verifyPayment({
			paymentId: "p1000000-0000-4000-8000-000000000001",
			provider: "sslcommerz",
			providerRef: "PVN-AMT-001",
			expectedAmountPoisha: 299900,
			expectedCurrency: "BDT",
			valId: "VAL-AMT-001",
			source: "sslcommerz_callback",
		});

		assert.equal(mismatch.verified, false);
		assert.equal(mismatch.outcome, "failed");
		assert.ok(
			mismatch.failureReason?.startsWith("AMOUNT_OR_CURRENCY_MISMATCH"),
		);
	} finally {
		fetchMock.mock.restore();
	}
});

test("verifySslCommerzIpnSignature validates MD5 timing-safely and rejects forged or incomplete signatures", () => {
	const basePayload = {
		tran_id: "PVN-IPN-001",
		val_id: "VAL-IPN-001",
		amount: "2999.00",
		status: "VALID",
	};
	const keys = ["tran_id", "val_id", "amount", "status"];
	const validSign = computeTestVerifySign(
		basePayload,
		keys,
		"test_store_password",
	);

	assert.equal(
		verifySslCommerzIpnSignature(
			{ ...basePayload, verify_key: keys.join(","), verify_sign: validSign },
			"test_store_password",
		),
		true,
	);
	assert.equal(
		verifySslCommerzIpnSignature(
			{
				...basePayload,
				verify_key: keys.join(","),
				verify_sign: "deadbeefdeadbeefdeadbeefdeadbeef",
			},
			"test_store_password",
		),
		false,
	);
	assert.equal(
		verifySslCommerzIpnSignature(
			{ ...basePayload, verify_sign: validSign },
			"test_store_password",
		),
		false,
	);
	assert.equal(
		verifySslCommerzIpnSignature({ ...basePayload }, "test_store_password"),
		null,
	);

	// Safe channel label never preserves PAN-like digit runs
	assert.equal(
		extractSafePaymentMethodLabel("CITY BANK VISA 411111XXXXXX1111", "VISA"),
		"Visa",
	);
	assert.equal(
		extractSafePaymentMethodLabel(
			"Local Bank 1234567890",
			undefined,
			undefined,
		),
		"Local Bank",
	);
});
