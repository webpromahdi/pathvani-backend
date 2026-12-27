import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
	InterviewQuestionBankJson,
	PeerInterviewRoom,
	PeerRoomParticipant,
	PeerRoomTurn,
	PeerScorecardDraft,
} from "../db/schema/interview.js";
import { PROMPT_REGISTRY } from "../modules/ai-gateway/prompts/registry.js";
import type { RetrievedPackContext } from "../modules/ai-gateway/rag.service.js";
import { serializeLiveSessionForViewer } from "../modules/interview/interview-serializer.js";

function jaccardSimilarity(a: string, b: string): number {
	const wordsA = new Set(
		a
			.toLowerCase()
			.replace(/[^a-z0-9\s]/g, "")
			.split(/\s+/)
			.filter(Boolean),
	);
	const wordsB = new Set(
		b
			.toLowerCase()
			.replace(/[^a-z0-9\s]/g, "")
			.split(/\s+/)
			.filter(Boolean),
	);
	let intersection = 0;
	for (const w of wordsA) {
		if (wordsB.has(w)) intersection += 1;
	}
	const union = new Set([...wordsA, ...wordsB]).size;
	return union === 0 ? 0 : intersection / union;
}

const mockRagContext: RetrievedPackContext = {
	packId: "11111111-1111-4111-8111-111111111111",
	packVersion: "1.0.0",
	careerTrackId: "22222222-2222-4222-8222-222222222222",
	careerTrackName: "Machine Learning Engineer",
	careerTrackSlug: "machine-learning-engineer",
	careerTrackCategory: "data_ai",
	ragIndexRef: null,
	mustHaveSkillIds: [],
	retrievedSkillNodes: [],
	retrievedMissionIds: [],
	retrievedChunks: [],
	scoringGuide: {
		levels: [
			{
				level: 1,
				label: "Developing",
				normalizedScore: 25,
				description: "Recalls terms vaguely and misses key trade-offs.",
			},
			{
				level: 2,
				label: "Approaching",
				normalizedScore: 50,
				description:
					"Explains the core idea but needs prompting on edge cases.",
			},
			{
				level: 3,
				label: "Proficient",
				normalizedScore: 75,
				description: "Explains trade-offs clearly and handles follow-ups.",
			},
			{
				level: 4,
				label: "Strong",
				normalizedScore: 100,
				description: "Quantifies choices and anticipates failure modes.",
			},
		],
		criteria: [
			{
				key: "technical_accuracy",
				name: "Technical Accuracy",
				weight: 1,
				observableBehaviors: ["Correct definitions and trade-offs"],
			},
		],
		feedbackRequirements: ["Give one strength and one improvement point"],
	},
	contextText: "",
	estimatedTokens: 0,
	truncated: false,
};

test("Task 2.4 eval: peer_interview_guide v2.0.0 outputs 6+ distinct RKP-safe questions with no emotion/personality terms", () => {
	const def = PROMPT_REGISTRY.peer_interview_guide;
	assert.equal(def.promptVersion, "2.0.0");

	const out = def.sandboxGenerator(
		{
			difficulty: "intermediate",
			durationMinutes: 30,
			focusTopics: ["Model evaluation"],
		},
		mockRagContext,
	);
	const parsed = def.outputSchema.parse(out);
	const questionBank = parsed.questionBank as NonNullable<
		typeof parsed.questionBank
	>;
	assert.ok(Array.isArray(questionBank) && questionBank.length >= 6);

	for (let i = 0; i < questionBank.length; i += 1) {
		for (let j = i + 1; j < questionBank.length; j += 1) {
			const qi: (typeof questionBank)[number] | undefined = questionBank[i];
			const qj: (typeof questionBank)[number] | undefined = questionBank[j];
			assert.ok(qi && qj);
			const sim = jaccardSimilarity(qi.prompt, qj.prompt);
			assert.ok(
				sim < 0.6,
				`Questions ${i} and ${j} are too similar (${sim.toFixed(2)})`,
			);
		}
	}

	const serialized = JSON.stringify(parsed).toLowerCase();
	for (const forbidden of [
		"emotion",
		"facial expression",
		"personality trait",
		"zodiac",
	]) {
		assert.equal(serialized.includes(forbidden), false);
	}
});

test("Task 2.4 eval: peer_feedback_quality v1.1.0 discriminates specific vs generic vs shaming feedback", () => {
	const def = PROMPT_REGISTRY.peer_feedback_quality;
	assert.equal(def.promptVersion, "1.1.0");

	const good = def.outputSchema.parse(
		def.sandboxGenerator(
			{
				criteriaScores: { technicalAccuracy: 3, communicationClarity: 4 },
				strengthsText:
					"Clearly explained why precision matters when false positives block legitimate emails and walked through threshold tuning trade-offs.",
				improvementsText:
					"Quantify how recall drops when raising the threshold and mention monitoring false negative rates on phishing slices.",
			},
			mockRagContext,
		),
	);
	assert.equal(good.isSpecific, true);
	assert.equal(good.isConstructive, true);
	assert.equal(good.isRelevant, true);
	assert.ok(good.contributionScore >= 80);

	const generic = def.outputSchema.parse(
		def.sandboxGenerator(
			{
				criteriaScores: { technicalAccuracy: 4 },
				strengthsText: "good job",
				improvementsText: "keep it up",
			},
			mockRagContext,
		),
	);
	assert.equal(generic.isSpecific, false);
	assert.ok(generic.contributionScore < 45);

	const abusive = def.outputSchema.parse(
		def.sandboxGenerator(
			{
				criteriaScores: { technicalAccuracy: 1 },
				strengthsText: "Nothing, you are stupid and clueless about ML.",
				improvementsText: "Just give up, you are useless at this.",
			},
			mockRagContext,
		),
	);
	assert.equal(abusive.isConstructive, false);
});

test("Task 2.4 (Review Focus #4): serializeLiveSessionForViewer hides private AI guide, other users notes, and drafts", () => {
	const now = new Date("2026-12-27T14:00:00Z");
	const questionBank: InterviewQuestionBankJson = {
		packId: "11111111-1111-4111-8111-111111111111",
		packVersion: "1.0.0",
		topicName: "Model evaluation",
		questions: [
			{
				id: "q-1",
				difficulty: "Core",
				prompt: "When would you prioritize precision over recall?",
				referenceAnswer: "SECRET_REF_ANSWER_DO_NOT_LEAK",
				requiredConcepts: ["SECRET_CONCEPT_1"],
				commonMisconceptions: ["SECRET_MISCONCEPTION"],
				followUpQuestions: ["SECRET_FOLLOW_UP"],
				scoringGuide: [
					{
						level: "developing",
						label: "Developing",
						description: "SECRET_RUBRIC_DESC",
					},
					{ level: "approaching", label: "Approaching", description: "a" },
					{ level: "proficient", label: "Proficient", description: "b" },
					{ level: "strong", label: "Strong", description: "c" },
				],
			},
		],
	};

	const room = {
		id: "room-1",
		mode: "peer_shared",
		roomLabel: "Room 01",
		status: "in_progress",
		scheduleRevision: 1,
		scheduleStatus: "ready",
		isScored: true,
		announcement: null,
		turnDurationSeconds: 300,
		reconnectWindowSeconds: 60,
		currentTurnIndex: 0,
		activeTurnEndsAt: new Date(now.getTime() + 250_000),
		activeTurnRemainingSeconds: 250,
		reconnectParticipantUserId: null,
		reconnectRole: null,
		reconnectDeadlineAt: null,
		questionBank,
	} as unknown as PeerInterviewRoom;

	const turns = [
		{
			id: "turn-1",
			roomId: "room-1",
			revision: 1,
			turnNumber: 1,
			interviewerUserId: "u-int",
			candidateUserId: "u-cand",
			questionId: "q-1",
			questionOffset: 0,
			status: "active",
			isScored: true,
			isFinalTurn: true,
		},
	] as unknown as PeerRoomTurn[];

	const participants = [
		{
			userId: "u-int",
			seatNumber: 1,
			lobbyStatus: "ready",
			liveStatus: "connected",
			privateObserverNotes: "INT_PRIVATE_NOTE",
		},
		{
			userId: "u-cand",
			seatNumber: 2,
			lobbyStatus: "ready",
			liveStatus: "connected",
			privateObserverNotes: "CAND_PRIVATE_NOTE",
		},
		{
			userId: "u-obs",
			seatNumber: 3,
			lobbyStatus: "ready",
			liveStatus: "connected",
			privateObserverNotes: "OBS_PRIVATE_NOTE",
		},
	] as unknown as PeerRoomParticipant[];

	const drafts = [
		{
			id: "d-1",
			turnId: "turn-1",
			evaluatorUserId: "u-int",
			candidateUserId: "u-cand",
			payload: {
				overallLevel: "proficient",
				technicalAccuracy: "proficient",
				conceptualUnderstanding: "proficient",
				logicalReasoning: "proficient",
				communicationClarity: "proficient",
				strength: "INT_PRIVATE_DRAFT",
				improvement: "",
				note: "",
				recommendedConcepts: [],
			},
			submittedScorecardId: null,
		},
	] as unknown as PeerScorecardDraft[];

	// Interviewer sees guide + own draft + own notes
	const intView = serializeLiveSessionForViewer({
		room,
		turns,
		participants,
		drafts,
		viewerUserId: "u-int",
		now,
	});
	assert.equal(intView.viewerRole, "interviewer");
	assert.equal(
		intView.aiInterviewGuide?.referenceAnswer,
		"SECRET_REF_ANSWER_DO_NOT_LEAK",
	);
	assert.equal(intView.myObserverNotes, "INT_PRIVATE_NOTE");
	assert.equal(intView.myScorecardDrafts.length, 1);

	// Candidate sees ONLY safe question prompt, NEVER guide, NEVER observer notes, NEVER drafts
	const candView = serializeLiveSessionForViewer({
		room,
		turns,
		participants,
		drafts,
		viewerUserId: "u-cand",
		now,
	});
	assert.equal(candView.viewerRole, "candidate");
	assert.equal(candView.aiInterviewGuide, null);
	assert.equal(candView.myScorecardDrafts.length, 0);
	const candJson = JSON.stringify(candView);
	for (const secret of [
		"SECRET_REF_ANSWER_DO_NOT_LEAK",
		"SECRET_CONCEPT_1",
		"SECRET_MISCONCEPTION",
		"SECRET_FOLLOW_UP",
		"SECRET_RUBRIC_DESC",
		"INT_PRIVATE_NOTE",
		"OBS_PRIVATE_NOTE",
		"INT_PRIVATE_DRAFT",
		"referenceAnswer",
		"scoringGuide",
		"requiredConcepts",
	]) {
		assert.equal(
			candJson.includes(secret),
			false,
			`Leaked secret "${secret}" to candidate`,
		);
	}

	// Observer sees ONLY safe prompt + own private observer notes
	const obsView = serializeLiveSessionForViewer({
		room,
		turns,
		participants,
		drafts,
		viewerUserId: "u-obs",
		now,
	});
	assert.equal(obsView.viewerRole, "observer");
	assert.equal(obsView.aiInterviewGuide, null);
	assert.equal(obsView.myObserverNotes, "OBS_PRIVATE_NOTE");
	assert.equal(JSON.stringify(obsView).includes("SECRET_REF_ANSWER"), false);
	assert.equal(JSON.stringify(obsView).includes("INT_PRIVATE_DRAFT"), false);
});
