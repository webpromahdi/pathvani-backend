import { and, count, desc, eq, type SQL } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type QuestMission,
	questMissions,
} from "../../db/schema/quest-mission.js";
import { AppError } from "../../utils/app-error.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { generateCareerQuestMission } from "./career-quest-ai.service.js";
import type {
	AdminGenerateMissionBody,
	AdminListMissionsQuery,
	AdminReviewMissionBody,
} from "./career-quest.validation.js";

export async function listAdminMissions(
	query: AdminListMissionsQuery,
): Promise<{
	items: QuestMission[];
	meta: PaginationMeta;
}> {
	const db = getDb();
	const conditions: SQL[] = [];
	if (query.careerTrackId) {
		conditions.push(eq(questMissions.careerTrackId, query.careerTrackId));
	}
	if (query.missionType) {
		conditions.push(eq(questMissions.missionType, query.missionType));
	}
	if (query.reviewStatus) {
		conditions.push(eq(questMissions.reviewStatus, query.reviewStatus));
	}
	if (query.validationStatus) {
		conditions.push(eq(questMissions.validationStatus, query.validationStatus));
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, items] = await Promise.all([
		db.select({ total: count() }).from(questMissions).where(whereClause),
		db
			.select()
			.from(questMissions)
			.where(whereClause)
			.orderBy(desc(questMissions.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total: countRows[0]?.total ?? 0,
		},
	};
}

export async function reviewAdminMission(
	actorUserId: string,
	missionId: string,
	body: AdminReviewMissionBody,
): Promise<QuestMission> {
	const db = getDb();
	return db.transaction(async (tx) => {
		const rows = await tx
			.select()
			.from(questMissions)
			.where(eq(questMissions.id, missionId))
			.for("update")
			.limit(1);
		const mission = rows[0];
		if (!mission) {
			throw new AppError(404, "MISSION_NOT_FOUND", "Mission not found.");
		}

		if (
			body.reviewStatus === "approved" &&
			mission.validationStatus !== "passed"
		) {
			throw new AppError(
				422,
				"CANNOT_APPROVE_INVALID_MISSION",
				"A mission that failed automated validation cannot be approved for scoring-critical delivery.",
			);
		}

		const updatedRows = await tx
			.update(questMissions)
			.set({
				reviewStatus: body.reviewStatus,
				reviewedByUserId: actorUserId,
				reviewedAt: new Date(),
				reviewNote: body.reviewNote ?? mission.reviewNote,
			})
			.where(eq(questMissions.id, mission.id))
			.returning();

		const updated = updatedRows[0] ?? mission;

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId,
				targetType: "quest_mission",
				targetId: updated.id,
				action: "career_quest.mission_reviewed",
				metadata: {
					careerTrackId: updated.careerTrackId,
					packId: updated.packId,
					packVersion: updated.packVersion,
					missionType: updated.missionType,
					previousReviewStatus: mission.reviewStatus,
					newReviewStatus: updated.reviewStatus,
					reviewNote: body.reviewNote ?? null,
				},
			},
			tx,
		);

		return updated;
	});
}

export async function generateAdminMission(
	actorUserId: string,
	body: AdminGenerateMissionBody,
) {
	const result = await generateCareerQuestMission({
		actorUserId,
		careerTrackId: body.careerTrackId,
		skillNodeId: body.skillNodeId,
		chapterNodeId: body.chapterNodeId,
		conceptNodeId: body.conceptNodeId,
		missionType: body.missionType,
		difficulty: body.difficulty,
		challengeCount: body.challengeCount,
		forceNew: true,
		skipQuotaCheck: true,
		approveOverride: body.approveImmediately,
	});

	if (result.mission) {
		await recordAuditLog({
			category: "admin_action",
			actorUserId,
			targetType: "quest_mission",
			targetId: result.mission.id,
			action: "career_quest.admin_mission_generated",
			metadata: {
				careerTrackId: result.mission.careerTrackId,
				packId: result.mission.packId,
				packVersion: result.mission.packVersion,
				missionType: result.mission.missionType,
				reviewStatus: result.mission.reviewStatus,
			},
		});
	}

	return result;
}

export const careerQuestAdminService = {
	listAdminMissions,
	reviewAdminMission,
	generateAdminMission,
};
