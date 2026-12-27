import crypto from "node:crypto";
import { getEnvConfig } from "../../../config/index.js";
import { AppError } from "../../../utils/app-error.js";
import type {
	GatewayProofMetadata,
	InitiateGatewayCheckoutInput,
	InitiateGatewayCheckoutResult,
	InitiateGatewayRefundInput,
	InitiateGatewayRefundResult,
	PaymentProviderAdapter,
	PaymentProviderName,
	VerifyGatewayPaymentInput,
	VerifyGatewayPaymentResult,
} from "../payment.types.js";

const SSLCOMMERZ_SANDBOX_BASE_URL = "https://sandbox.sslcommerz.com";
const SSLCOMMERZ_LIVE_BASE_URL = "https://securepay.sslcommerz.com";

interface SslCommerzSessionResponse {
	status?: string;
	failedreason?: string;
	sessionkey?: string;
	GatewayPageURL?: string;
}

interface SslCommerzValidationResponse {
	status?: string;
	tran_date?: string;
	tran_id?: string;
	val_id?: string;
	amount?: string;
	store_amount?: string;
	currency?: string;
	currency_type?: string;
	currency_amount?: string;
	bank_tran_id?: string;
	card_type?: string;
	card_no?: string;
	card_issuer?: string;
	card_brand?: string;
	card_issuer_country?: string;
	risk_level?: string;
	risk_title?: string;
	validated_on?: string;
	error?: string;
}

interface SslCommerzTranQueryResponse {
	APIConnect?: string;
	no_of_trans_found?: number;
	element?: SslCommerzValidationResponse[];
}

interface SslCommerzRefundResponse {
	APIConnect?: string;
	bank_tran_id?: string;
	trans_id?: string;
	refund_ref_id?: string;
	status?: string;
	errorReason?: string;
}

function getSslCommerzBaseUrl(isLive: boolean): string {
	return isLive ? SSLCOMMERZ_LIVE_BASE_URL : SSLCOMMERZ_SANDBOX_BASE_URL;
}

function getAppBaseUrl(): string {
	const config = getEnvConfig();
	const raw = config.APP_URL ?? `http://localhost:${config.PORT}`;
	return raw.replace(/\/$/, "");
}

function getSslCommerzCredentials(): {
	storeId: string;
	storePassword: string;
	isLive: boolean;
	restrictChannel: boolean;
	timeoutMs: number;
} {
	const config = getEnvConfig();
	if (!config.SSL_COMMERZ_STORE_ID || !config.SSL_COMMERZ_STORE_PASSWORD) {
		throw new AppError(
			503,
			"PAYMENT_GATEWAY_NOT_CONFIGURED",
			"SSLCommerz credentials are not configured.",
		);
	}

	return {
		storeId: config.SSL_COMMERZ_STORE_ID,
		storePassword: config.SSL_COMMERZ_STORE_PASSWORD,
		isLive: config.SSL_COMMERZ_IS_LIVE,
		restrictChannel: config.SSL_COMMERZ_RESTRICT_CHANNEL,
		timeoutMs: config.SSL_COMMERZ_TIMEOUT_MS,
	};
}

function mapProviderToMultiCardName(
	provider: PaymentProviderName,
): string | undefined {
	switch (provider) {
		case "bkash":
			return "bkash";
		case "nagad":
			return "nagad,mobilebank";
		case "card":
			return "visacard,mastercard,amexcard,othercard";
		default:
			return undefined;
	}
}

export function inferProviderFromSslCommerzChannel(
	cardType: string | undefined,
	cardBrand: string | undefined,
	fallback: PaymentProviderName,
): PaymentProviderName {
	const combined = `${cardType ?? ""} ${cardBrand ?? ""}`.toLowerCase();
	if (combined.includes("bkash")) {
		return "bkash";
	}
	if (combined.includes("nagad")) {
		return "nagad";
	}
	if (
		combined.includes("visa") ||
		combined.includes("master") ||
		combined.includes("amex") ||
		combined.includes("card") ||
		combined.includes("nexus") ||
		combined.includes("bank")
	) {
		return "card";
	}
	return fallback;
}

export function extractSafePaymentMethodLabel(
	cardIssuer?: string,
	cardType?: string,
	cardBrand?: string,
): string | null {
	const combined =
		`${cardType ?? ""} ${cardIssuer ?? ""} ${cardBrand ?? ""}`.toLowerCase();
	if (!combined.trim()) {
		return null;
	}
	if (combined.includes("bkash")) {
		return "bKash";
	}
	if (combined.includes("nagad")) {
		return "Nagad";
	}
	if (combined.includes("rocket")) {
		return "Rocket";
	}
	if (combined.includes("upay")) {
		return "Upay";
	}
	if (combined.includes("visa")) {
		return "Visa";
	}
	if (combined.includes("master")) {
		return "Mastercard";
	}
	if (combined.includes("amex") || combined.includes("american express")) {
		return "American Express";
	}
	if (combined.includes("nexus")) {
		return "NexusPay";
	}

	const raw = (cardIssuer || cardType || cardBrand || "").trim();
	// Strip any accidental digit sequences (e.g. masked PAN fragments) before storing
	const sanitized = raw
		.replace(/\d{4,}/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return sanitized ? sanitized.slice(0, 60) : null;
}

function toPoishaFromDecimalString(
	value: string | undefined,
): number | undefined {
	if (!value) {
		return undefined;
	}
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		return undefined;
	}
	return Math.round(parsed * 100);
}

export function redactSslCommerzSecrets(value: string): string {
	return value
		.replace(/store_passwd=[^&\s"']+/gi, "store_passwd=[REDACTED]")
		.replace(/store_passwd%3D[^&\s"']+/gi, "store_passwd%3D[REDACTED]");
}

/**
 * Verifies SSLCommerz IPN/callback `verify_sign` using SSLCommerz's official
 * sorted key=value MD5 hash construction (with `store_passwd = md5(store_passwd)`).
 * Returns `null` if signature fields are absent, or boolean match result.
 */
export function verifySslCommerzIpnSignature(
	payload: Record<string, unknown>,
	storePassword?: string,
): boolean | null {
	const verifySign =
		typeof payload.verify_sign === "string" ? payload.verify_sign.trim() : "";
	const verifyKey =
		typeof payload.verify_key === "string" ? payload.verify_key.trim() : "";

	if (!verifySign && !verifyKey) {
		return null;
	}

	if (!verifySign || !verifyKey) {
		return false;
	}

	const password = storePassword ?? getEnvConfig().SSL_COMMERZ_STORE_PASSWORD;
	if (!password) {
		return false;
	}

	const keys = verifyKey
		.split(",")
		.map((key) => key.trim())
		.filter((key) => key.length > 0);

	const signMap: Record<string, string> = {};
	for (const key of keys) {
		const rawVal = payload[key];
		signMap[key] =
			rawVal === undefined || rawVal === null ? "" : String(rawVal);
	}
	signMap.store_passwd = crypto
		.createHash("md5")
		.update(password)
		.digest("hex");

	const hashString = Object.keys(signMap)
		.sort()
		.map((key) => `${key}=${signMap[key] ?? ""}`)
		.join("&");

	const calculatedSign = crypto
		.createHash("md5")
		.update(hashString)
		.digest("hex");

	const expectedBuf = Buffer.from(calculatedSign.toLowerCase(), "utf8");
	const actualBuf = Buffer.from(verifySign.toLowerCase(), "utf8");
	if (expectedBuf.length !== actualBuf.length) {
		return false;
	}

	return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export class SslCommerzPaymentProvider implements PaymentProviderAdapter {
	readonly gatewayDriver = "sslcommerz" as const;
	readonly supportedProviders: readonly PaymentProviderName[] = [
		"sslcommerz",
		"bkash",
		"nagad",
		"card",
	];

	isConfigured(): boolean {
		const config = getEnvConfig();
		return Boolean(
			config.SSL_COMMERZ_STORE_ID && config.SSL_COMMERZ_STORE_PASSWORD,
		);
	}

	getEnvironment(): "sandbox" | "live" {
		return getEnvConfig().SSL_COMMERZ_IS_LIVE ? "live" : "sandbox";
	}

	async initiateCheckout(
		input: InitiateGatewayCheckoutInput,
	): Promise<InitiateGatewayCheckoutResult> {
		const creds = getSslCommerzCredentials();
		const baseUrl = getSslCommerzBaseUrl(creds.isLive);
		const appBaseUrl = getAppBaseUrl();
		const callbackBase = `${appBaseUrl}/api/v1/payments/sslcommerz/callback`;

		const buildCallbackUrl = (
			status: "success" | "fail" | "cancel",
		): string => {
			const params = new URLSearchParams({
				paymentId: input.paymentId,
				tranId: input.providerRef,
				status,
			});
			return `${callbackBase}?${params.toString()}`;
		};

		const formBody = new URLSearchParams({
			store_id: creds.storeId,
			store_passwd: creds.storePassword,
			total_amount: (input.amountPoisha / 100).toFixed(2),
			currency: input.currency,
			tran_id: input.providerRef,
			success_url: buildCallbackUrl("success"),
			fail_url: buildCallbackUrl("fail"),
			cancel_url: buildCallbackUrl("cancel"),
			ipn_url: `${appBaseUrl}/api/v1/payments/sslcommerz/ipn`,
			cus_name: input.customerName.slice(0, 50),
			cus_email: input.customerEmail.slice(0, 50),
			cus_add1: "Dhaka, Bangladesh",
			cus_city: "Dhaka",
			cus_state: "Dhaka",
			cus_postcode: "1000",
			cus_country: "Bangladesh",
			cus_phone: input.customerPhone.slice(0, 20),
			shipping_method: "NO",
			product_name: `Pathvani 3-Month Pass - ${input.careerTrackName}`.slice(
				0,
				250,
			),
			product_category: "Career Preparation",
			product_profile: "non-physical-goods",
			value_a: input.paymentId,
			value_b: input.enrollmentId,
			value_c: input.userId,
			value_d: input.provider,
		});

		const shouldRestrictChannel =
			(input.restrictChannel ?? creds.restrictChannel) &&
			input.provider !== "sslcommerz";
		if (shouldRestrictChannel) {
			const multiCardName = mapProviderToMultiCardName(input.provider);
			if (multiCardName) {
				formBody.set("multi_card_name", multiCardName);
			}
		}

		let response: Response;
		try {
			response = await fetch(`${baseUrl}/gwprocess/v4/api.php`, {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
					Accept: "application/json",
				},
				body: formBody.toString(),
				signal: AbortSignal.timeout(creds.timeoutMs),
			});
		} catch {
			throw new AppError(
				502,
				"PAYMENT_GATEWAY_UNAVAILABLE",
				"Could not reach SSLCommerz payment gateway. Please try again.",
			);
		}

		const data = (await response
			.json()
			.catch(() => ({}))) as SslCommerzSessionResponse;

		if (!response.ok || !data.GatewayPageURL) {
			throw new AppError(
				502,
				"PAYMENT_GATEWAY_INIT_FAILED",
				data.failedreason
					? `SSLCommerz checkout initiation failed: ${data.failedreason}`
					: "Failed to initiate checkout session with SSLCommerz.",
			);
		}

		return {
			gatewayDriver: this.gatewayDriver,
			gatewayUrl: data.GatewayPageURL,
			sessionKey: data.sessionkey ?? null,
			environment: creds.isLive ? "live" : "sandbox",
		};
	}

	private async queryByTransactionId(
		providerRef: string,
	): Promise<SslCommerzValidationResponse | null> {
		const creds = getSslCommerzCredentials();
		const baseUrl = getSslCommerzBaseUrl(creds.isLive);
		const params = new URLSearchParams({
			tran_id: providerRef,
			store_id: creds.storeId,
			store_passwd: creds.storePassword,
			v: "1",
			format: "json",
		});

		let response: Response;
		try {
			response = await fetch(
				`${baseUrl}/validator/api/merchantTransIDvalidationAPI.php?${params.toString()}`,
				{
					method: "GET",
					headers: { Accept: "application/json" },
					signal: AbortSignal.timeout(creds.timeoutMs),
				},
			);
		} catch {
			throw new AppError(
				502,
				"PAYMENT_GATEWAY_UNAVAILABLE",
				"Could not reach SSLCommerz transaction query API.",
			);
		}

		if (!response.ok) {
			return null;
		}

		const data = (await response
			.json()
			.catch(() => ({}))) as SslCommerzTranQueryResponse;

		const elements = Array.isArray(data.element) ? data.element : [];
		if (elements.length === 0) {
			return null;
		}

		const validElement = elements.find(
			(item) => item.status === "VALID" || item.status === "VALIDATED",
		);
		return validElement ?? elements[0] ?? null;
	}

	private async validateByValId(
		valId: string,
	): Promise<SslCommerzValidationResponse> {
		const creds = getSslCommerzCredentials();
		const baseUrl = getSslCommerzBaseUrl(creds.isLive);
		const params = new URLSearchParams({
			val_id: valId,
			store_id: creds.storeId,
			store_passwd: creds.storePassword,
			format: "json",
		});

		let response: Response;
		try {
			response = await fetch(
				`${baseUrl}/validator/api/validationserverAPI.php?${params.toString()}`,
				{
					method: "GET",
					headers: { Accept: "application/json" },
					signal: AbortSignal.timeout(creds.timeoutMs),
				},
			);
		} catch {
			throw new AppError(
				502,
				"PAYMENT_GATEWAY_UNAVAILABLE",
				"Could not reach SSLCommerz Order Validation API.",
			);
		}

		const data = (await response
			.json()
			.catch(() => ({}))) as SslCommerzValidationResponse;

		if (!response.ok) {
			throw new AppError(
				502,
				"PAYMENT_VALIDATION_FAILED",
				data.error
					? redactSslCommerzSecrets(data.error)
					: "SSLCommerz Order Validation API returned an error.",
			);
		}

		return data;
	}

	async verifyPayment(
		input: VerifyGatewayPaymentInput,
	): Promise<VerifyGatewayPaymentResult> {
		let valId = input.valId?.trim();
		let queriedElement: SslCommerzValidationResponse | null = null;

		if (!valId) {
			queriedElement = await this.queryByTransactionId(input.providerRef);
			if (!queriedElement) {
				return {
					verified: false,
					outcome: "pending",
					resolvedProvider: input.provider,
					failureReason:
						"Transaction is not yet completed at SSLCommerz. Complete checkout on the gateway page first.",
				};
			}

			const queriedStatus = (queriedElement.status ?? "").toUpperCase();
			if (queriedStatus === "CANCELLED") {
				return {
					verified: false,
					outcome: "cancelled",
					resolvedProvider: input.provider,
					failureReason: "Payment was cancelled at SSLCommerz.",
				};
			}
			if (queriedStatus === "FAILED" || queriedStatus === "EXPIRED") {
				return {
					verified: false,
					outcome: "failed",
					resolvedProvider: input.provider,
					failureReason:
						queriedElement.error ?? `SSLCommerz transaction ${queriedStatus}.`,
				};
			}

			valId = queriedElement.val_id?.trim();
			if (!valId) {
				return {
					verified: false,
					outcome: "pending",
					resolvedProvider: input.provider,
					failureReason:
						"SSLCommerz has not issued a validation ID for this transaction yet.",
				};
			}
		}

		const validationData = await this.validateByValId(valId);
		const gatewayStatus = (validationData.status ?? "").toUpperCase();

		if (gatewayStatus !== "VALID" && gatewayStatus !== "VALIDATED") {
			return {
				verified: false,
				outcome: gatewayStatus === "CANCELLED" ? "cancelled" : "failed",
				resolvedProvider: input.provider,
				failureReason:
					validationData.error ??
					`SSLCommerz validation returned status "${validationData.status ?? "UNKNOWN"}".`,
			};
		}

		if (validationData.tran_id !== input.providerRef) {
			return {
				verified: false,
				outcome: "failed",
				resolvedProvider: input.provider,
				failureReason:
					"REFERENCE_MISMATCH: SSLCommerz validation transaction reference does not match this payment.",
			};
		}

		const validatedCurrency = (
			validationData.currency_type ??
			validationData.currency ??
			""
		).toUpperCase();
		if (validatedCurrency !== input.expectedCurrency) {
			return {
				verified: false,
				outcome: "failed",
				resolvedProvider: input.provider,
				failureReason: `AMOUNT_OR_CURRENCY_MISMATCH: Expected currency ${input.expectedCurrency}, received ${validatedCurrency || "UNKNOWN"}.`,
			};
		}

		const validatedPoisha =
			toPoishaFromDecimalString(validationData.currency_amount) ??
			toPoishaFromDecimalString(validationData.amount);
		if (validatedPoisha !== input.expectedAmountPoisha) {
			return {
				verified: false,
				outcome: "failed",
				resolvedProvider: input.provider,
				failureReason: `AMOUNT_OR_CURRENCY_MISMATCH: Expected ${input.expectedAmountPoisha} poisha, received ${validatedPoisha ?? "invalid"}.`,
			};
		}

		const resolvedProvider = inferProviderFromSslCommerzChannel(
			validationData.card_type,
			validationData.card_brand,
			input.provider,
		);
		const paymentMethodLabel = extractSafePaymentMethodLabel(
			validationData.card_issuer,
			validationData.card_type,
			validationData.card_brand,
		);

		const parsedRiskLevel = Number(validationData.risk_level ?? 0);
		const riskLevel = Number.isFinite(parsedRiskLevel) ? parsedRiskLevel : 1;
		const riskTitle =
			typeof validationData.risk_title === "string" &&
			validationData.risk_title.trim().length > 0
				? validationData.risk_title.trim()
				: riskLevel >= 1
					? "Flagged for risk review by SSLCommerz"
					: "Safe";

		const proof: GatewayProofMetadata = {
			valId: validationData.val_id ?? valId,
			bankTranId: validationData.bank_tran_id,
			cardType: validationData.card_type,
			cardBrand: validationData.card_brand,
			cardIssuer: validationData.card_issuer,
			cardIssuerCountry: validationData.card_issuer_country,
			paymentMethodLabel,
			storeAmount: validationData.store_amount,
			riskLevel: String(riskLevel),
			riskTitle,
			validatedOn: validationData.validated_on,
			settledVia: input.source,
			verifiedAt: new Date().toISOString(),
		};

		if (riskLevel >= 1) {
			return {
				verified: false,
				outcome: "risk_hold",
				resolvedProvider,
				riskLevel,
				riskTitle,
				paymentMethodLabel,
				failureReason: `Transaction held for manual risk review (risk_level=${riskLevel}: ${riskTitle}).`,
				proof,
			};
		}

		return {
			verified: true,
			outcome: "completed",
			resolvedProvider,
			riskLevel: 0,
			riskTitle,
			paymentMethodLabel,
			proof,
		};
	}

	async initiateRefund(
		input: InitiateGatewayRefundInput,
	): Promise<InitiateGatewayRefundResult> {
		const creds = getSslCommerzCredentials();
		if (!input.bankTranId) {
			throw new AppError(
				422,
				"SSLCOMMERZ_BANK_TRAN_ID_MISSING",
				"Original payment is missing SSLCommerz bank_tran_id required to execute a gateway refund.",
			);
		}

		const baseUrl = getSslCommerzBaseUrl(creds.isLive);
		const params = new URLSearchParams({
			store_id: creds.storeId,
			store_passwd: creds.storePassword,
			bank_tran_id: input.bankTranId,
			refund_amount: (input.refundAmountPoisha / 100).toFixed(2),
			refund_remarks: input.refundRemarks.slice(0, 250),
			refe_id: input.refundProviderRef.slice(0, 50),
			format: "json",
		});

		let response: Response;
		try {
			response = await fetch(
				`${baseUrl}/validator/api/merchantTransIDvalidationAPI.php?${params.toString()}`,
				{
					method: "GET",
					headers: { Accept: "application/json" },
					signal: AbortSignal.timeout(creds.timeoutMs),
				},
			);
		} catch {
			throw new AppError(
				502,
				"PAYMENT_GATEWAY_UNAVAILABLE",
				"Could not reach SSLCommerz Refund API.",
			);
		}

		const data = (await response
			.json()
			.catch(() => ({}))) as SslCommerzRefundResponse;

		const rawStatus = (data.status ?? "failed").toLowerCase();
		const isSuccess =
			response.ok &&
			data.APIConnect === "DONE" &&
			(rawStatus === "success" || rawStatus === "processing");

		if (!isSuccess) {
			throw new AppError(
				502,
				"PAYMENT_REFUND_FAILED",
				data.errorReason
					? `SSLCommerz refund failed: ${redactSslCommerzSecrets(data.errorReason)}`
					: "SSLCommerz declined or failed to initiate the refund.",
			);
		}

		return {
			refunded: true,
			status: rawStatus === "processing" ? "processing" : "success",
			refundRefId: data.refund_ref_id ?? input.refundProviderRef,
			bankTranId: data.bank_tran_id ?? input.bankTranId,
		};
	}
}
