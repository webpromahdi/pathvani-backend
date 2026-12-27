import { sql } from "drizzle-orm";
import {
	check,
	date,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { z } from "zod";
import { timestamps } from "../columns.js";
import { users } from "./auth.js";
import { careerTracks } from "./career-track.js";
import { enrollments } from "./enrollment.js";
import { readinessPassports } from "./passport.js";

export const companyVerificationStatusEnum = pgEnum(
	"company_verification_status",
	["pending", "verified", "rejected", "suspended"],
);

export const employmentTypeEnum = pgEnum("employment_type", [
	"full_time",
	"part_time",
	"internship",
	"contract",
]);

export const workModeEnum = pgEnum("work_mode", ["onsite", "hybrid", "remote"]);

export const jobPostStatusEnum = pgEnum("job_post_status", [
	"draft",
	"submitted",
	"under_review",
	"changes_requested",
	"approved",
	"published",
	"rejected",
	"suspended",
	"closed",
]);

export const jobApplicationStatusEnum = pgEnum("job_application_status", [
	"applied",
	"viewed",
	"shortlisted",
	"interview",
	"offer",
	"hired",
	"not_selected",
	"withdrawn",
	"position_closed",
]);

export const jobRequiredSkillsJsonSchema = z.array(z.string().min(1).max(120));
export type JobRequiredSkillsJson = z.infer<typeof jobRequiredSkillsJsonSchema>;

export const recruiterCompanies = pgTable(
	"recruiter_companies",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		name: varchar("name", { length: 200 }).notNull(),
		officialEmailDomain: varchar("official_email_domain", {
			length: 255,
		}).notNull(),
		registrationNumber: varchar("registration_number", { length: 120 }),
		tradeLicenseRef: varchar("trade_license_ref", { length: 160 }),
		taxId: varchar("tax_id", { length: 120 }),
		websiteUrl: text("website_url"),
		description: text("description"),
		verificationStatus: companyVerificationStatusEnum("verification_status")
			.default("pending")
			.notNull(),
		verifiedBy: uuid("verified_by").references(() => users.id, {
			onDelete: "set null",
		}),
		verifiedAt: timestamp("verified_at", { withTimezone: true }),
		...timestamps,
	},
	(table) => [
		uniqueIndex("recruiter_companies_domain_unique").on(
			table.officialEmailDomain,
		),
		index("recruiter_companies_status_idx").on(table.verificationStatus),
	],
);

export const jobPosts = pgTable(
	"job_posts",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		recruiterCompanyId: uuid("recruiter_company_id")
			.notNull()
			.references(() => recruiterCompanies.id, { onDelete: "restrict" }),
		createdByUserId: uuid("created_by_user_id")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		careerTrackId: uuid("career_track_id")
			.notNull()
			.references(() => careerTracks.id, { onDelete: "restrict" }),
		compatibleTrackIds: uuid("compatible_track_ids")
			.array()
			.default(sql`'{}'::uuid[]`)
			.notNull(),
		title: varchar("title", { length: 200 }).notNull(),
		description: text("description").notNull(),
		requiredSkills: jsonb("required_skills")
			.$type<JobRequiredSkillsJson>()
			.default(sql`'[]'::jsonb`)
			.notNull(),
		employmentType: employmentTypeEnum("employment_type").notNull(),
		workMode: workModeEnum("work_mode").notNull(),
		location: varchar("location", { length: 160 }).notNull(),
		// Mandatory salary range in BDT per Doc §10.5.
		salaryMinBdt: integer("salary_min_bdt").notNull(),
		salaryMaxBdt: integer("salary_max_bdt").notNull(),
		applicationDeadline: date("application_deadline").notNull(),
		applicationProcedure: text("application_procedure").notNull(),
		status: jobPostStatusEnum("status").default("draft").notNull(),
		reviewedBy: uuid("reviewed_by").references(() => users.id, {
			onDelete: "set null",
		}),
		reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
		reviewNote: text("review_note"),
		...timestamps,
	},
	(table) => [
		check(
			"job_posts_salary_range_valid",
			sql`${table.salaryMinBdt} > 0 AND ${table.salaryMaxBdt} >= ${table.salaryMinBdt}`,
		),
		index("job_posts_status_track_deadline_idx").on(
			table.status,
			table.careerTrackId,
			table.applicationDeadline,
		),
		index("job_posts_company_idx").on(table.recruiterCompanyId),
		index("job_posts_compatible_tracks_gin_idx").using(
			"gin",
			table.compatibleTrackIds,
		),
	],
);

export const jobApplications = pgTable(
	"job_applications",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		jobPostId: uuid("job_post_id")
			.notNull()
			.references(() => jobPosts.id, { onDelete: "restrict" }),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		enrollmentId: uuid("enrollment_id")
			.notNull()
			.references(() => enrollments.id, { onDelete: "restrict" }),
		passportId: uuid("passport_id")
			.notNull()
			.references(() => readinessPassports.id, { onDelete: "restrict" }),
		passportShareToken: varchar("passport_share_token", {
			length: 128,
		}).notNull(),
		cvSnapshotUrl: text("cv_snapshot_url"),
		coverLetter: text("cover_letter"),
		applicationNote: text("application_note"),
		status: jobApplicationStatusEnum("status").default("applied").notNull(),
		statusUpdatedAt: timestamp("status_updated_at", { withTimezone: true })
			.defaultNow()
			.notNull(),
		...timestamps,
	},
	(table) => [
		uniqueIndex("job_applications_job_user_unique").on(
			table.jobPostId,
			table.userId,
		),
		index("job_applications_job_status_idx").on(table.jobPostId, table.status),
		index("job_applications_user_idx").on(table.userId),
		index("job_applications_enrollment_idx").on(table.enrollmentId),
		index("job_applications_passport_idx").on(table.passportId),
	],
);

export type RecruiterCompany = typeof recruiterCompanies.$inferSelect;
export type NewRecruiterCompany = typeof recruiterCompanies.$inferInsert;
export type JobPost = typeof jobPosts.$inferSelect;
export type NewJobPost = typeof jobPosts.$inferInsert;
export type JobApplication = typeof jobApplications.$inferSelect;
export type NewJobApplication = typeof jobApplications.$inferInsert;
