import {
	and,
	asc,
	count,
	desc,
	eq,
	exists,
	ilike,
	inArray,
	isNotNull,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type CareerTrack,
	type CareerTrackAssessmentAreaJson,
	careerTrackMetadataJsonSchema,
	careerTracks,
	type RoleKnowledgePack,
	roleKnowledgePacks,
	type SkillNode,
	skillNodes,
} from "../../db/schema/career-track.js";
import { questMissions } from "../../db/schema/quest-mission.js";
import { scoreLedger } from "../../db/schema/scoring.js";
import { AppError } from "../../utils/app-error.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { type DbOrTx, recordAuditLog } from "../audit-log/audit-log.service.js";
import type {
	CreateCareerTrackInput,
	CreatePackInput,
	CreateSkillNodeInput,
	ListCareerTracksQuery,
	ListPacksQuery,
	UpdateCareerTrackInput,
	UpdatePackInput,
	UpdateSkillNodeInput,
} from "./career-track.validation.js";

export interface SkillNodeTreeItem extends SkillNode {
	children: SkillNodeTreeItem[];
}

export interface ActivePackSummary {
	id: RoleKnowledgePack["id"];
	version: RoleKnowledgePack["version"];
	status: RoleKnowledgePack["status"];
	publishedAt: RoleKnowledgePack["publishedAt"];
}

export interface ActivePackDetail extends ActivePackSummary {
	scoringGuide: RoleKnowledgePack["scoringGuide"];
	skillWeights: RoleKnowledgePack["skillWeights"];
	mustHaveSkillIds: RoleKnowledgePack["mustHaveSkillIds"];
}

export interface CareerTrackNodeCounts {
	skills: number;
	topics: number;
	concepts: number;
	requiredCheckpoints: number;
}

export interface CareerTrackListItem extends CareerTrack {
	title: CareerTrack["name"];
	shortDescription: string | null;
	assessmentHeadline: string;
	hasActivePack: boolean;
	activePack: ActivePackSummary | null;
	counts: CareerTrackNodeCounts;
}

export interface ListCareerTracksResult {
	items: CareerTrackListItem[];
	meta: PaginationMeta;
}

export interface CareerTrackDetailResult {
	careerTrack: CareerTrack;
	title: CareerTrack["name"];
	icon: CareerTrack["icon"];
	level: CareerTrack["level"];
	shortDescription: string | null;
	overview: string;
	responsibilities: string[];
	technicalSkills: string[];
	assessmentHeadline: string;
	assessmentAreas: CareerTrackAssessmentAreaJson[];
	activePack: ActivePackDetail | null;
	skillTree: SkillNodeTreeItem[];
}

export interface RoleKnowledgePackListItem extends RoleKnowledgePack {
	isActiveOnTrack: boolean;
}

export interface ListPacksResult {
	items: RoleKnowledgePackListItem[];
	meta: PaginationMeta;
}

export interface UpdatePackResult {
	pack: RoleKnowledgePack;
	isActiveOnTrack: boolean;
}

export interface ActiveTrackWithPack {
	careerTrack: CareerTrack;
	activePack: RoleKnowledgePack;
}

const ALLOWED_PACK_STATUS_TRANSITIONS: Record<
	RoleKnowledgePack["status"],
	readonly RoleKnowledgePack["status"][]
> = {
	draft: ["reviewed", "approved", "archived"],
	reviewed: ["draft", "approved", "archived"],
	approved: ["archived"],
	archived: [],
};

interface PgUniqueError {
	code?: string;
	constraint?: string;
	cause?: {
		code?: string;
		constraint?: string;
	};
}

function getUniqueConstraintError(err: unknown): {
	isUnique: boolean;
	constraint?: string;
} {
	if (typeof err !== "object" || err === null) {
		return { isUnique: false };
	}
	const pgErr = err as PgUniqueError;
	const code = pgErr.code ?? pgErr.cause?.code;
	const constraint = pgErr.constraint ?? pgErr.cause?.constraint;
	return { isUnique: code === "23505", constraint };
}

const UUID_REGEX =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
	return UUID_REGEX.test(value);
}

function escapeIlikePattern(raw: string): string {
	return raw.replace(/[\\%_]/g, "\\$&");
}

export function deriveTrackAssessmentAreas(
	track: CareerTrack,
	skillTree: readonly SkillNodeTreeItem[],
): {
	assessmentHeadline: string;
	assessmentAreas: CareerTrackAssessmentAreaJson[];
} {
	const parsedMeta = careerTrackMetadataJsonSchema.parse(track.metadata ?? {});
	const assessmentHeadline =
		parsedMeta.assessmentHeadline ?? `Check your ${track.name} skills`;

	const rootSkills = skillTree.filter((node) => node.nodeType === "skill");
	const rootSkillByKey = new Map<string, SkillNodeTreeItem>();
	for (const root of rootSkills) {
		rootSkillByKey.set(root.slug, root);
		if (root.assessmentAreaKey) {
			rootSkillByKey.set(root.assessmentAreaKey, root);
		}
	}

	if (parsedMeta.assessmentAreas && parsedMeta.assessmentAreas.length > 0) {
		const normalizedAreas: CareerTrackAssessmentAreaJson[] =
			parsedMeta.assessmentAreas.map((area) => {
				if (area.skillNodeId) {
					return area;
				}
				const matchedRoot = rootSkillByKey.get(area.id);
				return matchedRoot ? { ...area, skillNodeId: matchedRoot.id } : area;
			});
		return {
			assessmentHeadline,
			assessmentAreas: normalizedAreas,
		};
	}

	const derivedAreas: CareerTrackAssessmentAreaJson[] = rootSkills
		.slice(0, 6)
		.map((node) => ({
			id: node.assessmentAreaKey ?? node.slug,
			skillNodeId: node.id,
			title: node.name,
			description:
				node.description ??
				`Core concepts and practical skills in ${node.name}.`,
			icon: node.icon ?? "code",
		}));

	return {
		assessmentHeadline,
		assessmentAreas: derivedAreas,
	};
}

export function buildSkillTree(nodes: SkillNode[]): SkillNodeTreeItem[] {
	const nodeMap = new Map<string, SkillNodeTreeItem>();
	for (const node of nodes) {
		nodeMap.set(node.id, { ...node, children: [] });
	}

	const roots: SkillNodeTreeItem[] = [];
	for (const node of nodes) {
		const item = nodeMap.get(node.id);
		if (!item) {
			continue;
		}
		if (node.parentId) {
			const parent = nodeMap.get(node.parentId);
			if (parent) {
				parent.children.push(item);
				continue;
			}
		}
		roots.push(item);
	}

	return roots;
}

export async function getTrackSkillTree(
	careerTrackId: string,
): Promise<SkillNodeTreeItem[]> {
	const db = getDb();
	const nodes = await db
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.careerTrackId, careerTrackId))
		.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name));

	return buildSkillTree(nodes);
}

export async function listCareerTracks(
	query: ListCareerTracksQuery,
	isAdmin: boolean,
): Promise<ListCareerTracksResult> {
	const effectiveSearch = (query.search || query.q || "").trim();

	if (query.requireQuery && effectiveSearch.length === 0) {
		return {
			items: [],
			meta: { page: query.page, limit: query.limit, total: 0 },
		};
	}

	const db = getDb();
	const conditions: SQL[] = [];

	if (!isAdmin || !query.includeInactive) {
		conditions.push(eq(careerTracks.isActive, true));
	}

	if (query.selectableOnly) {
		conditions.push(isNotNull(careerTracks.activePackId));
		conditions.push(
			exists(
				db
					.select({ one: sql`1` })
					.from(roleKnowledgePacks)
					.where(
						and(
							eq(roleKnowledgePacks.id, careerTracks.activePackId),
							eq(roleKnowledgePacks.status, "approved"),
						),
					),
			),
		);
	}

	if (query.category) {
		conditions.push(
			ilike(careerTracks.category, escapeIlikePattern(query.category)),
		);
	}

	if (effectiveSearch.length > 0) {
		const pattern = `%${escapeIlikePattern(effectiveSearch)}%`;
		const searchCondition = or(
			ilike(careerTracks.name, pattern),
			ilike(careerTracks.category, pattern),
			ilike(careerTracks.slug, pattern),
			ilike(careerTracks.description, pattern),
		);
		if (searchCondition) {
			conditions.push(searchCondition);
		}
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, tracks] = await Promise.all([
		db.select({ total: count() }).from(careerTracks).where(whereClause),
		db
			.select()
			.from(careerTracks)
			.where(whereClause)
			.orderBy(asc(careerTracks.category), desc(careerTracks.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;

	if (tracks.length === 0) {
		return {
			items: [],
			meta: { page: query.page, limit: query.limit, total },
		};
	}

	const trackIds = tracks.map((track) => track.id);
	const activePackIds = tracks
		.map((track) => track.activePackId)
		.filter((id): id is string => id !== null);

	const [packRows, nodeRows] = await Promise.all([
		activePackIds.length > 0
			? db
					.select({
						id: roleKnowledgePacks.id,
						version: roleKnowledgePacks.version,
						status: roleKnowledgePacks.status,
						publishedAt: roleKnowledgePacks.publishedAt,
					})
					.from(roleKnowledgePacks)
					.where(inArray(roleKnowledgePacks.id, activePackIds))
			: Promise.resolve([]),
		db
			.select({
				careerTrackId: skillNodes.careerTrackId,
				nodeType: skillNodes.nodeType,
				isCheckpointRequired: skillNodes.isCheckpointRequired,
			})
			.from(skillNodes)
			.where(inArray(skillNodes.careerTrackId, trackIds)),
	]);

	const packById = new Map<string, ActivePackSummary>(
		packRows.map((pack) => [pack.id, pack]),
	);

	const countsByTrackId = new Map<string, CareerTrackNodeCounts>();
	for (const trackId of trackIds) {
		countsByTrackId.set(trackId, {
			skills: 0,
			topics: 0,
			concepts: 0,
			requiredCheckpoints: 0,
		});
	}

	for (const node of nodeRows) {
		const bucket = countsByTrackId.get(node.careerTrackId);
		if (!bucket) {
			continue;
		}
		if (node.nodeType === "skill") {
			bucket.skills += 1;
		} else if (node.nodeType === "topic") {
			bucket.topics += 1;
			if (node.isCheckpointRequired) {
				bucket.requiredCheckpoints += 1;
			}
		} else if (node.nodeType === "concept") {
			bucket.concepts += 1;
		}
	}

	const items: CareerTrackListItem[] = tracks.map((track) => {
		const parsedMeta = careerTrackMetadataJsonSchema.parse(
			track.metadata ?? {},
		);
		const activePack = track.activePackId
			? (packById.get(track.activePackId) ?? null)
			: null;

		return {
			...track,
			title: track.name,
			shortDescription: parsedMeta.shortDescription ?? null,
			assessmentHeadline:
				parsedMeta.assessmentHeadline ?? `Check your ${track.name} skills`,
			hasActivePack: activePack !== null && activePack.status === "approved",
			activePack,
			counts: countsByTrackId.get(track.id) ?? {
				skills: 0,
				topics: 0,
				concepts: 0,
				requiredCheckpoints: 0,
			},
		};
	});

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

export async function getCareerTrackById(
	idOrSlug: string,
	isAdmin: boolean,
): Promise<CareerTrackDetailResult> {
	const db = getDb();
	const lookupCondition = isUuid(idOrSlug)
		? eq(careerTracks.id, idOrSlug)
		: eq(careerTracks.slug, idOrSlug.toLowerCase());

	const rows = await db
		.select()
		.from(careerTracks)
		.where(lookupCondition)
		.limit(1);

	const track = rows[0];
	if (!track || (!track.isActive && !isAdmin)) {
		throw new AppError(
			404,
			"CAREER_TRACK_NOT_FOUND",
			"Career track not found.",
		);
	}

	const [skillTree, packRows] = await Promise.all([
		getTrackSkillTree(track.id),
		track.activePackId
			? db
					.select({
						id: roleKnowledgePacks.id,
						version: roleKnowledgePacks.version,
						status: roleKnowledgePacks.status,
						scoringGuide: roleKnowledgePacks.scoringGuide,
						skillWeights: roleKnowledgePacks.skillWeights,
						mustHaveSkillIds: roleKnowledgePacks.mustHaveSkillIds,
						publishedAt: roleKnowledgePacks.publishedAt,
					})
					.from(roleKnowledgePacks)
					.where(eq(roleKnowledgePacks.id, track.activePackId))
					.limit(1)
			: Promise.resolve([]),
	]);

	const parsedMeta = careerTrackMetadataJsonSchema.parse(track.metadata ?? {});
	const { assessmentHeadline, assessmentAreas } = deriveTrackAssessmentAreas(
		track,
		skillTree,
	);

	return {
		careerTrack: track,
		title: track.name,
		icon: track.icon,
		level: track.level,
		shortDescription: parsedMeta.shortDescription ?? null,
		overview: parsedMeta.overview ?? track.description,
		responsibilities: parsedMeta.responsibilities ?? [],
		technicalSkills: parsedMeta.technicalSkills ?? [],
		assessmentHeadline,
		assessmentAreas,
		activePack: packRows[0] ?? null,
		skillTree,
	};
}

export async function createCareerTrack(
	actorUserId: string,
	input: CreateCareerTrackInput,
): Promise<CareerTrack> {
	const db = getDb();
	const compatibleTrackIds = Array.from(new Set(input.compatibleTrackIds));

	try {
		return await db.transaction(async (tx) => {
			if (compatibleTrackIds.length > 0) {
				const found = await tx
					.select({ id: careerTracks.id })
					.from(careerTracks)
					.where(inArray(careerTracks.id, compatibleTrackIds));

				if (found.length !== compatibleTrackIds.length) {
					throw new AppError(
						404,
						"COMPATIBLE_TRACK_NOT_FOUND",
						"One or more compatible Career Tracks do not exist.",
					);
				}
			}

			const inserted = await tx
				.insert(careerTracks)
				.values({
					name: input.name,
					slug: input.slug,
					category: input.category,
					description: input.description,
					icon: input.icon,
					level: input.level,
					metadata: careerTrackMetadataJsonSchema.parse(input.metadata ?? {}),
					compatibleTrackIds,
					isActive: input.isActive,
				})
				.returning();

			const created = inserted[0];
			if (!created) {
				throw new AppError(
					500,
					"CAREER_TRACK_CREATE_FAILED",
					"Failed to create Career Track.",
				);
			}

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId,
					targetType: "career_track",
					targetId: created.id,
					action: "career_track.created",
					metadata: {
						slug: created.slug,
						category: created.category,
						isActive: created.isActive,
					},
				},
				tx,
			);

			return created;
		});
	} catch (error) {
		const unique = getUniqueConstraintError(error);
		if (unique.isUnique && unique.constraint === "career_tracks_slug_unique") {
			throw new AppError(
				409,
				"CAREER_TRACK_SLUG_EXISTS",
				"A Career Track with this slug already exists.",
			);
		}
		throw error;
	}
}

export async function updateCareerTrack(
	actorUserId: string,
	id: string,
	input: UpdateCareerTrackInput,
): Promise<CareerTrack> {
	const db = getDb();

	try {
		return await db.transaction(async (tx) => {
			const existingRows = await tx
				.select()
				.from(careerTracks)
				.where(eq(careerTracks.id, id))
				.limit(1);

			if (!existingRows[0]) {
				throw new AppError(
					404,
					"CAREER_TRACK_NOT_FOUND",
					"Career track not found.",
				);
			}

			const updateValues: Partial<typeof careerTracks.$inferInsert> = {};

			if (input.name !== undefined) {
				updateValues.name = input.name;
			}
			if (input.slug !== undefined) {
				updateValues.slug = input.slug;
			}
			if (input.category !== undefined) {
				updateValues.category = input.category;
			}
			if (input.description !== undefined) {
				updateValues.description = input.description;
			}
			if (input.icon !== undefined) {
				updateValues.icon = input.icon;
			}
			if (input.level !== undefined) {
				updateValues.level = input.level;
			}
			if (input.metadata !== undefined) {
				updateValues.metadata = careerTrackMetadataJsonSchema.parse(
					input.metadata,
				);
			}
			if (input.isActive !== undefined) {
				updateValues.isActive = input.isActive;
			}
			if (input.compatibleTrackIds !== undefined) {
				const uniqueCompatibleIds = Array.from(
					new Set(input.compatibleTrackIds),
				);
				if (uniqueCompatibleIds.includes(id)) {
					throw new AppError(
						422,
						"INVALID_COMPATIBLE_TRACK",
						"A Career Track cannot list itself as a compatible track.",
					);
				}
				if (uniqueCompatibleIds.length > 0) {
					const found = await tx
						.select({ id: careerTracks.id })
						.from(careerTracks)
						.where(inArray(careerTracks.id, uniqueCompatibleIds));

					if (found.length !== uniqueCompatibleIds.length) {
						throw new AppError(
							404,
							"COMPATIBLE_TRACK_NOT_FOUND",
							"One or more compatible Career Tracks do not exist.",
						);
					}
				}
				updateValues.compatibleTrackIds = uniqueCompatibleIds;
			}

			const updatedRows = await tx
				.update(careerTracks)
				.set(updateValues)
				.where(eq(careerTracks.id, id))
				.returning();

			const updated = updatedRows[0];
			if (!updated) {
				throw new AppError(
					500,
					"CAREER_TRACK_UPDATE_FAILED",
					"Failed to update Career Track.",
				);
			}

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId,
					targetType: "career_track",
					targetId: updated.id,
					action: "career_track.updated",
					metadata: {
						updatedFields: Object.keys(updateValues),
					},
				},
				tx,
			);

			return updated;
		});
	} catch (error) {
		const unique = getUniqueConstraintError(error);
		if (unique.isUnique && unique.constraint === "career_tracks_slug_unique") {
			throw new AppError(
				409,
				"CAREER_TRACK_SLUG_EXISTS",
				"A Career Track with this slug already exists.",
			);
		}
		throw error;
	}
}

export async function createSkillNode(
	actorUserId: string,
	trackId: string,
	input: CreateSkillNodeInput,
): Promise<SkillNode> {
	const db = getDb();

	try {
		return await db.transaction(async (tx) => {
			const trackRows = await tx
				.select({ id: careerTracks.id })
				.from(careerTracks)
				.where(eq(careerTracks.id, trackId))
				.limit(1);

			if (!trackRows[0]) {
				throw new AppError(
					404,
					"CAREER_TRACK_NOT_FOUND",
					"Career track not found.",
				);
			}

			const parentId = input.parentId ?? null;

			if (parentId) {
				const parentRows = await tx
					.select({ id: skillNodes.id, nodeType: skillNodes.nodeType })
					.from(skillNodes)
					.where(
						and(
							eq(skillNodes.id, parentId),
							eq(skillNodes.careerTrackId, trackId),
						),
					)
					.limit(1);

				const parent = parentRows[0];
				if (!parent) {
					throw new AppError(
						404,
						"PARENT_SKILL_NODE_NOT_FOUND",
						"Parent skill node not found in this Career Track.",
					);
				}

				const expectedParentType =
					input.nodeType === "topic" ? "skill" : "topic";
				if (parent.nodeType !== expectedParentType) {
					throw new AppError(
						400,
						"INVALID_SKILL_HIERARCHY",
						`A "${input.nodeType}" node must belong to a "${expectedParentType}" parent node.`,
					);
				}
			}

			const inserted = await tx
				.insert(skillNodes)
				.values({
					careerTrackId: trackId,
					parentId,
					nodeType: input.nodeType,
					slug: input.slug,
					name: input.name,
					description: input.description ?? null,
					icon: input.icon ?? null,
					assessmentAreaKey: input.assessmentAreaKey ?? null,
					sortOrder: input.sortOrder,
					isMustHave: input.isMustHave,
					isCheckpointRequired: input.isCheckpointRequired,
					weight: input.weight.toFixed(2),
				})
				.returning();

			const created = inserted[0];
			if (!created) {
				throw new AppError(
					500,
					"SKILL_NODE_CREATE_FAILED",
					"Failed to create skill node.",
				);
			}

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId,
					targetType: "skill_node",
					targetId: created.id,
					action: "skill_node.created",
					metadata: {
						careerTrackId: trackId,
						nodeType: created.nodeType,
						parentId: created.parentId,
						slug: created.slug,
					},
				},
				tx,
			);

			return created;
		});
	} catch (error) {
		const unique = getUniqueConstraintError(error);
		if (
			unique.isUnique &&
			unique.constraint === "skill_nodes_track_parent_slug_unique"
		) {
			throw new AppError(
				409,
				"SKILL_NODE_SLUG_EXISTS",
				"A sibling skill node with this slug already exists.",
			);
		}
		throw error;
	}
}

async function assertSkillIdsBelongToTrack(
	dbOrTx: DbOrTx,
	trackId: string,
	skillWeights?: Record<string, number>,
	mustHaveSkillIds?: string[],
): Promise<void> {
	const referencedIds = new Set<string>();
	if (skillWeights) {
		for (const skillId of Object.keys(skillWeights)) {
			referencedIds.add(skillId);
		}
	}
	if (mustHaveSkillIds) {
		for (const skillId of mustHaveSkillIds) {
			referencedIds.add(skillId);
		}
	}

	const idsToCheck = Array.from(referencedIds);
	if (idsToCheck.length === 0) {
		return;
	}

	const found = await dbOrTx
		.select({ id: skillNodes.id })
		.from(skillNodes)
		.where(
			and(
				eq(skillNodes.careerTrackId, trackId),
				eq(skillNodes.nodeType, "skill"),
				inArray(skillNodes.id, idsToCheck),
			),
		);

	if (found.length !== idsToCheck.length) {
		throw new AppError(
			400,
			"INVALID_SKILL_REFERENCE",
			"All skillWeights keys and mustHaveSkillIds must reference existing root 'skill' nodes in this Career Track.",
		);
	}
}

export async function getActiveTrackWithPackByIdOrSlug(input: {
	careerTrackId?: string;
	careerTrackSlug?: string;
}): Promise<ActiveTrackWithPack> {
	const db = getDb();
	const lookupCondition = input.careerTrackId
		? eq(careerTracks.id, input.careerTrackId)
		: input.careerTrackSlug
			? eq(careerTracks.slug, input.careerTrackSlug.toLowerCase())
			: null;

	if (!lookupCondition) {
		throw new AppError(
			422,
			"VALIDATION_ERROR",
			"Provide either careerTrackId or careerTrackSlug.",
		);
	}

	const trackRows = await db
		.select()
		.from(careerTracks)
		.where(and(lookupCondition, eq(careerTracks.isActive, true)))
		.limit(1);

	const careerTrack = trackRows[0];
	if (!careerTrack) {
		throw new AppError(
			404,
			"CAREER_TRACK_NOT_FOUND",
			"Active Career Track not found.",
		);
	}

	if (!careerTrack.activePackId) {
		throw new AppError(
			409,
			"CAREER_TRACK_NO_ACTIVE_PACK",
			"This Career Track does not yet have an active approved Role Knowledge Pack.",
		);
	}

	const packRows = await db
		.select()
		.from(roleKnowledgePacks)
		.where(
			and(
				eq(roleKnowledgePacks.id, careerTrack.activePackId),
				eq(roleKnowledgePacks.status, "approved"),
			),
		)
		.limit(1);

	const activePack = packRows[0];
	if (!activePack) {
		throw new AppError(
			409,
			"CAREER_TRACK_NO_ACTIVE_PACK",
			"This Career Track does not yet have an active approved Role Knowledge Pack.",
		);
	}

	return { careerTrack, activePack };
}

export async function getActiveTrackWithPack(
	careerTrackId: string,
): Promise<ActiveTrackWithPack> {
	return getActiveTrackWithPackByIdOrSlug({ careerTrackId });
}

export async function getRequiredCheckpointTopics(
	careerTrackId: string,
): Promise<SkillNode[]> {
	const db = getDb();
	return db
		.select()
		.from(skillNodes)
		.where(
			and(
				eq(skillNodes.careerTrackId, careerTrackId),
				eq(skillNodes.nodeType, "topic"),
				eq(skillNodes.isCheckpointRequired, true),
			),
		)
		.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name));
}

export async function updateSkillNode(
	actorUserId: string,
	trackId: string,
	nodeId: string,
	input: UpdateSkillNodeInput,
): Promise<SkillNode> {
	const db = getDb();

	try {
		return await db.transaction(async (tx) => {
			const existingRows = await tx
				.select()
				.from(skillNodes)
				.where(
					and(eq(skillNodes.id, nodeId), eq(skillNodes.careerTrackId, trackId)),
				)
				.limit(1);

			const existing = existingRows[0];
			if (!existing) {
				throw new AppError(
					404,
					"SKILL_NODE_NOT_FOUND",
					"Skill node not found in this Career Track.",
				);
			}

			if (
				input.isCheckpointRequired === true &&
				existing.nodeType !== "topic"
			) {
				throw new AppError(
					400,
					"CHECKPOINT_ONLY_ON_TOPIC",
					"Only topic (chapter) nodes can require a Chapter Checkpoint.",
				);
			}

			const updateValues: Partial<typeof skillNodes.$inferInsert> = {};
			if (input.slug !== undefined) {
				updateValues.slug = input.slug;
			}
			if (input.name !== undefined) {
				updateValues.name = input.name;
			}
			if (input.description !== undefined) {
				updateValues.description = input.description;
			}
			if (input.icon !== undefined) {
				updateValues.icon = input.icon;
			}
			if (input.assessmentAreaKey !== undefined) {
				updateValues.assessmentAreaKey = input.assessmentAreaKey;
			}
			if (input.sortOrder !== undefined) {
				updateValues.sortOrder = input.sortOrder;
			}
			if (input.isMustHave !== undefined) {
				updateValues.isMustHave = input.isMustHave;
			}
			if (input.isCheckpointRequired !== undefined) {
				updateValues.isCheckpointRequired = input.isCheckpointRequired;
			}
			if (input.weight !== undefined) {
				updateValues.weight = input.weight.toFixed(2);
			}

			const updatedRows = await tx
				.update(skillNodes)
				.set(updateValues)
				.where(
					and(eq(skillNodes.id, nodeId), eq(skillNodes.careerTrackId, trackId)),
				)
				.returning();

			const updated = updatedRows[0];
			if (!updated) {
				throw new AppError(
					500,
					"SKILL_NODE_UPDATE_FAILED",
					"Failed to update skill node.",
				);
			}

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId,
					targetType: "skill_node",
					targetId: updated.id,
					action: "skill_node.updated",
					metadata: {
						careerTrackId: trackId,
						updatedFields: Object.keys(updateValues),
					},
				},
				tx,
			);

			return updated;
		});
	} catch (error) {
		const unique = getUniqueConstraintError(error);
		if (
			unique.isUnique &&
			unique.constraint === "skill_nodes_track_parent_slug_unique"
		) {
			throw new AppError(
				409,
				"SKILL_NODE_SLUG_EXISTS",
				"A sibling skill node with this slug already exists.",
			);
		}
		throw error;
	}
}

export async function deleteSkillNode(
	actorUserId: string,
	trackId: string,
	nodeId: string,
): Promise<void> {
	const db = getDb();

	await db.transaction(async (tx) => {
		const trackNodes = await tx
			.select({
				id: skillNodes.id,
				parentId: skillNodes.parentId,
				nodeType: skillNodes.nodeType,
				slug: skillNodes.slug,
			})
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, trackId));

		const target = trackNodes.find((node) => node.id === nodeId);
		if (!target) {
			throw new AppError(
				404,
				"SKILL_NODE_NOT_FOUND",
				"Skill node not found in this Career Track.",
			);
		}

		// Collect the target node and all of its descendants
		const childrenByParent = new Map<string, string[]>();
		for (const node of trackNodes) {
			if (!node.parentId) {
				continue;
			}
			const list = childrenByParent.get(node.parentId) ?? [];
			list.push(node.id);
			childrenByParent.set(node.parentId, list);
		}

		const subtreeIds: string[] = [];
		const queue: string[] = [target.id];
		while (queue.length > 0) {
			const current = queue.shift();
			if (!current) {
				continue;
			}
			subtreeIds.push(current);
			const kids = childrenByParent.get(current);
			if (kids) {
				queue.push(...kids);
			}
		}

		const subtreeIdSet = new Set(subtreeIds);

		const [ledgerRef, missionRef, packRows] = await Promise.all([
			tx
				.select({ id: scoreLedger.id })
				.from(scoreLedger)
				.where(inArray(scoreLedger.skillNodeId, subtreeIds))
				.limit(1),
			tx
				.select({ id: questMissions.id })
				.from(questMissions)
				.where(inArray(questMissions.skillNodeId, subtreeIds))
				.limit(1),
			tx
				.select({
					id: roleKnowledgePacks.id,
					skillWeights: roleKnowledgePacks.skillWeights,
					mustHaveSkillIds: roleKnowledgePacks.mustHaveSkillIds,
				})
				.from(roleKnowledgePacks)
				.where(eq(roleKnowledgePacks.careerTrackId, trackId)),
		]);

		const referencedByPack = packRows.some(
			(pack) =>
				pack.mustHaveSkillIds.some((id) => subtreeIdSet.has(id)) ||
				Object.keys(pack.skillWeights).some((id) => subtreeIdSet.has(id)),
		);

		if (ledgerRef[0] || missionRef[0] || referencedByPack) {
			throw new AppError(
				409,
				"SKILL_NODE_IN_USE",
				"Cannot delete this skill node because it (or a child node) is referenced by assessments, missions, or Role Knowledge Packs.",
			);
		}

		await tx
			.delete(skillNodes)
			.where(
				and(
					eq(skillNodes.id, target.id),
					eq(skillNodes.careerTrackId, trackId),
				),
			);

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId,
				targetType: "skill_node",
				targetId: target.id,
				action: "skill_node.deleted",
				metadata: {
					careerTrackId: trackId,
					nodeType: target.nodeType,
					slug: target.slug,
					deletedSubtreeCount: subtreeIds.length,
				},
			},
			tx,
		);
	});
}

export async function listPacks(
	trackId: string,
	query: ListPacksQuery,
): Promise<ListPacksResult> {
	const db = getDb();

	const trackRows = await db
		.select({ id: careerTracks.id, activePackId: careerTracks.activePackId })
		.from(careerTracks)
		.where(eq(careerTracks.id, trackId))
		.limit(1);

	const track = trackRows[0];
	if (!track) {
		throw new AppError(
			404,
			"CAREER_TRACK_NOT_FOUND",
			"Career track not found.",
		);
	}

	const conditions: SQL[] = [eq(roleKnowledgePacks.careerTrackId, trackId)];
	if (query.status) {
		conditions.push(eq(roleKnowledgePacks.status, query.status));
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(roleKnowledgePacks).where(whereClause),
		db
			.select()
			.from(roleKnowledgePacks)
			.where(whereClause)
			.orderBy(desc(roleKnowledgePacks.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;
	const items: RoleKnowledgePackListItem[] = rows.map((pack) => ({
		...pack,
		isActiveOnTrack: track.activePackId === pack.id,
	}));

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

export async function createPack(
	actorUserId: string,
	trackId: string,
	input: CreatePackInput,
): Promise<RoleKnowledgePack> {
	const db = getDb();
	const uniqueMustHaveIds = Array.from(new Set(input.mustHaveSkillIds));

	try {
		return await db.transaction(async (tx) => {
			const trackRows = await tx
				.select({ id: careerTracks.id })
				.from(careerTracks)
				.where(eq(careerTracks.id, trackId))
				.limit(1);

			if (!trackRows[0]) {
				throw new AppError(
					404,
					"CAREER_TRACK_NOT_FOUND",
					"Career track not found.",
				);
			}

			await assertSkillIdsBelongToTrack(
				tx,
				trackId,
				input.skillWeights,
				uniqueMustHaveIds,
			);

			const inserted = await tx
				.insert(roleKnowledgePacks)
				.values({
					careerTrackId: trackId,
					version: input.version,
					status: "draft",
					ragIndexRef: input.ragIndexRef ?? null,
					scoringGuide: input.scoringGuide,
					skillWeights: input.skillWeights,
					mustHaveSkillIds: uniqueMustHaveIds,
					provenance: input.provenance,
				})
				.returning();

			const created = inserted[0];
			if (!created) {
				throw new AppError(
					500,
					"PACK_CREATE_FAILED",
					"Failed to create Role Knowledge Pack.",
				);
			}

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId,
					targetType: "role_knowledge_pack",
					targetId: created.id,
					action: "role_knowledge_pack.created",
					metadata: {
						careerTrackId: trackId,
						version: created.version,
						status: created.status,
					},
				},
				tx,
			);

			return created;
		});
	} catch (error) {
		const unique = getUniqueConstraintError(error);
		if (
			unique.isUnique &&
			unique.constraint === "role_knowledge_packs_track_version_unique"
		) {
			throw new AppError(
				409,
				"PACK_VERSION_EXISTS",
				`Role Knowledge Pack version "${input.version}" already exists for this Career Track.`,
			);
		}
		throw error;
	}
}

export async function updatePack(
	actorUserId: string,
	trackId: string,
	packId: string,
	input: UpdatePackInput,
): Promise<UpdatePackResult> {
	const db = getDb();

	return db.transaction(async (tx) => {
		const [trackRows, packRows] = await Promise.all([
			tx
				.select({
					id: careerTracks.id,
					activePackId: careerTracks.activePackId,
				})
				.from(careerTracks)
				.where(eq(careerTracks.id, trackId))
				.limit(1),
			tx
				.select()
				.from(roleKnowledgePacks)
				.where(
					and(
						eq(roleKnowledgePacks.id, packId),
						eq(roleKnowledgePacks.careerTrackId, trackId),
					),
				)
				.limit(1),
		]);

		const track = trackRows[0];
		if (!track) {
			throw new AppError(
				404,
				"CAREER_TRACK_NOT_FOUND",
				"Career track not found.",
			);
		}

		const existing = packRows[0];
		if (!existing) {
			throw new AppError(
				404,
				"PACK_NOT_FOUND",
				"Role Knowledge Pack not found for this Career Track.",
			);
		}

		const hasContentUpdate =
			input.ragIndexRef !== undefined ||
			input.scoringGuide !== undefined ||
			input.skillWeights !== undefined ||
			input.mustHaveSkillIds !== undefined ||
			input.provenance !== undefined;

		if (
			hasContentUpdate &&
			(existing.status === "approved" || existing.status === "archived")
		) {
			throw new AppError(
				409,
				"PACK_IMMUTABLE",
				"Approved or archived Role Knowledge Packs cannot be modified. Create a new version instead.",
			);
		}

		const nextStatus = input.status ?? existing.status;

		if (nextStatus !== existing.status) {
			const allowed = ALLOWED_PACK_STATUS_TRANSITIONS[existing.status];
			if (!allowed.includes(nextStatus)) {
				throw new AppError(
					400,
					"INVALID_PACK_STATUS_TRANSITION",
					`Cannot transition Role Knowledge Pack from "${existing.status}" to "${nextStatus}".`,
				);
			}
		}

		if (nextStatus === "archived" && track.activePackId === existing.id) {
			throw new AppError(
				409,
				"CANNOT_ARCHIVE_ACTIVE_PACK",
				"Cannot archive the currently active Role Knowledge Pack. Activate another approved version first.",
			);
		}

		if (input.activate === true && nextStatus !== "approved") {
			throw new AppError(
				400,
				"PACK_MUST_BE_APPROVED_TO_ACTIVATE",
				"A Role Knowledge Pack must be in 'approved' status before it can be activated.",
			);
		}

		const uniqueMustHaveIds =
			input.mustHaveSkillIds !== undefined
				? Array.from(new Set(input.mustHaveSkillIds))
				: undefined;

		if (input.skillWeights !== undefined || uniqueMustHaveIds !== undefined) {
			await assertSkillIdsBelongToTrack(
				tx,
				trackId,
				input.skillWeights,
				uniqueMustHaveIds,
			);
		}

		const updateValues: Partial<typeof roleKnowledgePacks.$inferInsert> = {};
		if (input.ragIndexRef !== undefined) {
			updateValues.ragIndexRef = input.ragIndexRef;
		}
		if (input.scoringGuide !== undefined) {
			updateValues.scoringGuide = input.scoringGuide;
		}
		if (input.skillWeights !== undefined) {
			updateValues.skillWeights = input.skillWeights;
		}
		if (uniqueMustHaveIds !== undefined) {
			updateValues.mustHaveSkillIds = uniqueMustHaveIds;
		}
		if (input.provenance !== undefined) {
			updateValues.provenance = input.provenance;
		}
		if (nextStatus !== existing.status) {
			updateValues.status = nextStatus;
		}
		if (nextStatus === "approved") {
			if (!existing.approvedBy) {
				updateValues.approvedBy = actorUserId;
			}
			if (!existing.publishedAt) {
				updateValues.publishedAt = new Date();
			}
		}

		let updatedPack = existing;
		if (Object.keys(updateValues).length > 0) {
			const updatedRows = await tx
				.update(roleKnowledgePacks)
				.set(updateValues)
				.where(eq(roleKnowledgePacks.id, existing.id))
				.returning();

			const updated = updatedRows[0];
			if (!updated) {
				throw new AppError(
					500,
					"PACK_UPDATE_FAILED",
					"Failed to update Role Knowledge Pack.",
				);
			}
			updatedPack = updated;
		}

		const activated = input.activate === true;
		if (activated) {
			await tx
				.update(careerTracks)
				.set({ activePackId: updatedPack.id })
				.where(eq(careerTracks.id, trackId));
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId,
				targetType: "role_knowledge_pack",
				targetId: updatedPack.id,
				action: activated
					? "role_knowledge_pack.activated"
					: "role_knowledge_pack.updated",
				metadata: {
					careerTrackId: trackId,
					version: updatedPack.version,
					previousStatus: existing.status,
					newStatus: updatedPack.status,
					activated,
				},
			},
			tx,
		);

		return {
			pack: updatedPack,
			isActiveOnTrack: activated || track.activePackId === updatedPack.id,
		};
	});
}

export const careerTrackService = {
	buildSkillTree,
	deriveTrackAssessmentAreas,
	getTrackSkillTree,
	getActiveTrackWithPack,
	getActiveTrackWithPackByIdOrSlug,
	getRequiredCheckpointTopics,
	listCareerTracks,
	getCareerTrackById,
	createCareerTrack,
	updateCareerTrack,
	createSkillNode,
	updateSkillNode,
	deleteSkillNode,
	listPacks,
	createPack,
	updatePack,
};
