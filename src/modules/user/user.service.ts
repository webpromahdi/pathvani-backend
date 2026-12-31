import crypto from "node:crypto";
import {
	and,
	count,
	desc,
	eq,
	ilike,
	inArray,
	isNull,
	ne,
	or,
	type SQL,
} from "drizzle-orm";
import { getEnvConfig } from "../../config/index.js";
import { getDb } from "../../db/index.js";
import {
	type MentorProfileJson,
	type User,
	type UserProfileJson,
	users,
} from "../../db/schema/auth.js";
import { careerTracks } from "../../db/schema/career-track.js";
import { mentorProfiles } from "../../db/schema/interview.js";
import { recruiterCompanies } from "../../db/schema/recruitment.js";
import { sendTemplatedEmail } from "../../lib/email.js";
import {
	avatarStorageService,
	type FileStorageAdapter,
	getFileStorageAdapter,
	type StorageProviderName,
} from "../../lib/storage/index.js";
import { AppError } from "../../utils/app-error.js";
import { hashToken } from "../../utils/jwt.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import type { SafeUserProfile } from "../auth/auth.service.js";
import { revokeAllUserSessions } from "../auth/auth.session.js";
import type {
	ListUsersQuery,
	ProvisionUserInput,
	UpdateMyProfileInput,
	UpdateUserStatusInput,
} from "./user.validation.js";

const INVITE_EXPIRY_DAYS = 7;
const INVITE_EXPIRY_MS = INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000;

const ROLE_DISPLAY_LABELS: Record<ProvisionUserInput["role"], string> = {
	mentor: "Mentor",
	platform_admin: "Platform Admin",
	recruiter: "Recruiter",
};

const safeUserProfileColumns = {
	id: users.id,
	fullName: users.fullName,
	avatarUrl: users.avatarUrl,
	email: users.email,
	phone: users.phone,
	authProvider: users.authProvider,
	role: users.role,
	status: users.status,
	emailVerifiedAt: users.emailVerifiedAt,
	phoneVerifiedAt: users.phoneVerifiedAt,
	mustChangePassword: users.mustChangePassword,
	recruiterCompanyId: users.recruiterCompanyId,
	profile: users.profile,
	mentorProfile: users.mentorProfile,
	createdAt: users.createdAt,
	updatedAt: users.updatedAt,
};

export interface ListUsersResult {
	items: SafeUserProfile[];
	meta: PaginationMeta;
}

export interface ProvisionUserResult {
	user: SafeUserProfile;
	inviteExpiresAt: Date;
	inviteEmailSent: boolean;
}

interface PgUniqueError {
	code?: string;
	constraint?: string;
	cause?: {
		code?: string;
		constraint?: string;
	};
}

function getUniqueConstraintError(err: unknown): {
	isUnique: boolean;
	constraint?: string;
} {
	if (typeof err !== "object" || err === null) {
		return { isUnique: false };
	}
	const pgErr = err as PgUniqueError;
	const code = pgErr.code ?? pgErr.cause?.code;
	const constraint = pgErr.constraint ?? pgErr.cause?.constraint;
	return { isUnique: code === "23505", constraint };
}

function escapeIlikePattern(raw: string): string {
	return raw.replace(/[\\%_]/g, "\\$&");
}

export async function updateMyProfile(
	userId: string,
	input: UpdateMyProfileInput,
): Promise<SafeUserProfile> {
	const db = getDb();

	const rows = await db
		.select()
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	const existing = rows[0];
	if (!existing || existing.deletedAt !== null) {
		throw new AppError(404, "USER_NOT_FOUND", "User not found.");
	}

	const nextPhone = input.phone === undefined ? existing.phone : input.phone;
	if (!existing.email && !nextPhone) {
		throw new AppError(
			400,
			"CONTACT_REQUIRED",
			"Account must retain either an email address or a phone number.",
		);
	}

	const phoneChanged =
		input.phone !== undefined && input.phone !== existing.phone;

	if (phoneChanged && nextPhone) {
		const duplicatePhone = await db
			.select({ id: users.id })
			.from(users)
			.where(and(eq(users.phone, nextPhone), ne(users.id, userId)))
			.limit(1);

		if (duplicatePhone[0]) {
			throw new AppError(
				409,
				"PHONE_ALREADY_REGISTERED",
				"An account with this phone number already exists.",
			);
		}
	}

	const mergedProfile: UserProfileJson = input.profile
		? { ...existing.profile, ...input.profile }
		: existing.profile;

	const updateValues: Partial<typeof users.$inferInsert> = {
		profile: mergedProfile,
	};

	if (input.fullName !== undefined) {
		updateValues.fullName = input.fullName;
	}
	if (phoneChanged) {
		updateValues.phone = nextPhone;
		updateValues.phoneVerifiedAt = null;
	}

	try {
		const updatedRows = await db
			.update(users)
			.set(updateValues)
			.where(eq(users.id, userId))
			.returning(safeUserProfileColumns);

		const updated = updatedRows[0];
		if (!updated) {
			throw new AppError(404, "USER_NOT_FOUND", "User not found.");
		}
		return {
			...updated,
			hasPassword: Boolean(existing.passwordHash),
		};
	} catch (error) {
		const unique = getUniqueConstraintError(error);
		if (unique.isUnique && unique.constraint === "users_phone_unique") {
			throw new AppError(
				409,
				"PHONE_ALREADY_REGISTERED",
				"An account with this phone number already exists.",
			);
		}
		throw error;
	}
}

export async function listUsers(
	query: ListUsersQuery,
): Promise<ListUsersResult> {
	const db = getDb();
	const conditions: SQL[] = [];

	if (query.role) {
		conditions.push(eq(users.role, query.role));
	}
	if (query.status) {
		conditions.push(eq(users.status, query.status));
	}
	if (query.search) {
		const pattern = `%${escapeIlikePattern(query.search)}%`;
		const searchCondition = or(
			ilike(users.fullName, pattern),
			ilike(users.email, pattern),
		);
		if (searchCondition) {
			conditions.push(searchCondition);
		}
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, items] = await Promise.all([
		db.select({ total: count() }).from(users).where(whereClause),
		db
			.select(safeUserProfileColumns)
			.from(users)
			.where(whereClause)
			.orderBy(desc(users.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

export async function provisionUser(
	actorUserId: string,
	input: ProvisionUserInput,
): Promise<ProvisionUserResult> {
	const db = getDb();

	const existingUsers = await db
		.select({ id: users.id, email: users.email, phone: users.phone })
		.from(users)
		.where(
			input.phone
				? or(eq(users.email, input.email), eq(users.phone, input.phone))
				: eq(users.email, input.email),
		)
		.limit(2);

	for (const existing of existingUsers) {
		if (existing.email === input.email) {
			throw new AppError(
				409,
				"EMAIL_ALREADY_REGISTERED",
				"An account with this email already exists.",
			);
		}
		if (input.phone && existing.phone === input.phone) {
			throw new AppError(
				409,
				"PHONE_ALREADY_REGISTERED",
				"An account with this phone number already exists.",
			);
		}
	}

	if (input.recruiterCompanyId) {
		const companyRows = await db
			.select({ id: recruiterCompanies.id })
			.from(recruiterCompanies)
			.where(eq(recruiterCompanies.id, input.recruiterCompanyId))
			.limit(1);

		if (!companyRows[0]) {
			throw new AppError(
				404,
				"RECRUITER_COMPANY_NOT_FOUND",
				"Recruiter company not found.",
			);
		}
	}

	const expertiseTrackIds = input.mentorProfile?.expertiseTrackIds ?? [];
	const uniqueTrackIds = Array.from(new Set(expertiseTrackIds));
	if (uniqueTrackIds.length > 0) {
		const foundTracks = await db
			.select({ id: careerTracks.id })
			.from(careerTracks)
			.where(inArray(careerTracks.id, uniqueTrackIds));

		if (foundTracks.length !== uniqueTrackIds.length) {
			throw new AppError(
				404,
				"CAREER_TRACK_NOT_FOUND",
				"One or more specified Career Tracks do not exist.",
			);
		}
	}

	const rawInviteToken = crypto.randomBytes(32).toString("hex");
	const inviteTokenHash = hashToken(rawInviteToken);
	const inviteExpiresAt = new Date(Date.now() + INVITE_EXPIRY_MS);

	let initialMentorProfile: MentorProfileJson | null = null;
	if (input.role === "mentor") {
		initialMentorProfile = {
			screeningStatus: "approved",
			expertiseTrackIds: uniqueTrackIds,
			calibrationStatus: "uncalibrated",
			...(input.mentorProfile?.credentialsSummary
				? { credentialsSummary: input.mentorProfile.credentialsSummary }
				: {}),
		};
	}

	let createdUser: SafeUserProfile;
	try {
		createdUser = await db.transaction(async (tx) => {
			const inserted = await tx
				.insert(users)
				.values({
					fullName: input.fullName,
					email: input.email,
					phone: input.phone ?? null,
					authProvider: "credential",
					role: input.role,
					status: "pending_invite",
					mustChangePassword: true,
					inviteTokenHash,
					inviteExpiresAt,
					recruiterCompanyId: input.recruiterCompanyId ?? null,
					mentorProfile: initialMentorProfile,
				})
				.returning(safeUserProfileColumns);

			const created = inserted[0];
			if (!created) {
				throw new AppError(
					500,
					"USER_PROVISION_FAILED",
					"Failed to provision user account.",
				);
			}

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId,
					targetType: "user",
					targetId: created.id,
					action: "user.provisioned",
					metadata: {
						role: created.role,
						recruiterCompanyId: created.recruiterCompanyId,
						inviteExpiresAt: inviteExpiresAt.toISOString(),
					},
				},
				tx,
			);

			return created;
		});
	} catch (error) {
		const unique = getUniqueConstraintError(error);
		if (unique.isUnique) {
			if (unique.constraint === "users_phone_unique") {
				throw new AppError(
					409,
					"PHONE_ALREADY_REGISTERED",
					"An account with this phone number already exists.",
				);
			}
			throw new AppError(
				409,
				"EMAIL_ALREADY_REGISTERED",
				"An account with this email already exists.",
			);
		}
		throw error;
	}

	const frontendBase = getEnvConfig().FRONTEND_URL.replace(/\/$/, "");
	const inviteUrl = `${frontendBase}/accept-invite?email=${encodeURIComponent(input.email)}&token=${encodeURIComponent(rawInviteToken)}`;

	let inviteEmailSent = true;
	try {
		await sendTemplatedEmail({
			to: input.email,
			subject: `You're invited to join Pathvani as a ${ROLE_DISPLAY_LABELS[input.role]}`,
			template: "account-invite",
			data: {
				fullName: createdUser.fullName,
				roleLabel: ROLE_DISPLAY_LABELS[input.role],
				inviteUrl,
				expirationDays: INVITE_EXPIRY_DAYS,
			},
		});
	} catch (error) {
		inviteEmailSent = false;
		console.warn(
			"[User] Failed to send account invite email:",
			error instanceof Error ? error.message : "Unknown error",
		);
	}

	return {
		user: createdUser,
		inviteExpiresAt,
		inviteEmailSent,
	};
}

export async function updateUserStatus(
	actorUserId: string,
	targetUserId: string,
	input: UpdateUserStatusInput,
): Promise<SafeUserProfile> {
	if (actorUserId === targetUserId) {
		throw new AppError(
			403,
			"SELF_MODIFICATION_FORBIDDEN",
			"You cannot change the status of your own account.",
		);
	}

	const db = getDb();

	const updatedUser = await db.transaction(async (tx) => {
		const rows = await tx
			.select()
			.from(users)
			.where(eq(users.id, targetUserId))
			.limit(1);

		const target: User | undefined = rows[0];
		if (!target) {
			throw new AppError(404, "USER_NOT_FOUND", "User not found.");
		}

		if (target.status === input.status) {
			throw new AppError(
				409,
				"USER_STATUS_UNCHANGED",
				`User account is already "${input.status}".`,
			);
		}

		if (target.status === "pending_invite" && input.status === "active") {
			throw new AppError(
				400,
				"INVALID_STATUS_TRANSITION",
				"An invited user cannot be activated before accepting their invitation and setting a password.",
			);
		}

		if (
			target.role === "platform_admin" &&
			target.status === "active" &&
			input.status !== "active"
		) {
			const remainingAdmins = await tx
				.select({ total: count() })
				.from(users)
				.where(
					and(
						eq(users.role, "platform_admin"),
						eq(users.status, "active"),
						isNull(users.deletedAt),
						ne(users.id, target.id),
					),
				);

			if ((remainingAdmins[0]?.total ?? 0) === 0) {
				throw new AppError(
					409,
					"LAST_ADMIN_PROTECTED",
					"Cannot suspend or delete the last active Platform Admin account.",
				);
			}
		}

		const updatedRows = await tx
			.update(users)
			.set({
				status: input.status,
				deletedAt: input.status === "deleted" ? new Date() : null,
			})
			.where(eq(users.id, target.id))
			.returning(safeUserProfileColumns);

		const updated = updatedRows[0];
		if (!updated) {
			throw new AppError(
				500,
				"USER_STATUS_UPDATE_FAILED",
				"Failed to update user status.",
			);
		}

		await recordAuditLog(
			{
				category: "admin_action",
				actorUserId,
				targetType: "user",
				targetId: target.id,
				action: "user.status_updated",
				metadata: {
					previousStatus: target.status,
					newStatus: input.status,
					reason: input.reason,
				},
			},
			tx,
		);

		return updated;
	});

	if (input.status === "suspended" || input.status === "deleted") {
		await revokeAllUserSessions(targetUserId);
	}

	return updatedUser;
}

export interface AvatarUploadInput {
	buffer: Buffer;
	originalName: string;
	mimeType: string;
}

export interface AvatarMutationDeps {
	adapter?: FileStorageAdapter;
	enqueueRetry?: (params: {
		provider: StorageProviderName;
		publicId: string;
		ownerUserId: string;
		error: unknown;
	}) => Promise<void>;
	persistAvatar?: (input: {
		userId: string;
		role: User["role"];
		avatarUrl: string | null;
		avatarPublicId: string | null;
	}) => Promise<SafeUserProfile>;
	findExistingUser?: (userId: string) => Promise<{
		id: string;
		role: User["role"];
		deletedAt: Date | null;
		passwordHash: string | null;
		avatarUrl: string | null;
		avatarPublicId: string | null;
	} | null>;
}

async function defaultFindExistingUserForAvatar(userId: string) {
	const db = getDb();
	const rows = await db
		.select({
			id: users.id,
			role: users.role,
			deletedAt: users.deletedAt,
			passwordHash: users.passwordHash,
			avatarUrl: users.avatarUrl,
			avatarPublicId: users.avatarPublicId,
		})
		.from(users)
		.where(eq(users.id, userId))
		.limit(1);

	return rows[0] ?? null;
}

async function defaultPersistAvatar(input: {
	userId: string;
	role: User["role"];
	avatarUrl: string | null;
	avatarPublicId: string | null;
}): Promise<SafeUserProfile> {
	const db = getDb();
	return db.transaction(async (tx) => {
		const updatedRows = await tx
			.update(users)
			.set({
				avatarUrl: input.avatarUrl,
				avatarPublicId: input.avatarPublicId,
			})
			.where(eq(users.id, input.userId))
			.returning(safeUserProfileColumns);

		const updated = updatedRows[0];
		if (!updated) {
			throw new AppError(404, "USER_NOT_FOUND", "User not found.");
		}

		if (input.role === "mentor") {
			await tx
				.update(mentorProfiles)
				.set({ avatarUrl: input.avatarUrl })
				.where(eq(mentorProfiles.userId, input.userId));
		}

		return updated;
	});
}

export async function updateMyAvatar(
	userId: string,
	file: AvatarUploadInput,
	deps?: AvatarMutationDeps,
): Promise<SafeUserProfile> {
	const findUser = deps?.findExistingUser ?? defaultFindExistingUserForAvatar;
	const existing = await findUser(userId);
	if (!existing || existing.deletedAt !== null) {
		throw new AppError(404, "USER_NOT_FOUND", "User not found.");
	}

	const adapter = deps?.adapter ?? getFileStorageAdapter();
	const uploaded = await avatarStorageService.uploadUserAvatarAsset({
		userId,
		buffer: file.buffer,
		originalName: file.originalName,
		mimeType: file.mimeType,
		adapter,
	});

	const persistAvatar = deps?.persistAvatar ?? defaultPersistAvatar;
	let updated: SafeUserProfile;
	try {
		updated = await persistAvatar({
			userId,
			role: existing.role,
			avatarUrl: uploaded.secureUrl,
			avatarPublicId: uploaded.publicId,
		});
	} catch (dbError) {
		// Clean up newly uploaded asset if database persistence failed
		await avatarStorageService.deleteOwnedAvatarOrEnqueueRetry({
			publicId: uploaded.publicId,
			ownerUserId: userId,
			adapter,
			enqueueRetry: deps?.enqueueRetry,
		});
		throw dbError;
	}

	// Delete previous owned avatar only after database update succeeds
	if (
		existing.avatarPublicId &&
		existing.avatarPublicId !== uploaded.publicId
	) {
		await avatarStorageService.deleteOwnedAvatarOrEnqueueRetry({
			publicId: existing.avatarPublicId,
			ownerUserId: userId,
			adapter,
			enqueueRetry: deps?.enqueueRetry,
		});
	}

	return {
		...updated,
		hasPassword: Boolean(existing.passwordHash),
	};
}

export async function deleteMyAvatar(
	userId: string,
	deps?: AvatarMutationDeps,
): Promise<SafeUserProfile> {
	const findUser = deps?.findExistingUser ?? defaultFindExistingUserForAvatar;
	const existing = await findUser(userId);
	if (!existing || existing.deletedAt !== null) {
		throw new AppError(404, "USER_NOT_FOUND", "User not found.");
	}

	const previousPublicId = existing.avatarPublicId;
	const persistAvatar = deps?.persistAvatar ?? defaultPersistAvatar;
	const updated = await persistAvatar({
		userId,
		role: existing.role,
		avatarUrl: null,
		avatarPublicId: null,
	});

	if (previousPublicId) {
		const adapter = deps?.adapter ?? getFileStorageAdapter();
		await avatarStorageService.deleteOwnedAvatarOrEnqueueRetry({
			publicId: previousPublicId,
			ownerUserId: userId,
			adapter,
			enqueueRetry: deps?.enqueueRetry,
		});
	}

	return {
		...updated,
		hasPassword: Boolean(existing.passwordHash),
	};
}

export async function getMySandboxAvatar(userId: string): Promise<{
	buffer: Buffer;
	mimeType: string;
}> {
	const adapter = getFileStorageAdapter();
	if (adapter.providerName !== "sandbox") {
		throw new AppError(
			404,
			"SANDBOX_AVATAR_UNAVAILABLE",
			"Sandbox avatar endpoint is not active.",
		);
	}

	const existing = await defaultFindExistingUserForAvatar(userId);
	if (!existing || existing.deletedAt !== null || !existing.avatarPublicId) {
		throw new AppError(404, "AVATAR_NOT_FOUND", "Profile photo not found.");
	}

	const stored = avatarStorageService.getSandboxAvatarForUser(
		existing.avatarPublicId,
		userId,
	);
	if (!stored) {
		throw new AppError(404, "AVATAR_NOT_FOUND", "Profile photo not found.");
	}

	return {
		buffer: stored.buffer,
		mimeType: stored.mimeType,
	};
}

export const userService = {
	updateMyProfile,
	updateMyAvatar,
	deleteMyAvatar,
	getMySandboxAvatar,
	listUsers,
	provisionUser,
	updateUserStatus,
};
