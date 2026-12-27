import { and, asc, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { getEnvConfig } from "../../config/index.js";
import { getDb } from "../../db/index.js";
import {
	roleKnowledgeChunks,
	type SkillNode,
	skillNodes,
} from "../../db/schema/career-track.js";
import { diagnosticReports } from "../../db/schema/diagnose.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import {
	type ChallengeEvaluationDetailJson,
	type MissionGeneration,
	missionAttempts,
	missionGenerations,
	type QuestChallengeJson,
	type QuestChallengeRetryVariantJson,
	type QuestMission,
	questMissions,
} from "../../db/schema/quest-mission.js";
import { AppError } from "../../utils/app-error.js";
import { aiGatewayService } from "../ai-gateway/ai-gateway.service.js";
import { ragService } from "../ai-gateway/rag.service.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { loadCareerQuestConfigBundle } from "./career-quest.config.js";
import {
	resolveChallengeResponseMode,
	serializeMissionForLearner,
} from "./career-quest-serializer.js";
import type { CareerQuestResponseMode } from "./career-quest.types.js";
import type { ChallengeResponsePayload } from "./career-quest.validation.js";
import {
	validateAndNormalizeGeneratedMission,
	validateRetryVariant,
} from "./career-quest-validator.js";

export interface GenerateCareerQuestMissionInput {
	actorUserId: string;
	careerTrackId: string;
	enrollment?: Enrollment | null;
	skillNodeId?: string;
	chapterNodeId?: string;
	conceptNodeId?: string;
	missionType: "standard" | "chapter_checkpoint" | "daily_quest" | "review";
	difficulty?: QuestMission["difficulty"];
	challengeCount?: number;
	questDate?: string | null;
	batchId?: string | null;
	idempotencyKey?: string;
	forceNew?: boolean;
	async?: boolean;
	skipQuotaCheck?: boolean;
	approveOverride?: boolean;
}

export interface GenerateCareerQuestMissionResult {
	generation: MissionGeneration;
	mission: QuestMission | null;
	reusedExisting: boolean;
}

const NON_CODING_TRACK_SLUGS = new Set([
	"ui-ux-designer",
	"product-designer",
	"product-manager",
]);

function inferCodeSupportForTrack(
	trackSlug: string,
	trackName: string,
): {
	supportsCode: boolean;
	codeLanguage: string;
} {
	const slug = trackSlug.toLowerCase();
	const name = trackName.toLowerCase();
	if (
		NON_CODING_TRACK_SLUGS.has(slug) ||
		name.includes("ui/ux") ||
		name.includes("ux design")
	) {
		return { supportsCode: false, codeLanguage: "plaintext" };
	}
	if (slug.includes("data-analyst") || slug.includes("data-engineer")) {
		return { supportsCode: true, codeLanguage: "sql" };
	}
	if (
		slug.includes("machine-learning") ||
		slug.includes("ai-") ||
		slug.includes("cybersecurity")
	) {
		return { supportsCode: true, codeLanguage: "python" };
	}
	if (slug.includes("devops") || slug.includes("cloud")) {
		return { supportsCode: true, codeLanguage: "yaml" };
	}
	return { supportsCode: true, codeLanguage: "typescript" };
}

function selectResponseModesForMission(params: {
	missionType: GenerateCareerQuestMissionInput["missionType"];
	challengeCount: number;
	supportsCode: boolean;
	difficulty: QuestMission["difficulty"];
}): CareerQuestResponseMode[] {
	const { missionType, challengeCount, supportsCode, difficulty } = params;
	const pattern: CareerQuestResponseMode[] =
		missionType === "chapter_checkpoint"
			? supportsCode
				? ["single_choice", "multiple_choice", "code_response", "text"]
				: ["single_choice", "multiple_choice", "text", "text"]
			: missionType === "daily_quest"
				? ["single_choice", "text"]
				: difficulty === "advanced" && supportsCode
					? ["multiple_choice", "code_response", "text"]
					: supportsCode
						? ["single_choice", "multiple_choice", "text"]
						: ["single_choice", "multiple_choice", "text"];

	return Array.from(
		{ length: challengeCount },
		(_, idx) => pattern[idx % pattern.length] ?? "text",
	);
}

function adaptDifficultyForLearner(params: {
	requested?: QuestMission["difficulty"];
	enrollment?: Enrollment | null;
	skillNodeId: string | null;
	missionType: GenerateCareerQuestMissionInput["missionType"];
}): QuestMission["difficulty"] {
	if (params.requested) {
		return params.requested;
	}
	if (params.missionType === "chapter_checkpoint") {
		return "intermediate";
	}
	if (params.enrollment && params.skillNodeId) {
		const entry = params.enrollment.skillMap?.[params.skillNodeId];
		if (entry) {
			if (entry.masteryScore >= 80) {
				return "advanced";
			}
			if (entry.masteryScore >= 55) {
				return "intermediate";
			}
		}
	}
	return "beginner";
}

async function resolveMissionNodeTargets(params: {
	careerTrackId: string;
	skillNodeId?: string;
	chapterNodeId?: string;
	conceptNodeId?: string;
}): Promise<{
	allNodes: SkillNode[];
	skillNode: SkillNode;
	chapterNode: SkillNode | null;
	conceptNode: SkillNode | null;
	targetConcepts: SkillNode[];
	prerequisiteChapterNodeId: string | null;
	chapterSortOrder: number;
}> {
	const db = getDb();
	const allNodes = await db
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.careerTrackId, params.careerTrackId))
		.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name));

	if (allNodes.length === 0) {
		throw new AppError(
			404,
			"SKILL_HIERARCHY_EMPTY",
			"No skill hierarchy nodes found for this Career Track.",
		);
	}

	const nodeById = new Map(allNodes.map((n) => [n.id, n]));
	let conceptNode: SkillNode | null = null;
	let chapterNode: SkillNode | null = null;
	let skillNode: SkillNode | null = null;

	if (params.conceptNodeId) {
		const found = nodeById.get(params.conceptNodeId);
		if (found?.nodeType !== "concept") {
			throw new AppError(
				404,
				"CONCEPT_NODE_NOT_FOUND",
				"Requested concept node was not found in this Career Track.",
			);
		}
		conceptNode = found;
		const parentTopic = found.parentId
			? nodeById.get(found.parentId)
			: undefined;
		if (parentTopic?.nodeType === "topic") {
			chapterNode = parentTopic;
			const grandParent = parentTopic.parentId
				? nodeById.get(parentTopic.parentId)
				: undefined;
			if (grandParent?.nodeType === "skill") {
				skillNode = grandParent;
			}
		}
	}

	if (params.chapterNodeId) {
		const found = nodeById.get(params.chapterNodeId);
		if (found?.nodeType !== "topic") {
			throw new AppError(
				404,
				"CHAPTER_NODE_NOT_FOUND",
				"Requested chapter node was not found in this Career Track.",
			);
		}
		chapterNode = found;
		const parentSkill = found.parentId
			? nodeById.get(found.parentId)
			: undefined;
		if (parentSkill?.nodeType === "skill") {
			skillNode = parentSkill;
		}
	}

	if (params.skillNodeId) {
		const found = nodeById.get(params.skillNodeId);
		if (found?.nodeType !== "skill") {
			throw new AppError(
				404,
				"SKILL_NODE_NOT_FOUND",
				"Requested skill node was not found in this Career Track.",
			);
		}
		skillNode = found;
	}

	if (!skillNode) {
		const fallbackSkill =
			allNodes.find((n) => n.nodeType === "skill") ?? allNodes[0];
		if (!fallbackSkill) {
			throw new AppError(
				404,
				"SKILL_HIERARCHY_EMPTY",
				"No skill hierarchy nodes found for this Career Track.",
			);
		}
		skillNode = fallbackSkill;
	}

	const resolvedSkillId = skillNode.id;
	const skillChapters = allNodes
		.filter((n) => n.nodeType === "topic" && n.parentId === resolvedSkillId)
		.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

	if (!chapterNode) {
		chapterNode = skillChapters[0] ?? null;
	}

	const resolvedChapterId = chapterNode?.id ?? null;
	const chapterConcepts = resolvedChapterId
		? allNodes
				.filter(
					(n) => n.nodeType === "concept" && n.parentId === resolvedChapterId,
				)
				.sort(
					(a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
				)
		: [];

	const targetConcepts = conceptNode
		? [conceptNode]
		: chapterConcepts.slice(0, 4);

	let prerequisiteChapterNodeId: string | null = null;
	let chapterSortOrder = 0;
	if (chapterNode && resolvedChapterId) {
		const idx = skillChapters.findIndex((c) => c.id === resolvedChapterId);
		chapterSortOrder = idx >= 0 ? idx : chapterNode.sortOrder;
		if (idx > 0) {
			prerequisiteChapterNodeId = skillChapters[idx - 1]?.id ?? null;
		}
	}

	return {
		allNodes,
		skillNode,
		chapterNode,
		conceptNode,
		targetConcepts,
		prerequisiteChapterNodeId,
		chapterSortOrder,
	};
}

async function runGenerationPipeline(
	generationId: string,
	input: GenerateCareerQuestMissionInput,
): Promise<{ generation: MissionGeneration; mission: QuestMission }> {
	const db = getDb();
	const configs = await loadCareerQuestConfigBundle(input.careerTrackId);
	const rules = configs.careerQuestRules.payload;
	const { careerTrack, activePack } = await getActiveTrackWithPack(
		input.careerTrackId,
	);

	const updateGenStage = async (
		status: MissionGeneration["status"],
		stage: string,
		extra?: Partial<typeof missionGenerations.$inferInsert>,
	) => {
		await db
			.update(missionGenerations)
			.set({ status, stage, ...(extra ?? {}) })
			.where(eq(missionGenerations.id, generationId));
	};

	try {
		await updateGenStage("planning", "resolving_targets", {
			packId: activePack.id,
			packVersion: activePack.version,
		});

		const targets = await resolveMissionNodeTargets({
			careerTrackId: careerTrack.id,
			skillNodeId: input.skillNodeId,
			chapterNodeId: input.chapterNodeId,
			conceptNodeId: input.conceptNodeId,
		});

		const difficulty = adaptDifficultyForLearner({
			requested: input.difficulty,
			enrollment: input.enrollment,
			skillNodeId: targets.skillNode.id,
			missionType: input.missionType,
		});

		const defaultChallengeCount =
			input.missionType === "chapter_checkpoint"
				? rules.maxChallengesPerCheckpoint
				: input.missionType === "daily_quest"
					? rules.maxChallengesPerDailyQuest
					: rules.maxChallengesPerStandardMission;
		const challengeCount = Math.min(
			6,
			Math.max(1, input.challengeCount ?? defaultChallengeCount),
		);

		await updateGenStage("retrieving", "retrieving_rkp_chunks", {
			skillNodeId: targets.skillNode.id,
			chapterNodeId: targets.chapterNode?.id ?? null,
			conceptNodeId: targets.conceptNode?.id ?? null,
			difficulty,
		});

		// Extract relatedQuestionCodes from target concept chunks for targeted RAG retrieval
		const scopeNodeIds = [
			targets.skillNode.id,
			...(targets.chapterNode ? [targets.chapterNode.id] : []),
			...targets.targetConcepts.map((c) => c.id),
		];
		const conceptChunkRows =
			targets.targetConcepts.length > 0
				? await db
						.select({
							externalCode: roleKnowledgeChunks.externalCode,
							metadata: roleKnowledgeChunks.metadata,
						})
						.from(roleKnowledgeChunks)
						.where(
							and(
								eq(roleKnowledgeChunks.packId, activePack.id),
								inArray(
									roleKnowledgeChunks.skillNodeId,
									targets.targetConcepts.map((c) => c.id),
								),
							),
						)
						.limit(8)
				: [];

		const preferredCodes = new Set<string>();
		for (const row of conceptChunkRows) {
			preferredCodes.add(row.externalCode);
			const meta = row.metadata as Record<string, unknown> | null;
			const related = meta?.relatedQuestionCodes;
			if (Array.isArray(related)) {
				for (const code of related.slice(0, 4)) {
					if (typeof code === "string") {
						preferredCodes.add(code);
					}
				}
			}
		}

		// Collect existing prompts in this track/chapter & learner's prior misconceptions
		const existingMissions = await db
			.select({
				content: questMissions.content,
				sortOrder: questMissions.sortOrder,
			})
			.from(questMissions)
			.where(
				and(
					eq(questMissions.careerTrackId, careerTrack.id),
					eq(questMissions.skillNodeId, targets.skillNode.id),
				),
			)
			.orderBy(desc(questMissions.createdAt))
			.limit(15);

		const existingPrompts: string[] = [];
		for (const m of existingMissions) {
			for (const ch of m.content.challenges ?? []) {
				existingPrompts.push(ch.prompt);
			}
		}

		const identifiedMisconceptions: string[] = [];
		let learnerProficiencySummary: string | undefined;
		if (input.enrollment) {
			const diagRows = await db
				.select({ findings: diagnosticReports.findings })
				.from(diagnosticReports)
				.where(eq(diagnosticReports.enrollmentId, input.enrollment.id))
				.limit(1);
			const gaps = diagRows[0]?.findings?.skillGapItems ?? [];
			for (const gap of gaps) {
				if (!gap.skillNodeId || gap.skillNodeId === targets.skillNode.id) {
					identifiedMisconceptions.push(`${gap.title}: ${gap.detail}`);
				}
			}
			const skillEntry = input.enrollment.skillMap?.[targets.skillNode.id];
			if (skillEntry) {
				learnerProficiencySummary = `Current status in ${targets.skillNode.name}: ${skillEntry.status} (mastery ${Math.round(skillEntry.masteryScore)}%).`;
			}
		}

		const codeSupport = inferCodeSupportForTrack(
			careerTrack.slug,
			careerTrack.name,
		);
		const responseModes = selectResponseModesForMission({
			missionType: input.missionType,
			challengeCount,
			supportsCode: codeSupport.supportsCode,
			difficulty,
		});

		const conceptNames = targets.targetConcepts.map((c) => c.name);
		const chapterName = targets.chapterNode?.name ?? targets.skillNode.name;
		const queryText = [
			targets.skillNode.name,
			chapterName,
			...conceptNames,
		].join(" ");

		const ragOptions = {
			skillNodeIds: scopeNodeIds,
			difficulty,
			queryText,
			sectionTypes: [
				"concept_record" as const,
				"scoring_guide" as const,
				"workplace_task" as const,
				"interview_question" as const,
				"common_misconceptions" as const,
				"assessment_fixture" as const,
				"proficiency_expectation" as const,
			],
			preferredExternalCodes: Array.from(preferredCodes).slice(0, 12),
			maxChunks: 10,
			maxContextTokens: 2000,
			excludeAnswerKeys: false,
		};

		const previewRag = await ragService.retrievePackContext({
			careerTrackId: careerTrack.id,
			...ragOptions,
		});
		const retrievedChunkCodes = new Set(
			previewRag.retrievedChunks.map((c) => c.externalCode),
		);

		await updateGenStage("generating", "generating_discover_stage", {
			retrievedChunkRefs: previewRag.retrievedChunks.map((c) => ({
				id: c.id,
				externalCode: c.externalCode,
				sectionType: c.sectionType,
				title: c.title,
			})),
		});

		const discoverResult = await aiGatewayService.executeWorkflow({
			workflow: "career_quest_discover",
			actorUserId: input.actorUserId,
			careerTrackId: careerTrack.id,
			enrollmentId: input.enrollment?.id,
			skipQuotaCheck: input.skipQuotaCheck,
			ragOptions,
			input: {
				careerTrackTitle: careerTrack.name,
				skillName: targets.skillNode.name,
				chapterName,
				conceptNames: conceptNames.length > 0 ? conceptNames : [chapterName],
				missionType: input.missionType,
				difficulty,
				learnerProficiencySummary,
				identifiedMisconceptions: identifiedMisconceptions.slice(0, 4),
				supportsCodeExamples: codeSupport.supportsCode,
				codeLanguage: codeSupport.codeLanguage,
			},
		});

		await updateGenStage("generating", "generating_challenges");

		const estimatedMinutes =
			input.missionType === "chapter_checkpoint"
				? 15
				: input.missionType === "daily_quest"
					? 8
					: Math.max(8, challengeCount * 4);

		const maxRepairAttempts = 2;
		let repairAttempts = 0;
		let lastValidationReport = null as ReturnType<
			typeof validateAndNormalizeGeneratedMission
		> | null;
		let lastChallengeMeta = discoverResult.metadata;
		let excludedForRetry = [...existingPrompts];

		for (let attempt = 1; attempt <= maxRepairAttempts + 1; attempt += 1) {
			const challengesResult = await aiGatewayService.executeWorkflow({
				workflow: "career_quest_challenges",
				actorUserId: input.actorUserId,
				careerTrackId: careerTrack.id,
				enrollmentId: input.enrollment?.id,
				skipQuotaCheck: input.skipQuotaCheck || attempt > 1,
				ragOptions,
				input: {
					careerTrackTitle: careerTrack.name,
					skillName: targets.skillNode.name,
					chapterName,
					conceptNames: conceptNames.length > 0 ? conceptNames : [chapterName],
					missionType: input.missionType,
					difficulty,
					challengeCount,
					requestedResponseModes: responseModes,
					discoverSummary: discoverResult.data.discoverStage.definition,
					identifiedMisconceptions: identifiedMisconceptions.slice(0, 4),
					excludedPrompts: excludedForRetry.slice(0, 15),
					codeLanguage: codeSupport.codeLanguage,
					variationSeed: attempt + existingMissions.length,
				},
			});
			lastChallengeMeta = challengesResult.metadata;

			await updateGenStage("validating", `semantic_validation_pass_${attempt}`);

			const validation = validateAndNormalizeGeneratedMission({
				discover: discoverResult.data,
				challengesOutput: challengesResult.data,
				allowedProvenance: activePack.provenance ?? [],
				existingPrompts,
				retrievedChunkCodes,
				estimatedMinutes,
			});

			lastValidationReport = validation;
			if (validation.valid && validation.normalizedContent) {
				break;
			}
			repairAttempts += 1;
			excludedForRetry = [
				...excludedForRetry,
				...challengesResult.data.challenges.map((c) => c.prompt),
			];
		}

		if (
			!lastValidationReport?.valid ||
			!lastValidationReport.normalizedContent
		) {
			const issueSummary = (lastValidationReport?.issues ?? [])
				.map((i) => `${i.code}: ${i.message}`)
				.join("; ");
			await updateGenStage("failed", "validation_failed", {
				errorCode: "MISSION_VALIDATION_FAILED",
				errorMessage:
					issueSummary || "Generated mission failed semantic validation.",
				validationReport: {
					valid: false,
					issues: lastValidationReport?.issues ?? [],
					repairAttempts,
				},
				completedAt: new Date(),
			});
			throw new AppError(
				422,
				"MISSION_VALIDATION_FAILED",
				"Generated mission content failed technical and structural validation.",
			);
		}

		const passThreshold =
			input.missionType === "chapter_checkpoint"
				? rules.checkpointPassThreshold
				: rules.defaultPassThreshold;
		const maxXp =
			input.missionType === "chapter_checkpoint"
				? configs.xpCaps.payload.chapterCheckpointXp
				: input.missionType === "daily_quest"
					? configs.xpCaps.payload.dailyQuestXp
					: 50;

		const shouldAutoApprove =
			input.approveOverride !== undefined
				? input.approveOverride
				: rules.autoApproveValidatedRkpMissions;

		const nextSortOrder =
			existingMissions.reduce((max, m) => Math.max(max, m.sortOrder), 0) + 1;

		const insertedMissionRows = await db
			.insert(questMissions)
			.values({
				careerTrackId: careerTrack.id,
				packId: activePack.id,
				skillNodeId: targets.skillNode.id,
				chapterNodeId: targets.chapterNode?.id ?? null,
				conceptNodeId: targets.conceptNode?.id ?? null,
				prerequisiteChapterNodeId: targets.prerequisiteChapterNodeId,
				batchId: input.batchId ?? null,
				missionType: input.missionType,
				difficulty,
				title: discoverResult.data.title.slice(0, 200),
				questDate: input.questDate ?? null,
				sortOrder:
					input.missionType === "chapter_checkpoint" ? 999 : nextSortOrder,
				estimatedMinutes,
				passThreshold,
				restrictsAssistanceDuringAttempt:
					input.missionType === "chapter_checkpoint",
				contentVersion: "1.0.0",
				packVersion: activePack.version,
				scoringGuideRef:
					lastValidationReport.normalizedContent.scoringGuideRef ??
					activePack.ragIndexRef ??
					`rkp:${careerTrack.slug}:v${activePack.version}`,
				promptVersion: lastChallengeMeta.promptVersion,
				aiProvider: lastChallengeMeta.provider,
				aiModel: lastChallengeMeta.model,
				validationStatus: "passed",
				reviewStatus: shouldAutoApprove ? "approved" : "draft",
				generatedByUserId: input.actorUserId,
				maxPoints: "100.00",
				maxXp,
				content: lastValidationReport.normalizedContent,
				generationMetadata: {
					generatorMode: lastChallengeMeta.generatorMode,
					retrievedChunkRefs: previewRag.retrievedChunks.map((c) => ({
						id: c.id,
						externalCode: c.externalCode,
						sectionType: c.sectionType,
						title: c.title,
					})),
					validationIssues: lastValidationReport.issues.map(
						(i) => `${i.code}: ${i.message}`,
					),
					repairAttempts,
					generatedAt: new Date().toISOString(),
					targetConceptIds: targets.targetConcepts.map((c) => c.id),
				},
			})
			.returning();

		const mission = insertedMissionRows[0];
		if (!mission) {
			throw new AppError(
				500,
				"MISSION_PERSIST_FAILED",
				"Failed to persist generated Career Quest mission.",
			);
		}

		const updatedGenRows = await db
			.update(missionGenerations)
			.set({
				status: "completed",
				stage: "completed",
				targetMissionId: mission.id,
				promptVersion: lastChallengeMeta.promptVersion,
				aiProvider: lastChallengeMeta.provider,
				aiModel: lastChallengeMeta.model,
				generatorMode: lastChallengeMeta.generatorMode,
				validationReport: {
					valid: true,
					issues: lastValidationReport.issues,
					repairAttempts,
				},
				completedAt: new Date(),
			})
			.where(eq(missionGenerations.id, generationId))
			.returning();

		const completedGeneration = updatedGenRows[0];
		if (!completedGeneration) {
			throw new AppError(
				500,
				"GENERATION_UPDATE_FAILED",
				"Failed to finalize mission generation record.",
			);
		}

		return {
			generation: completedGeneration,
			mission,
		};
	} catch (error) {
		const errCode =
			error instanceof AppError ? error.code : "MISSION_GENERATION_FAILED";
		const errMsg =
			error instanceof Error
				? error.message.slice(0, 500)
				: "Mission generation failed";
		await db
			.update(missionGenerations)
			.set({
				status: "failed",
				stage: "failed",
				errorCode: errCode,
				errorMessage: errMsg,
				completedAt: new Date(),
			})
			.where(eq(missionGenerations.id, generationId));
		throw error;
	}
}

const NON_TERMINAL_GENERATION_STATUSES = [
	"queued",
	"generating",
	"validating",
] as const;

const activeMissionGenerations = new Set<Promise<unknown>>();

export function trackMissionGenerationPromise<T>(
	promise: Promise<T>,
): Promise<T> {
	activeMissionGenerations.add(promise);
	promise.finally(() => {
		activeMissionGenerations.delete(promise);
	});
	return promise;
}

export function getActiveMissionGenerationCount(): number {
	return activeMissionGenerations.size;
}

export async function waitForActiveMissionGenerations(
	timeoutMs = 15_000,
): Promise<void> {
	if (activeMissionGenerations.size === 0) {
		return;
	}
	const drain = Promise.allSettled([...activeMissionGenerations]);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, timeoutMs);
		timer.unref?.();
	});
	await Promise.race([drain, timeout]);
	if (timer) {
		clearTimeout(timer);
	}
}

export function getMissionGenerationStaleThresholdMs(): number {
	try {
		const aiTimeoutMs = getEnvConfig().AI_TIMEOUT_MS;
		return Math.max(180_000, aiTimeoutMs * 3 + 30_000);
	} catch {
		return 180_000;
	}
}

export function isMissionGenerationStale(
	generation: Pick<MissionGeneration, "status" | "updatedAt">,
	now: Date = new Date(),
	staleThresholdMs: number = getMissionGenerationStaleThresholdMs(),
): boolean {
	if (
		generation.status !== "queued" &&
		generation.status !== "generating" &&
		generation.status !== "validating"
	) {
		return false;
	}
	return now.getTime() - generation.updatedAt.getTime() >= staleThresholdMs;
}

function isPgUniqueViolation(err: unknown): boolean {
	if (typeof err !== "object" || err === null) {
		return false;
	}
	const pgErr = err as { code?: string; cause?: { code?: string } };
	return (pgErr.code ?? pgErr.cause?.code) === "23505";
}

async function findExistingGenerationByIdempotencyKey(
	userId: string,
	idempotencyKey: string,
): Promise<GenerateCareerQuestMissionResult | null> {
	const db = getDb();
	const existingGenRows = await db
		.select()
		.from(missionGenerations)
		.where(
			and(
				eq(missionGenerations.userId, userId),
				eq(missionGenerations.idempotencyKey, idempotencyKey),
			),
		)
		.limit(1);
	const existingGen = existingGenRows[0];
	if (!existingGen) {
		return null;
	}
	const mission = existingGen.targetMissionId
		? ((
				await db
					.select()
					.from(questMissions)
					.where(eq(questMissions.id, existingGen.targetMissionId))
					.limit(1)
			)[0] ?? null)
		: null;
	return {
		generation: existingGen,
		mission,
		reusedExisting: true,
	};
}

export async function recoverStaleMissionGenerations(
	now: Date = new Date(),
	options?: { staleThresholdMs?: number },
): Promise<{ recoveredIds: string[] }> {
	const thresholdMs =
		options?.staleThresholdMs ?? getMissionGenerationStaleThresholdMs();
	const cutoff = new Date(now.getTime() - thresholdMs);
	const db = getDb();
	const recoveredRows = await db
		.update(missionGenerations)
		.set({
			status: "failed",
			stage: "stale_timeout",
			errorCode: "MISSION_GENERATION_STALE_TIMEOUT",
			errorMessage:
				"Mission generation exceeded the maximum processing window and was marked failed.",
			completedAt: now,
		})
		.where(
			and(
				inArray(missionGenerations.status, [
					...NON_TERMINAL_GENERATION_STATUSES,
				]),
				lt(missionGenerations.updatedAt, cutoff),
			),
		)
		.returning({ id: missionGenerations.id });

	return {
		recoveredIds: recoveredRows.map((row) => row.id),
	};
}

export async function generateCareerQuestMission(
	input: GenerateCareerQuestMissionInput,
): Promise<GenerateCareerQuestMissionResult> {
	const db = getDb();

	// 1. Idempotency check if idempotencyKey provided
	if (input.idempotencyKey) {
		const existing = await findExistingGenerationByIdempotencyKey(
			input.actorUserId,
			input.idempotencyKey,
		);
		if (existing) {
			return existing;
		}
	}

	// 2. Reuse an existing approved mission for the same target if !forceNew
	if (!input.forceNew && input.missionType !== "daily_quest") {
		const { activePack } = await getActiveTrackWithPack(input.careerTrackId);
		const reuseConditions = [
			eq(questMissions.careerTrackId, input.careerTrackId),
			eq(questMissions.packId, activePack.id),
			eq(questMissions.missionType, input.missionType),
			eq(questMissions.reviewStatus, "approved"),
			eq(questMissions.validationStatus, "passed"),
		];
		if (input.conceptNodeId) {
			reuseConditions.push(
				eq(questMissions.conceptNodeId, input.conceptNodeId),
			);
		} else if (input.chapterNodeId) {
			reuseConditions.push(
				eq(questMissions.chapterNodeId, input.chapterNodeId),
			);
			if (input.missionType === "chapter_checkpoint") {
				reuseConditions.push(isNull(questMissions.conceptNodeId));
			}
		} else if (input.skillNodeId) {
			reuseConditions.push(eq(questMissions.skillNodeId, input.skillNodeId));
		}

		if (input.chapterNodeId || input.conceptNodeId || input.skillNodeId) {
			const reusableRows = await db
				.select()
				.from(questMissions)
				.where(and(...reuseConditions))
				.orderBy(asc(questMissions.sortOrder), desc(questMissions.createdAt))
				.limit(1);
			const reusable = reusableRows[0];
			if (reusable) {
				let reusedGeneration: MissionGeneration | undefined;
				try {
					const genRows = await db
						.insert(missionGenerations)
						.values({
							enrollmentId: input.enrollment?.id ?? null,
							userId: input.actorUserId,
							careerTrackId: input.careerTrackId,
							packId: reusable.packId,
							packVersion: reusable.packVersion,
							skillNodeId: reusable.skillNodeId,
							chapterNodeId: reusable.chapterNodeId,
							conceptNodeId: reusable.conceptNodeId,
							missionType: reusable.missionType,
							difficulty: reusable.difficulty,
							targetMissionId: reusable.id,
							status: "completed",
							stage: "reused_approved_mission",
							idempotencyKey: input.idempotencyKey ?? null,
							promptVersion: reusable.promptVersion,
							aiProvider: reusable.aiProvider,
							aiModel: reusable.aiModel,
							completedAt: new Date(),
						})
						.returning();
					reusedGeneration = genRows[0];
				} catch (error) {
					if (input.idempotencyKey && isPgUniqueViolation(error)) {
						const existing = await findExistingGenerationByIdempotencyKey(
							input.actorUserId,
							input.idempotencyKey,
						);
						if (existing) {
							return existing;
						}
					}
					throw error;
				}
				if (!reusedGeneration) {
					throw new AppError(
						500,
						"GENERATION_CREATE_FAILED",
						"Failed to record reused mission generation.",
					);
				}
				return {
					generation: reusedGeneration,
					mission: reusable,
					reusedExisting: true,
				};
			}
		}
	}

	// 3. Create generation lifecycle record (handle 23505 race cleanly on idempotencyKey)
	let generation: MissionGeneration | undefined;
	try {
		const insertedGenRows = await db
			.insert(missionGenerations)
			.values({
				enrollmentId: input.enrollment?.id ?? null,
				userId: input.actorUserId,
				careerTrackId: input.careerTrackId,
				skillNodeId: input.skillNodeId ?? null,
				chapterNodeId: input.chapterNodeId ?? null,
				conceptNodeId: input.conceptNodeId ?? null,
				missionType: input.missionType,
				difficulty: input.difficulty ?? "beginner",
				status: "queued",
				stage: "queued",
				idempotencyKey: input.idempotencyKey ?? null,
			})
			.returning();
		generation = insertedGenRows[0];
	} catch (error) {
		if (input.idempotencyKey && isPgUniqueViolation(error)) {
			const existing = await findExistingGenerationByIdempotencyKey(
				input.actorUserId,
				input.idempotencyKey,
			);
			if (existing) {
				return existing;
			}
		}
		throw error;
	}

	if (!generation) {
		throw new AppError(
			500,
			"GENERATION_CREATE_FAILED",
			"Failed to initialize mission generation.",
		);
	}

	// Async background execution mode (202 Accepted) tracked for graceful shutdown
	if (input.async) {
		void trackMissionGenerationPromise(
			runGenerationPipeline(generation.id, input).catch(() => {
				// Status & error already persisted inside runGenerationPipeline
			}),
		);
		return {
			generation,
			mission: null,
			reusedExisting: false,
		};
	}

	const completed = await runGenerationPipeline(generation.id, input);
	return {
		generation: completed.generation,
		mission: completed.mission,
		reusedExisting: false,
	};
}

export async function getMissionGenerationById(
	generationId: string,
	enrollmentId: string,
): Promise<{ generation: MissionGeneration; mission: QuestMission | null }> {
	const db = getDb();
	const rows = await db
		.select()
		.from(missionGenerations)
		.where(
			and(
				eq(missionGenerations.id, generationId),
				eq(missionGenerations.enrollmentId, enrollmentId),
			),
		)
		.limit(1);
	let generation = rows[0];
	if (!generation) {
		throw new AppError(
			404,
			"MISSION_GENERATION_NOT_FOUND",
			"Mission generation record not found.",
		);
	}
	const now = new Date();
	if (isMissionGenerationStale(generation, now)) {
		const updatedRows = await db
			.update(missionGenerations)
			.set({
				status: "failed",
				stage: "stale_timeout",
				errorCode: "MISSION_GENERATION_STALE_TIMEOUT",
				errorMessage:
					"Mission generation exceeded the maximum processing window and was marked failed.",
				completedAt: now,
			})
			.where(
				and(
					eq(missionGenerations.id, generation.id),
					inArray(missionGenerations.status, [
						...NON_TERMINAL_GENERATION_STATUSES,
					]),
				),
			)
			.returning();
		if (updatedRows[0]) {
			generation = updatedRows[0];
		}
	}
	const mission = generation.targetMissionId
		? ((
				await db
					.select()
					.from(questMissions)
					.where(eq(questMissions.id, generation.targetMissionId))
					.limit(1)
			)[0] ?? null)
		: null;
	return { generation, mission };
}

/**
 * Generates equivalent retry variants for every challenge in a mission so an
 * independent retry never simply repeats a previously revealed answer (Prompt §8 & §9).
 */
export async function generateEquivalentRetryOverrides(params: {
	actorUserId: string;
	enrollment: Enrollment;
	mission: QuestMission;
	attemptNumber: number;
	priorAttemptId?: string | null;
}): Promise<Record<string, QuestChallengeRetryVariantJson>> {
	const { actorUserId, enrollment, mission, attemptNumber } = params;
	const db = getDb();
	const { careerTrack } = await getActiveTrackWithPack(mission.careerTrackId);

	const nodeIds = [mission.skillNodeId, mission.chapterNodeId].filter(
		(id): id is string => Boolean(id),
	);
	const nodeRows =
		nodeIds.length > 0
			? await db
					.select()
					.from(skillNodes)
					.where(inArray(skillNodes.id, nodeIds))
			: [];
	const nodeById = new Map(nodeRows.map((n) => [n.id, n]));
	const skillName =
		(mission.skillNodeId ? nodeById.get(mission.skillNodeId)?.name : null) ??
		careerTrack.name;
	const chapterName =
		(mission.chapterNodeId
			? nodeById.get(mission.chapterNodeId)?.name
			: null) ?? skillName;

	// Collect prior prompts used across previous attempts of this mission
	const priorAttempts = await db
		.select({
			retryChallengeOverrides: missionAttempts.retryChallengeOverrides,
		})
		.from(missionAttempts)
		.where(
			and(
				eq(missionAttempts.enrollmentId, enrollment.id),
				eq(missionAttempts.missionId, mission.id),
			),
		)
		.limit(5);

	const overrides: Record<string, QuestChallengeRetryVariantJson> = {};

	for (const challenge of mission.content.challenges) {
		const mode = resolveChallengeResponseMode(challenge);
		const priorPrompts: string[] = [challenge.prompt];
		for (const pa of priorAttempts) {
			const prevOverride = pa.retryChallengeOverrides?.[challenge.id];
			if (prevOverride?.prompt) {
				priorPrompts.push(prevOverride.prompt);
			}
		}

		// Use built-in pre-authored retryVariant if present on attempt #2 and not previously used
		if (
			challenge.retryVariant &&
			!priorPrompts.includes(challenge.retryVariant.prompt)
		) {
			overrides[challenge.id] = challenge.retryVariant;
			continue;
		}

		const result = await aiGatewayService.executeWorkflow({
			workflow: "career_quest_retry_variant",
			actorUserId,
			careerTrackId: mission.careerTrackId,
			enrollmentId: enrollment.id,
			ragOptions: {
				skillNodeIds: nodeIds.length > 0 ? nodeIds : undefined,
				difficulty: mission.difficulty,
				queryText: `${skillName} ${chapterName} ${challenge.requiredConcepts.join(" ")}`,
				maxChunks: 5,
				maxContextTokens: 1200,
			},
			input: {
				careerTrackTitle: careerTrack.name,
				skillName,
				chapterName,
				difficulty: mission.difficulty,
				originalChallengeType: challenge.challengeType,
				originalResponseMode: mode,
				originalPrompt: challenge.prompt,
				originalReferenceAnswer: challenge.referenceAnswer,
				requiredConcepts:
					challenge.requiredConcepts.length > 0
						? challenge.requiredConcepts
						: [chapterName],
				previouslyRevealedHintsOrAnswers: priorPrompts,
				attemptNumber,
				codeLanguage: challenge.codeLanguage ?? challenge.code?.language,
			},
		});

		const validated = validateRetryVariant({
			variant: result.data,
			originalPrompt: challenge.prompt,
			expectedResponseMode: mode,
		});

		if (!validated.valid || !validated.normalized) {
			throw new AppError(
				502,
				"RETRY_VARIANT_VALIDATION_FAILED",
				"Generated equivalent retry challenge failed validation. Please try again.",
			);
		}

		overrides[challenge.id] = validated.normalized;
	}

	return overrides;
}

/**
 * Evaluates a single challenge response cleanly:
 * - `single_choice` & `multiple_choice`: deterministic server-side grading against protected options
 * - `text` & `code_response`: AI Gateway `career_quest_evaluate_challenge` (static review only, never executes code, never fabricates passing results on AI error)
 */
export async function evaluateSingleChallengeResponse(params: {
	actorUserId: string;
	enrollment: Enrollment;
	mission: QuestMission;
	challenge: QuestChallengeJson;
	retryOverride?: QuestChallengeRetryVariantJson | null;
	response: ChallengeResponsePayload;
}): Promise<ChallengeEvaluationDetailJson> {
	const {
		actorUserId,
		enrollment,
		mission,
		challenge,
		retryOverride,
		response,
	} = params;

	const expectedMode = resolveChallengeResponseMode(challenge, retryOverride);
	if (response.mode !== expectedMode) {
		throw new AppError(
			422,
			"CHALLENGE_RESPONSE_MODE_MISMATCH",
			`Challenge "${challenge.id}" expects response mode "${expectedMode}", received "${response.mode}".`,
		);
	}

	const activePrompt = retryOverride?.prompt ?? challenge.prompt;
	const activeScenario = retryOverride?.scenario ?? challenge.scenario;
	const activeReference =
		retryOverride?.referenceAnswer ?? challenge.referenceAnswer;
	const activeRequired =
		retryOverride?.requiredConcepts && retryOverride.requiredConcepts.length > 0
			? retryOverride.requiredConcepts
			: challenge.requiredConcepts;
	const activeCriteria =
		retryOverride?.conceptCriteria && retryOverride.conceptCriteria.length > 0
			? retryOverride.conceptCriteria
			: challenge.conceptCriteria;
	const activeOptions = retryOverride?.choiceOptions ?? challenge.choiceOptions;
	const optionLabelById = new Map(
		(activeOptions ?? []).map((opt) => [opt.id, opt.label]),
	);

	// 1. Deterministic single_choice evaluation
	if (response.mode === "single_choice") {
		const correctId =
			retryOverride?.correctOptionId ?? challenge.correctOptionId;
		if (!correctId) {
			throw new AppError(
				500,
				"CHALLENGE_ANSWER_KEY_MISSING",
				"Challenge answer key is missing.",
			);
		}
		if (
			optionLabelById.size > 0 &&
			!optionLabelById.has(response.selectedOptionId)
		) {
			throw new AppError(
				422,
				"INVALID_CHOICE_OPTION",
				`Selected option "${response.selectedOptionId}" is not valid for this challenge.`,
			);
		}

		const isCorrect = response.selectedOptionId === correctId;
		const normalizedScore = isCorrect ? 100 : 0;
		const scaledPoints = Number(
			((normalizedScore / 100) * challenge.maxPoints).toFixed(2),
		);
		const selectedLabel =
			optionLabelById.get(response.selectedOptionId) ??
			response.selectedOptionId;

		return {
			challengeId: challenge.id,
			shortTitle: challenge.shortTitle,
			prompt: activePrompt,
			...(activeScenario ? { scenario: activeScenario } : {}),
			challengeType: challenge.challengeType,
			score: scaledPoints,
			maxPoints: challenge.maxPoints,
			passed: isCorrect,
			resultStatus: isCorrect ? "correct" : "incorrect",
			userAnswerDisplay: selectedLabel,
			...(challenge.keyFormula ? { keyFormula: challenge.keyFormula } : {}),
			...(challenge.takeawayTip ? { takeawayTip: challenge.takeawayTip } : {}),
			correctlyExplained: isCorrect ? activeRequired : [],
			missingOrIncorrect: isCorrect ? [] : activeRequired,
			strength: isCorrect
				? "You identified the technically accurate choice that satisfies the core constraints."
				: "You submitted a direct answer to evaluate your understanding.",
			improvementPoint: isCorrect
				? "Be ready to explain why the alternative choices fail in a live interview."
				: `Re-examine how ${activeRequired[0] ?? "the core concept"} behaves under the stated scenario.`,
			recommendedAction: isCorrect
				? "Continue to the next challenge."
				: "Review the reference explanation and consider trying an equivalent retry challenge.",
			referenceExplanation: activeReference,
			evaluationMode: "deterministic_choice",
			evaluatedAt: new Date().toISOString(),
		};
	}

	// 2. Deterministic multiple_choice evaluation
	if (response.mode === "multiple_choice") {
		const correctIds = Array.from(
			new Set(
				retryOverride?.correctOptionIds ?? challenge.correctOptionIds ?? [],
			),
		);
		if (correctIds.length === 0) {
			throw new AppError(
				500,
				"CHALLENGE_ANSWER_KEY_MISSING",
				"Challenge answer key is missing.",
			);
		}

		const selectedSet = new Set(response.selectedOptionIds);
		for (const selId of selectedSet) {
			if (optionLabelById.size > 0 && !optionLabelById.has(selId)) {
				throw new AppError(
					422,
					"INVALID_CHOICE_OPTION",
					`Selected option "${selId}" is not valid for this challenge.`,
				);
			}
		}

		const correctSet = new Set(correctIds);
		let truePositives = 0;
		let falsePositives = 0;
		for (const selId of selectedSet) {
			if (correctSet.has(selId)) {
				truePositives += 1;
			} else {
				falsePositives += 1;
			}
		}

		const netCorrect = Math.max(0, truePositives - falsePositives * 0.5);
		const normalizedScore = Math.min(
			100,
			Math.max(0, Math.round((netCorrect / correctSet.size) * 100)),
		);
		const resultStatus: ChallengeEvaluationDetailJson["resultStatus"] =
			normalizedScore >= 70
				? "correct"
				: normalizedScore >= 40
					? "partial"
					: "incorrect";
		const scaledPoints = Number(
			((normalizedScore / 100) * challenge.maxPoints).toFixed(2),
		);
		const selectedLabels = Array.from(selectedSet).map(
			(id) => optionLabelById.get(id) ?? id,
		);

		return {
			challengeId: challenge.id,
			shortTitle: challenge.shortTitle,
			prompt: activePrompt,
			...(activeScenario ? { scenario: activeScenario } : {}),
			challengeType: challenge.challengeType,
			score: scaledPoints,
			maxPoints: challenge.maxPoints,
			passed: normalizedScore >= 70,
			resultStatus,
			userAnswerDisplay: selectedLabels.join(" | "),
			...(challenge.keyFormula ? { keyFormula: challenge.keyFormula } : {}),
			...(challenge.takeawayTip ? { takeawayTip: challenge.takeawayTip } : {}),
			correctlyExplained:
				truePositives > 0
					? activeRequired.slice(
							0,
							Math.max(1, Math.min(activeRequired.length, truePositives)),
						)
					: [],
			missingOrIncorrect:
				normalizedScore === 100
					? []
					: [
							...(truePositives < correctSet.size
								? [
										`Missed ${correctSet.size - truePositives} valid technical practice(s).`,
									]
								: []),
							...(falsePositives > 0
								? [
										`Included ${falsePositives} distractor option(s) that introduce technical risk.`,
									]
								: []),
						],
			strength:
				truePositives > 0
					? `You correctly identified ${truePositives} of ${correctSet.size} valid practices.`
					: "You engaged with the multi-factor scenario.",
			improvementPoint:
				normalizedScore === 100
					? "You identified every valid option without selecting any distractors."
					: "Double-check each option against failure modes and invariants before finalizing.",
			recommendedAction:
				resultStatus === "correct"
					? "Continue to the next challenge."
					: "Review why each option helps or harms reliability, then try an equivalent retry.",
			referenceExplanation: activeReference,
			evaluationMode: "deterministic_choice",
			evaluatedAt: new Date().toISOString(),
		};
	}

	// 3. AI-powered evaluation for `text` and `code_response` (static analysis only, never executes learner code)
	const db = getDb();
	const { careerTrack } = await getActiveTrackWithPack(mission.careerTrackId);
	const nodeIds = [mission.skillNodeId, mission.chapterNodeId].filter(
		(id): id is string => Boolean(id),
	);
	const nodeRows =
		nodeIds.length > 0
			? await db
					.select()
					.from(skillNodes)
					.where(inArray(skillNodes.id, nodeIds))
			: [];
	const nodeById = new Map(nodeRows.map((n) => [n.id, n]));
	const skillName =
		(mission.skillNodeId ? nodeById.get(mission.skillNodeId)?.name : null) ??
		careerTrack.name;
	const chapterName =
		(mission.chapterNodeId
			? nodeById.get(mission.chapterNodeId)?.name
			: null) ?? skillName;

	const learnerResponseText =
		response.mode === "code_response"
			? [
					response.code,
					response.explanation ? `\nExplanation:\n${response.explanation}` : "",
				]
					.join("\n")
					.trim()
			: response.answerText;

	const aiResult = await aiGatewayService.executeWorkflow({
		workflow: "career_quest_evaluate_challenge",
		actorUserId,
		careerTrackId: mission.careerTrackId,
		enrollmentId: enrollment.id,
		ragOptions: {
			skillNodeIds: nodeIds.length > 0 ? nodeIds : undefined,
			difficulty: mission.difficulty,
			queryText: `${skillName} ${chapterName} ${activeRequired.join(" ")}`,
			maxChunks: 4,
			maxContextTokens: 1200,
		},
		input: {
			careerTrackTitle: careerTrack.name,
			missionTitle: mission.title,
			skillName,
			chapterName,
			difficulty: mission.difficulty,
			challengeType: challenge.challengeType,
			responseMode: response.mode,
			challengePrompt: activePrompt,
			scenario: activeScenario,
			codeContext:
				retryOverride?.code?.content ??
				challenge.codeStarter ??
				challenge.code?.content,
			referenceAnswer: activeReference,
			requiredConcepts:
				activeRequired.length > 0 ? activeRequired : [chapterName],
			conceptCriteria: activeCriteria,
			commonMisconceptions: challenge.commonMisconceptions,
			learnerResponse: learnerResponseText,
		},
	});

	const ev = aiResult.data;
	const scaledPoints = Number(
		((ev.score / 100) * challenge.maxPoints).toFixed(2),
	);

	return {
		challengeId: challenge.id,
		shortTitle: challenge.shortTitle,
		prompt: activePrompt,
		...(activeScenario ? { scenario: activeScenario } : {}),
		challengeType: challenge.challengeType,
		score: scaledPoints,
		maxPoints: challenge.maxPoints,
		passed: ev.score >= 70,
		resultStatus: ev.resultStatus,
		userAnswerDisplay: learnerResponseText,
		...(challenge.keyFormula ? { keyFormula: challenge.keyFormula } : {}),
		takeawayTip: ev.takeawayTip || challenge.takeawayTip,
		correctlyExplained: ev.correctlyExplained,
		missingOrIncorrect: ev.missingOrIncorrect,
		strength: ev.strength,
		improvementPoint: ev.improvementPoint,
		recommendedAction: ev.recommendedAction,
		referenceExplanation: ev.referenceExplanation,
		evaluationMode: aiResult.metadata.generatorMode,
		evaluatedAt: new Date().toISOString(),
	};
}

export async function serializeGeneratedMissionForTrack(
	careerTrackId: string,
	mission: QuestMission,
) {
	const nodes = await getDb()
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.careerTrackId, careerTrackId));
	return serializeMissionForLearner({
		mission,
		nodeById: new Map(nodes.map((n) => [n.id, n])),
	});
}

export const careerQuestAiService = {
	generateCareerQuestMission,
	getMissionGenerationById,
	generateEquivalentRetryOverrides,
	evaluateSingleChallengeResponse,
	serializeGeneratedMissionForTrack,
	trackMissionGenerationPromise,
	getActiveMissionGenerationCount,
	waitForActiveMissionGenerations,
	getMissionGenerationStaleThresholdMs,
	isMissionGenerationStale,
	recoverStaleMissionGenerations,
};
