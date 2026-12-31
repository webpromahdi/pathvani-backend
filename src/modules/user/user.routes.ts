import { Router } from "express";
import { createRateLimiter } from "../../middleware/rate-limiter.js";
import { requireAuth } from "../../middleware/require-auth.js";
import { uploadSingleAvatar } from "../../middleware/upload-avatar.js";
import { validateRequest } from "../../middleware/validate-request.js";
import { userController } from "./user.controller.js";
import {
	listUsersQuerySchema,
	provisionUserSchema,
	updateMyProfileSchema,
	updateUserStatusSchema,
	userIdParamsSchema,
} from "./user.validation.js";

const router = Router();

const provisionRateLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 30,
	message: "Too many account provisioning requests. Please try again later.",
});

const avatarRateLimiter = createRateLimiter({
	windowMs: 15 * 60 * 1000,
	max: 20,
	message: "Too many profile photo requests. Please try again later.",
});

router.patch(
	"/me",
	requireAuth(),
	validateRequest({ body: updateMyProfileSchema }),
	userController.updateMyProfile,
);

router.put(
	"/me/avatar",
	requireAuth(),
	avatarRateLimiter,
	uploadSingleAvatar("avatar"),
	userController.updateMyAvatar,
);

router.delete(
	"/me/avatar",
	requireAuth(),
	avatarRateLimiter,
	userController.deleteMyAvatar,
);

router.get(
	"/me/avatar/sandbox",
	requireAuth(),
	userController.getMySandboxAvatar,
);

router.get(
	"/",
	requireAuth("platform_admin"),
	validateRequest({ query: listUsersQuerySchema }),
	userController.listUsers,
);

router.post(
	"/",
	requireAuth("platform_admin"),
	provisionRateLimiter,
	validateRequest({ body: provisionUserSchema }),
	userController.provisionUser,
);

router.patch(
	"/:id/status",
	requireAuth("platform_admin"),
	validateRequest({
		params: userIdParamsSchema,
		body: updateUserStatusSchema,
	}),
	userController.updateUserStatus,
);

export const userRoutes = router;
