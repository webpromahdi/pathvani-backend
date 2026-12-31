import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	date,
	index,
	integer,
	jsonb,
	numeric,
	pgEnum,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { immutableTimestamps, timestamps } from "../columns.js";
import { users } from "./auth.js";
import { batches } from "./batch.js";
import {
	careerTracks,
	roleKnowledgePacks,
	skillNodes,
} from "./career-track.js";
import { enrollments } from "./enrollment.js";
import { reviewRequests } from "./governance.js";

export const squadStatusEnum = pgEnum("squad_status", [
	"open",
	"full",
	"archived",
]);

export const interviewTypeEnum = pgEnum("interview_type", [
	"peer",
	"professional",
]);

export const peerFormatEnum = pgEnum("peer_format", [
	"candidate_only",
	"interviewer_only",
	"role_swap",
]);

export const interviewStatusEnum = pgEnum("interview_status", [
	"slot_open",
	"requested",
	"scheduled",
	"in_progress",
	"completed",
	"cancelled",
	"no_show_candidate",
	"no_show_interviewer",
	"tech_failure_redo",
]);

export const scorecardTypeEnum = pgEnum("scorecard_type", [
	"peer",
	"professional",
	"mentor_calibration",
]);

export const mentorAvailabilitySlotStatusEnum = pgEnum(
	"mentor_availability_slot_status",
	["open", "booked", "cancelled"],
);

export const practiceCreditEventTypeEnum = pgEnum(
	"practice_credit_event_type",
	[
		"initial_grant",
		"booking_escrow",
		"interviewer_reward",
		"no_show_refund",
		"no_show_penalty",
		"admin_adjustment",
	],
);

export const peerRoomModeEnum = pgEnum("peer_room_mode", [
	"peer_shared",
	"peer_private",
]);

export const peerRoomDifficultyEnum = pgEnum("peer_room_difficulty", [
	"beginner",
	"intermediate",
	"advanced",
]);

export const peerRoomStatusEnum = pgEnum("peer_room_status", [
	"open",
	"lobby_open",
	"finalized",
	"in_progress",
	"completed",
	"closed_unused",
	"insufficient_participants",
	"ended_below_two",
	"cancelled",
]);

export const peerScheduleStatusEnum = pgEnum("peer_schedule_status", [
	"pending",
	"ready",
	"unscored_fallback",
	"insufficient_participants",
	"closed_unused",
]);

export const peerLobbyStatusEnum = pgEnum("peer_lobby_status", [
	"waiting",
	"ready",
	"absent",
	"late_declined",
]);

export const peerLiveStatusEnum = pgEnum("peer_live_status", [
	"not_joined",
	"connected",
	"reconnecting",
	"left",
	"timed_out",
]);

export const peerTurnStatusEnum = pgEnum("peer_turn_status", [
	"upcoming",
	"active",
	"paused_reconnect",
	"completed",
	"cancelled_departure",
]);

export const peerMissingRoleEnum = pgEnum("peer_missing_role", [
	"interviewer",
	"candidate",
]);

export const peerMakeupStatusEnum = pgEnum("peer_makeup_status", [
	"available",
	"redeemed",
	"expired",
]);

export const privateMatchStatusEnum = pgEnum("private_match_status", [
	"searching",
	"matched",
	"cancelled",
	"expired",
]);

export const privateMatchSourceEnum = pgEnum("private_match_source", [
	"squad",
	"batch",
]);

export const interviewIssueCategoryEnum = pgEnum("interview_issue_category", [
	"technical",
	"conduct",
	"question",
]);

export const interviewIssueStatusEnum = pgEnum("interview_issue_status", [
	"open",
	"reviewed",
	"redo_issued",
	"dismissed",
]);

export const calibrationAssessmentStatusEnum = pgEnum(
	"calibration_assessment_status",
	["assigned", "submitted", "passed", "recalibration_required", "expired"],
);

export const interviewQuestionRubricItemJsonSchema = z.object({
	level: z.enum(["developing", "approaching", "proficient", "strong"]),
	label: z.string(),
	description: z.string(),
});

export const interviewQuestionBankItemJsonSchema = z.object({
	id: z.string().min(1).max(80),
	difficulty: z.enum(["Core", "Applied", "Scenario"]),
	prompt: z.string().min(5).max(800),
	referenceAnswer: z.string().min(5).max(2000),
	requiredConcepts: z.array(z.string().min(1).max(240)).min(1).max(8),
	commonMisconceptions: z.array(z.string().min(1).max(240)).max(6).default([]),
	followUpQuestions: z.array(z.string().min(1).max(400)).min(1).max(6),
	scoringGuide: z.array(interviewQuestionRubricItemJsonSchema).min(4).max(4),
});

export type InterviewQuestionBankItemJson = z.infer<
	typeof interviewQuestionBankItemJsonSchema
>;

export const interviewQuestionBankJsonSchema = z.object({
	packId: z.uuid(),
	packVersion: z.string().max(40),
	topicName: z.string().max(160),
	questions: z.array(interviewQuestionBankItemJsonSchema).min(1).max(12),
});

export type InterviewQuestionBankJson = z.infer<
	typeof interviewQuestionBankJsonSchema
>;

export const peerScorecardDraftPayloadJsonSchema = z.object({
	overallLevel: z.enum(["developing", "approaching", "proficient", "strong"]),
	technicalAccuracy: z.enum([
		"developing",
		"approaching",
		"proficient",
		"strong",
	]),
	conceptualUnderstanding: z.enum([
		"developing",
		"approaching",
		"proficient",
		"strong",
	]),
	logicalReasoning: z.enum([
		"developing",
		"approaching",
		"proficient",
		"strong",
	]),
	communicationClarity: z.enum([
		"developing",
		"approaching",
		"proficient",
		"strong",
	]),
	strength: z.string().max(1000).default(""),
	improvement: z.string().max(1000).default(""),
	note: z.string().max(2000).default(""),
	recommendedConcepts: z.array(z.string().max(120)).max(12).default([]),
});

export type PeerScorecardDraftPayloadJson = z.infer<
	typeof peerScorecardDraftPayloadJsonSchema
>;

export const interviewGuideJsonSchema = z.object({
	packId: z.uuid(),
	packVersion: z.string(),
	topicFocus: z.string(),
	questions: z.array(
		z.object({
			question: z.string(),
			referenceAnswer: z.string(),
			requiredElements: z.array(z.string()),
			commonMisconceptions: z.array(z.string()).default([]),
			followUps: z.array(z.string()).default([]),
		}),
	),
	scoringInstructions: z.string().optional(),
});

export type InterviewGuideJson = z.infer<typeof interviewGuideJsonSchema>;

export const scorecardCriteriaJsonSchema = z.array(
	z.object({
		criterionKey: z.string(),
		criterionName: z.string(),
		level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
		normalizedScore: z.number().min(0).max(100),
		weight: z.number().positive(),
		skillNodeId: z.uuid().optional(),
	}),
);

export type ScorecardCriteriaJson = z.infer<typeof scorecardCriteriaJsonSchema>;

export const mustHaveFlagsJsonSchema = z.array(
	z.object({
		skillNodeId: z.uuid(),
		skillName: z.string(),
		level: z.literal(1),
		note: z.string().optional(),
	}),
);

export type MustHaveFlagsJson = z.infer<typeof mustHaveFlagsJsonSchema>;

export const aiQualityCheckJsonSchema = z.object({
	isSpecific: z.boolean(),
	isConstructive: z.boolean(),
	isRelevant: z.boolean(),
	contributionScore: z.number().min(0).max(100),
	flaggedReason: z.string().optional(),
});

export type AiQualityCheckJson = z.infer<typeof aiQualityCheckJsonSchema>;

export const mentorScorecardDraftPayloadJsonSchema = z.object({
	criteriaScores: z
		.array(
			z.object({
				criterionKey: z.string().min(1).max(80),
				criterionName: z.string().min(1).max(120),
				level: z.union([
					z.literal(1),
					z.literal(2),
					z.literal(3),
					z.literal(4),
				]),
				weight: z.number().positive(),
				skillNodeId: z.uuid().optional(),
			}),
		)
		.max(4)
		.default([]),
	strength: z.string().max(1500).default(""),
	improvementPoint: z.string().max(1500).default(""),
	assessmentNote: z.string().max(2500).default(""),
	mustHaveFlags: mustHaveFlagsJsonSchema.default([]),
	recommendedTopicIds: z.array(z.uuid()).max(12).default([]),
	privateDeliveryFeedback: z.string().max(2000).optional(),
	aiDraftNote: z.string().max(2500).optional(),
	aiDraftGeneratedAt: z.string().optional(),
});

export type MentorScorecardDraftPayloadJson = z.infer<
	typeof mentorScorecardDraftPayloadJsonSchema
>;

export const referenceCalibrationEvaluationJsonSchema = z.object({
	criteriaScores: scorecardCriteriaJsonSchema,
	overallNormalized: z.number().min(0).max(100),
	rationale: z.string().max(3000),
});

export type ReferenceCalibrationEvaluationJson = z.infer<
	typeof referenceCalibrationEvaluationJsonSchema
>;

export const calibrationAgreementDetailsJsonSchema = z.object({
	overallAgreementPercent: z.number().min(0).max(100),
	overallScoreDelta: z.number().min(0).max(100),
	passedThreshold: z.boolean(),
	criteriaComparisons: z.array(
		z.object({
			criterionKey: z.string(),
			criterionName: z.string(),
			mentorLevel: z.number().int().min(1).max(4),
			referenceLevel: z.number().int().min(1).max(4),
			levelDifference: z.number().int().min(0).max(3),
			agreementPercent: z.number().min(0).max(100),
		}),
	),
});

export type CalibrationAgreementDetailsJson = z.infer<
	typeof calibrationAgreementDetailsJsonSchema
>;

// Discord-style Admin-created Squad Rooms (max 6 learners per room).
export const squads = pgTable(
	"squads",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		batchId: uuid("batch_id")
			.notNull()
			.references(() => batches.id, { onDelete: "cascade" }),
		name: varchar("name", { length: 120 }).notNull(),
		maxMembers: integer("max_members").default(6).notNull(),
		status: squadStatusEnum("status").default("open").notNull(),
		createdBy: uuid("created_by")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		...timestamps,
	},
	(table) => [
		check(
			"squads_max_members_range",
			sql`${table.maxMembers} >= 2 AND ${table.maxMembers} <= 6`,
		),
		uniqueIndex("squads_batch_name_unique").on(table.batchId, table.name),
		index("squads_batch_status_idx").on(table.batchId, table.status),
	],
);

// Live interviews only — no audio/video recordings stored.
export const mockInterviews = pgTable(
	"mock_interviews",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		interviewType: interviewTypeEnum("interview_type").notNull(),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		batchId: uuid("batch_id").references(() => batches.id, {
			onDelete: "set null",
		}),
		squadId: uuid("squad_id").references(() => squads.id, {
			onDelete: "set null",
		}),
		// Null when representing an unbooked mentor availability slot.
		candidateUserId: uuid("candidate_user_id").references(() => users.id, {
			onDelete: "set null",
		}),
		candidateEnrollmentId: uuid("candidate_enrollment_id").references(
			() => enrollments.id,
			{ onDelete: "set null" },
		),
		interviewerUserId: uuid("interviewer_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		interviewerEnrollmentId: uuid("interviewer_enrollment_id").references(
			() => enrollments.id,
			{ onDelete: "set null" },
		),
		candidateJoinedAt: timestamp("candidate_joined_at", { withTimezone: true }),
		interviewerJoinedAt: timestamp("interviewer_joined_at", {
			withTimezone: true,
		}),
		noShowUserId: uuid("no_show_user_id").references(() => users.id, {
			onDelete: "set null",
		}),
		peerFormat: peerFormatEnum("peer_format"),
		status: interviewStatusEnum("status").default("slot_open").notNull(),
		scheduledStartAt: timestamp("scheduled_start_at", {
			withTimezone: true,
		}).notNull(),
		scheduledEndAt: timestamp("scheduled_end_at", {
			withTimezone: true,
		}).notNull(),
		// Monday of the interview week in Asia/Dhaka for weekly quota enforcement.
		weekStartDate: date("week_start_date").notNull(),
		meetingUrl: text("meeting_url"),
		interviewGuide: jsonb("interview_guide").$type<InterviewGuideJson>(),
		redoOfInterviewId: uuid("redo_of_interview_id").references(
			(): AnyPgColumn => mockInterviews.id,
			{ onDelete: "set null" },
		),
		// Unscored fallback turns (2-in-4-weeks partner cap exceeded) never affect Readiness Score.
		isScored: boolean("is_scored").default(true).notNull(),
		peerRoomId: uuid("peer_room_id").references(() => peerInterviewRooms.id, {
			onDelete: "set null",
		}),
		// Opaque live SFU room identifier — never a recording URL.
		livekitRoomName: varchar("livekit_room_name", { length: 160 }),
		focusCriteria: jsonb("focus_criteria")
			.$type<string[]>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		// Server-authoritative live session timing & progression for Professional Mock Interviews.
		startedAt: timestamp("started_at", { withTimezone: true }),
		endedAt: timestamp("ended_at", { withTimezone: true }),
		durationSeconds: integer("duration_seconds").default(600).notNull(),
		currentQuestionIndex: integer("current_question_index")
			.default(0)
			.notNull(),
		cancellationReason: text("cancellation_reason"),
		cancelledByUserId: uuid("cancelled_by_user_id").references(() => users.id, {
			onDelete: "set null",
		}),
		...timestamps,
	},
	(table) => [
		check(
			"mock_interviews_time_order",
			sql`${table.scheduledEndAt} > ${table.scheduledStartAt}`,
		),
		check(
			"mock_interviews_no_self_interview",
			sql`${table.candidateUserId} IS NULL OR ${table.candidateUserId} <> ${table.interviewerUserId}`,
		),
		uniqueIndex("mock_interviews_pro_weekly_limit_unique")
			.on(table.candidateUserId, table.weekStartDate)
			.where(
				sql`${table.interviewType} = 'professional' AND ${table.candidateUserId} IS NOT NULL AND ${table.status} IN ('scheduled', 'in_progress', 'completed')`,
			),
		index("mock_interviews_interviewer_start_idx").on(
			table.interviewerUserId,
			table.scheduledStartAt,
		),
		index("mock_interviews_candidate_status_idx").on(
			table.candidateUserId,
			table.status,
		),
		index("mock_interviews_candidate_enrollment_idx").on(
			table.candidateEnrollmentId,
			table.interviewType,
			table.status,
		),
		index("mock_interviews_squad_status_idx").on(table.squadId, table.status),
		index("mock_interviews_peer_room_idx")
			.on(table.peerRoomId)
			.where(sql`${table.peerRoomId} IS NOT NULL`),
	],
);

// Append-only once submitted; Scorecard Corrections create a new row with supersedesId.
export const scorecards = pgTable(
	"scorecards",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		// Null for standardized mentor calibration exercises.
		interviewId: uuid("interview_id").references(() => mockInterviews.id, {
			onDelete: "restrict",
		}),
		scorecardType: scorecardTypeEnum("scorecard_type").notNull(),
		evaluatorUserId: uuid("evaluator_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		candidateUserId: uuid("candidate_user_id").references(() => users.id, {
			onDelete: "restrict",
		}),
		candidateEnrollmentId: uuid("candidate_enrollment_id").references(
			() => enrollments.id,
			{ onDelete: "set null" },
		),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		packId: uuid("pack_id")
			.notNull()
			.references(() => roleKnowledgePacks.id, { onDelete: "restrict" }),
		criteriaScores: jsonb("criteria_scores")
			.$type<ScorecardCriteriaJson>()
			.notNull(),
		overallNormalized: numeric("overall_normalized", {
			precision: 6,
			scale: 3,
		}).notNull(),
		strength: text("strength").notNull(),
		improvementPoint: text("improvement_point").notNull(),
		assessmentNote: text("assessment_note").notNull(),
		mustHaveFlags: jsonb("must_have_flags")
			.$type<MustHaveFlagsJson>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		recommendedTopicIds: uuid("recommended_topic_ids")
			.array()
			.default(sql`'{}'::uuid[]`)
			.notNull(),
		// Private speaking-delivery feedback accessible only to the candidate.
		privateDeliveryFeedback: text("private_delivery_feedback"),
		aiQualityCheck: jsonb("ai_quality_check").$type<AiQualityCheckJson>(),
		supersedesId: uuid("supersedes_id").references(
			(): AnyPgColumn => scorecards.id,
			{ onDelete: "restrict" },
		),
		correctionReason: text("correction_reason"),
		submittedAt: timestamp("submitted_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		...immutableTimestamps,
	},
	(table) => [
		check(
			"scorecards_interview_required_non_calibration",
			sql`${table.scorecardType} = 'mentor_calibration' OR ${table.interviewId} IS NOT NULL`,
		),
		uniqueIndex("scorecards_original_per_evaluator_unique")
			.on(table.interviewId, table.evaluatorUserId)
			.where(
				sql`${table.supersedesId} IS NULL AND ${table.interviewId} IS NOT NULL`,
			),
		index("scorecards_candidate_type_idx").on(
			table.candidateUserId,
			table.scorecardType,
			table.submittedAt,
		),
		index("scorecards_candidate_enrollment_idx")
			.on(table.candidateEnrollmentId)
			.where(sql`${table.candidateEnrollmentId} IS NOT NULL`),
		index("scorecards_evaluator_idx").on(table.evaluatorUserId),
	],
);

// Normalized Mentor specializations, calibration status, and booking capacity (Feature 6 pre-flight, F-36).
export const mentorProfiles = pgTable(
	"mentor_profiles",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		approvedTrackIds: uuid("approved_track_ids")
			.array()
			.default(sql`'{}'::uuid[]`)
			.notNull(),
		isCalibrated: boolean("is_calibrated").default(false).notNull(),
		calibratedAt: timestamp("calibrated_at", { withTimezone: true }),
		headline: text("headline"),
		credentials: text("credentials"),
		title: varchar("title", { length: 120 }),
		company: varchar("company", { length: 120 }),
		avatarUrl: text("avatar_url"),
		bio: text("bio"),
		focusCriteria: jsonb("focus_criteria")
			.$type<string[]>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		calibrationExpiresAt: timestamp("calibration_expires_at", {
			withTimezone: true,
		}),
		weeklyCapacity: integer("weekly_capacity").default(5).notNull(),
		isActive: boolean("is_active").default(true).notNull(),
		...timestamps,
	},
	(table) => [
		check(
			"mentor_profiles_weekly_capacity_positive",
			sql`${table.weeklyCapacity} > 0`,
		),
		uniqueIndex("mentor_profiles_user_unique").on(table.userId),
		index("mentor_profiles_active_calibrated_idx").on(
			table.isActive,
			table.isCalibrated,
		),
		index("mentor_profiles_approved_tracks_gin_idx").using(
			"gin",
			table.approvedTrackIds,
		),
	],
);

// Atomic Mentor availability slots for Feature 6 booking locks (F-36).
export const mentorAvailabilitySlots = pgTable(
	"mentor_availability_slots",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		mentorUserId: uuid("mentor_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		slotStartAt: timestamp("slot_start_at", { withTimezone: true }).notNull(),
		slotEndAt: timestamp("slot_end_at", { withTimezone: true }).notNull(),
		weekStartDate: date("week_start_date").notNull(),
		status: mentorAvailabilitySlotStatusEnum("status")
			.default("open")
			.notNull(),
		bookedInterviewId: uuid("booked_interview_id").references(
			() => mockInterviews.id,
			{ onDelete: "set null" },
		),
		...timestamps,
	},
	(table) => [
		check(
			"mentor_availability_slots_time_order",
			sql`${table.slotEndAt} > ${table.slotStartAt}`,
		),
		uniqueIndex("mentor_availability_slots_mentor_start_unique").on(
			table.mentorUserId,
			table.slotStartAt,
		),
		uniqueIndex("mentor_availability_slots_interview_unique")
			.on(table.bookedInterviewId)
			.where(sql`${table.bookedInterviewId} IS NOT NULL`),
		index("mentor_availability_slots_track_status_start_idx").on(
			table.careerTrackId,
			table.status,
			table.slotStartAt,
		),
	],
);

// Append-only Practice Credit ledger for Feature 5 Peer Mock Interviews (F-36).
export const practiceCreditLedger = pgTable(
	"practice_credit_ledger",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		enrollmentId: uuid("enrollment_id")
			.notNull()
			.references(() => enrollments.id, { onDelete: "restrict" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		interviewId: uuid("interview_id").references(() => mockInterviews.id, {
			onDelete: "set null",
		}),
		eventType: practiceCreditEventTypeEnum("event_type").notNull(),
		delta: integer("delta").notNull(),
		balanceAfter: integer("balance_after").notNull(),
		idempotencyKey: varchar("idempotency_key", { length: 160 }).notNull(),
		note: text("note"),
		...immutableTimestamps,
	},
	(table) => [
		check(
			"practice_credit_ledger_balance_non_negative",
			sql`${table.balanceAfter} >= 0`,
		),
		uniqueIndex("practice_credit_ledger_idempotency_key_unique").on(
			table.idempotencyKey,
		),
		index("practice_credit_ledger_enrollment_created_idx").on(
			table.enrollmentId,
			table.createdAt,
		),
	],
);

// Scheduled 6-seat shared Squad Rooms & separate 2-seat Private 1-on-1 Peer sessions.
export const peerInterviewRooms = pgTable(
	"peer_interview_rooms",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		mode: peerRoomModeEnum("mode").default("peer_shared").notNull(),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		batchId: uuid("batch_id").references(() => batches.id, {
			onDelete: "set null",
		}),
		squadId: uuid("squad_id").references(() => squads.id, {
			onDelete: "set null",
		}),
		topicSkillNodeId: uuid("topic_skill_node_id")
			.notNull()
			.references(() => skillNodes.id, { onDelete: "restrict" }),
		packId: uuid("pack_id")
			.notNull()
			.references(() => roleKnowledgePacks.id, { onDelete: "restrict" }),
		packVersion: varchar("pack_version", { length: 40 }),
		roomLabel: varchar("room_label", { length: 80 }).notNull(),
		capacity: integer("capacity").default(6).notNull(),
		difficulty: peerRoomDifficultyEnum("difficulty")
			.default("intermediate")
			.notNull(),
		privateFormat: peerFormatEnum("private_format"),
		turnDurationSeconds: integer("turn_duration_seconds")
			.default(300)
			.notNull(),
		reconnectWindowSeconds: integer("reconnect_window_seconds")
			.default(60)
			.notNull(),
		scheduledStartAt: timestamp("scheduled_start_at", {
			withTimezone: true,
		}).notNull(),
		cutoffAt: timestamp("cutoff_at", { withTimezone: true }).notNull(),
		startedAt: timestamp("started_at", { withTimezone: true }),
		endedAt: timestamp("ended_at", { withTimezone: true }),
		status: peerRoomStatusEnum("status").default("open").notNull(),
		scheduleRevision: integer("schedule_revision").default(0).notNull(),
		scheduleStatus: peerScheduleStatusEnum("schedule_status")
			.default("pending")
			.notNull(),
		isScored: boolean("is_scored").default(true).notNull(),
		announcement: text("announcement"),
		currentTurnIndex: integer("current_turn_index").default(0).notNull(),
		activeTurnEndsAt: timestamp("active_turn_ends_at", { withTimezone: true }),
		activeTurnRemainingSeconds: integer("active_turn_remaining_seconds"),
		reconnectParticipantUserId: uuid(
			"reconnect_participant_user_id",
		).references(() => users.id, { onDelete: "set null" }),
		reconnectRole: varchar("reconnect_role", { length: 20 }),
		reconnectDeadlineAt: timestamp("reconnect_deadline_at", {
			withTimezone: true,
		}),
		livekitRoomName: varchar("livekit_room_name", { length: 160 }),
		// Stored server-side only; never serialized directly to candidates or observers.
		questionBank: jsonb("question_bank").$type<InterviewQuestionBankJson>(),
		createdBy: uuid("created_by").references(() => users.id, {
			onDelete: "set null",
		}),
		...timestamps,
	},
	(table) => [
		check(
			"peer_interview_rooms_capacity_range",
			sql`${table.capacity} >= 2 AND ${table.capacity} <= 6`,
		),
		uniqueIndex("peer_interview_rooms_livekit_name_unique")
			.on(table.livekitRoomName)
			.where(sql`${table.livekitRoomName} IS NOT NULL`),
		index("peer_interview_rooms_batch_status_start_idx").on(
			table.batchId,
			table.status,
			table.scheduledStartAt,
		),
		index("peer_interview_rooms_track_mode_status_idx").on(
			table.careerTrackId,
			table.mode,
			table.status,
		),
		index("peer_interview_rooms_cutoff_idx")
			.on(table.cutoffAt)
			.where(sql`${table.status} IN ('open', 'lobby_open')`),
		index("peer_interview_rooms_active_turn_ends_idx")
			.on(table.activeTurnEndsAt)
			.where(sql`${table.status} = 'in_progress'`),
		index("peer_interview_rooms_reconnect_deadline_idx")
			.on(table.reconnectDeadlineAt)
			.where(sql`${table.reconnectDeadlineAt} IS NOT NULL`),
	],
);

export const peerRoomParticipants = pgTable(
	"peer_room_participants",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		roomId: uuid("room_id")
			.notNull()
			.references(() => peerInterviewRooms.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		enrollmentId: uuid("enrollment_id")
			.notNull()
			.references(() => enrollments.id, { onDelete: "cascade" }),
		seatNumber: integer("seat_number").notNull(),
		consentedToShared: boolean("consented_to_shared").default(false).notNull(),
		consentedAt: timestamp("consented_at", { withTimezone: true }),
		consentedToUnscored: boolean("consented_to_unscored")
			.default(false)
			.notNull(),
		lobbyStatus: peerLobbyStatusEnum("lobby_status")
			.default("waiting")
			.notNull(),
		liveStatus: peerLiveStatusEnum("live_status")
			.default("not_joined")
			.notNull(),
		lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
		leftDeliberately: boolean("left_deliberately").default(false).notNull(),
		// Strictly isolated to the owning participant.
		privateObserverNotes: text("private_observer_notes").default("").notNull(),
		...timestamps,
	},
	(table) => [
		check(
			"peer_room_participants_seat_range",
			sql`${table.seatNumber} >= 1 AND ${table.seatNumber} <= 6`,
		),
		uniqueIndex("peer_room_participants_room_user_unique").on(
			table.roomId,
			table.userId,
		),
		uniqueIndex("peer_room_participants_room_seat_unique").on(
			table.roomId,
			table.seatNumber,
		),
		index("peer_room_participants_user_room_idx").on(
			table.userId,
			table.roomId,
		),
		index("peer_room_participants_room_lobby_status_idx").on(
			table.roomId,
			table.lobbyStatus,
		),
	],
);

export const peerRoomTurns = pgTable(
	"peer_room_turns",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		roomId: uuid("room_id")
			.notNull()
			.references(() => peerInterviewRooms.id, { onDelete: "cascade" }),
		revision: integer("revision").notNull(),
		turnNumber: integer("turn_number").notNull(),
		interviewerUserId: uuid("interviewer_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		candidateUserId: uuid("candidate_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		interviewerEnrollmentId: uuid("interviewer_enrollment_id").references(
			() => enrollments.id,
			{ onDelete: "set null" },
		),
		candidateEnrollmentId: uuid("candidate_enrollment_id").references(
			() => enrollments.id,
			{ onDelete: "set null" },
		),
		questionId: varchar("question_id", { length: 80 }).notNull(),
		questionOffset: integer("question_offset").default(0).notNull(),
		status: peerTurnStatusEnum("status").default("upcoming").notNull(),
		isScored: boolean("is_scored").default(true).notNull(),
		isFinalTurn: boolean("is_final_turn").default(false).notNull(),
		mockInterviewId: uuid("mock_interview_id").references(
			() => mockInterviews.id,
			{ onDelete: "set null" },
		),
		startedAt: timestamp("started_at", { withTimezone: true }),
		pausedAt: timestamp("paused_at", { withTimezone: true }),
		remainingSeconds: integer("remaining_seconds"),
		completedAt: timestamp("completed_at", { withTimezone: true }),
		...timestamps,
	},
	(table) => [
		check(
			"peer_room_turns_no_self_interview",
			sql`${table.interviewerUserId} <> ${table.candidateUserId}`,
		),
		uniqueIndex("peer_room_turns_active_room_turn_num_unique")
			.on(table.roomId, table.turnNumber)
			.where(sql`${table.status} <> 'cancelled_departure'`),
		uniqueIndex("peer_room_turns_mock_interview_unique")
			.on(table.mockInterviewId)
			.where(sql`${table.mockInterviewId} IS NOT NULL`),
		index("peer_room_turns_room_status_num_idx").on(
			table.roomId,
			table.status,
			table.turnNumber,
		),
		index("peer_room_turns_interviewer_idx").on(table.interviewerUserId),
		index("peer_room_turns_candidate_idx").on(table.candidateUserId),
	],
);

export const peerScorecardDrafts = pgTable(
	"peer_scorecard_drafts",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		roomId: uuid("room_id")
			.notNull()
			.references(() => peerInterviewRooms.id, { onDelete: "cascade" }),
		turnId: uuid("turn_id")
			.notNull()
			.references(() => peerRoomTurns.id, { onDelete: "cascade" }),
		evaluatorUserId: uuid("evaluator_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		candidateUserId: uuid("candidate_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		payload: jsonb("payload").$type<PeerScorecardDraftPayloadJson>().notNull(),
		submittedScorecardId: uuid("submitted_scorecard_id").references(
			() => scorecards.id,
			{ onDelete: "set null" },
		),
		...timestamps,
	},
	(table) => [
		uniqueIndex("peer_scorecard_drafts_turn_evaluator_unique").on(
			table.turnId,
			table.evaluatorUserId,
		),
		index("peer_scorecard_drafts_room_evaluator_idx").on(
			table.roomId,
			table.evaluatorUserId,
		),
	],
);

export const peerMakeupOffers = pgTable(
	"peer_makeup_offers",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		roomId: uuid("room_id")
			.notNull()
			.references(() => peerInterviewRooms.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		enrollmentId: uuid("enrollment_id")
			.notNull()
			.references(() => enrollments.id, { onDelete: "cascade" }),
		missingRole: peerMissingRoleEnum("missing_role").notNull(),
		reason: text("reason").notNull(),
		status: peerMakeupStatusEnum("status").default("available").notNull(),
		redeemedRoomId: uuid("redeemed_room_id").references(
			() => peerInterviewRooms.id,
			{ onDelete: "set null" },
		),
		expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
		...timestamps,
	},
	(table) => [
		uniqueIndex("peer_makeup_offers_room_user_role_unique").on(
			table.roomId,
			table.userId,
			table.missingRole,
		),
		index("peer_makeup_offers_enrollment_status_idx").on(
			table.enrollmentId,
			table.status,
		),
	],
);

export const privatePracticeRequests = pgTable(
	"private_practice_requests",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		enrollmentId: uuid("enrollment_id")
			.notNull()
			.references(() => enrollments.id, { onDelete: "cascade" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		batchId: uuid("batch_id").references(() => batches.id, {
			onDelete: "set null",
		}),
		squadId: uuid("squad_id").references(() => squads.id, {
			onDelete: "set null",
		}),
		topicSkillNodeId: uuid("topic_skill_node_id")
			.notNull()
			.references(() => skillNodes.id, { onDelete: "restrict" }),
		difficulty: peerRoomDifficultyEnum("difficulty")
			.default("intermediate")
			.notNull(),
		preferredFormat: peerFormatEnum("preferred_format")
			.default("role_swap")
			.notNull(),
		preferredStartAt: timestamp("preferred_start_at", {
			withTimezone: true,
		}).notNull(),
		status: privateMatchStatusEnum("status").default("searching").notNull(),
		matchedRoomId: uuid("matched_room_id").references(
			() => peerInterviewRooms.id,
			{ onDelete: "set null" },
		),
		matchedSource: privateMatchSourceEnum("matched_source"),
		...timestamps,
	},
	(table) => [
		index("private_practice_requests_track_status_start_idx").on(
			table.careerTrackId,
			table.status,
			table.preferredStartAt,
		),
		index("private_practice_requests_user_status_idx").on(
			table.userId,
			table.status,
		),
	],
);

export const interviewIssueReports = pgTable(
	"interview_issue_reports",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		reporterUserId: uuid("reporter_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		peerRoomId: uuid("peer_room_id").references(() => peerInterviewRooms.id, {
			onDelete: "set null",
		}),
		mockInterviewId: uuid("mock_interview_id").references(
			() => mockInterviews.id,
			{ onDelete: "set null" },
		),
		category: interviewIssueCategoryEnum("category").notNull(),
		description: text("description").notNull(),
		reviewRequestId: uuid("review_request_id").references(
			() => reviewRequests.id,
			{ onDelete: "set null" },
		),
		status: interviewIssueStatusEnum("status").default("open").notNull(),
		...timestamps,
	},
	(table) => [
		index("interview_issue_reports_reporter_idx").on(table.reporterUserId),
		index("interview_issue_reports_room_idx")
			.on(table.peerRoomId)
			.where(sql`${table.peerRoomId} IS NOT NULL`),
		index("interview_issue_reports_status_idx").on(table.status),
	],
);

export const mentorScorecardDrafts = pgTable(
	"mentor_scorecard_drafts",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		interviewId: uuid("interview_id")
			.notNull()
			.references(() => mockInterviews.id, { onDelete: "cascade" }),
		mentorUserId: uuid("mentor_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		payload: jsonb("payload")
			.$type<MentorScorecardDraftPayloadJson>()
			.notNull(),
		submittedScorecardId: uuid("submitted_scorecard_id").references(
			() => scorecards.id,
			{ onDelete: "set null" },
		),
		...timestamps,
	},
	(table) => [
		uniqueIndex("mentor_scorecard_drafts_interview_mentor_unique").on(
			table.interviewId,
			table.mentorUserId,
		),
		index("mentor_scorecard_drafts_mentor_idx").on(table.mentorUserId),
	],
);

export const mentorCalibrationAssessments = pgTable(
	"mentor_calibration_assessments",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		mentorUserId: uuid("mentor_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		packId: uuid("pack_id")
			.notNull()
			.references(() => roleKnowledgePacks.id, { onDelete: "restrict" }),
		assignedByAdminId: uuid("assigned_by_admin_id").references(() => users.id, {
			onDelete: "set null",
		}),
		title: varchar("title", { length: 200 }).notNull(),
		sampleTranscript: text("sample_transcript").notNull(),
		// Reference evaluation is strictly hidden from the mentor until after submission.
		referenceEvaluation: jsonb("reference_evaluation")
			.$type<ReferenceCalibrationEvaluationJson>()
			.notNull(),
		agreementThresholdPercent: numeric("agreement_threshold_percent", {
			precision: 5,
			scale: 2,
		})
			.default("80.00")
			.notNull(),
		status: calibrationAssessmentStatusEnum("status")
			.default("assigned")
			.notNull(),
		mentorScorecardId: uuid("mentor_scorecard_id").references(
			() => scorecards.id,
			{ onDelete: "set null" },
		),
		agreementScorePercent: numeric("agreement_score_percent", {
			precision: 5,
			scale: 2,
		}),
		agreementDetails: jsonb(
			"agreement_details",
		).$type<CalibrationAgreementDetailsJson | null>(),
		dueAt: timestamp("due_at", { withTimezone: true }),
		submittedAt: timestamp("submitted_at", { withTimezone: true }),
		reviewedByAdminId: uuid("reviewed_by_admin_id").references(() => users.id, {
			onDelete: "set null",
		}),
		reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
		...timestamps,
	},
	(table) => [
		index("mentor_calibration_assessments_mentor_status_idx").on(
			table.mentorUserId,
			table.status,
		),
		index("mentor_calibration_assessments_track_idx").on(table.careerTrackId),
	],
);

export type Squad = typeof squads.$inferSelect;
export type NewSquad = typeof squads.$inferInsert;
export type MockInterview = typeof mockInterviews.$inferSelect;
export type NewMockInterview = typeof mockInterviews.$inferInsert;
export type Scorecard = typeof scorecards.$inferSelect;
export type NewScorecard = typeof scorecards.$inferInsert;
export type MentorProfile = typeof mentorProfiles.$inferSelect;
export type NewMentorProfile = typeof mentorProfiles.$inferInsert;
export type MentorAvailabilitySlot =
	typeof mentorAvailabilitySlots.$inferSelect;
export type NewMentorAvailabilitySlot =
	typeof mentorAvailabilitySlots.$inferInsert;
export type PracticeCreditLedgerEntry =
	typeof practiceCreditLedger.$inferSelect;
export type NewPracticeCreditLedgerEntry =
	typeof practiceCreditLedger.$inferInsert;
export type PeerInterviewRoom = typeof peerInterviewRooms.$inferSelect;
export type NewPeerInterviewRoom = typeof peerInterviewRooms.$inferInsert;
export type PeerRoomParticipant = typeof peerRoomParticipants.$inferSelect;
export type NewPeerRoomParticipant = typeof peerRoomParticipants.$inferInsert;
export type PeerRoomTurn = typeof peerRoomTurns.$inferSelect;
export type NewPeerRoomTurn = typeof peerRoomTurns.$inferInsert;
export type PeerScorecardDraft = typeof peerScorecardDrafts.$inferSelect;
export type NewPeerScorecardDraft = typeof peerScorecardDrafts.$inferInsert;
export type PeerMakeupOffer = typeof peerMakeupOffers.$inferSelect;
export type NewPeerMakeupOffer = typeof peerMakeupOffers.$inferInsert;
export type PrivatePracticeRequest =
	typeof privatePracticeRequests.$inferSelect;
export type NewPrivatePracticeRequest =
	typeof privatePracticeRequests.$inferInsert;
export type InterviewIssueReport = typeof interviewIssueReports.$inferSelect;
export type NewInterviewIssueReport = typeof interviewIssueReports.$inferInsert;
export type MentorScorecardDraft = typeof mentorScorecardDrafts.$inferSelect;
export type NewMentorScorecardDraft = typeof mentorScorecardDrafts.$inferInsert;
export type MentorCalibrationAssessment =
	typeof mentorCalibrationAssessments.$inferSelect;
export type NewMentorCalibrationAssessment =
	typeof mentorCalibrationAssessments.$inferInsert;
