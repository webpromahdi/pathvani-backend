import crypto from "node:crypto";
import { getEnvConfig } from "../../../config/index.js";
import { AppError } from "../../../utils/app-error.js";
import type {
	InitiateGatewayCheckoutInput,
	InitiateGatewayCheckoutResult,
	InitiateGatewayRefundInput,
	InitiateGatewayRefundResult,
	PaymentProviderAdapter,
	PaymentProviderName,
	VerifyGatewayPaymentInput,
	VerifyGatewayPaymentResult,
} from "../payment.types.js";

function computeSandboxTokenHash(token: string): string {
	const secret = getEnvConfig().JWT_ACCESS_SECRET;
	return crypto.createHmac("sha256", secret).update(token).digest("hex");
}

function constantTimeHexEqual(a: string, b: string): boolean {
	const bufA = Buffer.from(a, "utf8");
	const bufB = Buffer.from(b, "utf8");
	if (bufA.length !== bufB.length) {
		return false;
	}
	return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Deterministic sandbox adapter supporting `bkash`, `nagad`, `card`, and
 * `manual_sandbox` for local development, Postman flows, and prototype demos
 * without requiring external gateway credentials (Doc §14.3).
 */
export class SandboxPaymentProvider implements PaymentProviderAdapter {
	readonly gatewayDriver = "sandbox" as const;
	readonly supportedProviders: readonly PaymentProviderName[] = [
		"sslcommerz",
		"bkash",
		"nagad",
		"card",
		"manual_sandbox",
	];

	isConfigured(): boolean {
		return true;
	}

	getEnvironment(): "sandbox" | "live" {
		return "sandbox";
	}

	async initiateCheckout(
		input: InitiateGatewayCheckoutInput,
	): Promise<InitiateGatewayCheckoutResult> {
		const frontendBase = getEnvConfig().FRONTEND_URL.replace(/\/$/, "");
		const sessionKey = `sbx_sess_${crypto.randomBytes(8).toString("hex")}`;
		const sandboxVerificationToken = `sbx_tok_${crypto.randomBytes(16).toString("hex")}`;
		const sandboxTokenHash = computeSandboxTokenHash(sandboxVerificationToken);

		const params = new URLSearchParams({
			paymentId: input.paymentId,
			providerRef: input.providerRef,
			provider: input.provider,
			amountPoisha: String(input.amountPoisha),
			currency: input.currency,
		});

		return {
			gatewayDriver: this.gatewayDriver,
			gatewayUrl: `${frontendBase}/payments/sandbox-checkout?${params.toString()}`,
			sessionKey,
			sandboxVerificationToken,
			sandboxTokenHash,
			environment: "sandbox",
		};
	}

	async verifyPayment(
		input: VerifyGatewayPaymentInput,
	): Promise<VerifyGatewayPaymentResult> {
		if (input.sandboxToken && input.expectedSandboxTokenHash) {
			const actualHash = computeSandboxTokenHash(input.sandboxToken);
			if (!constantTimeHexEqual(actualHash, input.expectedSandboxTokenHash)) {
				throw new AppError(
					400,
					"INVALID_SANDBOX_TOKEN",
					"Provided sandbox verification token is invalid for this payment.",
				);
			}
		}

		const outcome = input.outcome ?? "completed";

		if (outcome === "cancelled") {
			return {
				verified: false,
				outcome: "cancelled",
				resolvedProvider: input.provider,
				cancelledByUser: true,
				failureReason: "Sandbox checkout was cancelled.",
			};
		}

		if (outcome === "failed") {
			return {
				verified: false,
				outcome: "failed",
				resolvedProvider: input.provider,
				failureReason: "Sandbox payment verification simulated failure.",
			};
		}

		const shortHex = crypto.randomBytes(6).toString("hex").toUpperCase();
		const displayChannel =
			input.provider === "sslcommerz" || input.provider === "manual_sandbox"
				? "bKash"
				: input.provider === "bkash"
					? "bKash"
					: input.provider === "nagad"
						? "Nagad"
						: "Card";

		if (outcome === "risk_hold") {
			return {
				verified: false,
				outcome: "risk_hold",
				resolvedProvider: input.provider,
				riskLevel: 1,
				riskTitle: "Sandbox simulated high-risk transaction",
				paymentMethodLabel: displayChannel,
				failureReason:
					"Sandbox payment flagged for manual risk review (risk_level=1).",
				proof: {
					valId: `SBX-VAL-${shortHex}`,
					bankTranId: `SBX-BANK-${shortHex}`,
					cardType: `${displayChannel}-Sandbox`,
					cardBrand: displayChannel.toUpperCase(),
					cardIssuer: `${displayChannel} (Sandbox)`,
					cardIssuerCountry: "Bangladesh",
					paymentMethodLabel: displayChannel,
					storeAmount: (input.expectedAmountPoisha / 100).toFixed(2),
					riskLevel: "1",
					riskTitle: "Sandbox simulated high-risk transaction",
					validatedOn: new Date().toISOString(),
					settledVia: input.source,
					verifiedAt: new Date().toISOString(),
				},
			};
		}

		return {
			verified: true,
			outcome: "completed",
			resolvedProvider: input.provider,
			riskLevel: 0,
			riskTitle: "Safe (Sandbox)",
			paymentMethodLabel: displayChannel,
			proof: {
				valId: `SBX-VAL-${shortHex}`,
				bankTranId: `SBX-BANK-${shortHex}`,
				cardType: `${displayChannel}-Sandbox`,
				cardBrand: displayChannel.toUpperCase(),
				cardIssuer: `${displayChannel} (Sandbox)`,
				cardIssuerCountry: "Bangladesh",
				paymentMethodLabel: displayChannel,
				storeAmount: (input.expectedAmountPoisha / 100).toFixed(2),
				riskLevel: "0",
				riskTitle: "Safe (Sandbox)",
				validatedOn: new Date().toISOString(),
				settledVia: input.source,
				verifiedAt: new Date().toISOString(),
			},
		};
	}

	async initiateRefund(
		input: InitiateGatewayRefundInput,
	): Promise<InitiateGatewayRefundResult> {
		const shortHex = crypto.randomBytes(6).toString("hex").toUpperCase();
		return {
			refunded: true,
			status: "success",
			refundRefId: `SBX-REF-${shortHex}`,
			bankTranId: input.bankTranId ?? `SBX-BANK-${shortHex}`,
		};
	}
}
