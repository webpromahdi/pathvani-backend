import { getEnvConfig } from "../../../config/index.js";
import { AppError } from "../../../utils/app-error.js";
import type {
	PaymentGatewayDriver,
	PaymentProviderAdapter,
	PaymentProviderName,
} from "../payment.types.js";
import { SandboxPaymentProvider } from "./sandbox.provider.js";
import { SslCommerzPaymentProvider } from "./sslcommerz.provider.js";

const sslCommerzProvider = new SslCommerzPaymentProvider();
const sandboxProvider = new SandboxPaymentProvider();

export const SUPPORTED_PAYMENT_PROVIDERS: readonly PaymentProviderName[] = [
	"sslcommerz",
	"bkash",
	"nagad",
	"card",
	"manual_sandbox",
] as const;

export function getPaymentGatewayStatus(): {
	mode: "auto" | "sslcommerz" | "sandbox";
	activeDriverForOnlinePayments: PaymentGatewayDriver;
	sslCommerzConfigured: boolean;
	sslCommerzEnvironment: "sandbox" | "live";
} {
	const config = getEnvConfig();
	const sslCommerzConfigured = sslCommerzProvider.isConfigured();
	const activeDriverForOnlinePayments: PaymentGatewayDriver =
		config.PAYMENT_PROVIDER_MODE === "sandbox"
			? "sandbox"
			: config.PAYMENT_PROVIDER_MODE === "sslcommerz"
				? "sslcommerz"
				: sslCommerzConfigured
					? "sslcommerz"
					: "sandbox";

	return {
		mode: config.PAYMENT_PROVIDER_MODE,
		activeDriverForOnlinePayments,
		sslCommerzConfigured,
		sslCommerzEnvironment: sslCommerzProvider.getEnvironment(),
	};
}

export function resolvePaymentProvider(
	requestedProvider: PaymentProviderName,
	options?: { forceGatewayDriver?: PaymentGatewayDriver },
): PaymentProviderAdapter {
	if (options?.forceGatewayDriver === "sandbox") {
		return sandboxProvider;
	}
	if (options?.forceGatewayDriver === "sslcommerz") {
		if (!sslCommerzProvider.isConfigured()) {
			throw new AppError(
				503,
				"PAYMENT_GATEWAY_NOT_CONFIGURED",
				"SSLCommerz credentials are not configured.",
			);
		}
		return sslCommerzProvider;
	}

	if (requestedProvider === "manual_sandbox") {
		return sandboxProvider;
	}

	const config = getEnvConfig();
	if (config.PAYMENT_PROVIDER_MODE === "sandbox") {
		return sandboxProvider;
	}

	if (config.PAYMENT_PROVIDER_MODE === "sslcommerz") {
		if (!sslCommerzProvider.isConfigured()) {
			throw new AppError(
				503,
				"PAYMENT_GATEWAY_NOT_CONFIGURED",
				"PAYMENT_PROVIDER_MODE is set to sslcommerz, but SSL_COMMERZ_STORE_ID / SSL_COMMERZ_STORE_PASSWORD are missing.",
			);
		}
		return sslCommerzProvider;
	}

	return sslCommerzProvider.isConfigured()
		? sslCommerzProvider
		: sandboxProvider;
}

export { SandboxPaymentProvider } from "./sandbox.provider.js";
export {
	extractSafePaymentMethodLabel,
	inferProviderFromSslCommerzChannel,
	SslCommerzPaymentProvider,
	verifySslCommerzIpnSignature,
} from "./sslcommerz.provider.js";
