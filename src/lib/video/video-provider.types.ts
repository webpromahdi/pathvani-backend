export interface VideoRoomInfo {
	roomName: string;
	maxParticipants: number;
	createdAt: string;
}

export interface IssueVideoTokenInput {
	roomName: string;
	userId: string;
	displayName: string;
	canPublishAudio: boolean;
	canPublishVideo: boolean;
	ttlSeconds?: number;
}

export interface IssuedVideoToken {
	url: string;
	token: string;
	roomName: string;
	identity: string;
	canPublishAudio: boolean;
	canPublishVideo: boolean;
	expiresAt: string;
}

export interface UpdateVideoPermissionsInput {
	roomName: string;
	userId: string;
	canPublishAudio: boolean;
	canPublishVideo: boolean;
}

export interface VerifiedVideoWebhookEvent {
	event: string;
	roomName: string | null;
	participantIdentity: string | null;
	timestamp: number | null;
}

/**
 * Hexagonal video provider port for unrecorded live interviews (2-6 participants).
 * Egress / recording methods are intentionally omitted per Doc §5.9, §6.7, §12.2.
 */
export interface VideoProviderPort {
	readonly providerName: "sandbox" | "livekit";
	createRoom(roomName: string, maxParticipants: number): Promise<VideoRoomInfo>;
	issueParticipantToken(input: IssueVideoTokenInput): Promise<IssuedVideoToken>;
	updateParticipantPermissions(
		input: UpdateVideoPermissionsInput,
	): Promise<void>;
	removeParticipant(roomName: string, userId: string): Promise<void>;
	deleteRoom(roomName: string): Promise<void>;
	verifyWebhook(
		rawBody: string,
		authHeader: string | undefined,
	): Promise<VerifiedVideoWebhookEvent>;
}
