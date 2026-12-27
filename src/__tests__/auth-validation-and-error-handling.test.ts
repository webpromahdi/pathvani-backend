import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Request, Response } from "express";
import { validateRequest } from "../middleware/validate-request.js";
import {
	acceptInviteSchema,
	changePasswordSchema,
	getMissingPasswordMessage,
	registerSchema,
	resetPasswordSchema,
} from "../modules/auth/auth.validation.js";
import { AppError } from "../utils/app-error.js";
import { hashPassword, verifyPassword } from "../utils/password.js";

describe("Auth validation error messages and password rules", () => {
	it("lists every missing password requirement clearly instead of a generic message", () => {
		assert.equal(getMissingPasswordMessage(""), "Password is required.");
		assert.equal(
			getMissingPasswordMessage("1234"),
			"Password must include at least 8 characters, an uppercase letter (A-Z), a lowercase letter (a-z), and a special character (e.g. !@#$%).",
		);
		assert.equal(
			getMissingPasswordMessage("Password1"),
			"Password must include a special character (e.g. !@#$%).",
		);
		assert.equal(
			getMissingPasswordMessage("password@1"),
			"Password must include an uppercase letter (A-Z).",
		);
		assert.equal(
			getMissingPasswordMessage("PASSWORD@1"),
			"Password must include a lowercase letter (a-z).",
		);
		assert.equal(
			getMissingPasswordMessage("Password@"),
			"Password must include a number (0-9).",
		);
		assert.equal(getMissingPasswordMessage("Password@1"), null);
	});

	it("applies specific password messages across register, reset, change, and accept-invite schemas", () => {
		const reg = registerSchema.safeParse({
			fullName: "Mahdi Al Hasan",
			email: "mahdi@example.com",
			phone: "",
			password: "abcd",
		});
		assert.equal(reg.success, false);
		if (!reg.success) {
			assert.equal(reg.error.issues.length, 1);
			assert.equal(
				reg.error.issues[0]?.message,
				"Password must include at least 8 characters, an uppercase letter (A-Z), a number (0-9), and a special character (e.g. !@#$%).",
			);
		}

		// Empty phone string is treated as omitted rather than failing min-length
		const validReg = registerSchema.safeParse({
			fullName: "Mahdi Al Hasan",
			email: "mahdi@example.com",
			phone: "   ",
			password: "Password@123",
		});
		assert.equal(validReg.success, true);
		if (validReg.success) {
			assert.equal(validReg.data.phone, undefined);
		}

		// Empty currentPassword is normalized to undefined for mandatory temp-password flow
		const change = changePasswordSchema.safeParse({
			currentPassword: "",
			newPassword: "Updated@123",
		});
		assert.equal(change.success, true);
		if (change.success) {
			assert.equal(change.data.currentPassword, undefined);
		}

		const reset = resetPasswordSchema.safeParse({
			email: "mahdi@example.com",
			otp: "123456",
			newPassword: "weak",
		});
		assert.equal(reset.success, false);
		if (!reset.success) {
			assert.match(reset.error.issues[0]?.message ?? "", /uppercase letter/);
		}

		const invite = acceptInviteSchema.safeParse({
			email: "mentor@example.com",
			inviteToken: "a".repeat(32),
			password: "Password123",
		});
		assert.equal(invite.success, false);
		if (!invite.success) {
			assert.equal(
				invite.error.issues[0]?.message,
				"Password must include a special character (e.g. !@#$%).",
			);
		}
	});

	it("returns actionable top-level validation messages from validateRequest", () => {
		const middleware = validateRequest({ body: changePasswordSchema });
		let captured: unknown = null;
		const req = {
			body: { currentPassword: "OldPassword@1", newPassword: "Password1" },
		} as Request;
		const res = { locals: {} } as Response;

		middleware(req, res, (err?: unknown) => {
			captured = err;
		});

		assert.ok(captured instanceof AppError);
		assert.equal(captured.statusCode, 422);
		assert.equal(captured.code, "VALIDATION_ERROR");
		assert.equal(
			captured.message,
			"Password must include a special character (e.g. !@#$%).",
		);
		assert.deepEqual(captured.details, [
			{
				path: "newPassword",
				message: "Password must include a special character (e.g. !@#$%).",
			},
		]);
	});

	it("verifies Argon2id password hashing and replacement round-trip", async () => {
		const oldHash = await hashPassword("OldPassword@123");
		assert.equal(await verifyPassword(oldHash, "OldPassword@123"), true);
		assert.equal(await verifyPassword(oldHash, "WrongPassword@123"), false);

		const newHash = await hashPassword("NewPassword@456");
		assert.equal(await verifyPassword(newHash, "NewPassword@456"), true);
		assert.equal(await verifyPassword(newHash, "OldPassword@123"), false);
	});
});
