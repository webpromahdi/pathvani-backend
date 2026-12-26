import "dotenv/config";
import { and, asc, eq } from "drizzle-orm";
import { closeDb, getDb } from "../index.js";
import { users } from "../schema/auth.js";
import { careerTracks, skillNodes } from "../schema/career-track.js";
import { questMissions } from "../schema/quest-mission.js";
import { careerQuestAiService } from "../../modules/career-quest/career-quest-ai.service.js";

/**
 * Career-track-agnostic, idempotent Career Quest starter mission seeder.
 * Reads approved Role Knowledge Packs & Skill Hierarchies from PostgreSQL and generates
 * starter standard missions + Chapter Checkpoints without hardcoding any Career Track content.
 *
 * Usage:
 *   npx tsx src/db/seeds/career-quest.seed.ts --track=frontend-developer --chapters=2
 */
async function seedCareerQuestStarterMissions(): Promise<void> {
	const args = process.argv.slice(2);
	const trackFlag = args
		.find((arg) => arg.startsWith("--track="))
		?.slice("--track=".length)
		.trim();
	const chaptersFlag = Number(
		args
			.find((arg) => arg.startsWith("--chapters="))
			?.slice("--chapters=".length) ?? "2",
	);
	const maxChaptersPerSkill =
		Number.isFinite(chaptersFlag) && chaptersFlag > 0
			? Math.min(chaptersFlag, 5)
			: 2;

	const db = getDb();

	const adminRows = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.role, "platform_admin"))
		.limit(1);
	const actorUserId = adminRows[0]?.id;
	if (!actorUserId) {
		throw new Error(
			"No platform_admin user found. Run foundation.seed.ts first.",
		);
	}

	const tracks = await db
		.select()
		.from(careerTracks)
		.where(
			trackFlag
				? and(eq(careerTracks.slug, trackFlag), eq(careerTracks.isActive, true))
				: eq(careerTracks.isActive, true),
		)
		.orderBy(asc(careerTracks.name));

	if (tracks.length === 0) {
		console.log("No matching active Career Tracks found.");
		return;
	}

	let createdCount = 0;
	let reusedCount = 0;

	for (const track of tracks) {
		if (!track.activePackId) {
			console.log(`Skipping ${track.slug}: no activePackId.`);
			continue;
		}
		const allNodes = await db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, track.id))
			.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name));

		const skills = allNodes
			.filter((n) => n.nodeType === "skill")
			.slice(0, trackFlag ? 5 : 2);

		for (const skill of skills) {
			const chapters = allNodes
				.filter((n) => n.nodeType === "topic" && n.parentId === skill.id)
				.slice(0, maxChaptersPerSkill);

			for (const chapter of chapters) {
				const concepts = allNodes
					.filter((n) => n.nodeType === "concept" && n.parentId === chapter.id)
					.slice(0, 2);

				for (const concept of concepts) {
					const existing = await db
						.select({ id: questMissions.id })
						.from(questMissions)
						.where(
							and(
								eq(questMissions.careerTrackId, track.id),
								eq(questMissions.conceptNodeId, concept.id),
								eq(questMissions.missionType, "standard"),
								eq(questMissions.reviewStatus, "approved"),
							),
						)
						.limit(1);

					if (existing.length > 0) {
						reusedCount += 1;
						continue;
					}

					const res = await careerQuestAiService.generateCareerQuestMission({
						actorUserId,
						careerTrackId: track.id,
						skillNodeId: skill.id,
						chapterNodeId: chapter.id,
						conceptNodeId: concept.id,
						missionType: "standard",
						difficulty: "beginner",
						challengeCount: 3,
						forceNew: false,
						skipQuotaCheck: true,
						approveOverride: true,
					});
					if (res.reusedExisting) {
						reusedCount += 1;
					} else {
						createdCount += 1;
					}
				}

				// Chapter Checkpoint for this chapter
				const existingCp = await db
					.select({ id: questMissions.id })
					.from(questMissions)
					.where(
						and(
							eq(questMissions.careerTrackId, track.id),
							eq(questMissions.chapterNodeId, chapter.id),
							eq(questMissions.missionType, "chapter_checkpoint"),
							eq(questMissions.reviewStatus, "approved"),
						),
					)
					.limit(1);

				if (existingCp.length > 0) {
					reusedCount += 1;
				} else {
					const cpRes = await careerQuestAiService.generateCareerQuestMission({
						actorUserId,
						careerTrackId: track.id,
						skillNodeId: skill.id,
						chapterNodeId: chapter.id,
						missionType: "chapter_checkpoint",
						difficulty: "intermediate",
						challengeCount: 4,
						forceNew: false,
						skipQuotaCheck: true,
						approveOverride: true,
					});
					if (cpRes.reusedExisting) {
						reusedCount += 1;
					} else {
						createdCount += 1;
					}
				}
			}
		}

		console.log(
			`Seeded starter Career Quest content for track "${track.slug}".`,
		);
	}

	console.log(
		`Career Quest seed complete: ${createdCount} created, ${reusedCount} already existed.`,
	);
}

seedCareerQuestStarterMissions()
	.catch((err) => {
		console.error("Career Quest seed failed:", err);
		process.exitCode = 1;
	})
	.finally(async () => {
		await closeDb();
	});
