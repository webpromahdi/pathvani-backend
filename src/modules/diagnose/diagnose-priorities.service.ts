import type {
	RoleKnowledgePack,
	SkillNode,
} from "../../db/schema/career-track.js";
import type {
	DiagnosticFindingJson,
	DiagnosticPriorityJson,
	DiagnosticQuestionFeedbackJson,
	DiagnosticSkillMapNodeJson,
	DiagnosticUnassessedAreaJson,
} from "../../db/schema/diagnose.js";
import { diagnosticReports } from "../../db/schema/diagnose.js";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { AppError } from "../../utils/app-error.js";

export interface RankDiagnosticPrioritiesInput {
	answeredCount: number;
	questionFeedback: DiagnosticQuestionFeedbackJson[];
	findings: DiagnosticFindingJson | null;
	skillMapNodes: DiagnosticSkillMapNodeJson[];
	unassessedAreas: DiagnosticUnassessedAreaJson[];
	activePack: RoleKnowledgePack | null;
	rootSkills: SkillNode[];
	aiSuggestedPriorities: Array<{
		skillNodeId: string;
		areaId: string;
		title: string;
		whatToImprove: string;
		whyItMatters: string;
		practiceNext: string;
		questionNumbers: number[];
	}>;
}

export function rankDiagnosticPriorities(
	input: RankDiagnosticPrioritiesInput,
): {
	priorities: DiagnosticPriorityJson[];
	unassessedRankingNote: string | null;
} {
	if (input.answeredCount === 0) {
		return {
			priorities: [],
			unassessedRankingNote:
				"No topics were ranked because all questions were left unanswered.",
		};
	}

	const answeredAreaIds = new Set(
		input.skillMapNodes
			.filter((node) => node.answeredQuestionNumbers.length > 0)
			.map((node) => node.areaId),
	);
	const answeredSkillIds = new Set(
		input.questionFeedback
			.filter((feedback) => feedback.status === "assessed")
			.map((feedback) => feedback.skillNodeId)
			.filter((skillNodeId): skillNodeId is string => skillNodeId !== null),
	);

	const alignmentNumbers = new Set([
		...(input.findings?.needsImprovement.questionNumbers ?? []),
		...(input.findings?.missingConcept.questionNumbers ?? []),
		...(input.findings?.communication.questionNumbers ?? []),
	]);
	const mustHaveIds = new Set(
		input.activePack?.mustHaveSkillIds ??
			input.rootSkills
				.filter((skill) => skill.isMustHave)
				.map((skill) => skill.id),
	);

	const scored = input.aiSuggestedPriorities
		.filter(
			(priority) =>
				answeredAreaIds.has(priority.areaId) &&
				answeredSkillIds.has(priority.skillNodeId),
		)
		.map((priority) => {
			const relatedFeedback = input.questionFeedback.filter(
				(feedback) =>
					feedback.skillNodeId === priority.skillNodeId &&
					feedback.status === "assessed",
			);
			const scores = relatedFeedback
				.map((feedback) => feedback.score)
				.filter((score): score is number => score !== null);
			const lowestScore = scores.length > 0 ? Math.min(...scores) : 100;
			const weaknessScore = 100 - lowestScore;
			const weight =
				input.activePack?.skillWeights?.[priority.skillNodeId] ?? 0;
			const essentialityBoost = mustHaveIds.has(priority.skillNodeId)
				? 25
				: weight * 0.15;
			const alignmentBoost = priority.questionNumbers.some((number) =>
				alignmentNumbers.has(number),
			)
				? 20
				: 0;
			return {
				priority,
				compositeScore:
					weaknessScore * 0.65 + essentialityBoost + alignmentBoost,
			};
		})
		.sort(
			(a, b) =>
				b.compositeScore - a.compositeScore ||
				a.priority.title.localeCompare(b.priority.title),
		);

	const distinct = scored
		.filter(
			(candidate, index, all) =>
				all.findIndex(
					(other) =>
						other.priority.skillNodeId === candidate.priority.skillNodeId,
				) === index,
		)
		.slice(0, 5);

	const priorities: DiagnosticPriorityJson[] = distinct.map(
		(candidate, index) => {
			const priority = candidate.priority;
			const skill = input.rootSkills.find(
				(rootSkill) => rootSkill.id === priority.skillNodeId,
			);
			const evidence = input.questionFeedback.find(
				(feedback) =>
					feedback.skillNodeId === priority.skillNodeId &&
					feedback.status === "assessed",
			);
			return {
				id: `rec-${priority.questionNumbers[0] ?? priority.areaId}-${index + 1}`,
				rank: index + 1,
				skillNodeId: priority.skillNodeId,
				areaId: priority.areaId,
				title: priority.title,
				whatToImprove:
					evidence?.missingOrIncorrect.join("; ") ||
					evidence?.improvementNote ||
					priority.whatToImprove,
				whyItMatters:
					priority.whyItMatters ||
					`${skill?.name ?? priority.title} is a role-relevant competency for this Career Track.`,
				practiceNext: priority.practiceNext,
				questionNumbers: priority.questionNumbers.filter((number) =>
					input.questionFeedback.some(
						(feedback) =>
							feedback.questionNumber === number &&
							feedback.status === "assessed",
					),
				),
				isMustHave:
					mustHaveIds.has(priority.skillNodeId) ||
					input.rootSkills.find(
						(rootSkill) => rootSkill.id === priority.skillNodeId,
					)?.isMustHave ||
					false,
			};
		},
	);

	if (input.unassessedAreas.length === 0) {
		return { priorities, unassessedRankingNote: null };
	}

	const areas = input.unassessedAreas.map((area) => {
		const isSingle = area.questionNumbers.length === 1;
		const questionText = isSingle
			? `question ${area.questionNumbers[0]}`
			: `questions ${area.questionNumbers.join(" and ")}`;
		return `${area.areaTitle} was left out of this ranking because ${questionText} ${isSingle ? "was" : "were"} unanswered`;
	});

	return {
		priorities,
		unassessedRankingNote: `${areas.join("; ")}.`,
	};
}

export async function getDiagnosticPriorities(enrollment: Enrollment): Promise<{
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
	priorities: DiagnosticPriorityJson[];
	unassessedAreas: DiagnosticUnassessedAreaJson[];
	unassessedRankingNote: string | null;
	returnToOverview: {
		stage: "diagnosed";
		enrollmentId: string;
	};
}> {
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

	const { careerTrack, activePack } = await getActiveTrackWithPack(
		enrollment.careerTrackId,
	);
	return {
		enrollmentId: enrollment.id,
		attemptId: report.attemptId,
		reportId: report.id,
		careerTrack: {
			id: careerTrack.id,
			slug: careerTrack.slug,
			title: careerTrack.name,
			packVersion: activePack?.version ?? report.packVersion,
		},
		generatedAt: report.updatedAt,
		priorities: report.priorities,
		unassessedAreas: report.unassessedAreas,
		unassessedRankingNote: report.unassessedRankingNote,
		returnToOverview: {
			stage: "diagnosed",
			enrollmentId: enrollment.id,
		},
	};
}
