import { and, eq } from "drizzle-orm";
import { generateTopicInterviewQuestionBank } from "../../modules/interview/interview-ai.service.js";
import {
	addCalendarMonthsInDhaka,
	getDhakaDateString,
	getMondayOfDhakaWeek,
} from "../../utils/dhaka-date.js";
import { getDb } from "../index.js";
import { users } from "../schema/auth.js";
import { batches } from "../schema/batch.js";
import { careerTracks, skillNodes } from "../schema/career-track.js";
import {
	mentorAvailabilitySlots,
	mentorProfiles,
	peerInterviewRooms,
} from "../schema/interview.js";

/**
 * Idempotent starter seed for local dev/demo:
 * ensures calibrated mentor profiles, open weekly slots, and scheduled 6-seat
 * peer Squad Rooms exist for active tracks without duplicating rows.
 */
export async function seedInterviewsStarter(): Promise<{
	mentorsSeeded: number;
	slotsSeeded: number;
	roomsSeeded: number;
}> {
	const db = getDb();
	const now = new Date();
	const weekStart = getMondayOfDhakaWeek(getDhakaDateString(now));

	const [track] = await db
		.select()
		.from(careerTracks)
		.where(eq(careerTracks.isActive, true))
		.limit(1);
	if (!track) {
		return { mentorsSeeded: 0, slotsSeeded: 0, roomsSeeded: 0 };
	}

	const [topic] = await db
		.select()
		.from(skillNodes)
		.where(
			and(
				eq(skillNodes.careerTrackId, track.id),
				eq(skillNodes.nodeType, "topic"),
			),
		)
		.limit(1);

	const mentors = await db
		.select()
		.from(users)
		.where(eq(users.role, "mentor"))
		.limit(3);

	let mentorsSeeded = 0;
	let slotsSeeded = 0;
	for (const mentor of mentors) {
		const [existingProfile] = await db
			.select()
			.from(mentorProfiles)
			.where(eq(mentorProfiles.userId, mentor.id))
			.limit(1);
		if (!existingProfile) {
			await db.insert(mentorProfiles).values({
				userId: mentor.id,
				approvedTrackIds: [track.id],
				isCalibrated: true,
				calibratedAt: now,
				calibrationExpiresAt: addCalendarMonthsInDhaka(now, 6),
				title: "Senior Engineer",
				company: "Pathvani Partner Lab",
				headline: `Verified ${track.name} interviewer`,
				focusCriteria: ["Technical depth", "Trade-off reasoning", "Clarity"],
				weeklyCapacity: 5,
				isActive: true,
			});
			mentorsSeeded += 1;
		}

		const slotStart = new Date(now.getTime() + 24 * 60 * 60 * 1000);
		slotStart.setUTCMinutes(0, 0, 0);
		const slotEnd = new Date(slotStart.getTime() + 10 * 60 * 1000);
		const inserted = await db
			.insert(mentorAvailabilitySlots)
			.values({
				mentorUserId: mentor.id,
				careerTrackId: track.id,
				slotStartAt: slotStart,
				slotEndAt: slotEnd,
				weekStartDate: weekStart,
				status: "open",
			})
			.onConflictDoNothing()
			.returning({ id: mentorAvailabilitySlots.id });
		slotsSeeded += inserted.length;
	}

	let roomsSeeded = 0;
	const [batch] = await db
		.select()
		.from(batches)
		.where(eq(batches.careerTrackId, track.id))
		.limit(1);

	if (topic) {
		const [existingRoom] = await db
			.select()
			.from(peerInterviewRooms)
			.where(
				and(
					eq(peerInterviewRooms.careerTrackId, track.id),
					eq(peerInterviewRooms.roomLabel, "Room 01"),
				),
			)
			.limit(1);

		if (!existingRoom) {
			const bank = await generateTopicInterviewQuestionBank({
				actorUserId: mentors[0]?.id ?? track.id,
				careerTrackId: track.id,
				topicSkillNodeId: topic.id,
				difficulty: "intermediate",
			});
			const startAt = new Date(now.getTime() + 2 * 60 * 60 * 1000);
			const cutoffAt = new Date(startAt.getTime() - 2 * 60 * 1000);
			await db.insert(peerInterviewRooms).values({
				mode: "peer_shared",
				careerTrackId: track.id,
				batchId: batch?.id ?? null,
				topicSkillNodeId: topic.id,
				packId: bank.packId,
				packVersion: bank.packVersion,
				roomLabel: "Room 01",
				capacity: 6,
				difficulty: "intermediate",
				turnDurationSeconds: 300,
				reconnectWindowSeconds: 60,
				scheduledStartAt: startAt,
				cutoffAt,
				status: "open",
				questionBank: bank,
			});
			roomsSeeded += 1;
		}
	}

	return { mentorsSeeded, slotsSeeded, roomsSeeded };
}
