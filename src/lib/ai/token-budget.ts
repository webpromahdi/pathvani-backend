export interface TokenUsageMetrics {
	inputTokens: number;
	outputTokens: number;
	totalTokens: number;
	cachedInputTokens: number;
}

interface RawUsageMetadata {
	input_tokens?: number;
	output_tokens?: number;
	total_tokens?: number;
	input_token_details?: {
		cache_read?: number;
		cache_creation?: number;
	};
}

interface MessageLike {
	usage_metadata?: RawUsageMetadata;
	response_metadata?: {
		tokenUsage?: {
			promptTokens?: number;
			completionTokens?: number;
			totalTokens?: number;
		};
		usage?: {
			prompt_tokens?: number;
			completion_tokens?: number;
			total_tokens?: number;
			prompt_tokens_details?: {
				cached_tokens?: number;
			};
		};
	};
}

/**
 * Lightweight, provider-independent token estimator (~4 chars/token for English/code).
 * Used for pre-flight budget enforcement before calling an LLM provider.
 */
export function estimateTokens(text: string): number {
	const trimmed = text.trim();
	if (trimmed.length === 0) {
		return 0;
	}
	return Math.ceil(trimmed.length / 4);
}

/**
 * Enforces a hard input token ceiling on dynamic context or learner input
 * while preserving readable line/word boundaries.
 */
export function truncateToTokenBudget(
	text: string,
	maxTokens: number,
): { text: string; truncated: boolean; estimatedTokens: number } {
	const safeMaxTokens = Math.max(16, Math.floor(maxTokens));
	const maxChars = safeMaxTokens * 4;
	const trimmed = text.trim();

	if (trimmed.length <= maxChars) {
		return {
			text: trimmed,
			truncated: false,
			estimatedTokens: estimateTokens(trimmed),
		};
	}

	const marker = "\n...[TRUNCATED]";
	const sliceLen = Math.max(32, maxChars - marker.length);
	let cut = trimmed.slice(0, sliceLen);

	const lastNewline = cut.lastIndexOf("\n");
	if (lastNewline > sliceLen * 0.7) {
		cut = cut.slice(0, lastNewline);
	} else {
		const lastSpace = cut.lastIndexOf(" ");
		if (lastSpace > sliceLen * 0.8) {
			cut = cut.slice(0, lastSpace);
		}
	}

	const result = `${cut.trimEnd()}${marker}`;
	return {
		text: result,
		truncated: true,
		estimatedTokens: estimateTokens(result),
	};
}

/**
 * Extracts normalized token usage (including provider prompt-cache hits)
 * from a LangChain AIMessage / AIMessageChunk across Gemini, OpenAI, and other providers.
 */
export function extractTokenUsage(
	rawMessage: unknown,
	fallbackPromptText?: string,
	fallbackOutputText?: string,
): TokenUsageMetrics {
	if (rawMessage && typeof rawMessage === "object") {
		const msg = rawMessage as MessageLike;
		const um = msg.usage_metadata;
		if (
			um &&
			(typeof um.input_tokens === "number" ||
				typeof um.output_tokens === "number")
		) {
			const inputTokens = Math.max(0, Math.floor(um.input_tokens ?? 0));
			const outputTokens = Math.max(0, Math.floor(um.output_tokens ?? 0));
			const totalTokens = Math.max(
				inputTokens + outputTokens,
				Math.floor(um.total_tokens ?? 0),
			);
			const cachedInputTokens = Math.max(
				0,
				Math.floor(um.input_token_details?.cache_read ?? 0),
			);
			return { inputTokens, outputTokens, totalTokens, cachedInputTokens };
		}

		const rmUsage = msg.response_metadata?.usage;
		if (rmUsage) {
			const inputTokens = Math.max(0, Math.floor(rmUsage.prompt_tokens ?? 0));
			const outputTokens = Math.max(
				0,
				Math.floor(rmUsage.completion_tokens ?? 0),
			);
			const totalTokens = Math.max(
				inputTokens + outputTokens,
				Math.floor(rmUsage.total_tokens ?? 0),
			);
			const cachedInputTokens = Math.max(
				0,
				Math.floor(rmUsage.prompt_tokens_details?.cached_tokens ?? 0),
			);
			return { inputTokens, outputTokens, totalTokens, cachedInputTokens };
		}

		const tokenUsage = msg.response_metadata?.tokenUsage;
		if (tokenUsage) {
			const inputTokens = Math.max(0, Math.floor(tokenUsage.promptTokens ?? 0));
			const outputTokens = Math.max(
				0,
				Math.floor(tokenUsage.completionTokens ?? 0),
			);
			const totalTokens = Math.max(
				inputTokens + outputTokens,
				Math.floor(tokenUsage.totalTokens ?? 0),
			);
			return { inputTokens, outputTokens, totalTokens, cachedInputTokens: 0 };
		}
	}

	const inputTokens = fallbackPromptText
		? estimateTokens(fallbackPromptText)
		: 0;
	const outputTokens = fallbackOutputText
		? estimateTokens(fallbackOutputText)
		: 0;
	return {
		inputTokens,
		outputTokens,
		totalTokens: inputTokens + outputTokens,
		cachedInputTokens: 0,
	};
}
