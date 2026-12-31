import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { getTableConfig } from "drizzle-orm/pg-core";
import { users } from "../db/schema/auth.js";
import { batches } from "../db/schema/batch.js";
import {
	careerTracks,
	roleKnowledgeChunks,
} from "../db/schema/career-track.js";
import { type Enrollment, enrollments } from "../db/schema/enrollment.js";
import {
	interviewIssueReports,
	type MockInterview,
	mentorAvailabilitySlots,
	mentorProfiles,
	mockInterviews,
	peerInterviewRooms,
	peerMakeupOffers,
	peerRoomParticipants,
	peerRoomTurns,
	peerScorecardDrafts,
	practiceCreditLedger,
	privatePracticeRequests,
	type Scorecard,
	scorecards,
} from "../db/schema/interview.js";
import {
	missionAttempts,
	targetedReviewItems,
	xpEvents,
} from "../db/schema/quest-mission.js";
import { jobApplications, jobPosts } from "../db/schema/recruitment.js";
import { scoreLedger } from "../db/schema/scoring.js";
import { DEFAULT_CONFIGURATION_PAYLOADS } from "../modules/configuration/configuration.validation.js";
import { calculateMentorScore } from "../modules/scoring/mentor-score.service.js";
import { calculatePeerScore } from "../modules/scoring/peer-score.service.js";

function makeEnrollment(overrides: Partial<Enrollment> = {}): Enrollment {
	const now = new Date("2026-12-20T06:00:00.000Z");
	return {
		id: "e1000000-0000-4000-8000-000000000001",
		userId: "u1000000-0000-4000-8000-000000000001",
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		batchId: null,
		batchJoinedAt: null,
		squadId: null,
		accessTier: "paid_pass",
		status: "active",
		passStartedAt: new Date("2026-12-01T00:00:00.000Z"),
		passExpiresAt: new Date("2027-03-01T00:00:00.000Z"),
		sprintSetupCompletedAt: null,
		pendingScheduleChange: null,
		intakeProfile: {
			weeklyStudyDays: 5,
			preferredPace: "standard",
			selfReportedSkills: [],
		},
		intakeDraft: null,
		onboardingState: {
			careerTrackSelectedAt: null,
			profileCompletedAt: null,
			cvUploadedAt: null,
		},
		preMentorScore: "55.00",
		mentorScore: null,
		readinessScore: "55.00",
		mockInterviewUnlocked: true,
		verifiedJobsUnlocked: false,
		verifiedJobsEverUnlocked: false,
		xpTotal: 0,
		practiceCredits: 3,
		currentStreak: 0,
		longestStreak: 0,
		skillMap: {},
		achievements: [],
		cvAsset: null,
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
}

function makeInterview(overrides: Partial<MockInterview> = {}): MockInterview {
	const start = new Date("2026-12-19T06:00:00.000Z");
	const end = new Date("2026-12-19T06:10:00.000Z");
	return {
		id: "i1000000-0000-4000-8000-000000000001",
		interviewType: "peer",
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		batchId: null,
		squadId: null,
		candidateUserId: "u1000000-0000-4000-8000-000000000001",
		candidateEnrollmentId: "e1000000-0000-4000-8000-000000000001",
		interviewerUserId: "u2000000-0000-4000-8000-000000000002",
		interviewerEnrollmentId: null,
		candidateJoinedAt: null,
		interviewerJoinedAt: null,
		noShowUserId: null,
		peerFormat: "role_swap",
		status: "completed",
		scheduledStartAt: start,
		scheduledEndAt: end,
		weekStartDate: "2026-12-14",
		meetingUrl: null,
		interviewGuide: null,
		redoOfInterviewId: null,
		isScored: true,
		peerRoomId: null,
		livekitRoomName: null,
		focusCriteria: [],
		startedAt: null,
		endedAt: null,
		durationSeconds: 600,
		currentQuestionIndex: 0,
		cancellationReason: null,
		cancelledByUserId: null,
		createdAt: start,
		updatedAt: end,
		...overrides,
	};
}

function makeScorecard(overrides: Partial<Scorecard> = {}): Scorecard {
	const now = new Date("2026-12-19T06:20:00.000Z");
	return {
		id: "s1000000-0000-4000-8000-000000000001",
		interviewId: "i1000000-0000-4000-8000-000000000001",
		scorecardType: "peer",
		evaluatorUserId: "u1000000-0000-4000-8000-000000000001",
		candidateUserId: "u2000000-0000-4000-8000-000000000002",
		candidateEnrollmentId: null,
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		packId: "a1000000-0000-4000-8000-000000000001",
		criteriaScores: [
			{
				criterionKey: "clarity",
				criterionName: "Clarity",
				level: 3,
				normalizedScore: 75,
				weight: 1,
			},
		],
		overallNormalized: "75.000",
		strength: "Explained concepts clearly with concrete examples.",
		improvementPoint: "Cover edge cases and failure recovery tradeoffs.",
		assessmentNote: "Solid peer interview session.",
		mustHaveFlags: [],
		recommendedTopicIds: [],
		privateDeliveryFeedback: null,
		aiQualityCheck: null,
		supersedesId: null,
		correctionReason: null,
		submittedAt: now,
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
}

test("F-01/F-02/F-04/F-36: Drizzle schemas define all required FK indexes, uniqueness, CHECKs, and Feature 5-6 tables", () => {
	const indexNames = (table: Parameters<typeof getTableConfig>[0]) =>
		new Set(getTableConfig(table).indexes.map((i) => i.config.name));
	const checkNames = (table: Parameters<typeof getTableConfig>[0]) =>
		new Set(getTableConfig(table).checks.map((c) => c.name));

	assert.ok(checkNames(users).has("users_email_lowercase"));
	assert.ok(checkNames(batches).has("batches_date_order"));
	assert.ok(indexNames(careerTracks).has("career_tracks_active_pack_idx"));
	assert.ok(
		indexNames(roleKnowledgeChunks).has("role_knowledge_chunks_track_idx"),
	);
	assert.ok(
		indexNames(roleKnowledgeChunks).has("role_knowledge_chunks_skill_node_idx"),
	);
	assert.ok(indexNames(enrollments).has("enrollments_cv_expires_at_idx"));
	assert.ok(indexNames(missionAttempts).has("mission_attempts_mission_idx"));
	assert.ok(indexNames(xpEvents).has("xp_events_user_idx"));
	assert.ok(indexNames(xpEvents).has("xp_events_mission_idx"));
	assert.ok(indexNames(xpEvents).has("xp_events_attempt_idx"));
	assert.ok(
		indexNames(targetedReviewItems).has("targeted_review_items_user_idx"),
	);
	assert.ok(
		indexNames(targetedReviewItems).has("targeted_review_items_mission_idx"),
	);
	assert.ok(indexNames(jobPosts).has("job_posts_compatible_tracks_gin_idx"));
	assert.ok(indexNames(jobApplications).has("job_applications_enrollment_idx"));
	assert.ok(indexNames(jobApplications).has("job_applications_passport_idx"));

	assert.ok(
		checkNames(scoreLedger).has("score_ledger_source_matches_event_type"),
	);
	assert.ok(
		indexNames(scoreLedger).has("score_ledger_attempt_skill_event_unique"),
	);
	assert.ok(
		indexNames(scoreLedger).has("score_ledger_enrollment_active_day_unique"),
	);
	assert.ok(indexNames(scoreLedger).has("score_ledger_mission_attempt_idx"));
	assert.ok(indexNames(scoreLedger).has("score_ledger_sprint_day_idx"));
	assert.ok(indexNames(scoreLedger).has("score_ledger_scorecard_idx"));
	assert.ok(indexNames(scoreLedger).has("score_ledger_config_idx"));
	assert.ok(indexNames(scoreLedger).has("score_ledger_pack_idx"));

	assert.ok(
		checkNames(mockInterviews).has("mock_interviews_no_self_interview"),
	);
	assert.ok(
		indexNames(mockInterviews).has("mock_interviews_candidate_enrollment_idx"),
	);
	assert.ok(
		checkNames(scorecards).has("scorecards_interview_required_non_calibration"),
	);
	assert.ok(indexNames(scorecards).has("scorecards_candidate_enrollment_idx"));

	assert.equal(getTableConfig(mentorProfiles).name, "mentor_profiles");
	assert.equal(
		getTableConfig(mentorAvailabilitySlots).name,
		"mentor_availability_slots",
	);
	assert.equal(
		getTableConfig(practiceCreditLedger).name,
		"practice_credit_ledger",
	);

	// Phase 2 interview system tables & additive columns
	assert.equal(getTableConfig(peerInterviewRooms).name, "peer_interview_rooms");
	assert.equal(
		getTableConfig(peerRoomParticipants).name,
		"peer_room_participants",
	);
	assert.equal(getTableConfig(peerRoomTurns).name, "peer_room_turns");
	assert.equal(
		getTableConfig(peerScorecardDrafts).name,
		"peer_scorecard_drafts",
	);
	assert.equal(getTableConfig(peerMakeupOffers).name, "peer_makeup_offers");
	assert.equal(
		getTableConfig(privatePracticeRequests).name,
		"private_practice_requests",
	);
	assert.equal(
		getTableConfig(interviewIssueReports).name,
		"interview_issue_reports",
	);
	assert.ok(indexNames(mockInterviews).has("mock_interviews_peer_room_idx"));
	assert.ok(checkNames(peerRoomTurns).has("peer_room_turns_no_self_interview"));
	assert.ok(
		checkNames(peerInterviewRooms).has("peer_interview_rooms_capacity_range"),
	);
	assert.ok(
		checkNames(peerRoomParticipants).has("peer_room_participants_seat_range"),
	);
});

test("Phase 2 config: getEnvConfig defaults to sandbox video in test and requires LiveKit credentials when VIDEO_PROVIDER=livekit", async () => {
	const { getEnvConfig, resetEnvConfigCacheForTest } = await import(
		"../config/index.js"
	);
	const savedProvider = process.env.VIDEO_PROVIDER;
	const savedUrl = process.env.LIVEKIT_URL;
	const savedKey = process.env.LIVEKIT_API_KEY;
	const savedSecret = process.env.LIVEKIT_API_SECRET;

	try {
		delete process.env.VIDEO_PROVIDER;
		delete process.env.LIVEKIT_URL;
		delete process.env.LIVEKIT_API_KEY;
		delete process.env.LIVEKIT_API_SECRET;
		resetEnvConfigCacheForTest();
		const sandboxCfg = getEnvConfig();
		assert.equal(sandboxCfg.VIDEO_PROVIDER, "sandbox");
		assert.equal(sandboxCfg.ENABLE_REALTIME_SOCKET, false);
		assert.equal(sandboxCfg.INTERVIEW_RECONNECT_WINDOW_SECONDS, 60);
		assert.equal(sandboxCfg.PEER_SHARED_TURN_DURATION_SECONDS, 300);

		process.env.VIDEO_PROVIDER = "livekit";
		resetEnvConfigCacheForTest();
		assert.throws(() => getEnvConfig(), /LIVEKIT_URL/i);

		process.env.LIVEKIT_URL = "wss://example.livekit.cloud";
		process.env.LIVEKIT_API_KEY = "lk-key";
		process.env.LIVEKIT_API_SECRET = "lk-secret";
		resetEnvConfigCacheForTest();
		const lkCfg = getEnvConfig();
		assert.equal(lkCfg.VIDEO_PROVIDER, "livekit");
		assert.equal(lkCfg.LIVEKIT_URL, "wss://example.livekit.cloud");
	} finally {
		if (savedProvider === undefined) delete process.env.VIDEO_PROVIDER;
		else process.env.VIDEO_PROVIDER = savedProvider;
		if (savedUrl === undefined) delete process.env.LIVEKIT_URL;
		else process.env.LIVEKIT_URL = savedUrl;
		if (savedKey === undefined) delete process.env.LIVEKIT_API_KEY;
		else process.env.LIVEKIT_API_KEY = savedKey;
		if (savedSecret === undefined) delete process.env.LIVEKIT_API_SECRET;
		else process.env.LIVEKIT_API_SECRET = savedSecret;
		resetEnvConfigCacheForTest();
	}
});

test("F-36: calculatePeerScore requires submitted peer scorecard before crediting interviewerCount", () => {
	const enrollment = makeEnrollment();
	const roleSwapInterview = makeInterview({ peerFormat: "role_swap" });
	const asOfDate = new Date("2026-12-20T06:00:00.000Z");

	// Completed role_swap WITHOUT submitted peer scorecard -> candidateCount=1, interviewerCount=0
	const withoutScorecard = calculatePeerScore({
		enrollment,
		interviews: [roleSwapInterview],
		scorecardsList: [],
		effectiveLedgerEntries: [],
		scoringWeights: DEFAULT_CONFIGURATION_PAYLOADS.scoring_weights,
		practiceCredits: DEFAULT_CONFIGURATION_PAYLOADS.practice_credits,
		asOfDate,
	});
	assert.equal(withoutScorecard.weeklyParticipation[0]?.candidateCount, 1);
	assert.equal(withoutScorecard.weeklyParticipation[0]?.interviewerCount, 0);

	// Completed role_swap WITH submitted peer scorecard by userId -> candidateCount=1, interviewerCount=1
	const withScorecard = calculatePeerScore({
		enrollment,
		interviews: [roleSwapInterview],
		scorecardsList: [makeScorecard()],
		effectiveLedgerEntries: [],
		scoringWeights: DEFAULT_CONFIGURATION_PAYLOADS.scoring_weights,
		practiceCredits: DEFAULT_CONFIGURATION_PAYLOADS.practice_credits,
		asOfDate,
	});
	assert.equal(withScorecard.weeklyParticipation[0]?.candidateCount, 1);
	assert.equal(withScorecard.weeklyParticipation[0]?.interviewerCount, 1);
});

test("F-36: calculateMentorScore rejects professional scorecards whose referenced interview is missing", () => {
	const enrollment = makeEnrollment();
	const asOfDate = new Date("2026-12-20T06:00:00.000Z");
	const orphanMentorScorecard = makeScorecard({
		interviewId: "i9000000-0000-4000-8000-000000000099",
		scorecardType: "professional",
		evaluatorUserId: "m1000000-0000-4000-8000-000000000001",
		candidateUserId: enrollment.userId,
		overallNormalized: "90.000",
	});

	const missingInterviewResult = calculateMentorScore({
		enrollment,
		interviews: [],
		scorecardsList: [orphanMentorScorecard],
		effectiveLedgerEntries: [],
		scoringWeights: DEFAULT_CONFIGURATION_PAYLOADS.scoring_weights,
		unlockThresholds: DEFAULT_CONFIGURATION_PAYLOADS.unlock_thresholds,
		asOfDate,
	});
	assert.equal(missingInterviewResult.qualifyingInterviewsCount, 0);
	assert.equal(missingInterviewResult.mentorScore, null);
});
