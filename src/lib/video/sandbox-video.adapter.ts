import crypto from "node:crypto";
import { z } from "zod";
import { AppError } from "../../utils/app-error.js";
import type {
	IssuedVideoToken,
	IssueVideoTokenInput,
	UpdateVideoPermissionsInput,
	VerifiedVideoWebhookEvent,
	VideoProviderPort,
	VideoRoomInfo,
} from "./video-provider.types.js";

interface SandboxParticipantState {
	canPublishAudio: boolean;
	canPublishVideo: boolean;
	updatedAt: string;
}

interface SandboxRoomState {
	info: VideoRoomInfo;
	participants: Map<string, SandboxParticipantState>;
}

const sandboxWebhookSchema = z.object({
	event: z.string().min(1),
	room: z.object({ name: z.string().min(1) }).optional(),
	participant: z.object({ identity: z.string().min(1) }).optional(),
	createdAt: z.number().optional(),
});

/**
 * Deterministic in-memory video adapter for local development (without LiveKit credentials)
 * and automated unit/integration testing.
 */
export class SandboxVideoAdapter implements VideoProviderPort {
	readonly providerName = "sandbox" as const;
	private readonly secret: string;
	private readonly rooms = new Map<string, SandboxRoomState>();

	constructor(secret = "pathvani-sandbox-video-secret") {
		this.secret = secret;
	}

	async createRoom(
		roomName: string,
		maxParticipants: number,
	): Promise<VideoRoomInfo> {
		const existing = this.rooms.get(roomName);
		if (existing) {
			return existing.info;
		}
		const info: VideoRoomInfo = {
			roomName,
			maxParticipants: Math.min(6, Math.max(2, maxParticipants)),
			createdAt: new Date().toISOString(),
		};
		this.rooms.set(roomName, { info, participants: new Map() });
		return info;
	}

	async issueParticipantToken(
		input: IssueVideoTokenInput,
	): Promise<IssuedVideoToken> {
		if (!this.rooms.has(input.roomName)) {
			await this.createRoom(input.roomName, 6);
		}
		const room = this.rooms.get(input.roomName);
		room?.participants.set(input.userId, {
			canPublishAudio: input.canPublishAudio,
			canPublishVideo: input.canPublishVideo,
			updatedAt: new Date().toISOString(),
		});

		const ttl = input.ttlSeconds ?? 3600;
		const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
		const payload = Buffer.from(
			JSON.stringify({
				roomName: input.roomName,
				sub: input.userId,
				name: input.displayName,
				audio: input.canPublishAudio,
				video: input.canPublishVideo,
				exp: expiresAt,
			}),
		).toString("base64url");
		const signature = crypto
			.createHmac("sha256", this.secret)
			.update(payload)
			.digest("base64url");

		return {
			url: "sandbox://livekit.local",
			token: `sbx.${payload}.${signature}`,
			roomName: input.roomName,
			identity: input.userId,
			canPublishAudio: input.canPublishAudio,
			canPublishVideo: input.canPublishVideo,
			expiresAt,
		};
	}

	async updateParticipantPermissions(
		input: UpdateVideoPermissionsInput,
	): Promise<void> {
		if (!this.rooms.has(input.roomName)) {
			await this.createRoom(input.roomName, 6);
		}
		const room = this.rooms.get(input.roomName);
		room?.participants.set(input.userId, {
			canPublishAudio: input.canPublishAudio,
			canPublishVideo: input.canPublishVideo,
			updatedAt: new Date().toISOString(),
		});
	}

	async removeParticipant(roomName: string, userId: string): Promise<void> {
		this.rooms.get(roomName)?.participants.delete(userId);
	}

	async deleteRoom(roomName: string): Promise<void> {
		this.rooms.delete(roomName);
	}

	getParticipantPermissions(
		roomName: string,
		userId: string,
	): SandboxParticipantState | null {
		return this.rooms.get(roomName)?.participants.get(userId) ?? null;
	}

	getRoom(roomName: string): VideoRoomInfo | null {
		return this.rooms.get(roomName)?.info ?? null;
	}

	signWebhookPayloadForTest(rawBody: string): string {
		return crypto
			.createHmac("sha256", this.secret)
			.update(rawBody)
			.digest("hex");
	}

	async verifyWebhook(
		rawBody: string,
		authHeader: string | undefined,
	): Promise<VerifiedVideoWebhookEvent> {
		if (!authHeader?.trim()) {
			throw new AppError(
				401,
				"INVALID_WEBHOOK_SIGNATURE",
				"Invalid webhook signature.",
			);
		}
		const provided = authHeader.trim().replace(/^Bearer\s+/i, "");
		const expected = crypto
			.createHmac("sha256", this.secret)
			.update(rawBody)
			.digest("hex");

		const a = Buffer.from(provided);
		const b = Buffer.from(expected);
		if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
			throw new AppError(
				401,
				"INVALID_WEBHOOK_SIGNATURE",
				"Invalid webhook signature.",
			);
		}

		const parsed = sandboxWebhookSchema.safeParse(JSON.parse(rawBody));
		if (!parsed.success) {
			throw new AppError(
				422,
				"INVALID_WEBHOOK_PAYLOAD",
				"Malformed sandbox webhook payload.",
			);
		}

		return {
			event: parsed.data.event,
			roomName: parsed.data.room?.name ?? null,
			participantIdentity: parsed.data.participant?.identity ?? null,
			timestamp: parsed.data.createdAt ?? null,
		};
	}
}
