import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { executeTwoPhasePassRefund } from "../modules/payment/payment-refund.helper.js";
import type {
	InitiateGatewayRefundResult,
	PassPaymentMetadata,
} from "../modules/payment/payment.types.js";
import { AppError } from "../utils/app-error.js";

interface FakePaymentRow {
	id: string;
	status: "pending" | "completed" | "failed" | "refunded";
	amountPoisha: number;
	metadata: PassPaymentMetadata;
}

function createInMemoryRefundHarness() {
	let lockQueue: Promise<void> = Promise.resolve();
	const original: FakePaymentRow = {
		id: "pay-orig-1",
		status: "completed",
		amountPoisha: 299900,
		metadata: { gatewayDriver: "sslcommerz" },
	};
	const refundRows: FakePaymentRow[] = [];

	async function withRowLock<T>(fn: () => Promise<T>): Promise<T> {
		const prev = lockQueue;
		let release!: () => void;
		lockQueue = new Promise<void>((resolve) => {
			release = resolve;
		});
		await prev;
		try {
			return await fn();
		} finally {
			release();
		}
	}

	const claimRefund = async () =>
		withRowLock(async () => {
			if (original.status === "refunded") {
				throw new AppError(
					409,
					"PAYMENT_ALREADY_REFUNDED",
					"This payment has already been refunded.",
				);
			}
			if (
				original.metadata.refundInProgressAt ||
				original.metadata.pendingRefundPaymentId
			) {
				throw new AppError(
					409,
					"REFUND_ALREADY_IN_PROGRESS",
					"A refund is already in progress for this payment.",
				);
			}
			const refundRow: FakePaymentRow = {
				id: `pay-ref-${refundRows.length + 1}`,
				status: "pending",
				amountPoisha: original.amountPoisha,
				metadata: {
					originalPaymentId: original.id,
				},
			};
			refundRows.push(refundRow);
			original.metadata = {
				...original.metadata,
				refundInProgressAt: new Date().toISOString(),
				pendingRefundPaymentId: refundRow.id,
				pendingRefundProviderRef: `REF-${refundRows.length}`,
			};
			return {
				refundPaymentId: refundRow.id,
				refundProviderRef: `REF-${refundRows.length}`,
			};
		});

	const releaseClaimOnGatewayFailure = async (
		claim: { refundPaymentId: string },
		reason: string,
	) =>
		withRowLock(async () => {
			const row = refundRows.find((r) => r.id === claim.refundPaymentId);
			if (row) {
				row.status = "failed";
				row.metadata = { ...row.metadata, failureReason: reason };
			}
			const {
				refundInProgressAt: _a,
				pendingRefundPaymentId: _b,
				pendingRefundProviderRef: _c,
				...rest
			} = original.metadata;
			original.metadata = rest;
		});

	const settleRefund = async (
		claim: { refundPaymentId: string },
		gatewayResult: InitiateGatewayRefundResult,
	) =>
		withRowLock(async () => {
			const row = refundRows.find((r) => r.id === claim.refundPaymentId);
			assert.ok(row);
			row.status = "completed";
			row.metadata = {
				...row.metadata,
				refundRefId: gatewayResult.refundRefId,
			};
			const {
				refundInProgressAt: _a,
				pendingRefundPaymentId: _b,
				pendingRefundProviderRef: _c,
				...rest
			} = original.metadata;
			original.status = "refunded";
			original.metadata = { ...rest, refundPaymentId: row.id };
			return {
				refundPaymentId: row.id,
				refundRefId: gatewayResult.refundRefId,
			};
		});

	return {
		original,
		refundRows,
		claimRefund,
		releaseClaimOnGatewayFailure,
		settleRefund,
	};
}

test("F-10: concurrent admin refunds lock and claim before gateway I/O so gateway initiateRefund runs at most once", async () => {
	const harness = createInMemoryRefundHarness();
	let gatewayCallCount = 0;

	const runOnce = () =>
		executeTwoPhasePassRefund({
			claimRefundInTx: harness.claimRefund,
			callGatewayRefund: async (claim) => {
				gatewayCallCount += 1;
				await new Promise((resolve) => setTimeout(resolve, 25));
				return {
					refunded: true,
					status: "success",
					refundRefId: `GW-${claim.refundProviderRef}`,
				};
			},
			releaseClaimOnGatewayFailureInTx: harness.releaseClaimOnGatewayFailure,
			settleRefundInTx: harness.settleRefund,
		});

	const results = await Promise.allSettled([runOnce(), runOnce()]);
	const fulfilled = results.filter((r) => r.status === "fulfilled");
	const rejected = results.filter((r) => r.status === "rejected");

	assert.equal(fulfilled.length, 1);
	assert.equal(rejected.length, 1);
	assert.equal(gatewayCallCount, 1);
	assert.equal(harness.original.status, "refunded");
	assert.equal(harness.refundRows.length, 1);
	assert.equal(harness.refundRows[0]?.status, "completed");

	const err = rejected[0]?.reason;
	assert.ok(err instanceof AppError);
	assert.equal(err.statusCode, 409);
	assert.equal(err.code, "REFUND_ALREADY_IN_PROGRESS");
});

test("F-10: gateway refund failure releases claim and marks pending pass_refund failed so admin can safely retry", async () => {
	const harness = createInMemoryRefundHarness();
	let attempts = 0;

	await assert.rejects(
		() =>
			executeTwoPhasePassRefund({
				claimRefundInTx: harness.claimRefund,
				callGatewayRefund: async () => {
					attempts += 1;
					throw new AppError(
						502,
						"PAYMENT_REFUND_FAILED",
						"Gateway temporarily declined refund.",
					);
				},
				releaseClaimOnGatewayFailureInTx: harness.releaseClaimOnGatewayFailure,
				settleRefundInTx: harness.settleRefund,
			}),
		(err: unknown) =>
			err instanceof AppError && err.code === "PAYMENT_REFUND_FAILED",
	);

	assert.equal(attempts, 1);
	assert.equal(harness.original.status, "completed");
	assert.equal(harness.original.metadata.refundInProgressAt, undefined);
	assert.equal(harness.original.metadata.pendingRefundPaymentId, undefined);
	assert.equal(harness.refundRows.length, 1);
	assert.equal(harness.refundRows[0]?.status, "failed");

	// Retry now succeeds cleanly
	const retryResult = await executeTwoPhasePassRefund({
		claimRefundInTx: harness.claimRefund,
		callGatewayRefund: async (claim) => {
			attempts += 1;
			return {
				refunded: true,
				status: "success",
				refundRefId: `GW-${claim.refundProviderRef}`,
			};
		},
		releaseClaimOnGatewayFailureInTx: harness.releaseClaimOnGatewayFailure,
		settleRefundInTx: harness.settleRefund,
	});

	assert.equal(attempts, 2);
	assert.equal(retryResult.refundPaymentId, "pay-ref-2");
	assert.equal(harness.original.status, "refunded");
});

test("F-10: DB settlement error after gateway refund succeeds keeps pending pass_refund claim intact and blocks duplicate refund", async () => {
	const harness = createInMemoryRefundHarness();
	let gatewayCalls = 0;
	let releaseCalled = false;

	await assert.rejects(
		() =>
			executeTwoPhasePassRefund({
				claimRefundInTx: harness.claimRefund,
				callGatewayRefund: async (claim) => {
					gatewayCalls += 1;
					return {
						refunded: true,
						status: "success",
						refundRefId: `GW-${claim.refundProviderRef}`,
					};
				},
				releaseClaimOnGatewayFailureInTx: async (claim, reason) => {
					releaseCalled = true;
					await harness.releaseClaimOnGatewayFailure(claim, reason);
				},
				settleRefundInTx: async () => {
					throw new Error("Simulated transient PostgreSQL disconnect");
				},
			}),
		/Simulated transient PostgreSQL disconnect/,
	);

	assert.equal(gatewayCalls, 1);
	assert.equal(releaseCalled, false);
	assert.equal(harness.refundRows.length, 1);
	assert.equal(harness.refundRows[0]?.status, "pending");
	assert.equal(
		harness.original.metadata.pendingRefundPaymentId,
		harness.refundRows[0]?.id,
	);

	// Second attempt MUST NOT fire a second gateway refund!
	await assert.rejects(
		() =>
			executeTwoPhasePassRefund({
				claimRefundInTx: harness.claimRefund,
				callGatewayRefund: async (claim) => {
					gatewayCalls += 1;
					return {
						refunded: true,
						status: "success",
						refundRefId: `GW-${claim.refundProviderRef}`,
					};
				},
				releaseClaimOnGatewayFailureInTx: harness.releaseClaimOnGatewayFailure,
				settleRefundInTx: harness.settleRefund,
			}),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 409 &&
			err.code === "REFUND_ALREADY_IN_PROGRESS",
	);
	assert.equal(gatewayCalls, 1);
});
