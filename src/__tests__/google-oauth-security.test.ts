import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { User } from "../db/schema/auth.js";
import {
	resolveVerifiedGoogleEmail,
	validateGoogleOAuthAccountLink,
} from "../lib/passport.js";
import { resolveSafeGoogleCallbackErrorMessage } from "../modules/auth/auth.controller.js";
import { AppError } from "../utils/app-error.js";

function makeUser(overrides: Partial<User> = {}): User {
	const now = new Date("2026-12-27T00:00:00.000Z");
	return {
		id: "u1000000-0000-4000-8000-000000000001",
		fullName: "Test User",
		avatarUrl: null,
		avatarPublicId: null,
		email: "user@example.com",
		phone: null,
		passwordHash: "hash",
		authProvider: "credential",
		googleId: null,
		role: "learner",
		status: "active",
		emailVerifiedAt: now,
		phoneVerifiedAt: null,
		verificationTokenHash: null,
		verificationExpiresAt: null,
		inviteTokenHash: null,
		inviteExpiresAt: null,
		mustChangePassword: false,
		recruiterCompanyId: null,
		profile: {},
		mentorProfile: null,
		sessionsRevokedAt: null,
		deletedAt: null,
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
}

test("F-06: resolveVerifiedGoogleEmail strictly requires verified=true and rejects unverified fallback emails", () => {
	assert.equal(
		resolveVerifiedGoogleEmail([
			{ value: "unverified@example.com", verified: false },
			{ value: "  Verified.User@Example.COM ", verified: true },
		]),
		"verified.user@example.com",
	);

	assert.throws(
		() =>
			resolveVerifiedGoogleEmail([
				{ value: "attacker@example.com", verified: false },
			]),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 403 &&
			err.code === "GOOGLE_EMAIL_NOT_VERIFIED",
	);

	assert.throws(
		() => resolveVerifiedGoogleEmail([{ value: "missing-flag@example.com" }]),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 403 &&
			err.code === "GOOGLE_EMAIL_NOT_VERIFIED",
	);

	assert.throws(
		() => resolveVerifiedGoogleEmail([]),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 400 &&
			err.code === "GOOGLE_EMAIL_MISSING",
	);
});

test("F-06: validateGoogleOAuthAccountLink blocks auto-linking privileged accounts and enforces mustChangePassword", () => {
	// Unlinked platform_admin / mentor / recruiter cannot be auto-linked via Google OAuth
	for (const role of ["platform_admin", "mentor", "recruiter"] as const) {
		assert.throws(
			() =>
				validateGoogleOAuthAccountLink(
					makeUser({ role, googleId: null }),
					"google-sub-123",
				),
			(err: unknown) =>
				err instanceof AppError &&
				err.statusCode === 403 &&
				err.code === "GOOGLE_OAUTH_LEARNER_ONLY",
		);
	}

	// Invited account with mustChangePassword=true cannot bypass password setup via Google OAuth
	assert.throws(
		() =>
			validateGoogleOAuthAccountLink(
				makeUser({
					role: "mentor",
					googleId: "google-sub-123",
					mustChangePassword: true,
				}),
				"google-sub-123",
			),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 403 &&
			err.code === "PASSWORD_CHANGE_REQUIRED",
	);

	// Mismatched googleId on existing linked learner is rejected
	assert.throws(
		() =>
			validateGoogleOAuthAccountLink(
				makeUser({ role: "learner", googleId: "google-sub-original" }),
				"google-sub-different",
			),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 409 &&
			err.code === "GOOGLE_ACCOUNT_CONFLICT",
	);

	// Learner with mustChangePassword=false can auto-link or log in cleanly
	assert.doesNotThrow(() =>
		validateGoogleOAuthAccountLink(
			makeUser({ role: "learner", googleId: null, mustChangePassword: false }),
			"google-sub-123",
		),
	);
});

test("F-06: resolveSafeGoogleCallbackErrorMessage strips raw internal Error messages from redirect URLs", () => {
	const safeAppErr = new AppError(
		403,
		"GOOGLE_EMAIL_NOT_VERIFIED",
		"Your Google account email address must be verified to sign in.",
	);
	assert.equal(
		resolveSafeGoogleCallbackErrorMessage(safeAppErr),
		"Your Google account email address must be verified to sign in.",
	);

	const rawDbErr = new Error(
		"connect ECONNREFUSED 10.0.0.5:5432 password=secret",
	);
	const sanitized = resolveSafeGoogleCallbackErrorMessage(rawDbErr);
	assert.equal(sanitized, "Google authentication failed. Please try again.");
	assert.equal(sanitized.includes("ECONNREFUSED"), false);
	assert.equal(sanitized.includes("secret"), false);
});
