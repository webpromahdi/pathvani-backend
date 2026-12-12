import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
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
import { immutableTimestamps, timestamps } from "../../lib/db-columns.js";
import { users } from "../auth/auth.schema.js";
import { batches } from "../batch/batch.schema.js";
import {
	careerTracks,
	roleKnowledgePacks,
} from "../career-track/career-track.schema.js";
import { enrollments } from "../enrollment/enrollment.schema.js";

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
		index("scorecards_evaluator_idx").on(table.evaluatorUserId),
	],
);

export type Squad = typeof squads.$inferSelect;
export type NewSquad = typeof squads.$inferInsert;
export type MockInterview = typeof mockInterviews.$inferSelect;
export type NewMockInterview = typeof mockInterviews.$inferInsert;
export type Scorecard = typeof scorecards.$inferSelect;
export type NewScorecard = typeof scorecards.$inferInsert;
