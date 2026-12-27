import type { InitiateGatewayRefundResult } from "./payment.types.js";

export interface TwoPhasePassRefundHandlers<TClaim, TResult> {
	claimRefundInTx: () => Promise<TClaim>;
	callGatewayRefund: (claim: TClaim) => Promise<InitiateGatewayRefundResult>;
	releaseClaimOnGatewayFailureInTx: (
		claim: TClaim,
		failureReason: string,
	) => Promise<void>;
	settleRefundInTx: (
		claim: TClaim,
		gatewayRefund: InitiateGatewayRefundResult,
	) => Promise<TResult>;
}

/**
 * Executes a two-phase claim-then-settle refund workflow:
 * 1. Acquires DB row locks (`FOR UPDATE`) and persists a `pending` refund claim.
 * 2. Calls the external payment gateway outside DB locks; if the gateway call
 *    fails, releases the claim and marks the pending refund row `failed`.
 * 3. Settles the pending refund row to `completed` and revokes pass access inside
 *    a transaction. If step 3 fails after the gateway already succeeded, the
 *    `pending` claim intentionally remains in place to prevent duplicate refunds.
 */
export async function executeTwoPhasePassRefund<TClaim, TResult>(
	handlers: TwoPhasePassRefundHandlers<TClaim, TResult>,
): Promise<TResult> {
	const claim = await handlers.claimRefundInTx();

	let gatewayRefund: InitiateGatewayRefundResult;
	try {
		gatewayRefund = await handlers.callGatewayRefund(claim);
	} catch (gatewayError) {
		const failureReason =
			gatewayError instanceof Error
				? gatewayError.message
				: "Gateway refund failed.";
		await handlers.releaseClaimOnGatewayFailureInTx(claim, failureReason);
		throw gatewayError;
	}

	return handlers.settleRefundInTx(claim, gatewayRefund);
}
