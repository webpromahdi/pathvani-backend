import crypto from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import {
	type CareerTrackAssessmentAreaJson,
	type CareerTrackMetadataJson,
	careerTrackMetadataJsonSchema,
	careerTracks,
	roleKnowledgeChunks,
	roleKnowledgePacks,
	skillNodes,
} from "../../db/schema/career-track.js";
import { AppError } from "../../utils/app-error.js";
import type { DbOrTx } from "../audit-log/audit-log.service.js";
import {
	type ParsedRkpDocument,
	parseRoleKnowledgePackMarkdown,
} from "./rkp-markdown.parser.js";

function stableStringify(value: unknown): string {
	if (value === null || typeof value !== "object") {
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) {
		return `[${value.map((item) => stableStringify(item)).join(",")}]`;
	}
	const record = value as Record<string, unknown>;
	const sortedKeys = Object.keys(record).sort();
	return `{${sortedKeys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(",")}}`;
}

export function computePackContentDigest(content: {
	scoringGuide: unknown;
	skillWeights: unknown;
	mustHaveSkillIds: readonly string[];
	provenance: unknown;
}): string {
	const canonical = stableStringify({
		scoringGuide: content.scoringGuide,
		skillWeights: content.skillWeights,
		mustHaveSkillIds: [...content.mustHaveSkillIds].sort(),
		provenance: content.provenance,
	});
	return crypto.createHash("sha256").update(canonical).digest("hex");
}

/**
 * Enforces Doc §11.8 immutability: approved Role Knowledge Packs cannot be mutated
 * in-place with changed content under the same version string (F-18).
 */
export function assertPackMutableForIngestion(
	existingPack: {
		id: string;
		version: string;
		status: "draft" | "reviewed" | "approved" | "archived";
		scoringGuide: unknown;
		skillWeights: unknown;
		mustHaveSkillIds: readonly string[];
		provenance: unknown;
	},
	incomingDigest: string,
): void {
	if (existingPack.status !== "approved") {
		return;
	}
	const existingDigest = computePackContentDigest(existingPack);
	if (existingDigest !== incomingDigest) {
		throw new AppError(
			409,
			"PACK_IMMUTABLE",
			`Approved Role Knowledge Pack v${existingPack.version} cannot be mutated in-place. Bump the pack version before re-ingesting.`,
		);
	}
}

export interface IngestRkpOptions {
	category: string;
	icon?: string;
	level?: string;
	slugOverride?: string;
	activatePack?: boolean;
	packStatus?: "draft" | "reviewed" | "approved";
}

export interface IngestRkpResult {
	careerTrackId: string;
	careerTrackSlug: string;
	careerTrackName: string;
	packId: string;
	packVersion: string;
	packExternalId: string;
	ragIndexRef: string;
	skillsUpserted: number;
	topicsUpserted: number;
	conceptsUpserted: number;
	chunksUpserted: number;
	totalChunkTokens: number;
	chunksBySectionType: Record<string, number>;
}

const CHUNK_BATCH_SIZE = 150;
const NODE_BATCH_SIZE = 100;

function computeSkillWeights(skillCount: number): number[] {
	if (skillCount <= 0) {
		return [];
	}
	const base = Math.floor(10000 / skillCount) / 100;
	const weights = Array.from({ length: skillCount }, () => base);
	const sum = weights.reduce((acc, w) => acc + w, 0);
	const remainder = Math.round((100 - sum) * 100) / 100;
	if (weights[0] !== undefined) {
		weights[0] = Math.round((weights[0] + remainder) * 100) / 100;
	}
	return weights;
}

async function findPlatformAdminId(dbOrTx: DbOrTx): Promise<string | null> {
	const rows = await dbOrTx
		.select({ id: users.id })
		.from(users)
		.where(eq(users.role, "platform_admin"))
		.limit(1);
	return rows[0]?.id ?? null;
}

async function batchUpsertSkillNodes(
	dbOrTx: DbOrTx,
	rows: Array<typeof skillNodes.$inferInsert>,
): Promise<Array<{ id: string; slug: string; parentId: string | null }>> {
	if (rows.length === 0) {
		return [];
	}
	const results: Array<{ id: string; slug: string; parentId: string | null }> =
		[];

	for (let offset = 0; offset < rows.length; offset += NODE_BATCH_SIZE) {
		const batch = rows.slice(offset, offset + NODE_BATCH_SIZE);
		const returned = await dbOrTx
			.insert(skillNodes)
			.values(batch)
			.onConflictDoUpdate({
				target: [
					skillNodes.careerTrackId,
					skillNodes.parentId,
					skillNodes.slug,
				],
				set: {
					nodeType: sql`excluded.node_type`,
					name: sql`excluded.name`,
					description: sql`excluded.description`,
					icon: sql`excluded.icon`,
					assessmentAreaKey: sql`excluded.assessment_area_key`,
					sortOrder: sql`excluded.sort_order`,
					isMustHave: sql`excluded.is_must_have`,
					isCheckpointRequired: sql`excluded.is_checkpoint_required`,
					weight: sql`excluded.weight`,
					updatedAt: sql`now()`,
				},
			})
			.returning({
				id: skillNodes.id,
				slug: skillNodes.slug,
				parentId: skillNodes.parentId,
			});
		results.push(...returned);
	}

	return results;
}

/**
 * Idempotently ingests a parsed Role Knowledge Pack into PostgreSQL:
 * - Layer 1: `career_tracks`, `skill_nodes` (3-level skill -> topic -> concept), `role_knowledge_packs`
 * - Layer 2: `role_knowledge_chunks` (compact, indexed, token-counted RAG chunks)
 */
export async function ingestParsedRoleKnowledgePack(
	parsed: ParsedRkpDocument,
	options: IngestRkpOptions,
): Promise<IngestRkpResult> {
	const db = getDb();
	const trackSlug = options.slugOverride ?? parsed.trackSlug;
	const icon = options.icon ?? "shield-check";
	const level = options.level ?? "Entry level";
	const packStatus = options.packStatus ?? "approved";
	const activatePack = options.activatePack ?? packStatus === "approved";

	// Wrap entire multi-table RKP ingestion in one atomic transaction (F-18)
	return db.transaction(async (tx) => {
		// 1. Upsert Career Track
		const existingTracks = await tx
			.select({
				id: careerTracks.id,
				activePackId: careerTracks.activePackId,
			})
			.from(careerTracks)
			.where(eq(careerTracks.slug, trackSlug))
			.limit(1);

		let careerTrackId: string;
		if (existingTracks[0]) {
			careerTrackId = existingTracks[0].id;
			await tx
				.update(careerTracks)
				.set({
					name: parsed.trackName,
					category: options.category,
					description: parsed.overview,
					icon,
					level,
					isActive: true,
				})
				.where(eq(careerTracks.id, careerTrackId));
		} else {
			const inserted = await tx
				.insert(careerTracks)
				.values({
					slug: trackSlug,
					name: parsed.trackName,
					category: options.category,
					description: parsed.overview,
					icon,
					level,
					metadata: {},
					compatibleTrackIds: [],
					isActive: true,
				})
				.returning({ id: careerTracks.id });

			const createdTrack = inserted[0];
			if (!createdTrack) {
				throw new Error(`Failed to create Career Track "${trackSlug}".`);
			}
			careerTrackId = createdTrack.id;
		}

		// 2. Batch-upsert 3-level Skill Hierarchy (skill -> chapter topic -> concepts)
		const weights = computeSkillWeights(parsed.skills.length);
		const skillNodeIdBySkillCode = new Map<string, string>();
		const topicNodeIdBySkillCode = new Map<string, string>();
		const conceptNodeIdByConceptCode = new Map<string, string>();
		const skillWeights: Record<string, number> = {};
		const mustHaveSkillIds: string[] = [];
		const assessmentAreas: CareerTrackAssessmentAreaJson[] = [];

		// Level 1: Skills
		const skillRowsToUpsert: Array<typeof skillNodes.$inferInsert> =
			parsed.skills.map((skill, idx) => ({
				careerTrackId,
				parentId: null,
				nodeType: "skill",
				slug: skill.slug,
				name: skill.name,
				description: skill.description,
				icon,
				assessmentAreaKey: skill.slug.slice(0, 80),
				sortOrder: skill.sortOrder,
				isMustHave: skill.isMustHave,
				isCheckpointRequired: false,
				weight: (weights[idx] ?? 0).toFixed(2),
			}));

		const upsertedSkills = await batchUpsertSkillNodes(tx, skillRowsToUpsert);
		const skillIdBySlug = new Map(upsertedSkills.map((r) => [r.slug, r.id]));

		for (const [skillIdx, skill] of parsed.skills.entries()) {
			const skillNodeId = skillIdBySlug.get(skill.slug);
			if (!skillNodeId) {
				throw new Error(`Missing upserted skill node for "${skill.slug}".`);
			}
			const skillWeight = weights[skillIdx] ?? 0;
			skillNodeIdBySkillCode.set(skill.code, skillNodeId);
			skillWeights[skillNodeId] = skillWeight;
			if (skill.isMustHave) {
				mustHaveSkillIds.push(skillNodeId);
			}
			assessmentAreas.push({
				id: skill.slug.slice(0, 80),
				title: skill.name.slice(0, 160),
				description: (
					skill.observableResponsibility ?? skill.description
				).slice(0, 500),
				icon,
				skillNodeId,
			});
		}

		// Level 2: Chapter Topics (1 per skill)
		const topicSlugBySkillCode = new Map<string, string>();
		const topicRowsToUpsert: Array<typeof skillNodes.$inferInsert> =
			parsed.skills.map((skill) => {
				const parentSkillId = skillNodeIdBySkillCode.get(skill.code);
				if (!parentSkillId) {
					throw new Error(`Missing parent skill ID for "${skill.code}".`);
				}
				const topicSlug = `${skill.slug}-core`.slice(0, 120);
				topicSlugBySkillCode.set(skill.code, topicSlug);
				return {
					careerTrackId,
					parentId: parentSkillId,
					nodeType: "topic",
					slug: topicSlug,
					name: `${skill.name} — Core Chapter`.slice(0, 160),
					description: skill.observableResponsibility ?? skill.description,
					icon: null,
					assessmentAreaKey: null,
					sortOrder: 1,
					isMustHave: skill.isMustHave,
					isCheckpointRequired: skill.isMustHave,
					weight: "0.00",
				};
			});

		const upsertedTopics = await batchUpsertSkillNodes(tx, topicRowsToUpsert);
		const topicIdByParentAndSlug = new Map(
			upsertedTopics.map((r) => [`${r.parentId ?? ""}:${r.slug}`, r.id]),
		);

		for (const skill of parsed.skills) {
			const parentSkillId = skillNodeIdBySkillCode.get(skill.code) ?? "";
			const topicSlug = topicSlugBySkillCode.get(skill.code) ?? "";
			const topicId = topicIdByParentAndSlug.get(
				`${parentSkillId}:${topicSlug}`,
			);
			if (!topicId) {
				throw new Error(`Missing upserted topic node for "${skill.code}".`);
			}
			topicNodeIdBySkillCode.set(skill.code, topicId);
		}

		// Level 3: Concepts
		const conceptCodeByParentAndSlug = new Map<string, string>();
		const conceptRowsToUpsert: Array<typeof skillNodes.$inferInsert> = [];
		for (const skill of parsed.skills) {
			const topicId = topicNodeIdBySkillCode.get(skill.code);
			if (!topicId) {
				continue;
			}
			for (const [conceptIdx, concept] of skill.concepts.entries()) {
				conceptCodeByParentAndSlug.set(
					`${topicId}:${concept.slug}`,
					concept.code,
				);
				conceptRowsToUpsert.push({
					careerTrackId,
					parentId: topicId,
					nodeType: "concept",
					slug: concept.slug,
					name: concept.name,
					description: concept.technicalKnowledge,
					icon: null,
					assessmentAreaKey: null,
					sortOrder: conceptIdx + 1,
					isMustHave: concept.roleRelevance === "essential",
					isCheckpointRequired: false,
					weight: "0.00",
				});
			}
		}

		const upsertedConcepts = await batchUpsertSkillNodes(
			tx,
			conceptRowsToUpsert,
		);
		for (const row of upsertedConcepts) {
			const code = conceptCodeByParentAndSlug.get(
				`${row.parentId ?? ""}:${row.slug}`,
			);
			if (code) {
				conceptNodeIdByConceptCode.set(code, row.id);
			}
		}

		// 3. Persist validated Career Track metadata (overview, responsibilities, assessment areas)
		const trackMetadata: CareerTrackMetadataJson =
			careerTrackMetadataJsonSchema.parse({
				shortDescription: parsed.shortDescription,
				overview: parsed.overview,
				responsibilities: parsed.responsibilities.slice(0, 15),
				technicalSkills: parsed.skills.map((s) => s.name.slice(0, 120)),
				assessmentHeadline:
					`Check your ${parsed.trackName.toLowerCase()} skills`.slice(0, 200),
				assessmentAreas,
			});

		await tx
			.update(careerTracks)
			.set({ metadata: trackMetadata })
			.where(eq(careerTracks.id, careerTrackId));

		// 4. Upsert versioned Role Knowledge Pack (block mutating approved packs in-place, F-18)
		const ragIndexRef = `rkp:${trackSlug}:${parsed.packExternalId}:v${parsed.version}`;
		const adminId = await findPlatformAdminId(tx);

		const existingPacks = await tx
			.select({
				id: roleKnowledgePacks.id,
				version: roleKnowledgePacks.version,
				status: roleKnowledgePacks.status,
				scoringGuide: roleKnowledgePacks.scoringGuide,
				skillWeights: roleKnowledgePacks.skillWeights,
				mustHaveSkillIds: roleKnowledgePacks.mustHaveSkillIds,
				provenance: roleKnowledgePacks.provenance,
			})
			.from(roleKnowledgePacks)
			.where(
				and(
					eq(roleKnowledgePacks.careerTrackId, careerTrackId),
					eq(roleKnowledgePacks.version, parsed.version),
				),
			)
			.limit(1);

		let packId: string;
		const existingPack = existingPacks[0];
		if (existingPack) {
			const incomingDigest = computePackContentDigest({
				scoringGuide: parsed.scoringGuide,
				skillWeights,
				mustHaveSkillIds,
				provenance: parsed.provenance,
			});
			assertPackMutableForIngestion(existingPack, incomingDigest);
			packId = existingPack.id;
			if (existingPack.status !== "approved") {
				await tx
					.update(roleKnowledgePacks)
					.set({
						status: packStatus,
						ragIndexRef,
						scoringGuide: parsed.scoringGuide,
						skillWeights,
						mustHaveSkillIds,
						provenance: parsed.provenance,
						approvedBy: packStatus === "approved" ? adminId : null,
						publishedAt: packStatus === "approved" ? new Date() : null,
					})
					.where(eq(roleKnowledgePacks.id, packId));
			}
		} else {
			const insertedPacks = await tx
				.insert(roleKnowledgePacks)
				.values({
					careerTrackId,
					version: parsed.version,
					status: packStatus,
					ragIndexRef,
					scoringGuide: parsed.scoringGuide,
					skillWeights,
					mustHaveSkillIds,
					provenance: parsed.provenance,
					approvedBy: packStatus === "approved" ? adminId : null,
					publishedAt: packStatus === "approved" ? new Date() : null,
				})
				.returning({ id: roleKnowledgePacks.id });

			const createdPack = insertedPacks[0];
			if (!createdPack) {
				throw new Error(
					`Failed to create Role Knowledge Pack for "${trackSlug}".`,
				);
			}
			packId = createdPack.id;
		}

		if (activatePack) {
			await tx
				.update(careerTracks)
				.set({ activePackId: packId })
				.where(eq(careerTracks.id, careerTrackId));
		}

		// 5. Batch-upsert atomic Role Knowledge Chunks (idempotent by packId + externalCode)
		const chunkRows = parsed.chunks.map((chunk) => {
			const linkedNodeId =
				(chunk.conceptCode
					? conceptNodeIdByConceptCode.get(chunk.conceptCode)
					: undefined) ??
				(chunk.skillCode
					? skillNodeIdBySkillCode.get(chunk.skillCode)
					: undefined) ??
				null;

			return {
				packId,
				careerTrackId,
				skillNodeId: linkedNodeId,
				sectionType: chunk.sectionType,
				externalCode: chunk.externalCode,
				skillCode: chunk.skillCode,
				conceptCode: chunk.conceptCode,
				difficulty: chunk.difficulty,
				roleRelevance: chunk.roleRelevance,
				title: chunk.title,
				content: chunk.content,
				tokenCount: chunk.tokenCount,
				sortOrder: chunk.sortOrder,
				metadata: chunk.metadata,
			};
		});

		for (
			let offset = 0;
			offset < chunkRows.length;
			offset += CHUNK_BATCH_SIZE
		) {
			const batch = chunkRows.slice(offset, offset + CHUNK_BATCH_SIZE);
			await tx
				.insert(roleKnowledgeChunks)
				.values(batch)
				.onConflictDoUpdate({
					target: [
						roleKnowledgeChunks.packId,
						roleKnowledgeChunks.externalCode,
					],
					set: {
						skillNodeId: sql`excluded.skill_node_id`,
						sectionType: sql`excluded.section_type`,
						skillCode: sql`excluded.skill_code`,
						conceptCode: sql`excluded.concept_code`,
						difficulty: sql`excluded.difficulty`,
						roleRelevance: sql`excluded.role_relevance`,
						title: sql`excluded.title`,
						content: sql`excluded.content`,
						tokenCount: sql`excluded.token_count`,
						sortOrder: sql`excluded.sort_order`,
						metadata: sql`excluded.metadata`,
						updatedAt: sql`now()`,
					},
				});
		}

		return {
			careerTrackId,
			careerTrackSlug: trackSlug,
			careerTrackName: parsed.trackName,
			packId,
			packVersion: parsed.version,
			packExternalId: parsed.packExternalId,
			ragIndexRef,
			skillsUpserted: upsertedSkills.length,
			topicsUpserted: upsertedTopics.length,
			conceptsUpserted: upsertedConcepts.length,
			chunksUpserted: chunkRows.length,
			totalChunkTokens: parsed.stats.totalTokens,
			chunksBySectionType: parsed.stats.bySectionType,
		};
	});
}

export async function ingestRoleKnowledgePackMarkdown(
	rawMarkdown: string,
	options: IngestRkpOptions,
): Promise<IngestRkpResult> {
	const parsed = parseRoleKnowledgePackMarkdown(rawMarkdown);
	return ingestParsedRoleKnowledgePack(parsed, options);
}
