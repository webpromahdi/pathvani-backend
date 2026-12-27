import crypto from "node:crypto";
import { and, eq, gte, inArray, or } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { mockInterviews } from "../../db/schema/interview.js";
import type { DbOrTx } from "../audit-log/audit-log.service.js";

export const DEFAULT_MAX_SCORED_PARTNER_INTERVIEWS_4W = 2;
export const DEFAULT_TURN_DURATION_MINUTES = 5;

export type ScheduleStatus =
	| "ready"
	| "unscored_fallback"
	| "insufficient_participants"
	| "closed_unused";

export type TurnStatus =
	| "upcoming"
	| "active"
	| "paused_reconnect"
	| "completed"
	| "cancelled_departure";

export interface PlannedTurn {
	/** Stable UUID/ID preserved across schedule revisions for completed turns. */
	id: string;
	turnNumber: number;
	interviewerUserId: string;
	candidateUserId: string;
	questionId: string;
	status: TurnStatus;
	isScored: boolean;
	isFinalTurn: boolean;
}

export interface PlannedMakeupOffer {
	userId: string;
	missingRole: "interviewer" | "candidate";
	reason: string;
}

export interface TurnSchedulePlan {
	revision: number;
	status: ScheduleStatus;
	attendeeIds: string[];
	turns: PlannedTurn[];
	speakingMinutes: number;
	isScored: boolean;
	announcement: string | null;
	makeupOffers: PlannedMakeupOffer[];
}

export interface ScheduleBuildOptions {
	readyParticipantIds: readonly string[];
	questionIds: readonly string[];
	partnerHistory4Weeks?: Readonly<Record<string, number>>;
	maxScoredSamePartner?: number;
	revision?: number;
	turnDurationMinutes?: number;
	announcement?: string | null;
}

export interface RebuildAfterDepartureOptions {
	currentPlan: TurnSchedulePlan;
	departedParticipantId: string;
	connectedParticipantIds: readonly string[];
	questionIds: readonly string[];
	partnerHistory4Weeks?: Readonly<Record<string, number>>;
	maxScoredSamePartner?: number;
	turnDurationMinutes?: number;
}

export function makePartnerKey(a: string, b: string): string {
	return a < b ? `${a}::${b}` : `${b}::${a}`;
}

export function getPartnerRecentCount(
	a: string,
	b: string,
	history: Readonly<Record<string, number>> = {},
): number {
	return history[makePartnerKey(a, b)] ?? 0;
}

interface RawEdge {
	interviewerUserId: string;
	candidateUserId: string;
}

/**
 * Generates canonical balanced turn allocations for 2..6 IDs without hardcoding names:
 * - Even (2, 4, 6): reciprocal pairs, forward pass then reverse pass so reverse turns stay spaced apart.
 * - 3: directed 3-cycle A -> B, B -> C, C -> A.
 * - 5: 1 reciprocal pair (p0, p1) + 1 directed 3-cycle (c0, c1, c2) interleaved as
 *   p0 -> p1, c0 -> c1, c2 -> c0, p1 -> p0, c1 -> c2.
 */
function buildEdgesForOrder(ids: readonly string[]): RawEdge[] {
	const n = ids.length;
	if (n === 2) {
		const [a, b] = ids;
		if (!a || !b) return [];
		return [
			{ interviewerUserId: a, candidateUserId: b },
			{ interviewerUserId: b, candidateUserId: a },
		];
	}
	if (n === 3) {
		const [a, b, c] = ids;
		if (!a || !b || !c) return [];
		return [
			{ interviewerUserId: a, candidateUserId: b },
			{ interviewerUserId: b, candidateUserId: c },
			{ interviewerUserId: c, candidateUserId: a },
		];
	}
	if (n === 4) {
		const [a, b, c, d] = ids;
		if (!a || !b || !c || !d) return [];
		return [
			{ interviewerUserId: a, candidateUserId: b },
			{ interviewerUserId: c, candidateUserId: d },
			{ interviewerUserId: b, candidateUserId: a },
			{ interviewerUserId: d, candidateUserId: c },
		];
	}
	if (n === 5) {
		const [p0, p1, c0, c1, c2] = ids;
		if (!p0 || !p1 || !c0 || !c1 || !c2) return [];
		return [
			{ interviewerUserId: p0, candidateUserId: p1 },
			{ interviewerUserId: c0, candidateUserId: c1 },
			{ interviewerUserId: c2, candidateUserId: c0 },
			{ interviewerUserId: p1, candidateUserId: p0 },
			{ interviewerUserId: c1, candidateUserId: c2 },
		];
	}
	if (n === 6) {
		const [a, b, c, d, e, f] = ids;
		if (!a || !b || !c || !d || !e || !f) return [];
		return [
			{ interviewerUserId: a, candidateUserId: b },
			{ interviewerUserId: c, candidateUserId: d },
			{ interviewerUserId: e, candidateUserId: f },
			{ interviewerUserId: b, candidateUserId: a },
			{ interviewerUserId: d, candidateUserId: c },
			{ interviewerUserId: f, candidateUserId: e },
		];
	}
	return [];
}

function generatePermutations(ids: readonly string[]): string[][] {
	if (ids.length <= 1) return [[...ids]];
	const result: string[][] = [];
	const current = [...ids];

	function permute(start: number): void {
		if (start === current.length - 1) {
			result.push([...current]);
			return;
		}
		for (let i = start; i < current.length; i += 1) {
			const tmp = current[start];
			const swapVal = current[i];
			if (tmp === undefined || swapVal === undefined) continue;
			current[start] = swapVal;
			current[i] = tmp;
			permute(start + 1);
			current[i] = swapVal;
			current[start] = tmp;
		}
	}

	permute(0);
	return result;
}

function evaluateEdgesHistory(
	edges: readonly RawEdge[],
	history: Readonly<Record<string, number>>,
	maxScoredSamePartner: number,
): { validScored: boolean; totalHistoryScore: number } {
	let validScored = true;
	let totalHistoryScore = 0;
	const seenPairs = new Set<string>();

	for (const edge of edges) {
		if (edge.interviewerUserId === edge.candidateUserId) {
			return { validScored: false, totalHistoryScore: Number.MAX_SAFE_INTEGER };
		}
		const key = makePartnerKey(edge.interviewerUserId, edge.candidateUserId);
		if (seenPairs.has(key)) continue;
		seenPairs.add(key);
		const priorCount = history[key] ?? 0;
		if (priorCount >= maxScoredSamePartner) {
			validScored = false;
		}
		totalHistoryScore += priorCount;
	}

	return { validScored, totalHistoryScore };
}

function pickDistinctQuestionId(
	questionIds: readonly string[],
	index: number,
	usedIds: Set<string>,
): string {
	if (questionIds.length === 0) return `q-fallback-${index + 1}`;
	for (let offset = 0; offset < questionIds.length; offset += 1) {
		const candidate = questionIds[(index + offset) % questionIds.length];
		if (candidate && !usedIds.has(candidate)) {
			usedIds.add(candidate);
			return candidate;
		}
	}
	return questionIds[index % questionIds.length] ?? `q-fallback-${index + 1}`;
}

/**
 * Pure deterministic schedule generator for 0..6 eligible ready attendees.
 * Respects the 2-scored-interviews-in-4-weeks partner cap whenever an eligible
 * allocation exists, otherwise returns `status: "unscored_fallback"`.
 */
export function buildSharedTurnSchedule(
	options: ScheduleBuildOptions,
): TurnSchedulePlan {
	const {
		readyParticipantIds,
		questionIds,
		partnerHistory4Weeks = {},
		maxScoredSamePartner = DEFAULT_MAX_SCORED_PARTNER_INTERVIEWS_4W,
		revision = 1,
		turnDurationMinutes = DEFAULT_TURN_DURATION_MINUTES,
		announcement = null,
	} = options;

	const uniqueIds: string[] = [];
	for (const id of readyParticipantIds) {
		if (!uniqueIds.includes(id)) {
			uniqueIds.push(id);
		}
		if (uniqueIds.length === 6) break;
	}

	if (uniqueIds.length === 0) {
		return {
			revision,
			status: "closed_unused",
			attendeeIds: [],
			turns: [],
			speakingMinutes: 0,
			isScored: false,
			announcement:
				announcement ??
				"No participants checked in before cutoff. This unused slot is closed.",
			makeupOffers: [],
		};
	}

	if (uniqueIds.length === 1) {
		return {
			revision,
			status: "insufficient_participants",
			attendeeIds: uniqueIds,
			turns: [],
			speakingMinutes: 0,
			isScored: false,
			announcement:
				announcement ??
				"Only one participant was ready at cutoff. Pick another scheduled room or switch to private practice.",
			makeupOffers: [],
		};
	}

	const canonicalEdges = buildEdgesForOrder(uniqueIds);
	const canonicalEval = evaluateEdgesHistory(
		canonicalEdges,
		partnerHistory4Weeks,
		maxScoredSamePartner,
	);

	let chosenEdges = canonicalEdges;
	let chosenValid = canonicalEval.validScored;
	let bestScore = canonicalEval.totalHistoryScore;

	if (!canonicalEval.validScored || canonicalEval.totalHistoryScore > 0) {
		const permutations = generatePermutations(uniqueIds);
		for (const perm of permutations) {
			const candidateEdges = buildEdgesForOrder(perm);
			const evalResult = evaluateEdgesHistory(
				candidateEdges,
				partnerHistory4Weeks,
				maxScoredSamePartner,
			);
			const isBetter =
				(evalResult.validScored && !chosenValid) ||
				(evalResult.validScored === chosenValid &&
					evalResult.totalHistoryScore < bestScore);

			if (isBetter) {
				chosenEdges = candidateEdges;
				chosenValid = evalResult.validScored;
				bestScore = evalResult.totalHistoryScore;
				if (chosenValid && bestScore === 0) break;
			}
		}
	}

	const usedQuestions = new Set<string>();
	const turns: PlannedTurn[] = chosenEdges.map((edge, idx) => ({
		id: crypto.randomUUID(),
		turnNumber: idx + 1,
		interviewerUserId: edge.interviewerUserId,
		candidateUserId: edge.candidateUserId,
		questionId: pickDistinctQuestionId(questionIds, idx, usedQuestions),
		status: "upcoming",
		isScored: chosenValid,
		isFinalTurn: idx === chosenEdges.length - 1,
	}));

	return {
		revision,
		status: chosenValid ? "ready" : "unscored_fallback",
		attendeeIds: uniqueIds,
		turns,
		speakingMinutes: turns.length * turnDurationMinutes,
		isScored: chosenValid,
		announcement: chosenValid
			? announcement
			: (announcement ??
				"Every remaining partner pairing exceeds the 2-in-4-weeks scored cap. Continue as clearly labeled unscored practice or reschedule."),
		makeupOffers: [],
	};
}

function findBestRemainingEdges(
	interviewers: readonly string[],
	candidates: readonly string[],
	preferredEdges: ReadonlySet<string>,
	partnerHistory: Readonly<Record<string, number>>,
	maxScoredSamePartner: number,
): RawEdge[] {
	let bestEdges: RawEdge[] = [];
	let bestCount = -1;
	let bestPreferredHits = -1;
	let bestHistoryPenalty = Number.MAX_SAFE_INTEGER;

	const usedCandidates = new Set<string>();
	const currentEdges: RawEdge[] = [];

	function backtrack(
		idx: number,
		preferredHits: number,
		historyPenalty: number,
	): void {
		const remainingPotential = interviewers.length - idx;
		if (currentEdges.length + remainingPotential < bestCount) return;

		if (idx === interviewers.length) {
			const isBetter =
				currentEdges.length > bestCount ||
				(currentEdges.length === bestCount &&
					preferredHits > bestPreferredHits) ||
				(currentEdges.length === bestCount &&
					preferredHits === bestPreferredHits &&
					historyPenalty < bestHistoryPenalty);

			if (isBetter) {
				bestCount = currentEdges.length;
				bestPreferredHits = preferredHits;
				bestHistoryPenalty = historyPenalty;
				bestEdges = [...currentEdges];
			}
			return;
		}

		const interviewerUserId = interviewers[idx];
		if (!interviewerUserId) return;

		for (const candidateUserId of candidates) {
			if (
				candidateUserId === interviewerUserId ||
				usedCandidates.has(candidateUserId)
			) {
				continue;
			}
			const edgeKey = `${interviewerUserId}->${candidateUserId}`;
			const isPreferred = preferredEdges.has(edgeKey) ? 1 : 0;
			const priorCount = getPartnerRecentCount(
				interviewerUserId,
				candidateUserId,
				partnerHistory,
			);
			const penalty =
				priorCount >= maxScoredSamePartner ? 100 + priorCount : priorCount;

			usedCandidates.add(candidateUserId);
			currentEdges.push({ interviewerUserId, candidateUserId });
			backtrack(idx + 1, preferredHits + isPreferred, historyPenalty + penalty);
			currentEdges.pop();
			usedCandidates.delete(candidateUserId);
		}

		backtrack(idx + 1, preferredHits, historyPenalty);
	}

	backtrack(0, 0, 0);
	return bestEdges;
}

function spacePendingEdges(
	completedTurns: readonly PlannedTurn[],
	pendingEdges: readonly RawEdge[],
): RawEdge[] {
	if (pendingEdges.length <= 1) return [...pendingEdges];
	const remaining = [...pendingEdges];
	const ordered: RawEdge[] = [];

	let lastInterviewer =
		completedTurns.length > 0
			? (completedTurns[completedTurns.length - 1]?.interviewerUserId ?? null)
			: null;
	let lastCandidate =
		completedTurns.length > 0
			? (completedTurns[completedTurns.length - 1]?.candidateUserId ?? null)
			: null;

	while (remaining.length > 0) {
		let chosenIdx = 0;
		for (let i = 0; i < remaining.length; i += 1) {
			const e = remaining[i];
			if (!e) continue;
			const isImmediateReverse =
				lastInterviewer !== null &&
				e.interviewerUserId === lastCandidate &&
				e.candidateUserId === lastInterviewer;
			const repeatsBackToBack =
				e.interviewerUserId === lastInterviewer ||
				e.candidateUserId === lastCandidate;
			if (!isImmediateReverse && !repeatsBackToBack) {
				chosenIdx = i;
				break;
			}
			if (!isImmediateReverse && chosenIdx === 0) {
				chosenIdx = i;
			}
		}
		const [picked] = remaining.splice(chosenIdx, 1);
		if (!picked) break;
		ordered.push(picked);
		lastInterviewer = picked.interviewerUserId;
		lastCandidate = picked.candidateUserId;
	}

	return ordered;
}

/**
 * Mid-session recovery after a participant times out or leaves deliberately.
 * Preserves completed turns & stable IDs, forbids self-pairing & duplicate credit,
 * preserves unaffected pending matches where possible, and emits explicit make-up
 * offers for any uncovered unfilled role.
 */
export function rebuildScheduleAfterDeparture(
	options: RebuildAfterDepartureOptions,
): TurnSchedulePlan {
	const {
		currentPlan,
		departedParticipantId,
		connectedParticipantIds,
		questionIds,
		partnerHistory4Weeks = {},
		maxScoredSamePartner = DEFAULT_MAX_SCORED_PARTNER_INTERVIEWS_4W,
		turnDurationMinutes = DEFAULT_TURN_DURATION_MINUTES,
	} = options;

	const nextRevision = currentPlan.revision + 1;
	const remainingAttendees = connectedParticipantIds.filter(
		(id) => id !== departedParticipantId,
	);

	const completedTurns = currentPlan.turns
		.filter((turn) => turn.status === "completed")
		.map((turn, idx) => ({
			...turn,
			turnNumber: idx + 1,
			isFinalTurn: false,
		}));

	const completedInterviewerIds = new Set(
		completedTurns.map((t) => t.interviewerUserId),
	);
	const completedCandidateIds = new Set(
		completedTurns.map((t) => t.candidateUserId),
	);
	const usedQuestions = new Set(completedTurns.map((t) => t.questionId));

	const needsInterviewer = remainingAttendees.filter(
		(id) => !completedInterviewerIds.has(id),
	);
	const needsCandidate = remainingAttendees.filter(
		(id) => !completedCandidateIds.has(id),
	);

	if (remainingAttendees.length < 2) {
		const makeupOffers: PlannedMakeupOffer[] = [];
		for (const id of needsInterviewer) {
			makeupOffers.push({
				userId: id,
				missingRole: "interviewer",
				reason:
					"Session ended early after another attendee left. Make-up interviewer credit available.",
			});
		}
		for (const id of needsCandidate) {
			makeupOffers.push({
				userId: id,
				missingRole: "candidate",
				reason:
					"Session ended early after another attendee left. Make-up candidate turn available.",
			});
		}

		const finalCompleted = completedTurns.map((turn, idx) => ({
			...turn,
			isFinalTurn: idx === completedTurns.length - 1,
		}));

		return {
			revision: nextRevision,
			status: "insufficient_participants",
			attendeeIds: remainingAttendees,
			turns: finalCompleted,
			speakingMinutes: finalCompleted.length * turnDurationMinutes,
			isScored: currentPlan.isScored,
			announcement:
				"Fewer than two attendees remain. Completed turns are preserved and make-up options are ready.",
			makeupOffers,
		};
	}

	const unaffectedPreferred = new Set<string>();
	for (const turn of currentPlan.turns) {
		if (
			turn.status === "upcoming" &&
			turn.interviewerUserId !== departedParticipantId &&
			turn.candidateUserId !== departedParticipantId &&
			remainingAttendees.includes(turn.interviewerUserId) &&
			remainingAttendees.includes(turn.candidateUserId)
		) {
			unaffectedPreferred.add(
				`${turn.interviewerUserId}->${turn.candidateUserId}`,
			);
		}
	}

	const matchedEdges = findBestRemainingEdges(
		needsInterviewer,
		needsCandidate,
		unaffectedPreferred,
		partnerHistory4Weeks,
		maxScoredSamePartner,
	);
	const orderedPendingEdges = spacePendingEdges(completedTurns, matchedEdges);

	const coveredInterviewers = new Set(
		orderedPendingEdges.map((e) => e.interviewerUserId),
	);
	const coveredCandidates = new Set(
		orderedPendingEdges.map((e) => e.candidateUserId),
	);

	const makeupOffers: PlannedMakeupOffer[] = [];
	for (const id of needsInterviewer) {
		if (!coveredInterviewers.has(id)) {
			makeupOffers.push({
				userId: id,
				missingRole: "interviewer",
				reason:
					"No unused eligible candidate remained to complete your interviewer turn without duplicating credit.",
			});
		}
	}
	for (const id of needsCandidate) {
		if (!coveredCandidates.has(id)) {
			makeupOffers.push({
				userId: id,
				missingRole: "candidate",
				reason:
					"No unused eligible interviewer remained to cover your candidate turn without duplicating credit.",
			});
		}
	}

	const pendingTurns: PlannedTurn[] = orderedPendingEdges.map((edge, idx) => {
		const turnNumber = completedTurns.length + idx + 1;
		const priorCount = getPartnerRecentCount(
			edge.interviewerUserId,
			edge.candidateUserId,
			partnerHistory4Weeks,
		);
		return {
			id: crypto.randomUUID(),
			turnNumber,
			interviewerUserId: edge.interviewerUserId,
			candidateUserId: edge.candidateUserId,
			questionId: pickDistinctQuestionId(
				questionIds,
				turnNumber - 1,
				usedQuestions,
			),
			status: "upcoming",
			isScored: currentPlan.isScored && priorCount < maxScoredSamePartner,
			isFinalTurn: false,
		};
	});

	const allTurns = [...completedTurns, ...pendingTurns].map(
		(turn, idx, arr) => ({
			...turn,
			isFinalTurn: idx === arr.length - 1,
		}),
	);

	return {
		revision: nextRevision,
		status: allTurns.every((t) => t.isScored) ? "ready" : "unscored_fallback",
		attendeeIds: remainingAttendees,
		turns: allTurns,
		speakingMinutes: allTurns.length * turnDurationMinutes,
		isScored: allTurns.every((t) => t.isScored),
		announcement:
			makeupOffers.length > 0
				? `Schedule updated for ${remainingAttendees.length} remaining attendees. Completed turns are preserved, and a make-up turn is offered for uncovered roles.`
				: `Schedule updated for ${remainingAttendees.length} remaining attendees. Completed turns are preserved.`,
		makeupOffers,
	};
}

/**
 * Loads undirected partner scored peer interview counts within the trailing 28-day window
 * so the scheduler can enforce the 2-scored-interviews-in-4-weeks cap dynamically.
 */
export async function loadPartnerHistory4Weeks(
	participantUserIds: readonly string[],
	careerTrackId: string,
	asOfDate: Date = new Date(),
	dbOrTx: DbOrTx = getDb(),
): Promise<Record<string, number>> {
	if (participantUserIds.length < 2) {
		return {};
	}
	const cutoff = new Date(asOfDate.getTime() - 28 * 24 * 60 * 60 * 1000);
	const uniqueIds = Array.from(new Set(participantUserIds));
	const idSet = new Set(uniqueIds);

	const rows = await dbOrTx
		.select({
			candidateUserId: mockInterviews.candidateUserId,
			interviewerUserId: mockInterviews.interviewerUserId,
			peerRoomId: mockInterviews.peerRoomId,
			scheduledStartAt: mockInterviews.scheduledStartAt,
		})
		.from(mockInterviews)
		.where(
			and(
				eq(mockInterviews.interviewType, "peer"),
				eq(mockInterviews.careerTrackId, careerTrackId),
				eq(mockInterviews.status, "completed"),
				eq(mockInterviews.isScored, true),
				gte(mockInterviews.scheduledStartAt, cutoff),
				or(
					inArray(mockInterviews.candidateUserId, uniqueIds),
					inArray(mockInterviews.interviewerUserId, uniqueIds),
				),
			),
		);

	// Deduplicate reciprocal role-swap turns inside the same room session
	const countedRoomPairs = new Set<string>();
	const counts: Record<string, number> = {};

	for (const row of rows) {
		if (!row.candidateUserId) continue;
		if (!idSet.has(row.candidateUserId) || !idSet.has(row.interviewerUserId)) {
			continue;
		}
		const pairKey = makePartnerKey(row.candidateUserId, row.interviewerUserId);
		if (row.peerRoomId) {
			const dedupKey = `${row.peerRoomId}::${pairKey}`;
			if (countedRoomPairs.has(dedupKey)) continue;
			countedRoomPairs.add(dedupKey);
		}
		counts[pairKey] = (counts[pairKey] ?? 0) + 1;
	}

	return counts;
}
