import { sql } from "drizzle-orm";
import {
	type AnyPgColumn,
	boolean,
	check,
	index,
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
import { recruiterCompanies } from "./recruitment.js";

export const userRoleEnum = pgEnum("user_role", [
	"learner",
	"mentor",
	"platform_admin",
	"recruiter",
]);

export const userStatusEnum = pgEnum("user_status", [
	"pending_invite",
	"active",
	"suspended",
	"deleted",
]);

export const authProviderEnum = pgEnum("auth_provider", [
	"credential",
	"google",
]);

export const userProfileJsonSchema = z.object({
	headline: z.string().max(200).optional(),
	education: z.string().max(500).optional(),
	experienceSummary: z.string().max(2000).optional(),
	existingSkills: z.array(z.string().max(100)).optional(),
	previousTraining: z.string().max(1000).optional(),
	city: z.string().max(120).optional(),
	educationLevel: z.string().max(80).optional(),
	institution: z.string().max(200).optional(),
	fieldOfStudy: z.string().max(160).optional(),
	currentStatus: z.string().max(80).optional(),
	portfolioUrl: z.url().optional(),
	linkedinUrl: z.url().optional(),
	githubUrl: z.url().optional(),
});

export type UserProfileJson = z.infer<typeof userProfileJsonSchema>;

export const mentorNotificationPreferencesSchema = z.object({
	emailReminders: z.boolean().default(true),
	inAppReminders: z.boolean().default(true),
	upcomingInterviewLeadMinutes: z.number().int().min(5).max(1440).default(30),
	pendingScorecardAlerts: z.boolean().default(true),
	disputeAlerts: z.boolean().default(true),
	payoutAlerts: z.boolean().default(true),
	calibrationAlerts: z.boolean().default(true),
});

export type MentorNotificationPreferences = z.infer<
	typeof mentorNotificationPreferencesSchema
>;

export const mentorProfileJsonSchema = z.object({
	screeningStatus: z
		.enum(["pending", "in_review", "approved", "rejected", "suspended"])
		.default("pending"),
	expertiseTrackIds: z.array(z.uuid()).default([]),
	calibrationStatus: z
		.enum(["uncalibrated", "calibrated", "recalibration_required", "expired"])
		.default("uncalibrated"),
	calibrationScore: z.number().min(0).max(100).optional(),
	calibrationExpiresAt: z.string().optional(),
	credentialsSummary: z.string().max(1000).optional(),
	payoutMethod: z
		.object({
			provider: z.enum(["bkash", "nagad", "bank"]),
			accountMasked: z.string().max(64),
		})
		.optional(),
	notificationPreferences: mentorNotificationPreferencesSchema.optional(),
});

export type MentorProfileJson = z.infer<typeof mentorProfileJsonSchema>;

export const users = pgTable(
	"users",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		email: varchar("email", { length: 255 }),
		phone: varchar("phone", { length: 32 }),
		passwordHash: text("password_hash"),
		authProvider: authProviderEnum("auth_provider")
			.default("credential")
			.notNull(),
		googleId: varchar("google_id", { length: 255 }),
		fullName: varchar("full_name", { length: 160 }).notNull(),
		avatarUrl: text("avatar_url"),
		avatarPublicId: varchar("avatar_public_id", { length: 255 }),
		role: userRoleEnum("role").default("learner").notNull(),
		status: userStatusEnum("status").default("active").notNull(),
		emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
		phoneVerifiedAt: timestamp("phone_verified_at", { withTimezone: true }),
		verificationTokenHash: text("verification_token_hash"),
		verificationExpiresAt: timestamp("verification_expires_at", {
			withTimezone: true,
		}),
		inviteTokenHash: text("invite_token_hash"),
		inviteExpiresAt: timestamp("invite_expires_at", { withTimezone: true }),
		mustChangePassword: boolean("must_change_password")
			.default(false)
			.notNull(),
		recruiterCompanyId: uuid("recruiter_company_id").references(
			(): AnyPgColumn => recruiterCompanies.id,
			{ onDelete: "set null" },
		),
		profile: jsonb("profile")
			.$type<UserProfileJson>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		mentorProfile: jsonb("mentor_profile").$type<MentorProfileJson>(),
		sessionsRevokedAt: timestamp("sessions_revoked_at", { withTimezone: true }),
		deletedAt: timestamp("deleted_at", { withTimezone: true }),
		...timestamps,
	},
	(table) => [
		check(
			"users_contact_required",
			sql`${table.email} IS NOT NULL OR ${table.phone} IS NOT NULL`,
		),
		check(
			"users_email_lowercase",
			sql`${table.email} IS NULL OR ${table.email} = lower(${table.email})`,
		),
		uniqueIndex("users_email_unique").on(table.email),
		uniqueIndex("users_phone_unique").on(table.phone),
		uniqueIndex("users_google_id_unique").on(table.googleId),
		index("users_role_status_idx").on(table.role, table.status),
		index("users_recruiter_company_idx").on(table.recruiterCompanyId),
	],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
