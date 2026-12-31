import { relations } from "drizzle-orm";
import { users } from "./schema/auth.js";
import { batches } from "./schema/batch.js";
import {
	careerTracks,
	roleKnowledgeChunks,
	roleKnowledgePacks,
	skillNodes,
} from "./schema/career-track.js";
import { diagnosticReports } from "./schema/diagnose.js";
import { enrollments } from "./schema/enrollment.js";
import {
	adminNotifications,
	auditLogs,
	mentorNotifications,
	reviewRequests,
} from "./schema/governance.js";
import {
	interviewIssueReports,
	mentorCalibrationAssessments,
	mentorScorecardDrafts,
	mockInterviews,
	peerInterviewRooms,
	peerMakeupOffers,
	peerRoomParticipants,
	peerRoomTurns,
	peerScorecardDrafts,
	privatePracticeRequests,
	scorecards,
	squads,
} from "./schema/interview.js";
import { readinessPassports } from "./schema/passport.js";
import { payments } from "./schema/payment.js";
import {
	missionAttempts,
	missionGenerations,
	questMissions,
	targetedReviewItems,
	xpEvents,
} from "./schema/quest-mission.js";
import {
	jobApplications,
	jobPosts,
	recruiterCompanies,
} from "./schema/recruitment.js";
import { configurations, scoreLedger } from "./schema/scoring.js";
import {
	sprintDays,
	sprintGenerations,
	sprintPauses,
} from "./schema/sprint.js";

export const usersRelations = relations(users, ({ one, many }) => ({
	recruiterCompany: one(recruiterCompanies, {
		fields: [users.recruiterCompanyId],
		references: [recruiterCompanies.id],
	}),
	enrollments: many(enrollments),
	missionAttempts: many(missionAttempts),
	diagnosticReports: many(diagnosticReports),
	sprintDays: many(sprintDays),
	sprintGenerations: many(sprintGenerations),
	sprintPauses: many(sprintPauses),
	scoreLedgerEntries: many(scoreLedger),
	candidateInterviews: many(mockInterviews, {
		relationName: "candidate_interviews",
	}),
	interviewerInterviews: many(mockInterviews, {
		relationName: "interviewer_interviews",
	}),
	evaluatedScorecards: many(scorecards, {
		relationName: "evaluator_scorecards",
	}),
	receivedScorecards: many(scorecards, {
		relationName: "candidate_scorecards",
	}),
	readinessPassports: many(readinessPassports, {
		relationName: "learner_passports",
	}),
	payments: many(payments),
	jobApplications: many(jobApplications),
	submittedReviewRequests: many(reviewRequests, {
		relationName: "submitted_reviews",
	}),
	assignedReviewRequests: many(reviewRequests, {
		relationName: "assigned_reviews",
	}),
	auditLogs: many(auditLogs),
}));

export const careerTracksRelations = relations(
	careerTracks,
	({ one, many }) => ({
		activePack: one(roleKnowledgePacks, {
			fields: [careerTracks.activePackId],
			references: [roleKnowledgePacks.id],
			relationName: "active_track_pack",
		}),
		packs: many(roleKnowledgePacks, { relationName: "track_packs" }),
		chunks: many(roleKnowledgeChunks),
		skillNodes: many(skillNodes),
		batches: many(batches),
		enrollments: many(enrollments),
		questMissions: many(questMissions),
		diagnosticReports: many(diagnosticReports),
		sprintGenerations: many(sprintGenerations),
		configurations: many(configurations),
		jobPosts: many(jobPosts),
	}),
);

export const roleKnowledgePacksRelations = relations(
	roleKnowledgePacks,
	({ one, many }) => ({
		careerTrack: one(careerTracks, {
			fields: [roleKnowledgePacks.careerTrackId],
			references: [careerTracks.id],
			relationName: "track_packs",
		}),
		approver: one(users, {
			fields: [roleKnowledgePacks.approvedBy],
			references: [users.id],
		}),
		chunks: many(roleKnowledgeChunks),
		questMissions: many(questMissions),
		missionAttempts: many(missionAttempts),
		diagnosticReports: many(diagnosticReports),
		sprintGenerations: many(sprintGenerations),
		scorecards: many(scorecards),
	}),
);

export const skillNodesRelations = relations(skillNodes, ({ one, many }) => ({
	careerTrack: one(careerTracks, {
		fields: [skillNodes.careerTrackId],
		references: [careerTracks.id],
	}),
	parent: one(skillNodes, {
		fields: [skillNodes.parentId],
		references: [skillNodes.id],
		relationName: "skill_node_hierarchy",
	}),
	children: many(skillNodes, { relationName: "skill_node_hierarchy" }),
	chunks: many(roleKnowledgeChunks),
	questMissions: many(questMissions),
}));

export const roleKnowledgeChunksRelations = relations(
	roleKnowledgeChunks,
	({ one }) => ({
		careerTrack: one(careerTracks, {
			fields: [roleKnowledgeChunks.careerTrackId],
			references: [careerTracks.id],
		}),
		pack: one(roleKnowledgePacks, {
			fields: [roleKnowledgeChunks.packId],
			references: [roleKnowledgePacks.id],
		}),
		skillNode: one(skillNodes, {
			fields: [roleKnowledgeChunks.skillNodeId],
			references: [skillNodes.id],
		}),
	}),
);

export const batchesRelations = relations(batches, ({ one, many }) => ({
	careerTrack: one(careerTracks, {
		fields: [batches.careerTrackId],
		references: [careerTracks.id],
	}),
	creator: one(users, {
		fields: [batches.createdBy],
		references: [users.id],
	}),
	enrollments: many(enrollments),
	squads: many(squads),
	dailyQuests: many(questMissions),
	mockInterviews: many(mockInterviews),
}));

export const enrollmentsRelations = relations(enrollments, ({ one, many }) => ({
	user: one(users, {
		fields: [enrollments.userId],
		references: [users.id],
	}),
	careerTrack: one(careerTracks, {
		fields: [enrollments.careerTrackId],
		references: [careerTracks.id],
	}),
	batch: one(batches, {
		fields: [enrollments.batchId],
		references: [batches.id],
	}),
	squad: one(squads, {
		fields: [enrollments.squadId],
		references: [squads.id],
	}),
	missionAttempts: many(missionAttempts),
	missionGenerations: many(missionGenerations),
	targetedReviewItems: many(targetedReviewItems),
	xpEvents: many(xpEvents),
	diagnosticReport: one(diagnosticReports),
	sprintDays: many(sprintDays),
	sprintGenerations: many(sprintGenerations),
	sprintPauses: many(sprintPauses),
	scoreLedgerEntries: many(scoreLedger),
	mockInterviews: many(mockInterviews),
	readinessPassports: many(readinessPassports),
	payments: many(payments),
	jobApplications: many(jobApplications),
}));

export const questMissionsRelations = relations(
	questMissions,
	({ one, many }) => ({
		careerTrack: one(careerTracks, {
			fields: [questMissions.careerTrackId],
			references: [careerTracks.id],
		}),
		pack: one(roleKnowledgePacks, {
			fields: [questMissions.packId],
			references: [roleKnowledgePacks.id],
		}),
		skillNode: one(skillNodes, {
			fields: [questMissions.skillNodeId],
			references: [skillNodes.id],
			relationName: "mission_skill_node",
		}),
		chapterNode: one(skillNodes, {
			fields: [questMissions.chapterNodeId],
			references: [skillNodes.id],
			relationName: "mission_chapter_node",
		}),
		conceptNode: one(skillNodes, {
			fields: [questMissions.conceptNodeId],
			references: [skillNodes.id],
			relationName: "mission_concept_node",
		}),
		prerequisiteChapterNode: one(skillNodes, {
			fields: [questMissions.prerequisiteChapterNodeId],
			references: [skillNodes.id],
			relationName: "mission_prereq_chapter_node",
		}),
		batch: one(batches, {
			fields: [questMissions.batchId],
			references: [batches.id],
		}),
		generatedBy: one(users, {
			fields: [questMissions.generatedByUserId],
			references: [users.id],
			relationName: "generated_missions",
		}),
		reviewedBy: one(users, {
			fields: [questMissions.reviewedByUserId],
			references: [users.id],
			relationName: "reviewed_missions",
		}),
		attempts: many(missionAttempts),
		xpEvents: many(xpEvents),
		reviewItems: many(targetedReviewItems),
	}),
);

export const missionAttemptsRelations = relations(
	missionAttempts,
	({ one, many }) => ({
		enrollment: one(enrollments, {
			fields: [missionAttempts.enrollmentId],
			references: [enrollments.id],
		}),
		user: one(users, {
			fields: [missionAttempts.userId],
			references: [users.id],
		}),
		mission: one(questMissions, {
			fields: [missionAttempts.missionId],
			references: [questMissions.id],
		}),
		pack: one(roleKnowledgePacks, {
			fields: [missionAttempts.packId],
			references: [roleKnowledgePacks.id],
		}),
		scoringConfig: one(configurations, {
			fields: [missionAttempts.scoringConfigId],
			references: [configurations.id],
		}),
		parentAttempt: one(missionAttempts, {
			fields: [missionAttempts.parentAttemptId],
			references: [missionAttempts.id],
			relationName: "attempt_retry_lineage",
		}),
		diagnosticReport: one(diagnosticReports),
		xpEvents: many(xpEvents),
	}),
);

export const missionGenerationsRelations = relations(
	missionGenerations,
	({ one }) => ({
		enrollment: one(enrollments, {
			fields: [missionGenerations.enrollmentId],
			references: [enrollments.id],
		}),
		user: one(users, {
			fields: [missionGenerations.userId],
			references: [users.id],
		}),
		careerTrack: one(careerTracks, {
			fields: [missionGenerations.careerTrackId],
			references: [careerTracks.id],
		}),
		pack: one(roleKnowledgePacks, {
			fields: [missionGenerations.packId],
			references: [roleKnowledgePacks.id],
		}),
		targetMission: one(questMissions, {
			fields: [missionGenerations.targetMissionId],
			references: [questMissions.id],
		}),
	}),
);

export const targetedReviewItemsRelations = relations(
	targetedReviewItems,
	({ one }) => ({
		enrollment: one(enrollments, {
			fields: [targetedReviewItems.enrollmentId],
			references: [enrollments.id],
		}),
		user: one(users, {
			fields: [targetedReviewItems.userId],
			references: [users.id],
		}),
		careerTrack: one(careerTracks, {
			fields: [targetedReviewItems.careerTrackId],
			references: [careerTracks.id],
		}),
		skillNode: one(skillNodes, {
			fields: [targetedReviewItems.skillNodeId],
			references: [skillNodes.id],
			relationName: "review_skill_node",
		}),
		chapterNode: one(skillNodes, {
			fields: [targetedReviewItems.chapterNodeId],
			references: [skillNodes.id],
			relationName: "review_chapter_node",
		}),
		conceptNode: one(skillNodes, {
			fields: [targetedReviewItems.conceptNodeId],
			references: [skillNodes.id],
			relationName: "review_concept_node",
		}),
		mission: one(questMissions, {
			fields: [targetedReviewItems.missionId],
			references: [questMissions.id],
		}),
	}),
);

export const xpEventsRelations = relations(xpEvents, ({ one }) => ({
	enrollment: one(enrollments, {
		fields: [xpEvents.enrollmentId],
		references: [enrollments.id],
	}),
	user: one(users, {
		fields: [xpEvents.userId],
		references: [users.id],
	}),
	careerTrack: one(careerTracks, {
		fields: [xpEvents.careerTrackId],
		references: [careerTracks.id],
	}),
	config: one(configurations, {
		fields: [xpEvents.configId],
		references: [configurations.id],
	}),
	mission: one(questMissions, {
		fields: [xpEvents.missionId],
		references: [questMissions.id],
	}),
	attempt: one(missionAttempts, {
		fields: [xpEvents.attemptId],
		references: [missionAttempts.id],
	}),
}));

export const diagnosticReportsRelations = relations(
	diagnosticReports,
	({ one }) => ({
		enrollment: one(enrollments, {
			fields: [diagnosticReports.enrollmentId],
			references: [enrollments.id],
		}),
		user: one(users, {
			fields: [diagnosticReports.userId],
			references: [users.id],
		}),
		careerTrack: one(careerTracks, {
			fields: [diagnosticReports.careerTrackId],
			references: [careerTracks.id],
		}),
		attempt: one(missionAttempts, {
			fields: [diagnosticReports.attemptId],
			references: [missionAttempts.id],
		}),
		pack: one(roleKnowledgePacks, {
			fields: [diagnosticReports.packId],
			references: [roleKnowledgePacks.id],
		}),
	}),
);

export const sprintGenerationsRelations = relations(
	sprintGenerations,
	({ one }) => ({
		enrollment: one(enrollments, {
			fields: [sprintGenerations.enrollmentId],
			references: [enrollments.id],
		}),
		user: one(users, {
			fields: [sprintGenerations.userId],
			references: [users.id],
		}),
		careerTrack: one(careerTracks, {
			fields: [sprintGenerations.careerTrackId],
			references: [careerTracks.id],
		}),
		pack: one(roleKnowledgePacks, {
			fields: [sprintGenerations.packId],
			references: [roleKnowledgePacks.id],
		}),
	}),
);

export const sprintPausesRelations = relations(
	sprintPauses,
	({ one, many }) => ({
		enrollment: one(enrollments, {
			fields: [sprintPauses.enrollmentId],
			references: [enrollments.id],
		}),
		user: one(users, {
			fields: [sprintPauses.userId],
			references: [users.id],
		}),
		reviewRequest: one(reviewRequests, {
			fields: [sprintPauses.reviewRequestId],
			references: [reviewRequests.id],
		}),
		sprintDays: many(sprintDays),
	}),
);

export const sprintDaysRelations = relations(sprintDays, ({ one }) => ({
	enrollment: one(enrollments, {
		fields: [sprintDays.enrollmentId],
		references: [enrollments.id],
	}),
	user: one(users, {
		fields: [sprintDays.userId],
		references: [users.id],
	}),
	pauseReviewRequest: one(reviewRequests, {
		fields: [sprintDays.pauseReviewRequestId],
		references: [reviewRequests.id],
	}),
	pauseRecord: one(sprintPauses, {
		fields: [sprintDays.pauseRecordId],
		references: [sprintPauses.id],
	}),
	scoreConfig: one(configurations, {
		fields: [sprintDays.scoreConfigId],
		references: [configurations.id],
	}),
}));

export const configurationsRelations = relations(
	configurations,
	({ one, many }) => ({
		careerTrack: one(careerTracks, {
			fields: [configurations.careerTrackId],
			references: [careerTracks.id],
		}),
		creator: one(users, {
			fields: [configurations.createdBy],
			references: [users.id],
		}),
		ledgerEntries: many(scoreLedger),
	}),
);

export const scoreLedgerRelations = relations(scoreLedger, ({ one }) => ({
	enrollment: one(enrollments, {
		fields: [scoreLedger.enrollmentId],
		references: [enrollments.id],
	}),
	user: one(users, {
		fields: [scoreLedger.userId],
		references: [users.id],
	}),
	careerTrack: one(careerTracks, {
		fields: [scoreLedger.careerTrackId],
		references: [careerTracks.id],
	}),
	config: one(configurations, {
		fields: [scoreLedger.configId],
		references: [configurations.id],
	}),
	pack: one(roleKnowledgePacks, {
		fields: [scoreLedger.packId],
		references: [roleKnowledgePacks.id],
	}),
	skillNode: one(skillNodes, {
		fields: [scoreLedger.skillNodeId],
		references: [skillNodes.id],
	}),
	missionAttempt: one(missionAttempts, {
		fields: [scoreLedger.missionAttemptId],
		references: [missionAttempts.id],
	}),
	scorecard: one(scorecards, {
		fields: [scoreLedger.scorecardId],
		references: [scorecards.id],
	}),
	sprintDay: one(sprintDays, {
		fields: [scoreLedger.sprintDayId],
		references: [sprintDays.id],
	}),
	correctedEntry: one(scoreLedger, {
		fields: [scoreLedger.correctsEntryId],
		references: [scoreLedger.id],
		relationName: "ledger_correction",
	}),
}));

export const squadsRelations = relations(squads, ({ one, many }) => ({
	batch: one(batches, {
		fields: [squads.batchId],
		references: [batches.id],
	}),
	creator: one(users, {
		fields: [squads.createdBy],
		references: [users.id],
	}),
	members: many(enrollments),
	mockInterviews: many(mockInterviews),
}));

export const mockInterviewsRelations = relations(
	mockInterviews,
	({ one, many }) => ({
		careerTrack: one(careerTracks, {
			fields: [mockInterviews.careerTrackId],
			references: [careerTracks.id],
		}),
		batch: one(batches, {
			fields: [mockInterviews.batchId],
			references: [batches.id],
		}),
		squad: one(squads, {
			fields: [mockInterviews.squadId],
			references: [squads.id],
		}),
		candidate: one(users, {
			fields: [mockInterviews.candidateUserId],
			references: [users.id],
			relationName: "candidate_interviews",
		}),
		candidateEnrollment: one(enrollments, {
			fields: [mockInterviews.candidateEnrollmentId],
			references: [enrollments.id],
		}),
		interviewer: one(users, {
			fields: [mockInterviews.interviewerUserId],
			references: [users.id],
			relationName: "interviewer_interviews",
		}),
		redoOf: one(mockInterviews, {
			fields: [mockInterviews.redoOfInterviewId],
			references: [mockInterviews.id],
			relationName: "interview_redo",
		}),
		peerRoom: one(peerInterviewRooms, {
			fields: [mockInterviews.peerRoomId],
			references: [peerInterviewRooms.id],
		}),
		scorecards: many(scorecards),
	}),
);

export const peerInterviewRoomsRelations = relations(
	peerInterviewRooms,
	({ one, many }) => ({
		careerTrack: one(careerTracks, {
			fields: [peerInterviewRooms.careerTrackId],
			references: [careerTracks.id],
		}),
		batch: one(batches, {
			fields: [peerInterviewRooms.batchId],
			references: [batches.id],
		}),
		squad: one(squads, {
			fields: [peerInterviewRooms.squadId],
			references: [squads.id],
		}),
		topicSkillNode: one(skillNodes, {
			fields: [peerInterviewRooms.topicSkillNodeId],
			references: [skillNodes.id],
		}),
		pack: one(roleKnowledgePacks, {
			fields: [peerInterviewRooms.packId],
			references: [roleKnowledgePacks.id],
		}),
		participants: many(peerRoomParticipants),
		turns: many(peerRoomTurns),
		scorecardDrafts: many(peerScorecardDrafts),
		makeupOffers: many(peerMakeupOffers),
		mockInterviews: many(mockInterviews),
		issueReports: many(interviewIssueReports),
	}),
);

export const peerRoomParticipantsRelations = relations(
	peerRoomParticipants,
	({ one }) => ({
		room: one(peerInterviewRooms, {
			fields: [peerRoomParticipants.roomId],
			references: [peerInterviewRooms.id],
		}),
		user: one(users, {
			fields: [peerRoomParticipants.userId],
			references: [users.id],
		}),
		enrollment: one(enrollments, {
			fields: [peerRoomParticipants.enrollmentId],
			references: [enrollments.id],
		}),
	}),
);

export const peerRoomTurnsRelations = relations(peerRoomTurns, ({ one }) => ({
	room: one(peerInterviewRooms, {
		fields: [peerRoomTurns.roomId],
		references: [peerInterviewRooms.id],
	}),
	interviewer: one(users, {
		fields: [peerRoomTurns.interviewerUserId],
		references: [users.id],
		relationName: "turn_interviewer",
	}),
	candidate: one(users, {
		fields: [peerRoomTurns.candidateUserId],
		references: [users.id],
		relationName: "turn_candidate",
	}),
	mockInterview: one(mockInterviews, {
		fields: [peerRoomTurns.mockInterviewId],
		references: [mockInterviews.id],
	}),
}));

export const peerScorecardDraftsRelations = relations(
	peerScorecardDrafts,
	({ one }) => ({
		room: one(peerInterviewRooms, {
			fields: [peerScorecardDrafts.roomId],
			references: [peerInterviewRooms.id],
		}),
		turn: one(peerRoomTurns, {
			fields: [peerScorecardDrafts.turnId],
			references: [peerRoomTurns.id],
		}),
		evaluator: one(users, {
			fields: [peerScorecardDrafts.evaluatorUserId],
			references: [users.id],
			relationName: "draft_evaluator",
		}),
		candidate: one(users, {
			fields: [peerScorecardDrafts.candidateUserId],
			references: [users.id],
			relationName: "draft_candidate",
		}),
		submittedScorecard: one(scorecards, {
			fields: [peerScorecardDrafts.submittedScorecardId],
			references: [scorecards.id],
		}),
	}),
);

export const peerMakeupOffersRelations = relations(
	peerMakeupOffers,
	({ one }) => ({
		room: one(peerInterviewRooms, {
			fields: [peerMakeupOffers.roomId],
			references: [peerInterviewRooms.id],
		}),
		user: one(users, {
			fields: [peerMakeupOffers.userId],
			references: [users.id],
		}),
		enrollment: one(enrollments, {
			fields: [peerMakeupOffers.enrollmentId],
			references: [enrollments.id],
		}),
	}),
);

export const privatePracticeRequestsRelations = relations(
	privatePracticeRequests,
	({ one }) => ({
		enrollment: one(enrollments, {
			fields: [privatePracticeRequests.enrollmentId],
			references: [enrollments.id],
		}),
		user: one(users, {
			fields: [privatePracticeRequests.userId],
			references: [users.id],
		}),
		careerTrack: one(careerTracks, {
			fields: [privatePracticeRequests.careerTrackId],
			references: [careerTracks.id],
		}),
		topicSkillNode: one(skillNodes, {
			fields: [privatePracticeRequests.topicSkillNodeId],
			references: [skillNodes.id],
		}),
		matchedRoom: one(peerInterviewRooms, {
			fields: [privatePracticeRequests.matchedRoomId],
			references: [peerInterviewRooms.id],
		}),
	}),
);

export const interviewIssueReportsRelations = relations(
	interviewIssueReports,
	({ one }) => ({
		reporter: one(users, {
			fields: [interviewIssueReports.reporterUserId],
			references: [users.id],
		}),
		peerRoom: one(peerInterviewRooms, {
			fields: [interviewIssueReports.peerRoomId],
			references: [peerInterviewRooms.id],
		}),
		mockInterview: one(mockInterviews, {
			fields: [interviewIssueReports.mockInterviewId],
			references: [mockInterviews.id],
		}),
		reviewRequest: one(reviewRequests, {
			fields: [interviewIssueReports.reviewRequestId],
			references: [reviewRequests.id],
		}),
	}),
);

export const scorecardsRelations = relations(scorecards, ({ one }) => ({
	interview: one(mockInterviews, {
		fields: [scorecards.interviewId],
		references: [mockInterviews.id],
	}),
	evaluator: one(users, {
		fields: [scorecards.evaluatorUserId],
		references: [users.id],
		relationName: "evaluator_scorecards",
	}),
	candidate: one(users, {
		fields: [scorecards.candidateUserId],
		references: [users.id],
		relationName: "candidate_scorecards",
	}),
	careerTrack: one(careerTracks, {
		fields: [scorecards.careerTrackId],
		references: [careerTracks.id],
	}),
	pack: one(roleKnowledgePacks, {
		fields: [scorecards.packId],
		references: [roleKnowledgePacks.id],
	}),
	supersededScorecard: one(scorecards, {
		fields: [scorecards.supersedesId],
		references: [scorecards.id],
		relationName: "scorecard_correction",
	}),
}));

export const readinessPassportsRelations = relations(
	readinessPassports,
	({ one, many }) => ({
		enrollment: one(enrollments, {
			fields: [readinessPassports.enrollmentId],
			references: [enrollments.id],
		}),
		user: one(users, {
			fields: [readinessPassports.userId],
			references: [users.id],
			relationName: "learner_passports",
		}),
		careerTrack: one(careerTracks, {
			fields: [readinessPassports.careerTrackId],
			references: [careerTracks.id],
		}),
		approver: one(users, {
			fields: [readinessPassports.approvedBy],
			references: [users.id],
			relationName: "approved_passports",
		}),
		revoker: one(users, {
			fields: [readinessPassports.revokedBy],
			references: [users.id],
			relationName: "revoked_passports",
		}),
		supersededPassport: one(readinessPassports, {
			fields: [readinessPassports.supersedesId],
			references: [readinessPassports.id],
			relationName: "passport_renewal",
		}),
		jobApplications: many(jobApplications),
	}),
);

export const paymentsRelations = relations(payments, ({ one }) => ({
	user: one(users, {
		fields: [payments.userId],
		references: [users.id],
	}),
	enrollment: one(enrollments, {
		fields: [payments.enrollmentId],
		references: [enrollments.id],
	}),
	recruiterCompany: one(recruiterCompanies, {
		fields: [payments.recruiterCompanyId],
		references: [recruiterCompanies.id],
	}),
}));

export const recruiterCompaniesRelations = relations(
	recruiterCompanies,
	({ one, many }) => ({
		verifier: one(users, {
			fields: [recruiterCompanies.verifiedBy],
			references: [users.id],
		}),
		recruiters: many(users),
		jobPosts: many(jobPosts),
		payments: many(payments),
	}),
);

export const jobPostsRelations = relations(jobPosts, ({ one, many }) => ({
	recruiterCompany: one(recruiterCompanies, {
		fields: [jobPosts.recruiterCompanyId],
		references: [recruiterCompanies.id],
	}),
	creator: one(users, {
		fields: [jobPosts.createdByUserId],
		references: [users.id],
		relationName: "created_job_posts",
	}),
	reviewer: one(users, {
		fields: [jobPosts.reviewedBy],
		references: [users.id],
		relationName: "reviewed_job_posts",
	}),
	careerTrack: one(careerTracks, {
		fields: [jobPosts.careerTrackId],
		references: [careerTracks.id],
	}),
	applications: many(jobApplications),
}));

export const jobApplicationsRelations = relations(
	jobApplications,
	({ one }) => ({
		jobPost: one(jobPosts, {
			fields: [jobApplications.jobPostId],
			references: [jobPosts.id],
		}),
		user: one(users, {
			fields: [jobApplications.userId],
			references: [users.id],
		}),
		enrollment: one(enrollments, {
			fields: [jobApplications.enrollmentId],
			references: [enrollments.id],
		}),
		passport: one(readinessPassports, {
			fields: [jobApplications.passportId],
			references: [readinessPassports.id],
		}),
	}),
);

export const reviewRequestsRelations = relations(reviewRequests, ({ one }) => ({
	submitter: one(users, {
		fields: [reviewRequests.submittedByUserId],
		references: [users.id],
		relationName: "submitted_reviews",
	}),
	assignedAdmin: one(users, {
		fields: [reviewRequests.assignedAdminId],
		references: [users.id],
		relationName: "assigned_reviews",
	}),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
	actor: one(users, {
		fields: [auditLogs.actorUserId],
		references: [users.id],
	}),
}));

export const adminNotificationsRelations = relations(
	adminNotifications,
	({ one }) => ({
		recipient: one(users, {
			fields: [adminNotifications.recipientUserId],
			references: [users.id],
			relationName: "received_admin_notifications",
		}),
		readBy: one(users, {
			fields: [adminNotifications.readByUserId],
			references: [users.id],
			relationName: "read_admin_notifications",
		}),
	}),
);

export const mentorNotificationsRelations = relations(
	mentorNotifications,
	({ one }) => ({
		mentor: one(users, {
			fields: [mentorNotifications.mentorUserId],
			references: [users.id],
			relationName: "received_mentor_notifications",
		}),
	}),
);

export const mentorScorecardDraftsRelations = relations(
	mentorScorecardDrafts,
	({ one }) => ({
		interview: one(mockInterviews, {
			fields: [mentorScorecardDrafts.interviewId],
			references: [mockInterviews.id],
		}),
		mentor: one(users, {
			fields: [mentorScorecardDrafts.mentorUserId],
			references: [users.id],
		}),
		submittedScorecard: one(scorecards, {
			fields: [mentorScorecardDrafts.submittedScorecardId],
			references: [scorecards.id],
		}),
	}),
);

export const mentorCalibrationAssessmentsRelations = relations(
	mentorCalibrationAssessments,
	({ one }) => ({
		mentor: one(users, {
			fields: [mentorCalibrationAssessments.mentorUserId],
			references: [users.id],
			relationName: "mentor_calibration_assessments",
		}),
		careerTrack: one(careerTracks, {
			fields: [mentorCalibrationAssessments.careerTrackId],
			references: [careerTracks.id],
		}),
		pack: one(roleKnowledgePacks, {
			fields: [mentorCalibrationAssessments.packId],
			references: [roleKnowledgePacks.id],
		}),
		assignedByAdmin: one(users, {
			fields: [mentorCalibrationAssessments.assignedByAdminId],
			references: [users.id],
			relationName: "assigned_calibration_assessments",
		}),
		reviewedByAdmin: one(users, {
			fields: [mentorCalibrationAssessments.reviewedByAdminId],
			references: [users.id],
			relationName: "reviewed_calibration_assessments",
		}),
		mentorScorecard: one(scorecards, {
			fields: [mentorCalibrationAssessments.mentorScorecardId],
			references: [scorecards.id],
		}),
	}),
);
