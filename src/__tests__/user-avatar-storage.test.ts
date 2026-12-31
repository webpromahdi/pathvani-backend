import "./helpers/test-env.js";
import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, describe, it } from "node:test";
import app from "../app.js";
import {
	avatarStorageService,
	cvStorageService,
	type FileStorageAdapter,
	MAX_AVATAR_FILE_SIZE_BYTES,
	type PreparedAvatarUpload,
	type StorageDeleteResult,
	type StoredAvatarAsset,
} from "../lib/storage/index.js";
import type { SafeUserProfile } from "../modules/auth/auth.service.js";
import {
	deleteMyAvatar,
	updateMyAvatar,
} from "../modules/user/user.service.js";
import { AppError } from "../utils/app-error.js";

/** Minimal valid 1x1 PNG binary (signature + IHDR + IDAT + IEND). */
function createValidPngBuffer(width = 64, height = 64): Buffer {
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdrData = Buffer.alloc(13);
	ihdrData.writeUInt32BE(width, 0);
	ihdrData.writeUInt32BE(height, 4);
	ihdrData[8] = 8; // bit depth
	ihdrData[9] = 6; // RGBA
	ihdrData[10] = 0;
	ihdrData[11] = 0;
	ihdrData[12] = 0;

	const makeChunk = (type: string, data: Buffer) => {
		const len = Buffer.alloc(4);
		len.writeUInt32BE(data.length, 0);
		const typeBuf = Buffer.from(type, "ascii");
		const crc = Buffer.alloc(4); // structural test fixture
		return Buffer.concat([len, typeBuf, data, crc]);
	};

	return Buffer.concat([
		sig,
		makeChunk("IHDR", ihdrData),
		makeChunk(
			"IDAT",
			Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]),
		),
		makeChunk("IEND", Buffer.alloc(0)),
	]);
}

/** Minimal valid baseline JPEG binary (SOI + SOF0 + SOS + EOI). */
function createValidJpegBuffer(width = 128, height = 128): Buffer {
	const soi = Buffer.from([0xff, 0xd8]);
	const sof0 = Buffer.alloc(13);
	sof0[0] = 0xff;
	sof0[1] = 0xc0; // SOF0
	sof0.writeUInt16BE(11, 2); // length
	sof0[4] = 8; // 8-bit precision
	sof0.writeUInt16BE(height, 5);
	sof0.writeUInt16BE(width, 7);
	sof0[9] = 1; // components
	sof0[10] = 1;
	sof0[11] = 0x11;
	sof0[12] = 0;

	const sos = Buffer.from([
		0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
	]);
	const scan = Buffer.from([0x00, 0x7f]);
	const eoi = Buffer.from([0xff, 0xd9]);

	return Buffer.concat([soi, sof0, sos, scan, eoi]);
}

/** Minimal valid VP8L lossless WebP binary. */
function createValidWebpLosslessBuffer(width = 96, height = 96): Buffer {
	const wMinus1 = width - 1;
	const hMinus1 = height - 1;
	const b0 = wMinus1 & 0xff;
	const b1 = ((wMinus1 >> 8) & 0x3f) | ((hMinus1 & 0x03) << 6);
	const b2 = (hMinus1 >> 2) & 0xff;
	const b3 = (hMinus1 >> 10) & 0x0f;
	const vp8lPayload = Buffer.from([0x2f, b0, b1, b2, b3, 0x00]);
	const chunkHeader = Buffer.alloc(8);
	chunkHeader.write("VP8L", 0, "ascii");
	chunkHeader.writeUInt32LE(vp8lPayload.length, 4);

	const riffHeader = Buffer.alloc(12);
	riffHeader.write("RIFF", 0, "ascii");
	riffHeader.writeUInt32LE(4 + chunkHeader.length + vp8lPayload.length, 4);
	riffHeader.write("WEBP", 8, "ascii");

	return Buffer.concat([riffHeader, chunkHeader, vp8lPayload]);
}

function makeFakeSafeUser(
	userId: string,
	avatarUrl: string | null,
): SafeUserProfile {
	const now = new Date();
	return {
		id: userId,
		fullName: "Rafiq Islam",
		avatarUrl,
		email: "rafiq@example.com",
		phone: "+8801712345678",
		authProvider: "credential",
		hasPassword: true,
		role: "mentor",
		status: "active",
		emailVerifiedAt: now,
		phoneVerifiedAt: null,
		mustChangePassword: false,
		recruiterCompanyId: null,
		profile: {},
		mentorProfile: null,
		createdAt: now,
		updatedAt: now,
	};
}

function createMockAvatarAdapter(overrides?: {
	uploadAvatar?: (input: PreparedAvatarUpload) => Promise<StoredAvatarAsset>;
	deleteAvatar?: (publicId: string) => Promise<StorageDeleteResult>;
}): FileStorageAdapter {
	return {
		providerName: "cloudinary",
		healthCheck: () => ({
			provider: "cloudinary",
			configured: true,
			folder: "pathvani/cvs",
		}),
		uploadCv: async () => {
			throw new Error("not used");
		},
		getSignedDownloadUrl: async () => {
			throw new Error("not used");
		},
		deleteFile: async () => ({ deleted: true, publicId: "" }),
		uploadAvatar:
			overrides?.uploadAvatar ??
			(async (input) => ({
				provider: "cloudinary",
				publicId: `${input.folder}/${input.publicId}`,
				secureUrl: `https://res.cloudinary.com/demo/image/upload/v${Math.floor(input.uploadedAt.getTime() / 1000)}/${input.folder}/${input.publicId}.png`,
				mimeType: input.mimeType,
				fileSize: input.buffer.byteLength,
				width: input.width,
				height: input.height,
				uploadedAt: input.uploadedAt.toISOString(),
			})),
		deleteAvatar:
			overrides?.deleteAvatar ??
			(async (publicId) => ({ deleted: true, publicId })),
	};
}

afterEach(() => {
	cvStorageService.sandboxAdapter.clearAll();
});

describe("Avatar image decoding & validation", () => {
	it("decodes and validates PNG, JPEG, and WebP buffers with accurate dimensions", () => {
		const png = avatarStorageService.validateAvatarBuffer({
			buffer: createValidPngBuffer(256, 256),
			originalName: "portrait.png",
			mimeType: "image/png",
		});
		assert.equal(png.mimeType, "image/png");
		assert.equal(png.width, 256);
		assert.equal(png.height, 256);
		assert.equal(png.sanitizedFileName, "portrait.png");

		const jpeg = avatarStorageService.validateAvatarBuffer({
			buffer: createValidJpegBuffer(512, 384),
			originalName: "headshot.jpeg",
			mimeType: "image/jpeg",
		});
		assert.equal(jpeg.mimeType, "image/jpeg");
		assert.equal(jpeg.width, 512);
		assert.equal(jpeg.height, 384);
		assert.equal(jpeg.sanitizedFileName, "headshot.jpg");

		const webp = avatarStorageService.validateAvatarBuffer({
			buffer: createValidWebpLosslessBuffer(320, 320),
			originalName: "photo.webp",
			mimeType: "image/webp",
		});
		assert.equal(webp.mimeType, "image/webp");
		assert.equal(webp.width, 320);
		assert.equal(webp.height, 320);
		assert.equal(webp.sanitizedFileName, "photo.webp");
	});

	it("rejects mismatched MIME types, corrupt/spoofed files, oversized files, and audio/video", () => {
		assert.throws(
			() =>
				avatarStorageService.validateAvatarBuffer({
					buffer: createValidPngBuffer(64, 64),
					originalName: "spoof.jpg",
					mimeType: "image/jpeg",
				}),
			(err: unknown) =>
				err instanceof AppError && err.code === "INVALID_IMAGE_CONTENT",
		);

		assert.throws(
			() =>
				avatarStorageService.validateAvatarBuffer({
					buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"),
					originalName: "avatar.png",
					mimeType: "image/png",
				}),
			(err: unknown) =>
				err instanceof AppError && err.code === "INVALID_IMAGE_CONTENT",
		);

		assert.throws(
			() =>
				avatarStorageService.validateAvatarBuffer({
					buffer: Buffer.alloc(0),
					originalName: "empty.png",
					mimeType: "image/png",
				}),
			(err: unknown) => err instanceof AppError && err.code === "EMPTY_FILE",
		);

		assert.throws(
			() =>
				avatarStorageService.validateAvatarBuffer({
					buffer: Buffer.alloc(MAX_AVATAR_FILE_SIZE_BYTES + 1, 1),
					originalName: "huge.png",
					mimeType: "image/png",
				}),
			(err: unknown) =>
				err instanceof AppError &&
				err.statusCode === 413 &&
				err.code === "FILE_TOO_LARGE",
		);

		assert.throws(
			() =>
				avatarStorageService.validateAvatarBuffer({
					buffer: Buffer.from("fake-video"),
					originalName: "clip.mp4",
					mimeType: "video/mp4",
				}),
			(err: unknown) =>
				err instanceof AppError && err.code === "MEDIA_STORAGE_FORBIDDEN",
		);
	});

	it("enforces separate avatar folder and strict self-owned public ID scope", () => {
		const userId = "11111111-1111-4111-8111-111111111111";
		const otherUserId = "22222222-2222-4222-8222-222222222222";

		assert.equal(
			avatarStorageService.isOwnedAvatarPublicId(
				`pathvani/avatars/user_${userId}_1700000000_abcdef`,
				userId,
			),
			true,
		);
		assert.equal(
			avatarStorageService.isOwnedAvatarPublicId(
				`pathvani/avatars/user_${otherUserId}_1700000000_abcdef`,
				userId,
			),
			false,
		);
		assert.equal(
			avatarStorageService.isOwnedAvatarPublicId(
				`pathvani/cvs/user_${userId}_1700000000_abcdef`,
				userId,
			),
			false,
		);
	});
});

describe("Avatar replacement, rollback cleanup, and retry queue semantics", () => {
	const userId = "11111111-1111-4111-8111-111111111111";
	const previousPublicId = `pathvani/avatars/user_${userId}_1700000000_old111`;

	it("deletes previous owned avatar ONLY after database persistence succeeds and hides publicId from response", async () => {
		const events: string[] = [];
		const adapter = createMockAvatarAdapter({
			deleteAvatar: async (publicId) => {
				events.push(`delete:${publicId}`);
				return { deleted: true, publicId };
			},
		});

		const updated = await updateMyAvatar(
			userId,
			{
				buffer: createValidPngBuffer(256, 256),
				originalName: "new.png",
				mimeType: "image/png",
			},
			{
				adapter,
				findExistingUser: async () => ({
					id: userId,
					role: "mentor",
					deletedAt: null,
					passwordHash: "hash",
					avatarUrl: "https://res.cloudinary.com/demo/image/upload/v1/old.png",
					avatarPublicId: previousPublicId,
				}),
				persistAvatar: async ({ avatarUrl, avatarPublicId }) => {
					events.push(`persist:${avatarPublicId}`);
					assert.ok(
						avatarPublicId?.startsWith(`pathvani/avatars/user_${userId}_`),
					);
					return makeFakeSafeUser(userId, avatarUrl);
				},
			},
		);

		assert.equal(events.length, 2);
		assert.ok(events[0]?.startsWith("persist:"));
		assert.equal(events[1], `delete:${previousPublicId}`);
		assert.ok(updated.avatarUrl?.includes("/image/upload/v"));
		assert.equal("avatarPublicId" in updated, false);
	});

	it("cleans up newly uploaded asset and keeps previous asset intact when DB update fails", async () => {
		const deletedIds: string[] = [];
		let uploadedPublicId = "";
		const adapter = createMockAvatarAdapter({
			uploadAvatar: async (input) => {
				uploadedPublicId = `${input.folder}/${input.publicId}`;
				return {
					provider: "cloudinary",
					publicId: uploadedPublicId,
					secureUrl: `https://res.cloudinary.com/demo/image/upload/v2/${uploadedPublicId}.png`,
					mimeType: input.mimeType,
					fileSize: input.buffer.byteLength,
					width: input.width,
					height: input.height,
					uploadedAt: input.uploadedAt.toISOString(),
				};
			},
			deleteAvatar: async (publicId) => {
				deletedIds.push(publicId);
				return { deleted: true, publicId };
			},
		});

		await assert.rejects(
			() =>
				updateMyAvatar(
					userId,
					{
						buffer: createValidPngBuffer(256, 256),
						originalName: "fail-db.png",
						mimeType: "image/png",
					},
					{
						adapter,
						findExistingUser: async () => ({
							id: userId,
							role: "learner",
							deletedAt: null,
							passwordHash: "hash",
							avatarUrl:
								"https://res.cloudinary.com/demo/image/upload/v1/old.png",
							avatarPublicId: previousPublicId,
						}),
						persistAvatar: async () => {
							throw new Error("DB write failed");
						},
					},
				),
			/DB write failed/,
		);

		assert.deepEqual(deletedIds, [uploadedPublicId]);
		assert.equal(deletedIds.includes(previousPublicId), false);
	});

	it("enqueues failed previous-asset deletion for safe background retry without failing user request", async () => {
		const queued: Array<{ publicId: string; ownerUserId: string }> = [];
		const adapter = createMockAvatarAdapter({
			deleteAvatar: async () => {
				throw new AppError(
					502,
					"AVATAR_STORAGE_DELETE_FAILED",
					"Provider timeout",
				);
			},
		});

		const updated = await updateMyAvatar(
			userId,
			{
				buffer: createValidJpegBuffer(256, 256),
				originalName: "retry.jpg",
				mimeType: "image/jpeg",
			},
			{
				adapter,
				findExistingUser: async () => ({
					id: userId,
					role: "learner",
					deletedAt: null,
					passwordHash: "hash",
					avatarUrl: "https://res.cloudinary.com/demo/image/upload/v1/old.png",
					avatarPublicId: previousPublicId,
				}),
				persistAvatar: async ({ avatarUrl }) =>
					makeFakeSafeUser(userId, avatarUrl),
				enqueueRetry: async ({ publicId, ownerUserId }) => {
					queued.push({ publicId, ownerUserId });
				},
			},
		);

		assert.ok(updated.avatarUrl);
		assert.deepEqual(queued, [
			{ publicId: previousPublicId, ownerUserId: userId },
		]);
	});

	it("clears avatar in DB before deleting previous owned asset on DELETE and retries safely on cleanup error", async () => {
		const events: string[] = [];
		const queued: string[] = [];
		const adapter = createMockAvatarAdapter({
			deleteAvatar: async () => {
				events.push("delete-attempt");
				throw new Error("Temporary network error");
			},
		});

		const updated = await deleteMyAvatar(userId, {
			adapter,
			findExistingUser: async () => ({
				id: userId,
				role: "mentor",
				deletedAt: null,
				passwordHash: "hash",
				avatarUrl: "https://res.cloudinary.com/demo/image/upload/v1/old.png",
				avatarPublicId: previousPublicId,
			}),
			persistAvatar: async ({ avatarUrl, avatarPublicId }) => {
				events.push(`clear:${String(avatarUrl)}:${String(avatarPublicId)}`);
				return makeFakeSafeUser(userId, null);
			},
			enqueueRetry: async ({ publicId }) => {
				queued.push(publicId);
			},
		});

		assert.equal(updated.avatarUrl, null);
		assert.deepEqual(events, ["clear:null:null", "delete-attempt"]);
		assert.deepEqual(queued, [previousPublicId]);
	});

	it("retries pending cleanup queue rows with exponential backoff and marks completion on success", async () => {
		const completed: string[] = [];
		const retried: Array<{ status: string; attemptCount: number }> = [];

		// First attempt fails -> requeued
		const outcome1 = await avatarStorageService.processSingleCleanupQueueRow(
			{
				id: "row-1",
				provider: "cloudinary",
				publicId: previousPublicId,
				ownerUserId: userId,
				attemptCount: 1,
				maxAttempts: 3,
			},
			{
				adapter: {
					providerName: "cloudinary",
					deleteAvatar: async () => {
						throw new Error("503 unavailable");
					},
				},
				markCompleted: async (id) => {
					completed.push(id);
				},
				markRetryOrFailed: async (_id, params) => {
					retried.push({
						status: params.status,
						attemptCount: params.attemptCount,
					});
				},
			},
		);

		assert.equal(outcome1, "requeued");
		assert.deepEqual(retried, [{ status: "pending", attemptCount: 2 }]);
		assert.equal(completed.length, 0);

		// Second attempt succeeds -> completed
		const outcome2 = await avatarStorageService.processSingleCleanupQueueRow(
			{
				id: "row-1",
				provider: "cloudinary",
				publicId: previousPublicId,
				ownerUserId: userId,
				attemptCount: 2,
				maxAttempts: 3,
			},
			{
				adapter: {
					providerName: "cloudinary",
					deleteAvatar: async (publicId) => ({ deleted: true, publicId }),
				},
				markCompleted: async (id) => {
					completed.push(id);
				},
				markRetryOrFailed: async () => {},
			},
		);

		assert.equal(outcome2, "deleted");
		assert.deepEqual(completed, ["row-1"]);
	});
});

describe("HTTP self-only avatar route auth enforcement", () => {
	it("rejects unauthenticated PUT and DELETE /api/v1/users/me/avatar with 401", async () => {
		const server = http.createServer(app);
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		const address = server.address();
		assert.ok(address && typeof address === "object");
		const baseUrl = `http://127.0.0.1:${address.port}`;

		try {
			const putRes = await fetch(`${baseUrl}/api/v1/users/me/avatar`, {
				method: "PUT",
			});
			assert.equal(putRes.status, 401);

			const delRes = await fetch(`${baseUrl}/api/v1/users/me/avatar`, {
				method: "DELETE",
			});
			assert.equal(delRes.status, 401);
		} finally {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});
});
