import type {
	InterviewIssueReport,
	MockInterview,
	PeerInterviewRoom,
	PeerMakeupOffer,
	PeerRoomParticipant,
	PeerRoomTurn,
	PrivatePracticeRequest,
	Scorecard,
} from "../../db/schema/interview.js";

export type ScoringLevelKey =
	| "developing"
	| "approaching"
	| "proficient"
	| "strong";

export interface PeerRoomSummaryView {
	id: string;
	mode: PeerInterviewRoom["mode"];
	roomLabel: string;
	topicSkillNodeId: string;
	topicName: string;
	difficulty: PeerInterviewRoom["difficulty"];
	capacity: number;
	memberCount: number;
	readyCount: number;
	status: PeerInterviewRoom["status"];
	scheduleStatus: PeerInterviewRoom["scheduleStatus"];
	scheduledStartAt: string;
	cutoffAt: string;
	isJoinedByMe: boolean;
	myLobbyStatus: PeerRoomParticipant["lobbyStatus"] | null;
	isFull: boolean;
}

export interface PeerRoomListResponse {
	rooms: PeerRoomSummaryView[];
	activeSessionRoomId: string | null;
	practiceCreditBalance: number;
	makeupOffers: PeerMakeupOffer[];
}

export interface LobbyMemberView {
	userId: string;
	fullName: string;
	seatNumber: number;
	lobbyStatus: PeerRoomParticipant["lobbyStatus"];
	consentedToShared: boolean;
	consentedToUnscored: boolean;
}

export interface LobbyTurnPreviewView {
	id: string;
	turnNumber: number;
	interviewerUserId: string;
	candidateUserId: string;
	status: PeerRoomTurn["status"];
	isScored: boolean;
	isFinalTurn: boolean;
}

export interface RoomLobbyStateView {
	roomId: string;
	mode: PeerInterviewRoom["mode"];
	roomLabel: string;
	topicSkillNodeId: string;
	topicName: string;
	difficulty: PeerInterviewRoom["difficulty"];
	capacity: number;
	status: PeerInterviewRoom["status"];
	scheduleStatus: PeerInterviewRoom["scheduleStatus"];
	scheduleRevision: number;
	isScored: boolean;
	announcement: string | null;
	scheduledStartAt: string;
	cutoffAt: string;
	remainingSeconds: number;
	isFinalized: boolean;
	speakingMinutes: number;
	turnDurationSeconds: number;
	readyCount: number;
	members: LobbyMemberView[];
	schedule: LobbyTurnPreviewView[];
	myTurns: LobbyTurnPreviewView[];
	myLobbyStatus: PeerRoomParticipant["lobbyStatus"] | null;
	myConsentedToUnscored: boolean;
}

export interface LiveKitJoinInfo {
	url: string;
	token: string;
	roomName: string;
	role: "interviewer" | "candidate" | "observer" | "mentor";
	canPublishAudio: boolean;
	canPublishVideo: boolean;
}

export interface PrivateMatchResult {
	request: PrivatePracticeRequest;
	matchedRoom: PeerInterviewRoom | null;
	matchedSource: "squad" | "batch" | null;
}

export interface ProfessionalMentorSlotView {
	id: string;
	mentorUserId: string;
	careerTrackId: string;
	slotStartAt: string;
	slotEndAt: string;
	weekStartDate: string;
	status: "open" | "booked" | "cancelled";
}

export interface AvailableMentorView {
	userId: string;
	fullName: string;
	title: string | null;
	company: string | null;
	avatarUrl: string | null;
	headline: string | null;
	bio: string | null;
	focusCriteria: string[];
	isCalibrated: boolean;
	weeklyCapacity: number;
	openSlots: ProfessionalMentorSlotView[];
}

export interface ProfessionalOverviewResponse {
	eligibility: {
		unlocked: boolean;
		preMentorScoreUnrounded: number;
		unlockThreshold: number;
		checkpointsPassed: number;
		checkpointsRequired: number;
		passActive: boolean;
		permissionLost: boolean;
		missingRequirements: string[];
	};
	weeklyAllowance: {
		currentWeekStart: string;
		currentWeekEnd: string;
		nextMondayDate: string;
		activeBookingThisWeek: MockInterview | null;
		completedBookingThisWeek: MockInterview | null;
		canBookThisWeek: boolean;
		completedInPassCount: number;
		maxProInterviewsTotal: number;
		maxProInterviewsPerWeek: number;
		interviewDurationMinutes: number;
	};
	availableMentors: AvailableMentorView[];
}

export interface ScorecardWithDisputeView {
	scorecard: Scorecard;
	disputeStatus: "none" | "open" | "resolved" | "dismissed";
	issueReportsCount?: number;
}

export interface IssueReportSubmissionResult {
	report: InterviewIssueReport;
	reviewRequestId: string | null;
}
