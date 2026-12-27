import type {
	InterviewQuestionBankItemJson,
	PeerInterviewRoom,
	PeerRoomParticipant,
	PeerRoomTurn,
	PeerScorecardDraft,
} from "../../db/schema/interview.js";

export type LiveViewerRole = "interviewer" | "candidate" | "observer";

export interface SafeCurrentQuestionView {
	id: string;
	difficulty: InterviewQuestionBankItemJson["difficulty"];
	prompt: string;
}

export interface PrivateAiInterviewGuideView {
	questionId: string;
	difficulty: InterviewQuestionBankItemJson["difficulty"];
	prompt: string;
	referenceAnswer: string;
	requiredConcepts: string[];
	commonMisconceptions: string[];
	followUpQuestions: string[];
	scoringGuide: InterviewQuestionBankItemJson["scoringGuide"];
}

export interface SerializedTurnView {
	id: string;
	turnNumber: number;
	revision: number;
	interviewerUserId: string;
	candidateUserId: string;
	status: PeerRoomTurn["status"];
	isScored: boolean;
	isFinalTurn: boolean;
}

export interface SerializedParticipantView {
	userId: string;
	seatNumber: number;
	lobbyStatus: PeerRoomParticipant["lobbyStatus"];
	liveStatus: PeerRoomParticipant["liveStatus"];
}

export interface SerializedLiveSessionView {
	roomId: string;
	mode: PeerInterviewRoom["mode"];
	roomLabel: string;
	status: PeerInterviewRoom["status"];
	scheduleRevision: number;
	scheduleStatus: PeerInterviewRoom["scheduleStatus"];
	isScored: boolean;
	announcement: string | null;
	turnDurationSeconds: number;
	reconnectWindowSeconds: number;
	currentTurnIndex: number;
	activeTurnId: string | null;
	turnRemainingSeconds: number;
	activeTurnEndsAt: string | null;
	reconnectState: {
		participantUserId: string;
		role: string | null;
		remainingSeconds: number;
		deadlineAt: string;
	} | null;
	viewerRole: LiveViewerRole;
	participants: SerializedParticipantView[];
	turns: SerializedTurnView[];
	currentQuestion: SafeCurrentQuestionView | null;
	/** Strictly populated ONLY when viewerUserId === activeTurn.interviewerUserId. */
	aiInterviewGuide: PrivateAiInterviewGuideView | null;
	/** Strictly isolated to viewerUserId only. */
	myObserverNotes: string;
	/** Strictly isolated to viewerUserId only. */
	myScorecardDrafts: Array<{
		id: string;
		turnId: string;
		candidateUserId: string;
		payload: PeerScorecardDraft["payload"];
		submittedScorecardId: string | null;
	}>;
}

export function resolveQuestionForTurn(
	room: Pick<PeerInterviewRoom, "questionBank">,
	turn: Pick<PeerRoomTurn, "questionId" | "questionOffset"> | null,
): InterviewQuestionBankItemJson | null {
	const questions = room.questionBank?.questions;
	if (!questions || questions.length === 0 || !turn) {
		return null;
	}
	const baseIdx = Math.max(
		0,
		questions.findIndex((q) => q.id === turn.questionId),
	);
	const resolvedIdx = (baseIdx + turn.questionOffset) % questions.length;
	return questions[resolvedIdx] ?? null;
}

export function toSafeQuestionPrompt(
	question: InterviewQuestionBankItemJson | null,
): SafeCurrentQuestionView | null {
	if (!question) return null;
	return {
		id: question.id,
		difficulty: question.difficulty,
		prompt: question.prompt,
	};
}

export function toPrivateAiInterviewGuide(
	question: InterviewQuestionBankItemJson | null,
): PrivateAiInterviewGuideView | null {
	if (!question) return null;
	return {
		questionId: question.id,
		difficulty: question.difficulty,
		prompt: question.prompt,
		referenceAnswer: question.referenceAnswer,
		requiredConcepts: [...question.requiredConcepts],
		commonMisconceptions: [...question.commonMisconceptions],
		followUpQuestions: [...question.followUpQuestions],
		scoringGuide: question.scoringGuide.map((item) => ({ ...item })),
	};
}

/**
 * Role-scoped live session serializer guaranteeing zero leakage of:
 * - Interviewer-only AI guide (`referenceAnswer`, `requiredConcepts`, `scoringGuide`, etc.)
 * - Another participant's `privateObserverNotes`
 * - Another evaluator's `peer_scorecard_drafts`
 */
export function serializeLiveSessionForViewer(params: {
	room: PeerInterviewRoom;
	turns: readonly PeerRoomTurn[];
	participants: readonly PeerRoomParticipant[];
	drafts: readonly PeerScorecardDraft[];
	viewerUserId: string;
	now?: Date;
}): SerializedLiveSessionView {
	const {
		room,
		turns,
		participants,
		drafts,
		viewerUserId,
		now = new Date(),
	} = params;

	const activeTurn =
		turns.find(
			(t) => t.status === "active" || t.status === "paused_reconnect",
		) ??
		turns[room.currentTurnIndex] ??
		null;

	let viewerRole: LiveViewerRole = "observer";
	if (activeTurn?.interviewerUserId === viewerUserId) {
		viewerRole = "interviewer";
	} else if (activeTurn?.candidateUserId === viewerUserId) {
		viewerRole = "candidate";
	}

	const fullQuestion = resolveQuestionForTurn(room, activeTurn);
	const currentQuestion = toSafeQuestionPrompt(fullQuestion);
	const aiInterviewGuide =
		viewerRole === "interviewer"
			? toPrivateAiInterviewGuide(fullQuestion)
			: null;

	const myParticipant = participants.find((p) => p.userId === viewerUserId);
	const myDrafts = drafts
		.filter((d) => d.evaluatorUserId === viewerUserId)
		.map((d) => ({
			id: d.id,
			turnId: d.turnId,
			candidateUserId: d.candidateUserId,
			payload: d.payload,
			submittedScorecardId: d.submittedScorecardId,
		}));

	const turnRemainingSeconds = room.activeTurnEndsAt
		? Math.max(
				0,
				Math.round((room.activeTurnEndsAt.getTime() - now.getTime()) / 1000),
			)
		: Math.max(0, room.activeTurnRemainingSeconds ?? room.turnDurationSeconds);

	const reconnectState =
		room.reconnectParticipantUserId && room.reconnectDeadlineAt
			? {
					participantUserId: room.reconnectParticipantUserId,
					role: room.reconnectRole,
					remainingSeconds: Math.max(
						0,
						Math.round(
							(room.reconnectDeadlineAt.getTime() - now.getTime()) / 1000,
						),
					),
					deadlineAt: room.reconnectDeadlineAt.toISOString(),
				}
			: null;

	return {
		roomId: room.id,
		mode: room.mode,
		roomLabel: room.roomLabel,
		status: room.status,
		scheduleRevision: room.scheduleRevision,
		scheduleStatus: room.scheduleStatus,
		isScored: room.isScored,
		announcement: room.announcement,
		turnDurationSeconds: room.turnDurationSeconds,
		reconnectWindowSeconds: room.reconnectWindowSeconds,
		currentTurnIndex: room.currentTurnIndex,
		activeTurnId: activeTurn?.id ?? null,
		turnRemainingSeconds,
		activeTurnEndsAt: room.activeTurnEndsAt
			? room.activeTurnEndsAt.toISOString()
			: null,
		reconnectState,
		viewerRole,
		participants: participants.map((p) => ({
			userId: p.userId,
			seatNumber: p.seatNumber,
			lobbyStatus: p.lobbyStatus,
			liveStatus: p.liveStatus,
		})),
		turns: turns.map((t) => ({
			id: t.id,
			turnNumber: t.turnNumber,
			revision: t.revision,
			interviewerUserId: t.interviewerUserId,
			candidateUserId: t.candidateUserId,
			status: t.status,
			isScored: t.isScored,
			isFinalTurn: t.isFinalTurn,
		})),
		currentQuestion,
		aiInterviewGuide,
		myObserverNotes: myParticipant?.privateObserverNotes ?? "",
		myScorecardDrafts: myDrafts,
	};
}
