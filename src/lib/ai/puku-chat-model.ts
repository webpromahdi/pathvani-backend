import type { CallbackManagerForLLMRun } from "@langchain/core/callbacks/manager";
import {
	BaseChatModel,
	type BaseChatModelCallOptions,
	type BaseChatModelParams,
} from "@langchain/core/language_models/chat_models";
import {
	AIMessage,
	type BaseMessage,
	isAIMessage,
	isSystemMessage,
	SystemMessage,
} from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import {
	type Runnable,
	type RunnableConfig,
	RunnableLambda,
} from "@langchain/core/runnables";
import { z } from "zod";
import { AppError } from "../../utils/app-error.js";

export const DEFAULT_PUKU_BASE_URL = "https://api.sdk.puku.sh";
const PUKU_API_VERSION = "2023-06-01";
const PUKU_MAX_NONSTREAMING_TOKENS = 8192;
const PUKU_THINKING_HEADROOM_TOKENS = 1500;
const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

export interface PukuChatModelInput extends BaseChatModelParams {
	apiKey: string;
	baseURL?: string;
	model: string;
	maxTokens: number;
	temperature?: number;
	timeoutMs?: number;
	maxRetries?: number;
}

interface PukuContentBlockText {
	type: "text";
	text: string;
}

interface PukuContentBlockToolUse {
	type: "tool_use";
	id: string;
	name: string;
	input: unknown;
}

type PukuContentBlock =
	| PukuContentBlockText
	| PukuContentBlockToolUse
	| { type: string; [key: string]: unknown };

interface PukuMessagesApiResponse {
	id?: string;
	model?: string;
	stop_reason?: string | null;
	content?: PukuContentBlock[];
	usage?: {
		input_tokens?: number;
		output_tokens?: number;
		cache_read_input_tokens?: number;
		cache_creation_input_tokens?: number;
	};
}

interface PukuToolDefinition {
	name: string;
	description: string;
	input_schema: Record<string, unknown>;
}

function normalizePukuBaseUrl(rawUrl?: string): string {
	const trimmed = (rawUrl ?? DEFAULT_PUKU_BASE_URL).trim().replace(/\/+$/, "");
	if (trimmed.endsWith("/v1")) {
		return trimmed.slice(0, -3);
	}
	return trimmed || DEFAULT_PUKU_BASE_URL;
}

function stringifyMessageContent(content: BaseMessage["content"]): string {
	if (typeof content === "string") {
		return content;
	}
	if (!Array.isArray(content)) {
		return String(content ?? "");
	}
	return content
		.map((part) => {
			if (typeof part === "string") {
				return part;
			}
			if (part && typeof part === "object" && "text" in part) {
				const textVal = (part as { text?: unknown }).text;
				return typeof textVal === "string" ? textVal : "";
			}
			return "";
		})
		.filter((chunk) => chunk.length > 0)
		.join("\n");
}

function toAnthropicMessages(messages: BaseMessage[]): {
	system?: string;
	messages: Array<{ role: "user" | "assistant"; content: string }>;
} {
	const systemParts: string[] = [];
	const conversation: Array<{ role: "user" | "assistant"; content: string }> =
		[];

	for (const msg of messages) {
		const text = stringifyMessageContent(msg.content).trim();
		if (!text) {
			continue;
		}
		if (isSystemMessage(msg)) {
			systemParts.push(text);
			continue;
		}
		const role: "user" | "assistant" = isAIMessage(msg) ? "assistant" : "user";
		const prev = conversation[conversation.length - 1];
		if (prev && prev.role === role) {
			prev.content = `${prev.content}\n\n${text}`;
		} else {
			conversation.push({ role, content: text });
		}
	}

	if (conversation.length === 0) {
		conversation.push({ role: "user", content: "Respond as instructed." });
	}

	return {
		system: systemParts.length > 0 ? systemParts.join("\n\n") : undefined,
		messages: conversation,
	};
}

function extractJsonObjectFromText(rawText: string): unknown {
	const trimmed = rawText.trim();
	if (!trimmed) {
		return undefined;
	}

	// 1. Direct JSON parse
	try {
		return JSON.parse(trimmed);
	} catch {
		// Fall through to fence/brace extraction
	}

	// 2. Markdown ```json ... ``` fenced block
	const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
	if (fenceMatch?.[1]) {
		try {
			return JSON.parse(fenceMatch[1].trim());
		} catch {
			// Fall through
		}
	}

	// 3. Outermost JSON object slice
	const firstBrace = trimmed.indexOf("{");
	const lastBrace = trimmed.lastIndexOf("}");
	if (firstBrace >= 0 && lastBrace > firstBrace) {
		try {
			return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
		} catch {
			return undefined;
		}
	}

	return undefined;
}

function buildJsonSchemaFromZod(schema: z.ZodType): Record<string, unknown> {
	const raw = z.toJSONSchema(schema, {
		target: "draft-2020-12",
		unrepresentable: "any",
	}) as Record<string, unknown>;
	const { $schema: _ignored, ...clean } = raw;
	if (!clean.type) {
		clean.type = "object";
	}
	return clean;
}

function sanitizeToolName(rawName?: string): string {
	const cleaned = (rawName ?? "structured_response")
		.replace(/[^a-zA-Z0-9_-]/g, "_")
		.slice(0, 64);
	return cleaned.length > 0 ? cleaned : "structured_response";
}

function clampStringAtWordBoundary(value: string, maxLength: number): string {
	const trimmed = value.trim();
	if (trimmed.length <= maxLength) {
		return trimmed;
	}
	if (maxLength <= 3) {
		return trimmed.slice(0, maxLength);
	}
	const slice = trimmed.slice(0, maxLength - 3);
	const lastSpace = slice.lastIndexOf(" ");
	const cut = lastSpace > maxLength * 0.7 ? slice.slice(0, lastSpace) : slice;
	return `${cut.trimEnd()}...`;
}

/**
 * Gently clamps overly verbose string/array fields in a valid model JSON object
 * to the target JSON Schema's `maxLength` / `maxItems` ceilings before strict Zod validation.
 */
function clampToSchemaLimits(
	value: unknown,
	schemaNode: Record<string, unknown> | undefined,
): unknown {
	if (!schemaNode || value === null || value === undefined) {
		return value;
	}

	if (typeof value === "string") {
		const maxLen = schemaNode.maxLength;
		if (typeof maxLen === "number" && value.length > maxLen) {
			return clampStringAtWordBoundary(value, maxLen);
		}
		return value;
	}

	if (Array.isArray(value)) {
		const maxItems = schemaNode.maxItems;
		const bounded =
			typeof maxItems === "number" && value.length > maxItems
				? value.slice(0, maxItems)
				: value;
		const itemSchema =
			schemaNode.items && typeof schemaNode.items === "object"
				? (schemaNode.items as Record<string, unknown>)
				: undefined;
		return bounded.map((item) => clampToSchemaLimits(item, itemSchema));
	}

	if (typeof value === "object") {
		const props =
			schemaNode.properties && typeof schemaNode.properties === "object"
				? (schemaNode.properties as Record<string, Record<string, unknown>>)
				: undefined;
		if (!props) {
			return value;
		}
		const out: Record<string, unknown> = {
			...(value as Record<string, unknown>),
		};
		for (const [key, propSchema] of Object.entries(props)) {
			if (key in out) {
				out[key] = clampToSchemaLimits(out[key], propSchema);
			}
		}
		return out;
	}

	return value;
}

/**
 * Native zero-dependency LangChain chat model adapter for Puku AI (`puku.sh`).
 * Speaks Puku's Anthropic-compatible `/v1/messages` gateway (`X-Api-Key` + `puku-version: 2023-06-01`),
 * supports structured outputs via forced tool-use with JSON fallback, and reports normalized token usage.
 */
export class PukuChatModel extends BaseChatModel<BaseChatModelCallOptions> {
	private readonly apiKey: string;
	private readonly baseURL: string;
	readonly model: string;
	private readonly maxTokens: number;
	private readonly temperature: number;
	private readonly timeoutMs: number;
	private readonly maxRetries: number;

	constructor(fields: PukuChatModelInput) {
		super(fields);
		this.apiKey = fields.apiKey;
		this.baseURL = normalizePukuBaseUrl(fields.baseURL);
		this.model = fields.model;
		this.maxTokens = fields.maxTokens;
		this.temperature = fields.temperature ?? 0.2;
		this.timeoutMs = fields.timeoutMs ?? 30_000;
		this.maxRetries = fields.maxRetries ?? 1;
	}

	_llmType(): string {
		return "puku";
	}

	private async postMessages(params: {
		messages: BaseMessage[];
		tool?: PukuToolDefinition;
		reserveStructuredHeadroom?: boolean;
		signal?: AbortSignal;
	}): Promise<PukuMessagesApiResponse> {
		const { system, messages } = toAnthropicMessages(params.messages);

		// Reserve headroom for internal thinking blocks emitted by Puku models so structured JSON is never truncated.
		const effectiveMaxTokens =
			params.tool || params.reserveStructuredHeadroom
				? Math.min(
						PUKU_MAX_NONSTREAMING_TOKENS,
						Math.max(
							this.maxTokens,
							this.maxTokens + PUKU_THINKING_HEADROOM_TOKENS,
						),
					)
				: Math.min(PUKU_MAX_NONSTREAMING_TOKENS, this.maxTokens);

		const body: Record<string, unknown> = {
			model: this.model,
			max_tokens: effectiveMaxTokens,
			temperature: this.temperature,
			messages,
		};

		if (system) {
			body.system = system;
		}
		if (params.tool) {
			body.tools = [params.tool];
			body.tool_choice = {
				type: "tool",
				name: params.tool.name,
			};
		}

		const endpoint = `${this.baseURL}/v1/messages`;
		let lastError: Error | null = null;

		for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
			const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
			const combinedSignal = params.signal
				? AbortSignal.any([params.signal, timeoutSignal])
				: timeoutSignal;

			try {
				const response = await fetch(endpoint, {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						"X-Api-Key": this.apiKey,
						"puku-version": PUKU_API_VERSION,
						"anthropic-version": PUKU_API_VERSION,
					},
					body: JSON.stringify(body),
					signal: combinedSignal,
				});

				if (!response.ok) {
					const errBody = await response.text().catch(() => "");
					const shortErr = errBody.slice(0, 300);
					if (
						RETRYABLE_HTTP_STATUSES.has(response.status) &&
						attempt < this.maxRetries
					) {
						await new Promise((resolve) =>
							setTimeout(resolve, 400 * (attempt + 1)),
						);
						continue;
					}
					throw new AppError(
						response.status === 429 ? 429 : 502,
						response.status === 429
							? "AI_PROVIDER_RATE_LIMITED"
							: "AI_PROVIDER_ERROR",
						`Puku API request failed with HTTP ${response.status}${shortErr ? `: ${shortErr}` : ""}`,
					);
				}

				return (await response.json()) as PukuMessagesApiResponse;
			} catch (error) {
				if (error instanceof AppError) {
					throw error;
				}
				lastError = error instanceof Error ? error : new Error(String(error));
				if (attempt < this.maxRetries && !params.signal?.aborted) {
					await new Promise((resolve) =>
						setTimeout(resolve, 400 * (attempt + 1)),
					);
				}
			}
		}

		throw new AppError(
			502,
			"AI_PROVIDER_ERROR",
			`Puku API request failed: ${lastError?.message ?? "Unknown network error"}`,
		);
	}

	private buildAiMessage(payload: PukuMessagesApiResponse): {
		message: AIMessage;
		toolInput: unknown;
		text: string;
	} {
		const blocks = Array.isArray(payload.content) ? payload.content : [];
		const textParts: string[] = [];
		let toolInput: unknown;

		for (const block of blocks) {
			if (block.type === "text" && typeof block.text === "string") {
				textParts.push(block.text);
			} else if (block.type === "tool_use" && "input" in block) {
				toolInput = block.input;
			}
		}

		const text = textParts.join("\n").trim();
		const inputTokens = payload.usage?.input_tokens ?? 0;
		const outputTokens = payload.usage?.output_tokens ?? 0;
		const cacheRead = payload.usage?.cache_read_input_tokens ?? 0;
		const cacheCreation = payload.usage?.cache_creation_input_tokens ?? 0;

		const message = new AIMessage({
			content:
				text || (toolInput !== undefined ? JSON.stringify(toolInput) : ""),
			usage_metadata: {
				input_tokens: inputTokens,
				output_tokens: outputTokens,
				total_tokens: inputTokens + outputTokens,
				input_token_details: {
					cache_read: cacheRead,
					cache_creation: cacheCreation,
				},
			},
			response_metadata: {
				id: payload.id,
				model: payload.model ?? this.model,
				stop_reason: payload.stop_reason ?? null,
			},
		});

		return { message, toolInput, text };
	}

	async _generate(
		messages: BaseMessage[],
		options: this["ParsedCallOptions"],
		_runManager?: CallbackManagerForLLMRun,
	): Promise<ChatResult> {
		const payload = await this.postMessages({
			messages,
			signal: options.signal,
		});
		const { message, text } = this.buildAiMessage(payload);

		return {
			generations: [
				{
					text,
					message,
				},
			],
			llmOutput: {
				tokenUsage: {
					promptTokens: payload.usage?.input_tokens ?? 0,
					completionTokens: payload.usage?.output_tokens ?? 0,
					totalTokens:
						(payload.usage?.input_tokens ?? 0) +
						(payload.usage?.output_tokens ?? 0),
				},
			},
		};
	}

	/**
	 * Executes structured output via direct JSON-Schema system instructions + JSON extraction
	 * and Zod validation, avoiding Puku gateway timeouts on large forced `tool_choice` schemas.
	 */
	withStructuredOutputSchema<TOutput>(
		outputSchema: z.ZodType<TOutput>,
		config?: {
			name?: string;
			includeRaw?: boolean;
		},
	): Runnable<BaseMessage[], { raw: AIMessage; parsed: TOutput } | TOutput> {
		const toolName = sanitizeToolName(config?.name);
		const jsonSchema = buildJsonSchemaFromZod(outputSchema);
		const schemaInstruction = new SystemMessage(
			[
				`OUTPUT FORMAT (${toolName}): Return ONLY a single valid JSON object matching this exact JSON Schema.`,
				"Do NOT include markdown code fences, prose, or commentary outside the JSON object.",
				"Strictly respect every required field, enum, min/max, maxLength, and maxItems constraint, and keep string values concise.",
				`JSON_SCHEMA:\n${JSON.stringify(jsonSchema)}`,
			].join("\n"),
		);

		return RunnableLambda.from(
			async (
				inputMessages: BaseMessage[],
				runConfig?: RunnableConfig,
			): Promise<{ raw: AIMessage; parsed: TOutput } | TOutput> => {
				const payload = await this.postMessages({
					messages: [...inputMessages, schemaInstruction],
					reserveStructuredHeadroom: true,
					signal: runConfig?.signal,
				});
				const { message, toolInput, text } = this.buildAiMessage(payload);

				const candidate =
					toolInput !== undefined ? toolInput : extractJsonObjectFromText(text);
				const normalized = clampToSchemaLimits(candidate, jsonSchema);
				const parsed = outputSchema.parse(normalized);

				if (config?.includeRaw) {
					return { raw: message, parsed };
				}
				return parsed;
			},
		);
	}
}
