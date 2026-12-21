import { HumanMessage } from "@langchain/core/messages";
import {
	type AiModelTier,
	buildLangChainRunConfig,
	createLangChainChatModel,
	resolveAiConfig,
} from "../../lib/ai/ai-model.factory.js";
import { PukuChatModel } from "../../lib/ai/puku-chat-model.js";
import {
	estimateTokens,
	extractTokenUsage,
	type TokenUsageMetrics,
} from "../../lib/ai/token-budget.js";
import {
	getStorageHealth,
	type StorageHealthInfo,
} from "../../lib/storage/index.js";
import { AppError } from "../../utils/app-error.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import type { RagPreviewBody } from "./ai-gateway.validation.js";
import {
	type AiWorkflowInputMap,
	type AiWorkflowName,
	type AiWorkflowOutputMap,
	buildPromptMessages,
	listRegisteredPrompts,
	PROMPT_REGISTRY,
} from "./prompts/registry.js";
import {
	type RagChunkSectionType,
	type RagDifficultyFilter,
	type RetrievedPackContext,
	retrievePackContext,
} from "./rag.service.js";
import {
	buildAiResponseCacheKey,
	checkAndConsumeLearnerQuota,
	getCachedAiResponse,
	getLearnerUsageSnapshot,
	type LearnerAiUsageSnapshot,
	setCachedAiResponse,
} from "./usage-limiter.service.js";

export interface ExecuteWorkflowParams<W extends AiWorkflowName> {
	workflow: W;
	actorUserId: string;
	careerTrackId: string;
	enrollmentId?: string;
	input: AiWorkflowInputMap[W];
	ragOptions?: {
		skillNodeIds?: string[];
		difficulty?: RagDifficultyFilter;
		queryText?: string;
		sectionTypes?: RagChunkSectionType[];
		maxSkillNodes?: number;
		maxMissions?: number;
		maxChunks?: number;
		maxContextTokens?: number;
		excludeAnswerKeys?: boolean;
	};
	/** Bypass Redis response cache (defaults to false). */
	bypassCache?: boolean;
	/** Skip learner quota consumption (e.g., internal Platform Admin preview). */
	skipQuotaCheck?: boolean;
	/** Override model tier when explicitly needed. */
	tierOverride?: AiModelTier;
}

export interface ExecuteWorkflowMetadata {
	workflow: AiWorkflowName;
	promptVersion: string;
	provider: string;
	model: string;
	generatorMode: "live_ai" | "dev_deterministic_adapter";
	tier: AiModelTier;
	packId: string;
	packVersion: string;
	cacheHit: boolean;
	usage: TokenUsageMetrics;
	latencyMs: number;
	ragContextTokens: number;
	ragTruncated: boolean;
	inputTruncated: boolean;
}

export interface ExecuteWorkflowResult<W extends AiWorkflowName> {
	data: AiWorkflowOutputMap[W];
	metadata: ExecuteWorkflowMetadata;
}

export interface AiGatewayStatusResult {
	ai: {
		provider: string;
		isSandbox: boolean;
		generatorMode: "live_ai" | "dev_deterministic_adapter";
		sandboxAllowed: boolean;
		models: Record<AiModelTier, string>;
		temperature: number;
		timeoutMs: number;
		responseCacheTtlSeconds: number;
		langsmith: {
			enabled: boolean;
			project: string;
			redactPii: boolean;
		};
	};
	storage: StorageHealthInfo;
	registeredPrompts: ReturnType<typeof listRegisteredPrompts>;
}

interface StructuredInvokeResponse {
	raw?: unknown;
	parsed?: unknown;
}

/**
 * Central AI Gateway orchestrator (Doc §10.2, §11.4, §12.4, §12.7).
 * Enforces:
 * 1. Dynamic per-learner usage limits (`ai_limits` via Redis)
 * 2. DB-only scoped Role Knowledge Pack RAG retrieval (records `packId` + `packVersion`)
 * 3. Redis response caching for repeatable pack-scoped outputs (0 tokens on hit)
 * 4. Prompt-cache-optimal message ordering & hard input/output token budgets
 * 5. Multi-provider LangChain execution (`initChatModel`) with deterministic sandbox fallback
 * 6. Mandatory server-side Zod output validation before any Score Ledger / DB write
 * 7. Sanitized operational audit logging (`audit_logs`, category: `ai_gateway`)
 */
export async function executeWorkflow<W extends AiWorkflowName>(
	params: ExecuteWorkflowParams<W>,
): Promise<ExecuteWorkflowResult<W>> {
	const startedAt = Date.now();
	const definition = PROMPT_REGISTRY[params.workflow];
	const resolvedConfig = resolveAiConfig();
	const tier = params.tierOverride ?? definition.tier;
	const generatorMode = resolvedConfig.generatorMode;

	// 1. Server-side quota enforcement
	if (!params.skipQuotaCheck) {
		await checkAndConsumeLearnerQuota({
			userId: params.actorUserId,
			bucket: definition.quotaBucket,
			careerTrackId: params.careerTrackId,
		});
	}

	// 2. DB-only scoped Role Knowledge Pack retrieval
	const ragContext = await retrievePackContext({
		careerTrackId: params.careerTrackId,
		skillNodeIds: params.ragOptions?.skillNodeIds,
		difficulty: params.ragOptions?.difficulty,
		queryText: params.ragOptions?.queryText,
		sectionTypes: params.ragOptions?.sectionTypes,
		maxSkillNodes: params.ragOptions?.maxSkillNodes,
		maxMissions: params.ragOptions?.maxMissions,
		maxChunks: params.ragOptions?.maxChunks,
		maxContextTokens: params.ragOptions?.maxContextTokens,
		excludeAnswerKeys: params.ragOptions?.excludeAnswerKeys,
	});

	// 3. Redis exact-key response cache for cacheable pack-scoped workflows
	let cacheKey: string | null = null;
	if (
		definition.cacheable &&
		!params.bypassCache &&
		resolvedConfig.cacheTtlSeconds > 0 &&
		definition.buildCacheKeyParts
	) {
		cacheKey = buildAiResponseCacheKey({
			workflow: definition.workflow,
			promptVersion: definition.promptVersion,
			packId: ragContext.packId,
			packVersion: ragContext.packVersion,
			inputFingerprint: definition.buildCacheKeyParts(params.input),
		});

		const cached = await getCachedAiResponse<unknown>(cacheKey);
		if (cached !== null) {
			const validatedCache = definition.outputSchema.safeParse(cached);
			if (validatedCache.success) {
				const latencyMs = Date.now() - startedAt;
				const zeroUsage: TokenUsageMetrics = {
					inputTokens: 0,
					outputTokens: 0,
					totalTokens: 0,
					cachedInputTokens: 0,
				};

				await recordAuditLog({
					category: "ai_gateway",
					actorUserId: params.actorUserId,
					targetType: params.enrollmentId ? "enrollment" : "career_track",
					targetId: params.enrollmentId ?? params.careerTrackId,
					action: `ai_gateway.${definition.workflow}`,
					metadata: {
						workflow: definition.workflow,
						promptVersion: definition.promptVersion,
						provider: "redis_cache",
						model: "cache",
						generatorMode,
						tier,
						packId: ragContext.packId,
						packVersion: ragContext.packVersion,
						careerTrackId: params.careerTrackId,
						cacheHit: true,
						...zeroUsage,
						latencyMs,
						validationPassed: true,
					},
				});

				return {
					data: validatedCache.data,
					metadata: {
						workflow: definition.workflow,
						promptVersion: definition.promptVersion,
						provider: "redis_cache",
						model: "cache",
						generatorMode,
						tier,
						packId: ragContext.packId,
						packVersion: ragContext.packVersion,
						cacheHit: true,
						usage: zeroUsage,
						latencyMs,
						ragContextTokens: ragContext.estimatedTokens,
						ragTruncated: ragContext.truncated,
						inputTruncated: false,
					},
				};
			}
		}
	}

	// 4. Build cache-optimal prompt messages (static rules + pack first, dynamic input last)
	const redactPii = resolvedConfig.langsmith.redactPii;
	const { messages, systemText, userText, inputTruncated } =
		buildPromptMessages(definition, params.input, ragContext, { redactPii });

	let rawCandidate: unknown;
	let providerName = resolvedConfig.provider;
	let modelName = resolvedConfig.models[tier];
	let usage: TokenUsageMetrics;

	// 5. Execute via deterministic sandbox or LangChain multi-provider model
	if (resolvedConfig.isSandbox) {
		rawCandidate = definition.sandboxGenerator(params.input, ragContext);
		const inputTokens = estimateTokens(systemText) + estimateTokens(userText);
		const outputTokens = estimateTokens(JSON.stringify(rawCandidate));
		usage = {
			inputTokens,
			outputTokens,
			totalTokens: inputTokens + outputTokens,
			cachedInputTokens: 0,
		};
	} else {
		const {
			model,
			provider,
			modelName: resolvedModelName,
		} = await createLangChainChatModel({
			tier,
			maxTokens: definition.maxOutputTokens,
		});
		providerName = provider;
		modelName = resolvedModelName;

		const structuredModel =
			model instanceof PukuChatModel
				? model.withStructuredOutputSchema(definition.outputSchema, {
						includeRaw: true,
						name: definition.workflow,
					})
				: model.withStructuredOutput(definition.outputSchema, {
						includeRaw: true,
						name: definition.workflow,
					});

		const runConfig = buildLangChainRunConfig({
			workflow: definition.workflow,
			promptVersion: definition.promptVersion,
			tier,
			packId: ragContext.packId,
			packVersion: ragContext.packVersion,
			careerTrackId: params.careerTrackId,
		});

		let response: StructuredInvokeResponse | null = null;
		let lastError: unknown = null;

		for (let attempt = 1; attempt <= 2; attempt += 1) {
			try {
				const invokeMessages =
					attempt === 1
						? messages
						: [
								...messages,
								new HumanMessage(
									"Your previous response did not match the required JSON schema. Return strictly valid JSON matching all required fields and types.",
								),
							];

				response = (await structuredModel.invoke(
					invokeMessages,
					runConfig,
				)) as StructuredInvokeResponse;

				const check = definition.outputSchema.safeParse(response?.parsed);
				if (check.success) {
					rawCandidate = check.data;
					break;
				}
				lastError = check.error;
			} catch (error) {
				lastError = error;
			}
		}

		usage = extractTokenUsage(
			response?.raw,
			`${systemText}\n${userText}`,
			rawCandidate ? JSON.stringify(rawCandidate) : undefined,
		);

		if (rawCandidate === undefined) {
			const latencyMs = Date.now() - startedAt;
			await recordAuditLog({
				category: "ai_gateway",
				actorUserId: params.actorUserId,
				targetType: params.enrollmentId ? "enrollment" : "career_track",
				targetId: params.enrollmentId ?? params.careerTrackId,
				action: `ai_gateway.${definition.workflow}.failed`,
				metadata: {
					workflow: definition.workflow,
					promptVersion: definition.promptVersion,
					provider: providerName,
					model: modelName,
					generatorMode,
					tier,
					packId: ragContext.packId,
					packVersion: ragContext.packVersion,
					careerTrackId: params.careerTrackId,
					cacheHit: false,
					...usage,
					latencyMs,
					validationPassed: false,
					errorMessage:
						lastError instanceof Error
							? lastError.message.slice(0, 300)
							: "AI structured output failed",
				},
			});

			throw new AppError(
				502,
				"AI_OUTPUT_VALIDATION_FAILED",
				"AI response failed server-side schema validation. Please retry.",
			);
		}
	}

	// 6. Mandatory server-side Zod validation gate (even in sandbox mode)
	const validated = definition.outputSchema.safeParse(rawCandidate);
	const latencyMs = Date.now() - startedAt;

	if (!validated.success) {
		await recordAuditLog({
			category: "ai_gateway",
			actorUserId: params.actorUserId,
			targetType: params.enrollmentId ? "enrollment" : "career_track",
			targetId: params.enrollmentId ?? params.careerTrackId,
			action: `ai_gateway.${definition.workflow}.validation_failed`,
			metadata: {
				workflow: definition.workflow,
				promptVersion: definition.promptVersion,
				provider: providerName,
				model: modelName,
				generatorMode,
				tier,
				packId: ragContext.packId,
				packVersion: ragContext.packVersion,
				careerTrackId: params.careerTrackId,
				cacheHit: false,
				...usage,
				latencyMs,
				validationPassed: false,
				issueCount: validated.error.issues.length,
			},
		});

		throw new AppError(
			502,
			"AI_OUTPUT_VALIDATION_FAILED",
			"AI output did not conform to the required Pathvani schema.",
		);
	}

	// 7. Store validated output in Redis cache if cacheable
	if (cacheKey && resolvedConfig.cacheTtlSeconds > 0) {
		await setCachedAiResponse(
			cacheKey,
			validated.data,
			resolvedConfig.cacheTtlSeconds,
		);
	}

	// 8. Record sanitized operational audit log (no raw learner PII or secrets)
	await recordAuditLog({
		category: "ai_gateway",
		actorUserId: params.actorUserId,
		targetType: params.enrollmentId ? "enrollment" : "career_track",
		targetId: params.enrollmentId ?? params.careerTrackId,
		action: `ai_gateway.${definition.workflow}`,
		metadata: {
			workflow: definition.workflow,
			promptVersion: definition.promptVersion,
			provider: providerName,
			model: modelName,
			generatorMode,
			tier,
			packId: ragContext.packId,
			packVersion: ragContext.packVersion,
			careerTrackId: params.careerTrackId,
			cacheHit: false,
			...usage,
			latencyMs,
			ragContextTokens: ragContext.estimatedTokens,
			ragTruncated: ragContext.truncated,
			inputTruncated,
			validationPassed: true,
		},
	});

	return {
		data: validated.data,
		metadata: {
			workflow: definition.workflow,
			promptVersion: definition.promptVersion,
			provider: providerName,
			model: modelName,
			generatorMode,
			tier,
			packId: ragContext.packId,
			packVersion: ragContext.packVersion,
			cacheHit: false,
			usage,
			latencyMs,
			ragContextTokens: ragContext.estimatedTokens,
			ragTruncated: ragContext.truncated,
			inputTruncated,
		},
	};
}

export async function getLearnerUsage(
	userId: string,
	careerTrackId?: string,
): Promise<LearnerAiUsageSnapshot> {
	return getLearnerUsageSnapshot(userId, careerTrackId);
}

export function getGatewayStatus(): AiGatewayStatusResult {
	const resolved = resolveAiConfig();
	return {
		ai: {
			provider: resolved.provider,
			isSandbox: resolved.isSandbox,
			generatorMode: resolved.generatorMode,
			sandboxAllowed: resolved.sandboxAllowed,
			models: resolved.models,
			temperature: resolved.temperature,
			timeoutMs: resolved.timeoutMs,
			responseCacheTtlSeconds: resolved.cacheTtlSeconds,
			langsmith: resolved.langsmith,
		},
		storage: getStorageHealth(),
		registeredPrompts: listRegisteredPrompts(),
	};
}

export async function previewRagContext(
	input: RagPreviewBody,
): Promise<RetrievedPackContext> {
	return retrievePackContext(input);
}

export const aiGatewayService = {
	executeWorkflow,
	getLearnerUsage,
	getGatewayStatus,
	previewRagContext,
};
