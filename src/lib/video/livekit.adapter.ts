import {
	AccessToken,
	RoomServiceClient,
	TrackSource,
	type VideoGrant,
	WebhookReceiver,
} from "livekit-server-sdk";
import { AppError } from "../../utils/app-error.js";
import type {
	IssuedVideoToken,
	IssueVideoTokenInput,
	UpdateVideoPermissionsInput,
	VerifiedVideoWebhookEvent,
	VideoProviderPort,
	VideoRoomInfo,
} from "./video-provider.types.js";

export interface LiveKitAdapterConfig {
	url: string;
	apiKey: string;
	apiSecret: string;
	defaultTtlSeconds: number;
}

/**
 * Pure grant builder ensuring observers NEVER receive microphone publish permission
 * at the SFU layer (canPublishSources: [CAMERA] only), while active speakers receive
 * [CAMERA, MICROPHONE].
 */
export function buildLiveKitVideoGrant(params: {
	roomName: string;
	canPublishAudio: boolean;
	canPublishVideo: boolean;
}): VideoGrant {
	const sources: TrackSource[] = [];
	if (params.canPublishVideo) {
		sources.push(TrackSource.CAMERA);
	}
	if (params.canPublishAudio) {
		sources.push(TrackSource.MICROPHONE);
	}

	return {
		roomJoin: true,
		room: params.roomName,
		canSubscribe: true,
		canPublish: sources.length > 0,
		canPublishData: true,
		canPublishSources: sources,
	};
}

function toHttpApiUrl(livekitUrl: string): string {
	if (livekitUrl.startsWith("wss://")) {
		return `https://${livekitUrl.slice("wss://".length)}`;
	}
	if (livekitUrl.startsWith("ws://")) {
		return `http://${livekitUrl.slice("ws://".length)}`;
	}
	return livekitUrl;
}

/**
 * Production LiveKit SFU adapter. Intentionally imports zero Egress/recording APIs
 * so live interviews remain strictly unrecorded.
 */
export class LiveKitVideoAdapter implements VideoProviderPort {
	readonly providerName = "livekit" as const;
	private readonly url: string;
	private readonly apiKey: string;
	private readonly apiSecret: string;
	private readonly defaultTtlSeconds: number;
	private readonly roomService: RoomServiceClient;
	private readonly webhookReceiver: WebhookReceiver;

	constructor(config: LiveKitAdapterConfig) {
		this.url = config.url;
		this.apiKey = config.apiKey;
		this.apiSecret = config.apiSecret;
		this.defaultTtlSeconds = config.defaultTtlSeconds;
		this.roomService = new RoomServiceClient(
			toHttpApiUrl(config.url),
			config.apiKey,
			config.apiSecret,
		);
		this.webhookReceiver = new WebhookReceiver(config.apiKey, config.apiSecret);
	}

	async createRoom(
		roomName: string,
		maxParticipants: number,
	): Promise<VideoRoomInfo> {
		await this.roomService.createRoom({
			name: roomName,
			maxParticipants: Math.min(6, Math.max(2, maxParticipants)),
			emptyTimeout: 300,
		});
		return {
			roomName,
			maxParticipants,
			createdAt: new Date().toISOString(),
		};
	}

	async issueParticipantToken(
		input: IssueVideoTokenInput,
	): Promise<IssuedVideoToken> {
		const ttl = input.ttlSeconds ?? this.defaultTtlSeconds;
		const at = new AccessToken(this.apiKey, this.apiSecret, {
			identity: input.userId,
			name: input.displayName,
			ttl,
		});
		at.addGrant(
			buildLiveKitVideoGrant({
				roomName: input.roomName,
				canPublishAudio: input.canPublishAudio,
				canPublishVideo: input.canPublishVideo,
			}),
		);
		const token = await at.toJwt();
		return {
			url: this.url,
			token,
			roomName: input.roomName,
			identity: input.userId,
			canPublishAudio: input.canPublishAudio,
			canPublishVideo: input.canPublishVideo,
			expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
		};
	}

	async updateParticipantPermissions(
		input: UpdateVideoPermissionsInput,
	): Promise<void> {
		const grant = buildLiveKitVideoGrant({
			roomName: input.roomName,
			canPublishAudio: input.canPublishAudio,
			canPublishVideo: input.canPublishVideo,
		});
		await this.roomService.updateParticipant(input.roomName, input.userId, {
			permission: {
				canSubscribe: true,
				canPublish: Boolean(grant.canPublish),
				canPublishData: true,
				canPublishSources: grant.canPublishSources ?? [],
				hidden: false,
				recorder: false,
			},
		});
	}

	async removeParticipant(roomName: string, userId: string): Promise<void> {
		await this.roomService.removeParticipant(roomName, userId);
	}

	async deleteRoom(roomName: string): Promise<void> {
		await this.roomService.deleteRoom(roomName);
	}

	async verifyWebhook(
		rawBody: string,
		authHeader: string | undefined,
	): Promise<VerifiedVideoWebhookEvent> {
		if (!authHeader?.trim()) {
			throw new AppError(
				401,
				"INVALID_WEBHOOK_SIGNATURE",
				"Missing LiveKit Authorization header.",
			);
		}
		try {
			const event = await this.webhookReceiver.receive(rawBody, authHeader);
			return {
				event: event.event,
				roomName: event.room?.name ?? null,
				participantIdentity: event.participant?.identity ?? null,
				timestamp:
					event.createdAt !== undefined ? Number(event.createdAt) : null,
			};
		} catch {
			throw new AppError(
				401,
				"INVALID_WEBHOOK_SIGNATURE",
				"Invalid LiveKit webhook signature.",
			);
		}
	}
}
