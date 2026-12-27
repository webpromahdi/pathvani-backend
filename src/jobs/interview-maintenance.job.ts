import { and, eq, lt } from "drizzle-orm";
import { getDb } from "../db/index.js";
import {
	mentorProfiles,
	peerMakeupOffers,
	privatePracticeRequests,
} from "../db/schema/interview.js";
import {
	type IdempotentJobResult,
	runIdempotentJob,
	type ScheduledJobDefinition,
} from "./job-runner.js";

export async function runInterviewMaintenancePass(asOfDate: Date = new Date()) {
	const db = getDb();

	const expiredOffers = await db
		.update(peerMakeupOffers)
		.set({ status: "expired" })
		.where(
			and(
				eq(peerMakeupOffers.status, "available"),
				lt(peerMakeupOffers.expiresAt, asOfDate),
			),
		)
		.returning({ id: peerMakeupOffers.id });

	const staleBefore = new Date(asOfDate.getTime() - 24 * 60 * 60 * 1000);
	const expiredMatches = await db
		.update(privatePracticeRequests)
		.set({ status: "expired" })
		.where(
			and(
				eq(privatePracticeRequests.status, "searching"),
				lt(privatePracticeRequests.preferredStartAt, staleBefore),
			),
		)
		.returning({ id: privatePracticeRequests.id });

	const lapsedMentors = await db
		.update(mentorProfiles)
		.set({ isCalibrated: false })
		.where(
			and(
				eq(mentorProfiles.isCalibrated, true),
				lt(mentorProfiles.calibrationExpiresAt, asOfDate),
			),
		)
		.returning({ id: mentorProfiles.id });

	return {
		itemsProcessed:
			expiredOffers.length + expiredMatches.length + lapsedMentors.length,
		itemsSucceeded:
			expiredOffers.length + expiredMatches.length + lapsedMentors.length,
		itemsFailed: 0,
		metadata: {
			expiredOffers: expiredOffers.length,
			expiredMatches: expiredMatches.length,
			lapsedMentors: lapsedMentors.length,
		},
	};
}

export async function runInterviewMaintenanceJob(options?: {
	asOfDate?: Date;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	const asOfDate = options?.asOfDate ?? new Date();
	const hourKey = asOfDate.toISOString().slice(0, 13);
	return runIdempotentJob({
		jobName: "interview_maintenance",
		runKey: `interview-maintenance:${hourKey}`,
		force: options?.force ?? false,
		execute: async () => runInterviewMaintenancePass(asOfDate),
	});
}

export const interviewMaintenanceJobDefinition: ScheduledJobDefinition = {
	jobName: "interview_maintenance",
	shouldRunOnTick: (clock) => clock.minute === 15,
	runForDate: async (asOfDate) => runInterviewMaintenanceJob({ asOfDate }),
};
