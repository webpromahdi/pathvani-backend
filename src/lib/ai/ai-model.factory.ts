import type { RunnableConfig } from "@langchain/core/runnables";
import { initChatModel } from "langchain";
import { getEnvConfig } from "../../config/index.js";
import { AppError } from "../../utils/app-error.js";
import { sanitizeForTrace } from "./pii-sanitizer.js";
import { DEFAULT_PUKU_BASE_URL, PukuChatModel } from "./puku-chat-model.js";

export type PortableChatModel =
	| Awaited<ReturnType<typeof initChatModel>>
	| PukuChatModel;

export type AiModelTier = "fast" | "standard" | "reasoning";

export interface ResolvedAiConfig {
	provider: string;
	isSandbox: boolean;
	generatorMode: "live_ai" | "dev_deterministic_adapter";
	sandboxAllowed: boolean;
	models: Record<AiModelTier, string>;
	temperature: number;
	timeoutMs: number;
	cacheTtlSeconds: number;
	langsmith: {
		enabled: boolean;
		project: string;
		redactPii: boolean;
	};
}

export interface CreateModelOptions {
	tier: AiModelTier;
	maxTokens: number;
	temperature?: number;
}

const DEFAULT_TIER_MODELS: Record<string, Record<AiModelTier, string>> = {
	puku: {
		fast: "puku-ai-2.7",
		standard: "puku-ai-2.8",
		reasoning: "puku-ai-2.8",
	},
	"google-genai": {
		fast: "gemini-2.5-flash-lite",
		standard: "gemini-2.5-flash",
		reasoning: "gemini-2.5-pro",
	},
	openai: {
		fast: "gpt-4o-mini",
		standard: "gpt-4o-mini",
		reasoning: "gpt-4o",
	},
	sandbox: {
		fast: "sandbox-fast-v1",
		standard: "sandbox-standard-v1",
		reasoning: "sandbox-reasoning-v1",
	},
};

function syncLangSmithEnv(enabled: boolean): void {
	// Guard against accidental tracing when LANGSMITH_TRACING=false
	if (!enabled) {
		process.env.LANGSMITH_TRACING = "false";
		process.env.LANGCHAIN_TRACING_V2 = "false";
		return;
	}
	const config = getEnvConfig();
	process.env.LANGSMITH_TRACING = "true";
	process.env.LANGSMITH_PROJECT = config.LANGSMITH_PROJECT;
	if (config.LANGSMITH_API_KEY) {
		process.env.LANGSMITH_API_KEY = config.LANGSMITH_API_KEY;
	}
	if (config.LANGSMITH_ENDPOINT) {
		process.env.LANGSMITH_ENDPOINT = config.LANGSMITH_ENDPOINT;
	}
}

export function resolveAiConfig(): ResolvedAiConfig {
	const config = getEnvConfig();

	let provider: string = config.AI_PROVIDER;
	if (config.AI_CUSTOM_PROVIDER) {
		provider = config.AI_CUSTOM_PROVIDER;
	} else if (provider === "auto") {
		if (config.PUKU_API_KEY) {
			provider = "puku";
		} else if (config.GOOGLE_API_KEY) {
			provider = "google-genai";
		} else if (config.OPENAI_API_KEY) {
			provider = "openai";
		} else {
			provider = "sandbox";
		}
	}

	const isSandbox = provider === "sandbox";
	const sandboxAllowed = config.NODE_ENV !== "production";
	if (config.NODE_ENV === "production" && isSandbox) {
		throw new AppError(
			503,
			"AI_PROVIDER_NOT_CONFIGURED",
			"Live AI provider credentials are required in production. Development sandbox AI adapters are disabled in production.",
		);
	}
	const defaults = DEFAULT_TIER_MODELS[provider] ?? DEFAULT_TIER_MODELS.sandbox;

	const models: Record<AiModelTier, string> = {
		fast: config.AI_MODEL_FAST ?? defaults?.fast ?? "sandbox-fast-v1",
		standard:
			config.AI_MODEL_STANDARD ?? defaults?.standard ?? "sandbox-standard-v1",
		reasoning:
			config.AI_MODEL_REASONING ??
			defaults?.reasoning ??
			"sandbox-reasoning-v1",
	};

	const langsmithEnabled = Boolean(
		config.LANGSMITH_TRACING && config.LANGSMITH_API_KEY,
	);
	syncLangSmithEnv(langsmithEnabled);

	return {
		provider,
		isSandbox,
		generatorMode: isSandbox ? "dev_deterministic_adapter" : "live_ai",
		sandboxAllowed,
		models,
		temperature: config.AI_TEMPERATURE,
		timeoutMs: config.AI_TIMEOUT_MS,
		cacheTtlSeconds: config.AI_RESPONSE_CACHE_TTL_SECONDS,
		langsmith: {
			enabled: langsmithEnabled,
			project: config.LANGSMITH_PROJECT,
			redactPii: config.LANGSMITH_REDACT_PII,
		},
	};
}

/**
 * Instantiates a provider-portable LangChain chat model via `initChatModel`.
 * Applies model tier routing, strict output token ceilings, and provider zero-retention flags (Doc §12.7).
 */
export async function createLangChainChatModel(
	options: CreateModelOptions,
): Promise<{
	model: PortableChatModel;
	provider: string;
	modelName: string;
}> {
	const env = getEnvConfig();
	const resolved = resolveAiConfig();

	if (resolved.isSandbox) {
		throw new AppError(
			500,
			"AI_SANDBOX_MODE_ACTIVE",
			"Attempted to initialize a remote LangChain chat model while AI_PROVIDER is in sandbox mode.",
		);
	}

	const modelName = resolved.models[options.tier];
	const temperature = options.temperature ?? resolved.temperature;

	if (resolved.provider === "puku") {
		if (!env.PUKU_API_KEY) {
			throw new AppError(
				500,
				"AI_PROVIDER_NOT_CONFIGURED",
				"PUKU_API_KEY is required when AI_PROVIDER is puku.",
			);
		}
		const model = new PukuChatModel({
			apiKey: env.PUKU_API_KEY,
			baseURL: env.PUKU_BASE_URL ?? DEFAULT_PUKU_BASE_URL,
			model: modelName,
			maxTokens: options.maxTokens,
			temperature,
			timeoutMs: resolved.timeoutMs,
			maxRetries: 1,
		});
		return {
			model,
			provider: resolved.provider,
			modelName,
		};
	}

	const providerFields: Record<string, unknown> = {
		modelProvider: resolved.provider,
		temperature,
		maxTokens: options.maxTokens,
		timeout: resolved.timeoutMs,
		maxRetries: 1,
	};

	if (resolved.provider === "google-genai") {
		if (!env.GOOGLE_API_KEY) {
			throw new AppError(
				500,
				"AI_PROVIDER_NOT_CONFIGURED",
				"GOOGLE_API_KEY is required when AI_PROVIDER is google-genai.",
			);
		}
		providerFields.apiKey = env.GOOGLE_API_KEY;
		// Gemini uses maxOutputTokens rather than maxTokens
		providerFields.maxOutputTokens = options.maxTokens;
	} else if (resolved.provider === "openai") {
		if (!env.OPENAI_API_KEY) {
			throw new AppError(
				500,
				"AI_PROVIDER_NOT_CONFIGURED",
				"OPENAI_API_KEY is required when AI_PROVIDER is openai.",
			);
		}
		providerFields.apiKey = env.OPENAI_API_KEY;
		// Doc §12.7: Instruct OpenAI not to store completions for retention/training
		providerFields.modelKwargs = { store: false };
	}

	const model = await initChatModel(modelName, providerFields);
	return {
		model,
		provider: resolved.provider,
		modelName,
	};
}

/**
 * Builds safe RunnableConfig tags/metadata for LangChain/LangSmith tracing
 * with PII stripped (Doc §12.7).
 */
export function buildLangChainRunConfig(params: {
	workflow: string;
	promptVersion: string;
	tier: AiModelTier;
	packId: string;
	packVersion: string;
	careerTrackId: string;
}): RunnableConfig {
	return {
		runName: `pathvani.${params.workflow}`,
		tags: [
			"pathvani",
			`workflow:${params.workflow}`,
			`tier:${params.tier}`,
			`prompt:${params.promptVersion}`,
		],
		metadata: sanitizeForTrace({
			workflow: params.workflow,
			promptVersion: params.promptVersion,
			tier: params.tier,
			packId: params.packId,
			packVersion: params.packVersion,
			careerTrackId: params.careerTrackId,
		}) as Record<string, unknown>,
	};
}
