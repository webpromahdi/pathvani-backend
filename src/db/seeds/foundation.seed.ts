import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getEnvConfig } from "../../config/index.js";
import { recordAuditLog } from "../../modules/audit-log/audit-log.service.js";
import {
	type ConfigType,
	DEFAULT_CONFIGURATION_PAYLOADS,
	subscriptionPlansPayloadSchema,
} from "../../modules/configuration/configuration.validation.js";
import { hashPassword } from "../../utils/password.js";
import { closeDb, getDb } from "../index.js";
import { users } from "../schema/auth.js";
import { configurations } from "../schema/scoring.js";

const seedAdminEmailSchema = z.email().trim().toLowerCase().max(255);
const seedAdminPasswordSchema = z
	.string()
	.min(8, "SEED_ADMIN_PASSWORD must be at least 8 characters")
	.max(128)
	.regex(/[a-z]/, "SEED_ADMIN_PASSWORD must contain a lowercase letter")
	.regex(/[A-Z]/, "SEED_ADMIN_PASSWORD must contain an uppercase letter")
	.regex(/[0-9]/, "SEED_ADMIN_PASSWORD must contain a number")
	.regex(
		/[^A-Za-z0-9]/,
		"SEED_ADMIN_PASSWORD must contain a special character",
	);

async function ensurePlatformAdmin(): Promise<string | null> {
	const db = getDb();

	const existingAdmins = await db
		.select({ id: users.id, email: users.email })
		.from(users)
		.where(and(eq(users.role, "platform_admin"), isNull(users.deletedAt)))
		.limit(1);

	if (existingAdmins[0]) {
		console.log(
			`[Seed] Platform Admin already exists (${existingAdmins[0].email ?? existingAdmins[0].id}). Skipping admin creation.`,
		);
		return existingAdmins[0].id;
	}

	const env = getEnvConfig();
	if (!env.SEED_ADMIN_EMAIL || !env.SEED_ADMIN_PASSWORD) {
		console.log(
			"[Seed] Skipping Platform Admin creation (set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD to bootstrap the first admin).",
		);
		return null;
	}

	const emailParsed = seedAdminEmailSchema.safeParse(env.SEED_ADMIN_EMAIL);
	if (!emailParsed.success) {
		throw new Error("Invalid SEED_ADMIN_EMAIL format.");
	}

	const passwordParsed = seedAdminPasswordSchema.safeParse(
		env.SEED_ADMIN_PASSWORD,
	);
	if (!passwordParsed.success) {
		const message = passwordParsed.error.issues
			.map((issue) => issue.message)
			.join("; ");
		throw new Error(`Weak SEED_ADMIN_PASSWORD: ${message}`);
	}

	const fullName = env.SEED_ADMIN_NAME ?? "Pathvani Platform Admin";
	const passwordHash = await hashPassword(passwordParsed.data);

	const created = await db.transaction(async (tx) => {
		const inserted = await tx
			.insert(users)
			.values({
				fullName,
				email: emailParsed.data,
				passwordHash,
				authProvider: "credential",
				role: "platform_admin",
				status: "active",
				emailVerifiedAt: new Date(),
				mustChangePassword: false,
			})
			.returning({ id: users.id, email: users.email });

		const admin = inserted[0];
		if (!admin) {
			throw new Error("Failed to insert initial Platform Admin.");
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId: admin.id,
				targetType: "user",
				targetId: admin.id,
				action: "seed.platform_admin_created",
				metadata: { role: "platform_admin" },
			},
			tx,
		);

		return admin;
	});

	console.log(`[Seed] Created initial Platform Admin (${created.email}).`);
	return created.id;
}

async function ensureDefaultConfigurations(
	createdBy: string | null,
): Promise<void> {
	const db = getDb();
	const configEntries = Object.entries(DEFAULT_CONFIGURATION_PAYLOADS) as [
		ConfigType,
		Record<string, unknown>,
	][];

	let createdCount = 0;
	let skippedCount = 0;

	for (const [configType, payload] of configEntries) {
		const existing = await db
			.select({ id: configurations.id, version: configurations.version })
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
			skippedCount += 1;
			continue;
		}

		const normalizedPayload =
			configType === "subscription_plans"
				? subscriptionPlansPayloadSchema.parse(payload)
				: payload;

		await db.insert(configurations).values({
			configType,
			careerTrackId: null,
			version: 1,
			isActive: true,
			payload: normalizedPayload,
			createdBy,
			effectiveFrom: new Date(),
		});
		createdCount += 1;
	}

	console.log(
		`[Seed] Default configurations synced: ${createdCount} created, ${skippedCount} already active.`,
	);
}

export async function runFoundationSeed(): Promise<void> {
	const adminId = await ensurePlatformAdmin();
	await ensureDefaultConfigurations(adminId);
}

runFoundationSeed()
	.then(() => {
		console.log("[Seed] Foundation seed completed.");
	})
	.catch((error) => {
		console.error(
			"[Seed] Foundation seed failed:",
			error instanceof Error ? error.message : error,
		);
		process.exitCode = 1;
	})
	.finally(async () => {
		await closeDb();
	});
