import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getEnvConfig } from "../config/index.js";
import { getDb } from "../db/index.js";
import {
	type MentorProfileJson,
	type User,
	type UserProfileJson,
	users,
} from "../db/schema/auth.js";
import { careerTracks } from "../db/schema/career-track.js";
import { recruiterCompanies } from "../db/schema/recruitment.js";
import { configurations } from "../db/schema/scoring.js";
import { recordAuditLog } from "../modules/audit-log/audit-log.service.js";
import {
	type ConfigType,
	DEFAULT_CONFIGURATION_PAYLOADS,
} from "../modules/configuration/configuration.validation.js";
import { hashPassword } from "./password.js";

const seedEmailSchema = z.email().trim().toLowerCase().max(255);
const seedPasswordSchema = z
	.string()
	.min(8, "Seed password must be at least 8 characters")
	.max(128);

interface SeedRoleUserOptions {
	label: string;
	role: User["role"];
	name: string | undefined;
	defaultName: string;
	email: string | undefined;
	password: string | undefined;
	profile?: UserProfileJson;
	mentorProfile?: MentorProfileJson | null;
	recruiterCompanyId?: string | null;
}

async function seedRoleUser(opts: SeedRoleUserOptions): Promise<string | null> {
	const {
		label,
		role,
		name,
		defaultName,
		email,
		password,
		profile = {},
		mentorProfile = null,
		recruiterCompanyId = null,
	} = opts;

	if (!email || !password) {
		console.log(
			`[Seed] Skipping ${label} (email or password not set in .env).`,
		);
		return null;
	}

	const emailParsed = seedEmailSchema.safeParse(email);
	if (!emailParsed.success) {
		console.error(`[Seed] Invalid email format for ${label} — skipping.`);
		return null;
	}

	const passwordParsed = seedPasswordSchema.safeParse(password);
	if (!passwordParsed.success) {
		console.error(
			`[Seed] Weak password for ${label} (minimum 8 characters) — skipping.`,
		);
		return null;
	}

	const normalizedEmail = emailParsed.data;
	const db = getDb();

	const existing = await db
		.select({ id: users.id })
		.from(users)
		.where(eq(users.email, normalizedEmail))
		.limit(1);

	if (existing[0]) {
		console.log(`[Seed] ${label} already exists — skipping.`);
		return existing[0].id;
	}

	const fullName = (name?.trim() || defaultName).slice(0, 160);
	const passwordHash = await hashPassword(passwordParsed.data);

	const created = await db.transaction(async (tx) => {
		const inserted = await tx
			.insert(users)
			.values({
				fullName,
				email: normalizedEmail,
				passwordHash,
				authProvider: "credential",
				role,
				status: "active",
				emailVerifiedAt: new Date(),
				mustChangePassword: false,
				recruiterCompanyId,
				profile,
				mentorProfile,
			})
			.returning({ id: users.id });

		const createdUser = inserted[0];
		if (!createdUser) {
			throw new Error(`Failed to insert ${label}.`);
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: createdUser.id,
				targetType: "user",
				targetId: createdUser.id,
				action: "seed.default_role_created",
				metadata: {
					role,
					label,
				},
			},
			tx,
		);

		return createdUser;
	});

	console.log(`[Seed] ${label} seeded successfully.`);
	return created.id;
}

export async function seedPlatformAdmin(): Promise<string | null> {
	try {
		const config = getEnvConfig();
		return await seedRoleUser({
			label: "Platform Admin",
			role: "platform_admin",
			name: config.SEED_ADMIN_NAME,
			defaultName: "Pathvani Platform Admin",
			email: config.SEED_ADMIN_EMAIL,
			password: config.SEED_ADMIN_PASSWORD,
		});
	} catch (error) {
		console.error(
			"[Seed] Error seeding Platform Admin:",
			error instanceof Error ? error.message : error,
		);
		return null;
	}
}

export async function seedTesterLearner(): Promise<string | null> {
	try {
		const config = getEnvConfig();
		return await seedRoleUser({
			label: "Tester Learner",
			role: "learner",
			name: config.SEED_LEARNER_NAME,
			defaultName: "Pathvani Tester Learner",
			email: config.SEED_LEARNER_EMAIL,
			password: config.SEED_LEARNER_PASSWORD,
			profile: {
				headline: "Aspiring Software Engineer",
				education: "B.Sc. in Computer Science & Engineering",
				existingSkills: ["JavaScript", "TypeScript", "React", "Node.js", "SQL"],
			},
		});
	} catch (error) {
		console.error(
			"[Seed] Error seeding Tester Learner:",
			error instanceof Error ? error.message : error,
		);
		return null;
	}
}

export async function seedTesterMentor(): Promise<string | null> {
	try {
		const config = getEnvConfig();
		if (!config.SEED_MENTOR_EMAIL || !config.SEED_MENTOR_PASSWORD) {
			console.log(
				"[Seed] Skipping Tester Mentor (email or password not set in .env).",
			);
			return null;
		}

		const db = getDb();
		const activeTracks = await db
			.select({ id: careerTracks.id })
			.from(careerTracks)
			.where(eq(careerTracks.isActive, true));

		const calibrationExpiresAt = new Date();
		calibrationExpiresAt.setUTCFullYear(
			calibrationExpiresAt.getUTCFullYear() + 1,
		);

		return await seedRoleUser({
			label: "Tester Mentor",
			role: "mentor",
			name: config.SEED_MENTOR_NAME,
			defaultName: "Pathvani Tester Mentor",
			email: config.SEED_MENTOR_EMAIL,
			password: config.SEED_MENTOR_PASSWORD,
			profile: {
				headline: "Senior Full-Stack Engineer & Technical Interviewer",
				experienceSummary:
					"7+ years building production web systems and mentoring engineering candidates.",
			},
			mentorProfile: {
				screeningStatus: "approved",
				expertiseTrackIds: activeTracks.map((track) => track.id),
				calibrationStatus: "calibrated",
				calibrationScore: 92,
				calibrationExpiresAt: calibrationExpiresAt.toISOString(),
				credentialsSummary:
					"Seeded calibrated mentor account for local development and testing.",
			},
		});
	} catch (error) {
		console.error(
			"[Seed] Error seeding Tester Mentor:",
			error instanceof Error ? error.message : error,
		);
		return null;
	}
}

export async function seedTesterRecruiter(
	verifierUserId: string | null = null,
): Promise<string | null> {
	try {
		const config = getEnvConfig();
		if (!config.SEED_RECRUITER_EMAIL || !config.SEED_RECRUITER_PASSWORD) {
			console.log(
				"[Seed] Skipping Tester Recruiter (email or password not set in .env).",
			);
			return null;
		}

		const emailParsed = seedEmailSchema.safeParse(config.SEED_RECRUITER_EMAIL);
		if (!emailParsed.success) {
			console.error(
				"[Seed] Invalid email format for Tester Recruiter — skipping.",
			);
			return null;
		}

		const db = getDb();
		const existingUser = await db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.email, emailParsed.data))
			.limit(1);

		if (existingUser[0]) {
			console.log("[Seed] Tester Recruiter already exists — skipping.");
			return existingUser[0].id;
		}

		const domain = emailParsed.data.split("@")[1] ?? "pathvani-partner.local";
		let companyId: string | null = null;

		const existingCompanies = await db
			.select({ id: recruiterCompanies.id })
			.from(recruiterCompanies)
			.where(eq(recruiterCompanies.officialEmailDomain, domain))
			.limit(1);

		if (existingCompanies[0]) {
			companyId = existingCompanies[0].id;
		} else {
			const insertedCompanies = await db
				.insert(recruiterCompanies)
				.values({
					name: "Pathvani Partner Tech Ltd.",
					officialEmailDomain: domain,
					registrationNumber: "REG-TEST-001",
					tradeLicenseRef: "TL-TEST-001",
					taxId: "TIN-TEST-001",
					websiteUrl: `https://${domain}`,
					description:
						"Seeded verified partner company for local recruiter testing.",
					verificationStatus: "verified",
					verifiedBy: verifierUserId,
					verifiedAt: new Date(),
				})
				.returning({ id: recruiterCompanies.id });

			companyId = insertedCompanies[0]?.id ?? null;
		}

		return await seedRoleUser({
			label: "Tester Recruiter",
			role: "recruiter",
			name: config.SEED_RECRUITER_NAME,
			defaultName: "Pathvani Tester Recruiter",
			email: config.SEED_RECRUITER_EMAIL,
			password: config.SEED_RECRUITER_PASSWORD,
			recruiterCompanyId: companyId,
			profile: {
				headline: "Technical Talent Partner",
			},
		});
	} catch (error) {
		console.error(
			"[Seed] Error seeding Tester Recruiter:",
			error instanceof Error ? error.message : error,
		);
		return null;
	}
}

export async function seedDefaultConfigurations(
	createdBy: string | null = null,
): Promise<void> {
	try {
		const db = getDb();
		const configEntries = Object.entries(DEFAULT_CONFIGURATION_PAYLOADS) as [
			ConfigType,
			Record<string, unknown>,
		][];

		let createdCount = 0;
		for (const [configType, payload] of configEntries) {
			const existing = await db
				.select({ id: configurations.id })
				.from(configurations)
				.where(
					and(
						eq(configurations.configType, configType),
						isNull(configurations.careerTrackId),
						eq(configurations.isActive, true),
					),
				)
				.limit(1);

			if (existing[0]) {
				continue;
			}

			await db.insert(configurations).values({
				configType,
				careerTrackId: null,
				version: 1,
				isActive: true,
				payload,
				createdBy,
				effectiveFrom: new Date(),
			});
			createdCount += 1;
		}

		if (createdCount > 0) {
			console.log(
				`[Seed] Default configurations seeded: ${createdCount} created.`,
			);
		}
	} catch (error) {
		console.error(
			"[Seed] Error seeding default configurations:",
			error instanceof Error ? error.message : error,
		);
	}
}

/**
 * Seeds default Platform Admin, default versioned configurations, and (outside production)
 * local test accounts for Learner, Mentor, and Recruiter roles.
 */
export async function seedDefaultRoles(): Promise<void> {
	const config = getEnvConfig();
	const adminId = await seedPlatformAdmin();
	await seedDefaultConfigurations(adminId);

	if (config.NODE_ENV === "production") {
		return;
	}

	await seedTesterLearner();
	await seedTesterMentor();
	await seedTesterRecruiter(adminId);
}
