import {
	and,
	asc,
	count,
	desc,
	eq,
	ilike,
	inArray,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	careerTracks,
	type RkpChunkMetadataJson,
	type RoleKnowledgePack,
	roleKnowledgeChunks,
	roleKnowledgePacks,
	skillNodes,
} from "../../db/schema/career-track.js";
import {
	missionAttempts,
	missionGenerations,
	questMissions,
} from "../../db/schema/quest-mission.js";
import { estimateTokens } from "../../lib/ai/token-budget.js";
import { AppError } from "../../utils/app-error.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { ingestParsedRoleKnowledgePack } from "../career-track/rkp-ingestion.service.js";
import {
	type ParsedRkpDocument,
	parseRoleKnowledgePackMarkdown,
} from "../career-track/rkp-markdown.parser.js";
import type {
	CreateQuestionBankItemInput,
	ImportRkpMarkdownInput,
	ListMissionGenerationsQuery,
	ListQuestionBankQuery,
	UpdateChapterCheckpointInput,
	UpdatePackScoringGuideInput,
	UpdateQuestionBankItemInput,
} from "./admin.validation.js";

function escapeIlikePattern(raw: string): string {
	return raw.replace(/[\\%_]/g, "\\$&");
}

/**
 * Enforces Doc §10.2 & §10.5 immutability: approved or archived Role Knowledge Packs
 * cannot have their Question Bank or Scoring Guide mutated in place.
 */
export function assertPackEditableForContentMutation(
	pack: Pick<RoleKnowledgePack, "id" | "version" | "status">,
): void {
	if (pack.status === "approved" || pack.status === "archived") {
		throw new AppError(
			409,
			"PACK_IMMUTABLE",
			`Role Knowledge Pack v${pack.version} is "${pack.status}" and immutable. Create a new draft version before modifying questions or scoring guides.`,
		);
	}
}

export interface RkpValidationResult {
	valid: boolean;
	errors: string[];
	warnings: string[];
	parsed: ParsedRkpDocument | null;
	summary: {
		trackName: string;
		trackSlug: string;
		packExternalId: string;
		version: string;
		totalSkills: number;
		totalConcepts: number;
		totalChunks: number;
		totalTokens: number;
		provenanceSourcesCount: number;
		bySectionType: Record<string, number>;
	} | null;
}

/**
 * Dry-run validator for raw RKP Markdown prior to import/versioning.
 * Never mutates the database.
 */
export function validateRkpMarkdownPayload(
	rawMarkdown: string,
): RkpValidationResult {
	const trimmed = rawMarkdown.trim();
	if (trimmed.length < 50) {
		return {
			valid: false,
			errors: [
				"RKP Markdown payload is too short to be a valid Role Knowledge Pack.",
			],
			warnings: [],
			parsed: null,
			summary: null,
		};
	}

	let parsed: ParsedRkpDocument;
	try {
		parsed = parseRoleKnowledgePackMarkdown(trimmed);
	} catch (error) {
		return {
			valid: false,
			errors: [
				error instanceof Error
					? error.message
					: "Failed to parse RKP Markdown document.",
			],
			warnings: [],
			parsed: null,
			summary: null,
		};
	}

	const errors: string[] = [];
	const warnings: string[] = [];

	if (!parsed.trackName || parsed.trackName.trim().length < 2) {
		errors.push("Missing or invalid Career Track name in RKP header.");
	}
	if (parsed.skills.length === 0) {
		errors.push(
			"No structured skills (Section 4: S01, S02, ...) were detected.",
		);
	}
	if (parsed.chunks.length === 0) {
		errors.push("No indexable Role Knowledge Pack chunks were extracted.");
	}
	if (parsed.scoringGuide.levels.length !== 4) {
		errors.push("Scoring Guide must define all 4 proficiency levels.");
	}
	if ((parsed.stats.bySectionType.interview_question ?? 0) === 0) {
		warnings.push("No interview_question chunks were detected in Section 10.");
	}
	if (parsed.provenance.length === 0) {
		warnings.push(
			"No verified provenance source URLs were detected in Section 13.",
		);
	}

	return {
		valid: errors.length === 0,
		errors,
		warnings,
		parsed: errors.length === 0 ? parsed : null,
		summary: {
			trackName: parsed.trackName,
			trackSlug: parsed.trackSlug,
			packExternalId: parsed.packExternalId,
			version: parsed.version,
			totalSkills: parsed.stats.totalSkills,
			totalConcepts: parsed.stats.totalConcepts,
			totalChunks: parsed.stats.totalChunks,
			totalTokens: parsed.stats.totalTokens,
			provenanceSourcesCount: parsed.provenance.length,
			bySectionType: parsed.stats.bySectionType,
		},
	};
}

// ============================================================================
// Chapters & Checkpoints
// ============================================================================

export async function listTrackChaptersAdmin(trackId: string) {
	const db = getDb();
	const [track] = await db
		.select({
			id: careerTracks.id,
			name: careerTracks.name,
			slug: careerTracks.slug,
		})
		.from(careerTracks)
		.where(eq(careerTracks.id, trackId))
		.limit(1);

	if (!track) {
		throw new AppError(
			404,
			"CAREER_TRACK_NOT_FOUND",
			"Career Track not found.",
		);
	}

	const [nodes, missions] = await Promise.all([
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, trackId))
			.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name)),
		db
			.select({
				id: questMissions.id,
				chapterNodeId: questMissions.chapterNodeId,
				skillNodeId: questMissions.skillNodeId,
				missionType: questMissions.missionType,
				title: questMissions.title,
				passThreshold: questMissions.passThreshold,
				estimatedMinutes: questMissions.estimatedMinutes,
				reviewStatus: questMissions.reviewStatus,
				validationStatus: questMissions.validationStatus,
			})
			.from(questMissions)
			.where(eq(questMissions.careerTrackId, trackId)),
	]);

	const nodeById = new Map(nodes.map((n) => [n.id, n]));
	const conceptsByTopic = new Map<string, number>();
	for (const node of nodes) {
		if (node.nodeType === "concept" && node.parentId) {
			conceptsByTopic.set(
				node.parentId,
				(conceptsByTopic.get(node.parentId) ?? 0) + 1,
			);
		}
	}

	const topics = nodes.filter((n) => n.nodeType === "topic");
	return {
		careerTrack: track,
		chapters: topics.map((topic) => {
			const parentSkill = topic.parentId
				? (nodeById.get(topic.parentId) ?? null)
				: null;
			const chapterMissions = missions.filter(
				(m) => m.chapterNodeId === topic.id || m.skillNodeId === topic.id,
			);
			const checkpoints = chapterMissions.filter(
				(m) => m.missionType === "chapter_checkpoint",
			);

			return {
				topicNodeId: topic.id,
				slug: topic.slug,
				name: topic.name,
				description: topic.description,
				sortOrder: topic.sortOrder,
				isMustHave: topic.isMustHave,
				isCheckpointRequired: topic.isCheckpointRequired,
				parentSkill: parentSkill
					? {
							id: parentSkill.id,
							name: parentSkill.name,
							slug: parentSkill.slug,
						}
					: null,
				conceptsCount: conceptsByTopic.get(topic.id) ?? 0,
				standardMissionsCount: chapterMissions.filter(
					(m) => m.missionType === "standard",
				).length,
				checkpointMissions: checkpoints,
			};
		}),
	};
}

export async function updateChapterCheckpointAdmin(
	actorAdminUserId: string,
	trackId: string,
	topicNodeId: string,
	input: UpdateChapterCheckpointInput,
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [topic] = await tx
			.select()
			.from(skillNodes)
			.where(
				and(
					eq(skillNodes.id, topicNodeId),
					eq(skillNodes.careerTrackId, trackId),
				),
			)
			.for("update")
			.limit(1);

		if (!topic) {
			throw new AppError(
				404,
				"SKILL_NODE_NOT_FOUND",
				"Chapter topic node not found in this Career Track.",
			);
		}
		if (topic.nodeType !== "topic") {
			throw new AppError(
				400,
				"CHECKPOINT_ONLY_ON_TOPIC",
				"Checkpoints can only be configured on topic (chapter) nodes.",
			);
		}

		let updatedTopic = topic;
		if (input.isCheckpointRequired !== undefined) {
			const [saved] = await tx
				.update(skillNodes)
				.set({ isCheckpointRequired: input.isCheckpointRequired })
				.where(eq(skillNodes.id, topic.id))
				.returning();
			if (saved) updatedTopic = saved;
		}

		let updatedCheckpointsCount = 0;
		if (
			input.passThreshold !== undefined ||
			input.estimatedMinutes !== undefined
		) {
			const missionPatch: Partial<typeof questMissions.$inferInsert> = {};
			if (input.passThreshold !== undefined) {
				missionPatch.passThreshold = input.passThreshold;
			}
			if (input.estimatedMinutes !== undefined) {
				missionPatch.estimatedMinutes = input.estimatedMinutes;
			}

			const updatedMissions = await tx
				.update(questMissions)
				.set(missionPatch)
				.where(
					and(
						eq(questMissions.careerTrackId, trackId),
						eq(questMissions.missionType, "chapter_checkpoint"),
						or(
							eq(questMissions.chapterNodeId, topic.id),
							eq(questMissions.skillNodeId, topic.id),
						),
					),
				)
				.returning({ id: questMissions.id });
			updatedCheckpointsCount = updatedMissions.length;
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "skill_node",
				targetId: topic.id,
				action: "chapter_checkpoint.updated",
				metadata: {
					careerTrackId: trackId,
					isCheckpointRequired: updatedTopic.isCheckpointRequired,
					passThreshold: input.passThreshold ?? null,
					estimatedMinutes: input.estimatedMinutes ?? null,
					updatedCheckpointsCount,
				},
			},
			tx,
		);

		return {
			chapter: updatedTopic,
			updatedCheckpointsCount,
		};
	});
}

// ============================================================================
// Role Knowledge Pack Detail, Dry-Run Validation & Import
// ============================================================================

export async function getRoleKnowledgePackDetailAdmin(packId: string) {
	const db = getDb();
	const [pack] = await db
		.select()
		.from(roleKnowledgePacks)
		.where(eq(roleKnowledgePacks.id, packId))
		.limit(1);

	if (!pack) {
		throw new AppError(404, "PACK_NOT_FOUND", "Role Knowledge Pack not found.");
	}

	const [trackRows, chunkStats] = await Promise.all([
		db
			.select({
				id: careerTracks.id,
				name: careerTracks.name,
				slug: careerTracks.slug,
				activePackId: careerTracks.activePackId,
			})
			.from(careerTracks)
			.where(eq(careerTracks.id, pack.careerTrackId))
			.limit(1),
		db
			.select({
				sectionType: roleKnowledgeChunks.sectionType,
				chunkCount: count(),
				totalTokens: sql<number>`COALESCE(SUM(${roleKnowledgeChunks.tokenCount}), 0)`,
			})
			.from(roleKnowledgeChunks)
			.where(eq(roleKnowledgeChunks.packId, pack.id))
			.groupBy(roleKnowledgeChunks.sectionType),
	]);

	const track = trackRows[0] ?? null;
	const bySectionType: Record<string, { chunks: number; tokens: number }> = {};
	let totalChunks = 0;
	let totalTokens = 0;
	for (const row of chunkStats) {
		const c = Number(row.chunkCount);
		const t = Number(row.totalTokens ?? 0);
		bySectionType[row.sectionType] = { chunks: c, tokens: t };
		totalChunks += c;
		totalTokens += t;
	}

	return {
		pack,
		careerTrack: track,
		isActiveOnTrack: track?.activePackId === pack.id,
		stats: {
			totalChunks,
			totalTokens,
			bySectionType,
		},
	};
}

export async function validateRoleKnowledgePackMarkdownAdmin(
	rawMarkdown: string,
) {
	const result = validateRkpMarkdownPayload(rawMarkdown);
	return {
		valid: result.valid,
		errors: result.errors,
		warnings: result.warnings,
		summary: result.summary,
	};
}

export async function importRoleKnowledgePackMarkdownAdmin(
	actorAdminUserId: string,
	input: ImportRkpMarkdownInput,
) {
	const validation = validateRkpMarkdownPayload(input.markdown);
	if (!validation.valid || !validation.parsed) {
		throw new AppError(
			422,
			"INVALID_RKP_MARKDOWN",
			validation.errors[0] ?? "Invalid Role Knowledge Pack Markdown.",
			validation.errors.map((message) => ({ path: "markdown", message })),
		);
	}

	const parsedDoc: ParsedRkpDocument = input.versionOverride
		? { ...validation.parsed, version: input.versionOverride }
		: validation.parsed;

	const ingestResult = await ingestParsedRoleKnowledgePack(parsedDoc, {
		category: input.category,
		icon: input.icon,
		level: input.level,
		slugOverride: input.slugOverride,
		packStatus: input.packStatus,
		activatePack: input.activatePack,
	});

	await recordAuditLog({
		category: "admin_action",
		actorUserId: actorAdminUserId,
		targetType: "role_knowledge_pack",
		targetId: ingestResult.packId,
		action: "role_knowledge_pack.imported",
		metadata: {
			careerTrackId: ingestResult.careerTrackId,
			careerTrackSlug: ingestResult.careerTrackSlug,
			packVersion: ingestResult.packVersion,
			packStatus: input.packStatus,
			activatePack: input.activatePack,
			chunksUpserted: ingestResult.chunksUpserted,
			skillsUpserted: ingestResult.skillsUpserted,
		},
	});

	return {
		...ingestResult,
		warnings: validation.warnings,
	};
}

// ============================================================================
// Question Bank Management (`role_knowledge_chunks` interview_question items)
// ============================================================================

export async function listQuestionBankAdmin(query: ListQuestionBankQuery) {
	const db = getDb();
	const conditions: SQL[] = [
		eq(roleKnowledgeChunks.sectionType, "interview_question"),
	];

	if (query.careerTrackId) {
		conditions.push(eq(roleKnowledgeChunks.careerTrackId, query.careerTrackId));
	}
	if (query.packId) {
		conditions.push(eq(roleKnowledgeChunks.packId, query.packId));
	}
	if (query.skillNodeId) {
		conditions.push(eq(roleKnowledgeChunks.skillNodeId, query.skillNodeId));
	}
	if (query.skillCode) {
		conditions.push(eq(roleKnowledgeChunks.skillCode, query.skillCode));
	}
	if (query.difficulty) {
		conditions.push(eq(roleKnowledgeChunks.difficulty, query.difficulty));
	}
	if (query.roleRelevance) {
		conditions.push(eq(roleKnowledgeChunks.roleRelevance, query.roleRelevance));
	}
	if (query.search) {
		const pattern = `%${escapeIlikePattern(query.search)}%`;
		const searchCond = or(
			ilike(roleKnowledgeChunks.title, pattern),
			ilike(roleKnowledgeChunks.content, pattern),
			ilike(roleKnowledgeChunks.externalCode, pattern),
		);
		if (searchCond) conditions.push(searchCond);
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(roleKnowledgeChunks).where(whereClause),
		db
			.select({
				chunk: roleKnowledgeChunks,
				packVersion: roleKnowledgePacks.version,
				packStatus: roleKnowledgePacks.status,
				careerTrackName: careerTracks.name,
			})
			.from(roleKnowledgeChunks)
			.innerJoin(
				roleKnowledgePacks,
				eq(roleKnowledgeChunks.packId, roleKnowledgePacks.id),
			)
			.innerJoin(
				careerTracks,
				eq(roleKnowledgeChunks.careerTrackId, careerTracks.id),
			)
			.where(whereClause)
			.orderBy(
				asc(roleKnowledgeChunks.sortOrder),
				desc(roleKnowledgeChunks.updatedAt),
			)
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		items: rows.map((r) => ({
			...r.chunk,
			packVersion: r.packVersion,
			packStatus: r.packStatus,
			careerTrackName: r.careerTrackName,
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export async function createQuestionBankItemAdmin(
	actorAdminUserId: string,
	packId: string,
	input: CreateQuestionBankItemInput,
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [pack] = await tx
			.select()
			.from(roleKnowledgePacks)
			.where(eq(roleKnowledgePacks.id, packId))
			.for("update")
			.limit(1);

		if (!pack) {
			throw new AppError(
				404,
				"PACK_NOT_FOUND",
				"Role Knowledge Pack not found.",
			);
		}
		assertPackEditableForContentMutation(pack);

		if (input.skillNodeId) {
			const [node] = await tx
				.select({ id: skillNodes.id })
				.from(skillNodes)
				.where(
					and(
						eq(skillNodes.id, input.skillNodeId),
						eq(skillNodes.careerTrackId, pack.careerTrackId),
					),
				)
				.limit(1);
			if (!node) {
				throw new AppError(
					404,
					"SKILL_NODE_NOT_FOUND",
					"Specified skillNodeId does not belong to this pack's Career Track.",
				);
			}
		}

		const metadata: RkpChunkMetadataJson = {
			questionCategory: input.questionCategory,
			isAnswerKeySensitive: true,
			reviewStatus: input.reviewStatus,
			...(input.sourceIds ? { sourceIds: input.sourceIds } : {}),
		};

		const [created] = await tx
			.insert(roleKnowledgeChunks)
			.values({
				packId: pack.id,
				careerTrackId: pack.careerTrackId,
				skillNodeId: input.skillNodeId ?? null,
				sectionType: "interview_question",
				externalCode: input.externalCode,
				skillCode: input.skillCode ?? null,
				conceptCode: input.conceptCode ?? null,
				difficulty: input.difficulty,
				roleRelevance: input.roleRelevance,
				title: input.title,
				content: input.content,
				tokenCount: estimateTokens(`${input.title}\n${input.content}`),
				sortOrder: input.sortOrder,
				metadata,
			})
			.returning();

		if (!created) {
			throw new AppError(
				500,
				"QUESTION_CREATE_FAILED",
				"Failed to create question bank item.",
			);
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "role_knowledge_chunk",
				targetId: created.id,
				action: "question_bank.item_created",
				metadata: {
					packId: pack.id,
					packVersion: pack.version,
					externalCode: created.externalCode,
					difficulty: created.difficulty,
				},
			},
			tx,
		);

		return created;
	});
}

export async function updateQuestionBankItemAdmin(
	actorAdminUserId: string,
	packId: string,
	chunkId: string,
	input: UpdateQuestionBankItemInput,
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [pack] = await tx
			.select()
			.from(roleKnowledgePacks)
			.where(eq(roleKnowledgePacks.id, packId))
			.for("update")
			.limit(1);

		if (!pack) {
			throw new AppError(
				404,
				"PACK_NOT_FOUND",
				"Role Knowledge Pack not found.",
			);
		}
		assertPackEditableForContentMutation(pack);

		const [existing] = await tx
			.select()
			.from(roleKnowledgeChunks)
			.where(
				and(
					eq(roleKnowledgeChunks.id, chunkId),
					eq(roleKnowledgeChunks.packId, pack.id),
					eq(roleKnowledgeChunks.sectionType, "interview_question"),
				),
			)
			.for("update")
			.limit(1);

		if (!existing) {
			throw new AppError(
				404,
				"QUESTION_NOT_FOUND",
				"Question bank item not found in this Role Knowledge Pack.",
			);
		}

		const nextTitle = input.title ?? existing.title;
		const nextContent = input.content ?? existing.content;
		const nextMetadata: RkpChunkMetadataJson = {
			...existing.metadata,
			...(input.questionCategory !== undefined
				? { questionCategory: input.questionCategory }
				: {}),
			...(input.reviewStatus !== undefined
				? { reviewStatus: input.reviewStatus }
				: {}),
			...(input.sourceIds !== undefined ? { sourceIds: input.sourceIds } : {}),
		};

		const [updated] = await tx
			.update(roleKnowledgeChunks)
			.set({
				title: nextTitle,
				content: nextContent,
				tokenCount: estimateTokens(`${nextTitle}\n${nextContent}`),
				...(input.difficulty !== undefined
					? { difficulty: input.difficulty }
					: {}),
				...(input.roleRelevance !== undefined
					? { roleRelevance: input.roleRelevance }
					: {}),
				...(input.skillNodeId !== undefined
					? { skillNodeId: input.skillNodeId }
					: {}),
				...(input.sortOrder !== undefined
					? { sortOrder: input.sortOrder }
					: {}),
				metadata: nextMetadata,
			})
			.where(eq(roleKnowledgeChunks.id, existing.id))
			.returning();

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "role_knowledge_chunk",
				targetId: existing.id,
				action: "question_bank.item_updated",
				metadata: {
					packId: pack.id,
					packVersion: pack.version,
					externalCode: existing.externalCode,
					reviewStatus: nextMetadata.reviewStatus ?? null,
				},
			},
			tx,
		);

		return updated ?? existing;
	});
}

// ============================================================================
// Scoring Guide Management
// ============================================================================

export async function getTrackScoringGuideAdmin(trackId: string) {
	const db = getDb();
	const [track] = await db
		.select()
		.from(careerTracks)
		.where(eq(careerTracks.id, trackId))
		.limit(1);

	if (!track) {
		throw new AppError(
			404,
			"CAREER_TRACK_NOT_FOUND",
			"Career Track not found.",
		);
	}

	const packRows = track.activePackId
		? await db
				.select()
				.from(roleKnowledgePacks)
				.where(eq(roleKnowledgePacks.id, track.activePackId))
				.limit(1)
		: await db
				.select()
				.from(roleKnowledgePacks)
				.where(eq(roleKnowledgePacks.careerTrackId, track.id))
				.orderBy(desc(roleKnowledgePacks.createdAt))
				.limit(1);

	const pack = packRows[0] ?? null;
	if (!pack) {
		throw new AppError(
			404,
			"PACK_NOT_FOUND",
			"No Role Knowledge Pack found for this Career Track.",
		);
	}

	return {
		careerTrack: {
			id: track.id,
			name: track.name,
			slug: track.slug,
		},
		packId: pack.id,
		packVersion: pack.version,
		packStatus: pack.status,
		isActiveOnTrack: track.activePackId === pack.id,
		scoringGuide: pack.scoringGuide,
		skillWeights: pack.skillWeights,
		mustHaveSkillIds: pack.mustHaveSkillIds,
	};
}

export async function updatePackScoringGuideAdmin(
	actorAdminUserId: string,
	packId: string,
	input: UpdatePackScoringGuideInput,
) {
	const db = getDb();
	return db.transaction(async (tx) => {
		const [pack] = await tx
			.select()
			.from(roleKnowledgePacks)
			.where(eq(roleKnowledgePacks.id, packId))
			.for("update")
			.limit(1);

		if (!pack) {
			throw new AppError(
				404,
				"PACK_NOT_FOUND",
				"Role Knowledge Pack not found.",
			);
		}
		assertPackEditableForContentMutation(pack);

		const [updated] = await tx
			.update(roleKnowledgePacks)
			.set({
				scoringGuide: input.scoringGuide,
				...(input.skillWeights !== undefined
					? { skillWeights: input.skillWeights }
					: {}),
				...(input.mustHaveSkillIds !== undefined
					? { mustHaveSkillIds: Array.from(new Set(input.mustHaveSkillIds)) }
					: {}),
			})
			.where(eq(roleKnowledgePacks.id, pack.id))
			.returning();

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: actorAdminUserId,
				targetType: "role_knowledge_pack",
				targetId: pack.id,
				action: "scoring_guide.updated",
				metadata: {
					careerTrackId: pack.careerTrackId,
					packVersion: pack.version,
					criteriaCount: input.scoringGuide.criteria.length,
				},
			},
			tx,
		);

		return updated ?? pack;
	});
}

// ============================================================================
// AI Content Detail & Generation Queue Monitoring
// ============================================================================

export async function getMissionDetailAdmin(missionId: string) {
	const db = getDb();
	const [mission] = await db
		.select()
		.from(questMissions)
		.where(eq(questMissions.id, missionId))
		.limit(1);

	if (!mission) {
		throw new AppError(404, "MISSION_NOT_FOUND", "Quest mission not found.");
	}

	const [attemptStats] = await db
		.select({
			totalAttempts: count(),
			evaluatedCount: sql<number>`COUNT(*) FILTER (WHERE ${missionAttempts.status} = 'evaluated')`,
			passedCount: sql<number>`COUNT(*) FILTER (WHERE ${missionAttempts.passed} = true)`,
			avgScore: sql<string>`COALESCE(AVG(${missionAttempts.score}), 0)`,
		})
		.from(missionAttempts)
		.where(eq(missionAttempts.missionId, mission.id));

	return {
		mission,
		stats: {
			totalAttempts: Number(attemptStats?.totalAttempts ?? 0),
			evaluatedCount: Number(attemptStats?.evaluatedCount ?? 0),
			passedCount: Number(attemptStats?.passedCount ?? 0),
			averageScore: Math.round(Number(attemptStats?.avgScore ?? 0) * 100) / 100,
		},
	};
}

export async function listMissionGenerationsAdmin(
	query: ListMissionGenerationsQuery,
) {
	const db = getDb();
	const conditions: SQL[] = [];
	if (query.careerTrackId) {
		conditions.push(eq(missionGenerations.careerTrackId, query.careerTrackId));
	}
	if (query.status) {
		conditions.push(eq(missionGenerations.status, query.status));
	}
	if (query.missionType) {
		conditions.push(eq(missionGenerations.missionType, query.missionType));
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, items] = await Promise.all([
		db.select({ total: count() }).from(missionGenerations).where(whereClause),
		db
			.select()
			.from(missionGenerations)
			.where(whereClause)
			.orderBy(desc(missionGenerations.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	// Fetch target mission titles if present
	const missionIds = Array.from(
		new Set(
			items
				.map((i) => i.targetMissionId)
				.filter((id): id is string => id !== null),
		),
	);
	const missionTitles =
		missionIds.length > 0
			? await db
					.select({
						id: questMissions.id,
						title: questMissions.title,
						reviewStatus: questMissions.reviewStatus,
					})
					.from(questMissions)
					.where(inArray(questMissions.id, missionIds))
			: [];
	const missionMap = new Map(missionTitles.map((m) => [m.id, m]));

	return {
		items: items.map((item) => ({
			...item,
			targetMission: item.targetMissionId
				? (missionMap.get(item.targetMissionId) ?? null)
				: null,
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total: Number(countRows[0]?.total ?? 0),
		} as PaginationMeta,
	};
}

export const adminContentService = {
	listTrackChaptersAdmin,
	updateChapterCheckpointAdmin,
	getRoleKnowledgePackDetailAdmin,
	validateRoleKnowledgePackMarkdownAdmin,
	importRoleKnowledgePackMarkdownAdmin,
	listQuestionBankAdmin,
	createQuestionBankItemAdmin,
	updateQuestionBankItemAdmin,
	getTrackScoringGuideAdmin,
	updatePackScoringGuideAdmin,
	getMissionDetailAdmin,
	listMissionGenerationsAdmin,
};
