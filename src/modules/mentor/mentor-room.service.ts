import { and, eq } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { careerTracks, skillNodes } from "../../db/schema/career-track.js";
import { enrollments } from "../../db/schema/enrollment.js";
import { reviewRequests } from "../../db/schema/governance.js";
import {
	type InterviewGuideJson,
	interviewIssueReports,
	type MockInterview,
	mockInterviews,
} from "../../db/schema/interview.js";
import { emitToSession, emitToUser } from "../../lib/realtime/socket-server.js";
import { getVideoProvider } from "../../lib/video/index.js";
import { AppError } from "../../utils/app-error.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { interviewAiService } from "../interview/interview-ai.service.js";
import { joinProfessionalInterview } from "../interview/professional-interview.service.js";
import type {
	CompleteProInterviewBody,
	GenerateProInterviewQuestionsBody,
	ReportProInterviewIssueBody,
} from "./mentor.validation.js";

export const PRO_INTERVIEW_MAX_DURATION_SECONDS = 600;
const JOIN_EARLY_WINDOW_MINUTES = 15;

export interface ProInterviewTimerState {
	maxDurationSeconds: number;
	startedAt: string | null;
	endsAt: string | null;
	elapsedSeconds: number;
	remainingSeconds: number;
	isTimerRunning: boolean;
	isExpired: boolean;
	serverTime: string;
}

/**
 * Pure server-authoritative 10-minute timer calculation (Feature 6, §6.3, §6.7).
 * Never trusts client clocks; rejoining an active session resumes from original `startedAt`.
 */
export function computeProInterviewTimerState(
	interview: Pick<
		MockInterview,
		"status" | "startedAt" | "endedAt" | "durationSeconds"
	>,
	now: Date = new Date(),
): ProInterviewTimerState {
	const maxDurationSeconds =
		interview.durationSeconds > 0
			? Math.min(interview.durationSeconds, PRO_INTERVIEW_MAX_DURATION_SECONDS)
			: PRO_INTERVIEW_MAX_DURATION_SECONDS;

	if (!interview.startedAt) {
		return {
			maxDurationSeconds,
			startedAt: null,
			endsAt: null,
			elapsedSeconds: 0,
			remainingSeconds: maxDurationSeconds,
			isTimerRunning: false,
			isExpired: false,
			serverTime: now.toISOString(),
		};
	}

	const endReference =
		interview.endedAt ??
		(interview.status === "completed" ||
		interview.status === "cancelled" ||
		interview.status === "tech_failure_redo"
			? now
			: now);
	const elapsedRaw = Math.floor(
		(endReference.getTime() - interview.startedAt.getTime()) / 1000,
	);
	const elapsedSeconds = Math.max(0, Math.min(maxDurationSeconds, elapsedRaw));
	const remainingSeconds = Math.max(0, maxDurationSeconds - elapsedSeconds);
	const endsAt = new Date(
		interview.startedAt.getTime() + maxDurationSeconds * 1000,
	);

	return {
		maxDurationSeconds,
		startedAt: interview.startedAt.toISOString(),
		endsAt: endsAt.toISOString(),
		elapsedSeconds,
		remainingSeconds,
		isTimerRunning:
			interview.status === "in_progress" &&
			!interview.endedAt &&
			remainingSeconds > 0,
		isExpired: remainingSeconds === 0,
		serverTime: now.toISOString(),
	};
}

/**
 * Strips all mentor-only reference answers, required elements, misconceptions,
 * and follow-ups when broadcasting a question prompt to the shared room.
 */
export function toSafeCandidateQuestionPrompt(
	guide: InterviewGuideJson | null,
	questionIndex: number,
): { questionIndex: number; totalQuestions: number; question: string } | null {
	if (!guide || guide.questions.length === 0) return null;
	const idx = Math.max(0, Math.min(questionIndex, guide.questions.length - 1));
	const q = guide.questions[idx];
	if (!q) return null;
	return {
		questionIndex: idx,
		totalQuestions: guide.questions.length,
		question: q.question,
	};
}

async function loadAssignedProInterview(
	mentorUserId: string,
	interviewId: string,
) {
	const db = getDb();
	const [interview] = await db
		.select()
		.from(mockInterviews)
		.where(
			and(
				eq(mockInterviews.id, interviewId),
				eq(mockInterviews.interviewType, "professional"),
			),
		)
		.limit(1);

	if (!interview) {
		throw new AppError(404, "INTERVIEW_NOT_FOUND", "Interview not found.");
	}
	if (interview.interviewerUserId !== mentorUserId) {
		throw new AppError(
			403,
			"FORBIDDEN_ROLE",
			"You can only access interview rooms assigned to you.",
		);
	}
	return interview;
}

export async function getProInterviewRoomState(
	mentorUserId: string,
	interviewId: string,
	now: Date = new Date(),
) {
	const interview = await loadAssignedProInterview(mentorUserId, interviewId);
	const timer = computeProInterviewTimerState(interview, now);

	const joinWindowOpensAt = new Date(
		interview.scheduledStartAt.getTime() -
			JOIN_EARLY_WINDOW_MINUTES * 60 * 1000,
	);
	const eligibleToJoin =
		(interview.status === "scheduled" || interview.status === "in_progress") &&
		now.getTime() >= joinWindowOpensAt.getTime();
	const isReconnection =
		interview.status === "in_progress" &&
		interview.interviewerJoinedAt !== null;

	const guide = interview.interviewGuide ?? null;
	const totalQuestions = guide?.questions.length ?? 0;

	return {
		interviewId: interview.id,
		status: interview.status,
		careerTrackId: interview.careerTrackId,
		livekitRoomName: interview.livekitRoomName ?? `pv-pro-${interview.id}`,
		recordingPolicy: "live_only_no_recording" as const,
		eligibleToJoin,
		joinWindowOpensAt: joinWindowOpensAt.toISOString(),
		scheduledStartAt: interview.scheduledStartAt.toISOString(),
		scheduledEndAt: interview.scheduledEndAt.toISOString(),
		participants: {
			mentorJoined: interview.interviewerJoinedAt !== null,
			mentorJoinedAt: interview.interviewerJoinedAt?.toISOString() ?? null,
			candidateJoined: interview.candidateJoinedAt !== null,
			candidateJoinedAt: interview.candidateJoinedAt?.toISOString() ?? null,
		},
		timer,
		reconnectionState: {
			isReconnection,
			canRecoverSession: interview.status === "in_progress" && !timer.isExpired,
		},
		questionProgress: {
			hasGuide: totalQuestions > 0,
			currentQuestionIndex: interview.currentQuestionIndex,
			totalQuestions,
			currentPrompt: toSafeCandidateQuestionPrompt(
				guide,
				interview.currentQuestionIndex,
			),
		},
	};
}

export async function joinOrReconnectProInterviewRoom(
	mentorUserId: string,
	interviewId: string,
	now: Date = new Date(),
) {
	// Ownership & assignment check
	await loadAssignedProInterview(mentorUserId, interviewId);

	const joined = await joinProfessionalInterview({
		interviewId,
		userId: mentorUserId,
	});
	const timer = computeProInterviewTimerState(joined.interview, now);

	emitToSession(interviewId, "pro_session:state", {
		interviewId,
		status: joined.interview.status,
		timer,
		mentorJoined: true,
		candidateJoined: joined.interview.candidateJoinedAt !== null,
	});

	return {
		interview: {
			id: joined.interview.id,
			status: joined.interview.status,
			scheduledStartAt: joined.interview.scheduledStartAt.toISOString(),
			scheduledEndAt: joined.interview.scheduledEndAt.toISOString(),
			startedAt: joined.interview.startedAt?.toISOString() ?? null,
			candidateJoinedAt:
				joined.interview.candidateJoinedAt?.toISOString() ?? null,
			interviewerJoinedAt:
				joined.interview.interviewerJoinedAt?.toISOString() ?? null,
			currentQuestionIndex: joined.interview.currentQuestionIndex,
		},
		recordingPolicy: "live_only_no_recording" as const,
		timer,
		livekit: joined.livekit,
	};
}

async function ensureInterviewGuide(
	mentorUserId: string,
	interview: MockInterview,
	options?: {
		focusTopicIds?: string[];
		difficulty?: "beginner" | "intermediate" | "advanced";
		regenerate?: boolean;
	},
): Promise<InterviewGuideJson> {
	if (
		interview.interviewGuide &&
		interview.interviewGuide.questions.length > 0 &&
		!options?.regenerate
	) {
		return interview.interviewGuide;
	}

	const db = getDb();
	const { activePack } = await getActiveTrackWithPack(interview.careerTrackId);

	// Pick focus topic from explicit request, candidate's weakest skill, or first track skill node
	let targetSkillNodeId: string | undefined = options?.focusTopicIds?.[0];
	if (!targetSkillNodeId && interview.candidateEnrollmentId) {
		const [enrollment] = await db
			.select({ skillMap: enrollments.skillMap })
			.from(enrollments)
			.where(eq(enrollments.id, interview.candidateEnrollmentId))
			.limit(1);
		if (enrollment?.skillMap) {
			const weakEntries = Object.entries(enrollment.skillMap)
				.filter(
					([, v]) =>
						v.status === "needs_improvement" || v.status === "developing",
				)
				.sort((a, b) => a[1].masteryScore - b[1].masteryScore);
			targetSkillNodeId = weakEntries[0]?.[0];
		}
	}

	if (!targetSkillNodeId) {
		const [firstSkill] = await db
			.select({ id: skillNodes.id })
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, interview.careerTrackId))
			.limit(1);
		targetSkillNodeId = firstSkill?.id;
	}

	if (!targetSkillNodeId) {
		throw new AppError(
			422,
			"TRACK_SKILL_NODES_MISSING",
			"No skill nodes found for this Career Track to build an interview guide.",
		);
	}

	const bank = await interviewAiService.generateTopicInterviewQuestionBank({
		actorUserId: mentorUserId,
		careerTrackId: interview.careerTrackId,
		topicSkillNodeId: targetSkillNodeId,
		difficulty: options?.difficulty ?? "intermediate",
		durationMinutes: 10,
	});

	const guide: InterviewGuideJson = {
		packId: bank.packId,
		packVersion: bank.packVersion,
		topicFocus: bank.topicName,
		questions: bank.questions.map((q) => ({
			question: q.prompt,
			referenceAnswer: q.referenceAnswer,
			requiredElements: q.requiredConcepts,
			commonMisconceptions: q.commonMisconceptions,
			followUps: q.followUpQuestions,
		})),
		scoringInstructions:
			activePack.scoringGuide?.feedbackRequirements?.join(" ") ||
			"Evaluate 3–4 criteria on the 4-level approved Scoring Guide (Insufficient, Developing, Proficient, Advanced).",
	};

	await db
		.update(mockInterviews)
		.set({
			interviewGuide: guide,
			currentQuestionIndex: 0,
		})
		.where(eq(mockInterviews.id, interview.id));

	return guide;
}

export async function getMentorInterviewGuide(
	mentorUserId: string,
	interviewId: string,
) {
	const interview = await loadAssignedProInterview(mentorUserId, interviewId);
	const guide = await ensureInterviewGuide(mentorUserId, interview);
	const idx = Math.max(
		0,
		Math.min(interview.currentQuestionIndex, guide.questions.length - 1),
	);

	const db = getDb();
	const [track] = await db
		.select({ id: careerTracks.id, name: careerTracks.name })
		.from(careerTracks)
		.where(eq(careerTracks.id, interview.careerTrackId))
		.limit(1);

	return {
		interviewId: interview.id,
		mentorOnly: true as const,
		careerTrack: track ?? { id: interview.careerTrackId, name: "Career Track" },
		packId: guide.packId,
		packVersion: guide.packVersion,
		topicFocus: guide.topicFocus,
		scoringInstructions: guide.scoringInstructions ?? null,
		currentQuestionIndex: idx,
		totalQuestions: guide.questions.length,
		currentQuestion: guide.questions[idx] ?? null,
		allQuestions: guide.questions,
	};
}

export async function generateProInterviewQuestions(
	mentorUserId: string,
	interviewId: string,
	input: GenerateProInterviewQuestionsBody,
) {
	const interview = await loadAssignedProInterview(mentorUserId, interviewId);
	const guide = await ensureInterviewGuide(mentorUserId, interview, {
		focusTopicIds: input.focusTopicIds,
		difficulty: input.difficulty,
		regenerate: true,
	});

	emitToUser(mentorUserId, "pro_session:private_guide", {
		interviewId,
		currentQuestionIndex: 0,
		currentQuestion: guide.questions[0] ?? null,
	});

	return {
		interviewId: interview.id,
		mentorOnly: true as const,
		packId: guide.packId,
		packVersion: guide.packVersion,
		topicFocus: guide.topicFocus,
		currentQuestionIndex: 0,
		totalQuestions: guide.questions.length,
		currentQuestion: guide.questions[0] ?? null,
		allQuestions: guide.questions,
	};
}

export async function advanceProInterviewQuestion(
	mentorUserId: string,
	interviewId: string,
) {
	const db = getDb();
	const interview = await loadAssignedProInterview(mentorUserId, interviewId);

	if (interview.status !== "in_progress" && interview.status !== "scheduled") {
		throw new AppError(
			409,
			"INTERVIEW_NOT_ACTIVE",
			`Cannot advance questions when interview status is "${interview.status}".`,
		);
	}

	const guide = await ensureInterviewGuide(mentorUserId, interview);
	const total = guide.questions.length;
	const nextIndex = (interview.currentQuestionIndex + 1) % total;

	await db
		.update(mockInterviews)
		.set({ currentQuestionIndex: nextIndex })
		.where(eq(mockInterviews.id, interview.id));

	const safePrompt = toSafeCandidateQuestionPrompt(guide, nextIndex);
	const mentorQuestion = guide.questions[nextIndex] ?? null;

	// Broadcast ONLY safe prompt (no referenceAnswer or followUps) to session room
	emitToSession(interviewId, "pro_session:question_changed", {
		interviewId,
		currentQuestion: safePrompt,
	});
	// Deliver reference answer & follow-ups strictly to mentor's private user socket
	emitToUser(mentorUserId, "pro_session:private_guide", {
		interviewId,
		currentQuestionIndex: nextIndex,
		currentQuestion: mentorQuestion,
	});

	return {
		interviewId,
		currentQuestionIndex: nextIndex,
		totalQuestions: total,
		safePrompt,
		mentorQuestion,
	};
}

export async function completeProInterviewSession(
	mentorUserId: string,
	interviewId: string,
	input: CompleteProInterviewBody,
	now: Date = new Date(),
) {
	const db = getDb();
	const interview = await loadAssignedProInterview(mentorUserId, interviewId);

	if (
		interview.status !== "in_progress" &&
		interview.status !== "scheduled" &&
		interview.status !== "completed"
	) {
		throw new AppError(
			409,
			"INTERVIEW_NOT_COMPLETABLE",
			`Cannot complete an interview in status "${interview.status}".`,
		);
	}

	const [updated] = await db
		.update(mockInterviews)
		.set({
			status: "completed",
			...(interview.startedAt ? {} : { startedAt: now }),
			...(interview.endedAt ? {} : { endedAt: now }),
		})
		.where(eq(mockInterviews.id, interview.id))
		.returning();

	const finalInterview = updated ?? interview;
	const roomName = finalInterview.livekitRoomName ?? `pv-pro-${interview.id}`;

	// Best-effort revoke live audio permissions on completion
	const video = getVideoProvider();
	const participantIds = [
		finalInterview.interviewerUserId,
		finalInterview.candidateUserId,
	].filter((id): id is string => Boolean(id));
	await Promise.all(
		participantIds.map((uid) =>
			video
				.updateParticipantPermissions({
					roomName,
					userId: uid,
					canPublishAudio: false,
					canPublishVideo: false,
				})
				.catch(() => {}),
		),
	);

	emitToSession(interviewId, "pro_session:ended", {
		interviewId,
		status: "completed",
		endedAt: finalInterview.endedAt?.toISOString() ?? now.toISOString(),
	});

	await recordAuditLog({
		category: "learner_activity",
		actorUserId: mentorUserId,
		targetType: "mock_interview",
		targetId: interview.id,
		action: "professional_interview_completed",
		metadata: {
			completionNote: input.completionNote ?? null,
		},
	});

	return {
		interviewId: finalInterview.id,
		status: finalInterview.status,
		startedAt: finalInterview.startedAt?.toISOString() ?? null,
		endedAt: finalInterview.endedAt?.toISOString() ?? null,
		timer: computeProInterviewTimerState(finalInterview, now),
		scorecardReady: true,
	};
}

export async function reportProInterviewIssue(
	mentorUserId: string,
	interviewId: string,
	input: ReportProInterviewIssueBody,
) {
	const db = getDb();
	const interview = await loadAssignedProInterview(mentorUserId, interviewId);

	return db.transaction(async (tx) => {
		const [reviewRequest] = await tx
			.insert(reviewRequests)
			.values({
				requestType: "technical_issue",
				targetType: "mock_interview",
				targetId: interview.id,
				submittedByUserId: mentorUserId,
				status: "open",
				reason: input.description,
				payload: {
					category: input.category,
					requestRedo: input.requestRedo,
					reportedByRole: "mentor",
					interviewType: "professional",
				},
			})
			.returning();

		const [issueReport] = await tx
			.insert(interviewIssueReports)
			.values({
				reporterUserId: mentorUserId,
				mockInterviewId: interview.id,
				category: input.category,
				description: input.description,
				reviewRequestId: reviewRequest?.id ?? null,
				status: "open",
			})
			.returning();

		await recordAuditLog(
			{
				category: "learner_activity",
				actorUserId: mentorUserId,
				targetType: "mock_interview",
				targetId: interview.id,
				action: "professional_interview_issue_reported",
				metadata: {
					issueReportId: issueReport?.id ?? null,
					reviewRequestId: reviewRequest?.id ?? null,
					category: input.category,
					requestRedo: input.requestRedo,
				},
			},
			tx,
		);

		return {
			issueReport,
			reviewRequest,
		};
	});
}

export const mentorRoomService = {
	PRO_INTERVIEW_MAX_DURATION_SECONDS,
	computeProInterviewTimerState,
	toSafeCandidateQuestionPrompt,
	getProInterviewRoomState,
	joinOrReconnectProInterviewRoom,
	getMentorInterviewGuide,
	generateProInterviewQuestions,
	advanceProInterviewQuestion,
	completeProInterviewSession,
	reportProInterviewIssue,
};
