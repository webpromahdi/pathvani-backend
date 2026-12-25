import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type RoleKnowledgePack,
	roleKnowledgePacks,
	type SkillNode,
	skillNodes,
} from "../../db/schema/career-track.js";
import {
	type DiagnosticFindingJson,
	type DiagnosticPriorityJson,
	type DiagnosticQuestionFeedbackJson,
	type DiagnosticReport,
	type DiagnosticSkillAssessmentJson,
	type DiagnosticSkillMapNodeJson,
	type DiagnosticUnassessedAreaJson,
	diagnosticReports,
} from "../../db/schema/diagnose.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import { AppError } from "../../utils/app-error.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";

/**
 * Approved Scoring Guide Level 3 ("Proficient") normalized threshold.
 * Assessed questions scoring below this threshold represent actionable
 * weakness evidence; assessed questions at or above this threshold
 * demonstrate sufficient baseline proficiency.
 */
export const DIAGNOSTIC_PROFICIENCY_THRESHOLD = 66.67;

export type DiagnosticPriorityEmptyReason =
	| "none"
	| "no_answers"
	| "no_priority_gaps"
	| "no_rankable_evidence";

export interface AiSuggestedPriorityInput {
	skillNodeId: string;
	areaId: string;
	title: string;
	whatToImprove: string;
	whyItMatters: string;
	practiceNext: string;
	questionNumbers: number[];
}

export interface RankDiagnosticPrioritiesInput {
	answeredCount: number;
	totalQuestions?: number;
	questionFeedback: DiagnosticQuestionFeedbackJson[];
	findings: DiagnosticFindingJson | null;
	skillMapNodes: DiagnosticSkillMapNodeJson[];
	unassessedAreas: DiagnosticUnassessedAreaJson[];
	activePack: RoleKnowledgePack | null;
	rootSkills: SkillNode[];
	aiSuggestedPriorities: AiSuggestedPriorityInput[];
}

export interface RankedDiagnosticPrioritiesResult {
	priorities: DiagnosticPriorityJson[];
	emptyReason: DiagnosticPriorityEmptyReason;
	unassessedRankingNote: string | null;
}

export interface DiagnosticPrioritiesResponse {
	enrollmentId: string;
	attemptId: string;
	reportId: string;
	careerTrack: {
		id: string;
		slug: string;
		title: string;
		packVersion: string;
	};
	generatedAt: Date;
	answeredCount: number;
	totalQuestions: number;
	emptyReason: DiagnosticPriorityEmptyReason;
	priorities: DiagnosticPriorityJson[];
	unassessedAreas: DiagnosticUnassessedAreaJson[];
	unassessedRankingNote: string | null;
	returnToOverview: {
		stage: "diagnosed";
		enrollmentId: string;
	};
}

function buildFindingAlignmentSet(
	findings: DiagnosticFindingJson | null | undefined,
): Set<number> {
	return new Set([
		...(findings?.needsImprovement.questionNumbers ?? []),
		...(findings?.missingConcept.questionNumbers ?? []),
		...(findings?.communication.questionNumbers ?? []),
	]);
}

function hasExplicitGapEvidence(
	feedback: DiagnosticQuestionFeedbackJson,
	alignmentNumbers: ReadonlySet<number>,
): boolean {
	const hasMissing = feedback.missingOrIncorrect.some(
		(item) => item.trim().length > 0,
	);
	const hasNote = Boolean(feedback.improvementNote?.trim());
	return hasMissing || hasNote || alignmentNumbers.has(feedback.questionNumber);
}

function isWeaknessFeedback(
	feedback: DiagnosticQuestionFeedbackJson,
	alignmentNumbers: ReadonlySet<number>,
): boolean {
	if (feedback.status !== "assessed") {
		return false;
	}
	if (feedback.score !== null) {
		return feedback.score < DIAGNOSTIC_PROFICIENCY_THRESHOLD;
	}
	return hasExplicitGapEvidence(feedback, alignmentNumbers);
}

function formatQuestionNumbersForNote(numbers: readonly number[]): string {
	if (numbers.length === 1) {
		return `question ${numbers[0]}`;
	}
	if (numbers.length === 2) {
		return `questions ${numbers[0]} and ${numbers[1]}`;
	}
	return `questions ${numbers.slice(0, -1).join(", ")} and ${numbers[numbers.length - 1]}`;
}

export function buildUnassessedRankingNote(
	answeredCount: number,
	unassessedAreas: readonly DiagnosticUnassessedAreaJson[],
): string | null {
	if (answeredCount === 0) {
		return "No topics were ranked because all questions were left unanswered.";
	}
	if (unassessedAreas.length === 0) {
		return null;
	}

	const areas = unassessedAreas
		.filter((area) => area.questionNumbers.length > 0)
		.map((area) => {
			const isSingle = area.questionNumbers.length === 1;
			const questionText = formatQuestionNumbersForNote(area.questionNumbers);
			return `${area.areaTitle} was left out of this ranking because ${questionText} ${isSingle ? "was" : "were"} unanswered`;
		});

	return areas.length > 0 ? `${areas.join("; ")}.` : null;
}

/**
 * Determines the explicit priority empty-state reason strictly from persisted
 * evaluation evidence. Returns `no_priority_gaps` ONLY when persisted evaluation
 * evidence covers the answered questions and confirms sufficient proficiency
 * without unranked weakness gaps.
 */
export function resolveDiagnosticPriorityEmptyReason(params: {
	answeredCount: number;
	priorities: readonly DiagnosticPriorityJson[];
	questionFeedback: readonly DiagnosticQuestionFeedbackJson[];
	skillAssessments?: readonly DiagnosticSkillAssessmentJson[];
	skillMapNodes?: readonly DiagnosticSkillMapNodeJson[];
	findings?: DiagnosticFindingJson | null;
}): DiagnosticPriorityEmptyReason {
	const {
		answeredCount,
		priorities,
		questionFeedback,
		skillAssessments = [],
		skillMapNodes = [],
		findings = null,
	} = params;

	if (priorities.length > 0) {
		return "none";
	}
	if (answeredCount <= 0) {
		return "no_answers";
	}

	const alignmentNumbers = buildFindingAlignmentSet(findings);
	const assessedFeedback = questionFeedback.filter(
		(feedback) => feedback.status === "assessed",
	);

	if (assessedFeedback.length > 0) {
		// If any assessed question shows weakness evidence yet priorities is empty,
		// available evidence was insufficient to produce valid rankings.
		if (
			assessedFeedback.some((feedback) =>
				isWeaknessFeedback(feedback, alignmentNumbers),
			)
		) {
			return "no_rankable_evidence";
		}

		const scoredFeedback = assessedFeedback.filter(
			(feedback) => feedback.score !== null,
		);
		const allProficient =
			scoredFeedback.length >= answeredCount &&
			scoredFeedback.every(
				(feedback) =>
					feedback.score !== null &&
					feedback.score >= DIAGNOSTIC_PROFICIENCY_THRESHOLD,
			);

		return allProficient ? "no_priority_gaps" : "no_rankable_evidence";
	}

	// Legacy persisted reports without questionFeedback: check skillMapNodes / skillAssessments
	const assessedNodes = skillMapNodes.filter(
		(node) => node.proficiency !== "not_assessed" && node.estimate !== null,
	);
	const assessedSkills = skillAssessments.filter(
		(skill) => skill.status !== "not_assessed" && skill.seededScore !== null,
	);

	const hasNodeWeakness = assessedNodes.some(
		(node) =>
			node.estimate !== null &&
			node.estimate < DIAGNOSTIC_PROFICIENCY_THRESHOLD,
	);
	const hasSkillWeakness = assessedSkills.some(
		(skill) =>
			skill.seededScore !== null &&
			skill.seededScore < DIAGNOSTIC_PROFICIENCY_THRESHOLD,
	);
	if (hasNodeWeakness || hasSkillWeakness) {
		return "no_rankable_evidence";
	}

	const nodeAnsweredTotal = assessedNodes.reduce(
		(sum, node) => sum + node.answeredQuestionNumbers.length,
		0,
	);
	const skillAnsweredTotal = assessedSkills.reduce(
		(sum, skill) => sum + skill.answeredQuestions,
		0,
	);

	if (
		(assessedNodes.length > 0 && nodeAnsweredTotal >= answeredCount) ||
		(assessedSkills.length > 0 && skillAnsweredTotal >= answeredCount)
	) {
		return "no_priority_gaps";
	}

	return "no_rankable_evidence";
}

function collectUniqueNonEmpty(
	values: readonly (string | null | undefined)[],
): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const raw of values) {
		const trimmed = raw?.trim();
		if (!trimmed) {
			continue;
		}
		const key = trimmed.toLowerCase();
		if (!seen.has(key)) {
			seen.add(key);
			result.push(trimmed);
		}
	}
	return result;
}

/**
 * Ranks evidence-backed preparation priorities from ALL assessed questions
 * (not limited to the first 6 skillMapNodes). Never ranks unassessed areas
 * and never invents weakness priorities when all assessed areas demonstrate
 * sufficient proficiency.
 */
export function rankDiagnosticPriorities(
	input: RankDiagnosticPrioritiesInput,
): RankedDiagnosticPrioritiesResult {
	if (input.answeredCount === 0) {
		return {
			priorities: [],
			emptyReason: "no_answers",
			unassessedRankingNote: buildUnassessedRankingNote(
				0,
				input.unassessedAreas,
			),
		};
	}

	const alignmentNumbers = buildFindingAlignmentSet(input.findings);
	const skillById = new Map(input.rootSkills.map((skill) => [skill.id, skill]));
	const mustHaveIds = new Set(
		input.activePack?.mustHaveSkillIds ??
			input.rootSkills
				.filter((skill) => skill.isMustHave)
				.map((skill) => skill.id),
	);

	const assessedFeedback = input.questionFeedback.filter(
		(feedback) => feedback.status === "assessed",
	);

	// Gather genuine weakness evidence across EVERY assessed question (including Q7, Q8, etc.)
	const weakFeedbackBySkillId = new Map<
		string,
		DiagnosticQuestionFeedbackJson[]
	>();
	for (const feedback of assessedFeedback) {
		if (!isWeaknessFeedback(feedback, alignmentNumbers)) {
			continue;
		}
		if (!feedback.skillNodeId) {
			continue;
		}
		const bucket = weakFeedbackBySkillId.get(feedback.skillNodeId);
		if (bucket) {
			bucket.push(feedback);
		} else {
			weakFeedbackBySkillId.set(feedback.skillNodeId, [feedback]);
		}
	}

	const scoredCandidates = Array.from(weakFeedbackBySkillId.entries()).map(
		([skillNodeId, weakItems]) => {
			const sortedWeakItems = [...weakItems].sort((a, b) => {
				const scoreA = a.score ?? 50;
				const scoreB = b.score ?? 50;
				if (scoreA !== scoreB) {
					return scoreA - scoreB;
				}
				return a.questionNumber - b.questionNumber;
			});

			const weakest = sortedWeakItems[0];
			const weakQuestionNumbers = Array.from(
				new Set(sortedWeakItems.map((item) => item.questionNumber)),
			).sort((a, b) => a - b);
			const weakQuestionNumberSet = new Set(weakQuestionNumbers);

			const matchingAiSuggestions = input.aiSuggestedPriorities.filter(
				(suggestion) => suggestion.skillNodeId === skillNodeId,
			);
			const matchedAi =
				matchingAiSuggestions.find((suggestion) =>
					suggestion.questionNumbers.some((num) =>
						weakQuestionNumberSet.has(num),
					),
				) ?? matchingAiSuggestions[0];

			const skill = skillById.get(skillNodeId);
			const scores = sortedWeakItems
				.map((item) => item.score)
				.filter((score): score is number => score !== null);
			const lowestScore = scores.length > 0 ? Math.min(...scores) : 50;
			const weaknessScore = 100 - lowestScore;

			const uniqueMissing = collectUniqueNonEmpty(
				sortedWeakItems.flatMap((item) => item.missingOrIncorrect),
			);
			const improvementNotes = collectUniqueNonEmpty(
				sortedWeakItems.map((item) => item.improvementNote),
			);

			const isMustHave =
				mustHaveIds.has(skillNodeId) || Boolean(skill?.isMustHave);
			const weight =
				input.activePack?.skillWeights?.[skillNodeId] ??
				(skill?.weight ? Number(skill.weight) : 0);
			const essentialityBoost = isMustHave ? 25 : weight * 0.15;
			const alignmentBoost = weakQuestionNumbers.some((num) =>
				alignmentNumbers.has(num),
			)
				? 20
				: 0;
			const evidenceBoost =
				Math.min(10, uniqueMissing.length * 3) +
				(improvementNotes.length > 0 ? 3 : 0);

			const areaId =
				weakest?.areaId?.trim() ||
				matchedAi?.areaId?.trim() ||
				skill?.assessmentAreaKey ||
				skill?.slug ||
				"general";
			const title =
				matchedAi?.title?.trim() ||
				weakest?.topic?.trim() ||
				skill?.name ||
				areaId;
			const aiWhatToImprove = matchedAi?.whatToImprove?.trim();
			const primaryImprovementNote = improvementNotes[0]?.trim();
			const whatToImprove =
				(aiWhatToImprove && /^you\b|^your\b/i.test(aiWhatToImprove)
					? aiWhatToImprove
					: null) ||
				(primaryImprovementNote &&
				/^you\b|^your\b/i.test(primaryImprovementNote)
					? primaryImprovementNote
					: null) ||
				uniqueMissing.join("; ") ||
				improvementNotes.join("; ") ||
				aiWhatToImprove ||
				`Strengthen core concepts and technical reasoning in ${weakest?.topic || skill?.name || title}.`;
			const whyItMatters =
				matchedAi?.whyItMatters?.trim() ||
				(isMustHave
					? `${skill?.name ?? title} is a must-have competency for this Career Track.`
					: `${skill?.name ?? title} is a role-relevant competency for this Career Track.`);
			const practiceNext =
				matchedAi?.practiceNext?.trim() ||
				`Complete a focused Career Quest mission on ${weakest?.topic || skill?.name || title} and practice explaining the key trade-offs with a concrete example.`;

			return {
				skillNodeId,
				areaId,
				title,
				whatToImprove,
				whyItMatters,
				practiceNext,
				questionNumbers: weakQuestionNumbers,
				isMustHave,
				lowestScore,
				compositeScore:
					weaknessScore * 0.65 +
					essentialityBoost +
					alignmentBoost +
					evidenceBoost,
			};
		},
	);

	scoredCandidates.sort(
		(a, b) =>
			b.compositeScore - a.compositeScore ||
			a.lowestScore - b.lowestScore ||
			Number(b.isMustHave) - Number(a.isMustHave) ||
			(a.questionNumbers[0] ?? Number.MAX_SAFE_INTEGER) -
				(b.questionNumbers[0] ?? Number.MAX_SAFE_INTEGER) ||
			a.title.localeCompare(b.title),
	);

	const priorities: DiagnosticPriorityJson[] = scoredCandidates
		.slice(0, 5)
		.map((candidate, index) => ({
			id: `rec-${candidate.questionNumbers[0] ?? candidate.areaId}-${index + 1}`,
			rank: index + 1,
			skillNodeId: candidate.skillNodeId,
			areaId: candidate.areaId,
			title: candidate.title,
			whatToImprove: candidate.whatToImprove,
			whyItMatters: candidate.whyItMatters,
			practiceNext: candidate.practiceNext,
			questionNumbers: candidate.questionNumbers,
			isMustHave: candidate.isMustHave,
		}));

	const emptyReason = resolveDiagnosticPriorityEmptyReason({
		answeredCount: input.answeredCount,
		priorities,
		questionFeedback: input.questionFeedback,
		skillMapNodes: input.skillMapNodes,
		findings: input.findings,
	});

	return {
		priorities,
		emptyReason,
		unassessedRankingNote: buildUnassessedRankingNote(
			input.answeredCount,
			input.unassessedAreas,
		),
	};
}

/**
 * Pure read-time interpreter for both current and historical persisted
 * diagnostic reports. Recovers missed evidence-backed weaknesses on legacy
 * reports where `priorities` was persisted empty due to `.slice(0, 6)` truncation,
 * and computes truthful `emptyReason` + `unassessedRankingNote` without mutating
 * immutable DB rows or requiring another diagnostic attempt.
 */
export function resolveDiagnosticPrioritiesView(params: {
	report: Pick<
		DiagnosticReport,
		| "id"
		| "attemptId"
		| "packVersion"
		| "updatedAt"
		| "answeredCount"
		| "totalQuestions"
		| "priorities"
		| "questionFeedback"
		| "findings"
		| "skillAssessments"
		| "skillMapNodes"
		| "unassessedAreas"
		| "unassessedRankingNote"
	>;
	enrollmentId: string;
	careerTrack: {
		id: string;
		slug: string;
		name: string;
	};
	activePack: RoleKnowledgePack | null;
	rootSkills: SkillNode[];
}): DiagnosticPrioritiesResponse {
	const { report, enrollmentId, careerTrack, activePack, rootSkills } = params;
	const answeredCount = report.answeredCount;
	const totalQuestions =
		report.totalQuestions > 0
			? report.totalQuestions
			: report.questionFeedback.length;

	let priorities = report.priorities;
	let emptyReason: DiagnosticPriorityEmptyReason;
	let unassessedRankingNote = report.unassessedRankingNote;

	if (answeredCount <= 0) {
		priorities = [];
		emptyReason = "no_answers";
		unassessedRankingNote =
			report.unassessedRankingNote ??
			buildUnassessedRankingNote(0, report.unassessedAreas);
	} else {
		const hasAssessedFeedback = report.questionFeedback.some(
			(feedback) => feedback.status === "assessed",
		);
		if (hasAssessedFeedback) {
			// Re-evaluate truthfully from persisted questionFeedback while preserving
			// persisted AI priority copy as hints. Idempotent for new reports and
			// recovers Q7/Q8 weaknesses (or removes false gaps) on legacy reports
			// without mutating immutable DB rows.
			const recomputed = rankDiagnosticPriorities({
				answeredCount,
				totalQuestions,
				questionFeedback: report.questionFeedback,
				findings: report.findings,
				skillMapNodes: report.skillMapNodes,
				unassessedAreas: report.unassessedAreas,
				activePack,
				rootSkills,
				aiSuggestedPriorities: report.priorities,
			});
			priorities = recomputed.priorities;
			emptyReason = recomputed.emptyReason;
			unassessedRankingNote = recomputed.unassessedRankingNote;
		} else {
			emptyReason = resolveDiagnosticPriorityEmptyReason({
				answeredCount,
				priorities,
				questionFeedback: report.questionFeedback,
				skillAssessments: report.skillAssessments,
				skillMapNodes: report.skillMapNodes,
				findings: report.findings,
			});
			if (
				unassessedRankingNote &&
				/all questions were left unanswered/i.test(unassessedRankingNote)
			) {
				unassessedRankingNote = buildUnassessedRankingNote(
					answeredCount,
					report.unassessedAreas,
				);
			}
		}
	}

	return {
		enrollmentId,
		attemptId: report.attemptId,
		reportId: report.id,
		careerTrack: {
			id: careerTrack.id,
			slug: careerTrack.slug,
			title: careerTrack.name,
			packVersion: report.packVersion || activePack?.version || "1.0.0",
		},
		generatedAt: report.updatedAt,
		answeredCount,
		totalQuestions,
		emptyReason,
		priorities,
		unassessedAreas: report.unassessedAreas,
		unassessedRankingNote,
		returnToOverview: {
			stage: "diagnosed",
			enrollmentId,
		},
	};
}

export async function getDiagnosticPriorities(
	enrollment: Enrollment,
): Promise<DiagnosticPrioritiesResponse> {
	const db = getDb();
	const reportRows = await db
		.select()
		.from(diagnosticReports)
		.where(eq(diagnosticReports.enrollmentId, enrollment.id))
		.limit(1);
	const report = reportRows[0];
	if (!report) {
		throw new AppError(
			404,
			"DIAGNOSTIC_REPORT_NOT_FOUND",
			"No completed diagnostic report was found.",
		);
	}
	if (report.analysisStatus === "processing") {
		throw new AppError(
			409,
			"DIAGNOSTIC_ANALYSIS_IN_PROGRESS",
			"Diagnostic analysis is still processing.",
		);
	}
	if (report.analysisStatus === "failed") {
		throw new AppError(
			409,
			"DIAGNOSTIC_ANALYSIS_FAILED",
			"Diagnostic analysis failed. Use retry-analysis to try again.",
			[{ path: "retryEligible", message: "true" }],
		);
	}

	const [{ careerTrack, activePack }, pinnedPackRows, rootSkills] =
		await Promise.all([
			getActiveTrackWithPack(enrollment.careerTrackId),
			db
				.select()
				.from(roleKnowledgePacks)
				.where(eq(roleKnowledgePacks.id, report.packId))
				.limit(1),
			db
				.select()
				.from(skillNodes)
				.where(
					and(
						eq(skillNodes.careerTrackId, enrollment.careerTrackId),
						eq(skillNodes.nodeType, "skill"),
						isNull(skillNodes.parentId),
					),
				)
				.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name)),
		]);

	const pinnedPack = pinnedPackRows[0] ?? activePack;

	return resolveDiagnosticPrioritiesView({
		report,
		enrollmentId: enrollment.id,
		careerTrack,
		activePack: pinnedPack,
		rootSkills,
	});
}
