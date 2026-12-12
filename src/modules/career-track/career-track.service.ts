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
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type CareerTrack,
	careerTracks,
	type RoleKnowledgePack,
	roleKnowledgePacks,
	type SkillNode,
	skillNodes,
} from "../../db/schema/career-track.js";
import { AppError } from "../../utils/app-error.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import type {
	CreateCareerTrackInput,
	CreateSkillNodeInput,
	ListCareerTracksQuery,
	UpdateCareerTrackInput,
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
	activePack: ActivePackSummary | null;
	counts: CareerTrackNodeCounts;
}

export interface ListCareerTracksResult {
	items: CareerTrackListItem[];
	meta: PaginationMeta;
}

export interface CareerTrackDetailResult {
	careerTrack: CareerTrack;
	activePack: ActivePackDetail | null;
	skillTree: SkillNodeTreeItem[];
}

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

function escapeIlikePattern(raw: string): string {
	return raw.replace(/[\\%_]/g, "\\$&");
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
	const db = getDb();
	const conditions: SQL[] = [];

	if (!isAdmin || !query.includeInactive) {
		conditions.push(eq(careerTracks.isActive, true));
	}

	if (query.category) {
		conditions.push(
			ilike(careerTracks.category, escapeIlikePattern(query.category)),
		);
	}

	if (query.search) {
		const pattern = `%${escapeIlikePattern(query.search)}%`;
		const searchCondition = or(
			ilike(careerTracks.name, pattern),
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

	const items: CareerTrackListItem[] = tracks.map((track) => ({
		...track,
		activePack: track.activePackId
			? (packById.get(track.activePackId) ?? null)
			: null,
		counts: countsByTrackId.get(track.id) ?? {
			skills: 0,
			topics: 0,
			concepts: 0,
			requiredCheckpoints: 0,
		},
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

export async function getCareerTrackById(
	id: string,
	isAdmin: boolean,
): Promise<CareerTrackDetailResult> {
	const db = getDb();
	const rows = await db
		.select()
		.from(careerTracks)
		.where(eq(careerTracks.id, id))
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

	return {
		careerTrack: track,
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

export const careerTrackService = {
	buildSkillTree,
	getTrackSkillTree,
	listCareerTracks,
	getCareerTrackById,
	createCareerTrack,
	updateCareerTrack,
	createSkillNode,
};
