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
import { careerTracks, roleKnowledgePacks } from "./career-track.js";
import { enrollments } from "./enrollment.js";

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
