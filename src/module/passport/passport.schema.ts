import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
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
import { timestamps } from "../../lib/db-columns.js";
import { users } from "../auth/auth.schema.js";
import { careerTracks } from "../career-track/career-track.schema.js";
import { enrollments } from "../enrollment/enrollment.schema.js";

export const passportStatusEnum = pgEnum("passport_status", [
	"active",
	"expired",
	"revoked",
]);

export const mentorAssessmentLevelEnum = pgEnum("mentor_assessment_level", [
	"developing",
	"proficient",
	"job_ready",
]);

// Frozen evidence snapshot — excludes interview audio/video recordings.
export const passportEvidenceJsonSchema = z.object({
	candidateFullName: z.string(),
	verifiedContactChannel: z.enum(["email", "phone", "both"]),
	careerTrackName: z.string(),
	skillAssessments: z.array(
		z.object({
			skillNodeId: z.uuid(),
			skillName: z.string(),
			score: z.number().min(0).max(100),
			evidenceSource: z.enum(["mentor_verified", "ai_assessed"]),
		}),
	),
	mustHaveFlags: z.array(
		z.object({
			skillNodeId: z.uuid(),
			skillName: z.string(),
			level: z.literal(1),
		}),
	),
	mentorCredentials: z.array(
		z.object({
			mentorName: z.string(),
			credentialsSummary: z.string(),
			calibrationStatus: z.string(),
			approvedStatement: z.string(),
		}),
	),
	workSamples: z
		.array(
			z.object({
				title: z.string(),
				summary: z.string(),
				assessmentType: z.enum(["mentor_verified", "ai_assessed"]),
			}),
		)
		.default([]),
	verifiedAchievements: z.array(z.string()).default([]),
	issuer: z.string().default("Pathvani"),
});

export type PassportEvidenceJson = z.infer<typeof passportEvidenceJsonSchema>;

export const passportShareLinkJsonSchema = z.object({
	token: z.string(),
	label: z.string().optional(),
	includeWorkSamples: z.boolean().default(true),
	includeAchievements: z.boolean().default(true),
	expiresAt: z.string().optional(),
	revokedAt: z.string().optional(),
	createdAt: z.string(),
});

export const passportShareLinksJsonSchema = z.array(
	passportShareLinkJsonSchema,
);
export type PassportShareLinksJson = z.infer<
	typeof passportShareLinksJsonSchema
>;

// Passports are revoked, never deleted.
export const readinessPassports = pgTable(
	"readiness_passports",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		enrollmentId: uuid("enrollment_id")
			.notNull()
			.references(() => enrollments.id, { onDelete: "restrict" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		verificationCode: varchar("verification_code", { length: 64 }).notNull(),
		status: passportStatusEnum("status").default("active").notNull(),
		mentorScoreSnapshot: numeric("mentor_score_snapshot", {
			precision: 5,
			scale: 2,
		}).notNull(),
		assessmentLevel: mentorAssessmentLevelEnum("assessment_level").notNull(),
		completedInterviewsCount: integer("completed_interviews_count").notNull(),
		evidenceSnapshot: jsonb("evidence_snapshot")
			.$type<PassportEvidenceJson>()
			.notNull(),
		digitalSignature: text("digital_signature").notNull(),
		shareLinks: jsonb("share_links")
			.$type<PassportShareLinksJson>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		approvedBy: uuid("approved_by")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		approvedAt: timestamp("approved_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		issuedAt: timestamp("issued_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
		revokedAt: timestamp("revoked_at", { withTimezone: true }),
		revokedBy: uuid("revoked_by").references(() => users.id, {
			onDelete: "restrict",
		}),
		revocationReason: text("revocation_reason"),
		supersedesId: uuid("supersedes_id").references(
			(): AnyPgColumn => readinessPassports.id,
			{ onDelete: "restrict" },
		),
		...timestamps,
	},
	(table) => [
		uniqueIndex("readiness_passports_verification_code_unique").on(
			table.verificationCode,
		),
		uniqueIndex("readiness_passports_active_enrollment_unique")
			.on(table.enrollmentId)
			.where(sql`${table.status} = 'active'`),
		index("readiness_passports_user_status_idx").on(table.userId, table.status),
		index("readiness_passports_share_links_gin_idx").using(
			"gin",
			table.shareLinks,
		),
	],
);

export type ReadinessPassport = typeof readinessPassports.$inferSelect;
export type NewReadinessPassport = typeof readinessPassports.$inferInsert;
