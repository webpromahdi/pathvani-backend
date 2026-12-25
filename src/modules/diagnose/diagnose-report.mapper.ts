import type {
	CareerTrack,
	RoleKnowledgePack,
	SkillNode,
} from "../../db/schema/career-track.js";
import type {
	DiagnosticCvComparisonJson,
	DiagnosticReport,
} from "../../db/schema/diagnose.js";
import type { CvAssetJson, Enrollment } from "../../db/schema/enrollment.js";
import type { MissionAttempt } from "../../db/schema/quest-mission.js";
import {
	enrichCvComparisonWithCachedText,
	ensureCvComparisonOverview,
	resolveLegacyDiagnosticCvComparison,
} from "./diagnose-cv-comparison.service.js";
import {
	sanitizeDiagnosticFindings,
	sanitizeQuestionFeedbackNotes,
} from "./diagnose-feedback.helper.js";

export interface MappedDiagnosticReport {
	id: string;
	enrollmentId: string;
	attemptId: string;
	careerTrack: {
		id: string;
		name: string;
		title: string;
		slug: string;
		icon: string;
		packId: string;
		packVersion: string;
	};
	status: "initial_estimate";
	isInitialEstimate: true;
	generatorMode: DiagnosticReport["generatorMode"];
	disclaimer: string;
	answeredCount: number;
	totalQuestions: number;
	skippedQuestionNumbers: number[];
	missingEvaluationQuestionNumbers: number[];
	retryEligible: boolean;
	overallScore: number | null;
	summary: string | null;
	completedAt: Date | null;
	generatedAt: Date;
	submittedAt: Date | null;
	findings: NonNullable<DiagnosticReport["findings"]>;
	unassessedAreas: DiagnosticReport["unassessedAreas"];
	unassessedReportNote: string | null;
	unassessedRankingNote: string | null;
	questionFeedback: DiagnosticReport["questionFeedback"];
	skills: DiagnosticReport["skillAssessments"];
	skillMapNodes: DiagnosticReport["skillMapNodes"];
	priorities: DiagnosticReport["priorities"];
	cvComparison: DiagnosticCvComparisonJson;
	skillGapReport: {
		strengths: string[];
		weakConcepts: string[];
		missingKnowledge: string[];
		communicationNotes: string[];
		recommendedPriorities: string[];
		skillSeedScores: Record<string, number>;
	};
	initialSkillMap: Array<{
		skillNodeId: string;
		name: string;
		slug: string;
		weight: number;
		isMustHave: boolean;
		seededScore: number;
		status: string;
	}>;
	readinessBaseline: {
		overallMastery: number;
		preMentorScore: number;
		preMentorMaxPoints: number;
		readinessScore: number;
		mentorStatus: "pending" | "final";
	};
	recommendedJourney: {
		currentAccessTier: Enrollment["accessTier"];
		hasActivePaidPass: boolean;
		nextSteps: string[];
		prioritySkillIds: string[];
		requiredCheckpointsRemaining: number;
	};
	cvAsset: CvAssetJson | null;
	evaluation: {
		strength: string;
		improvementPoint: string;
		correctlyExplained: string[];
		missingOrIncorrect: string[];
		referenceExplanation: string;
		recommendedAction?: string;
	};
	aiMetadata: {
		provider: string | null;
		model: string | null;
		promptVersion: string | null;
		packId: string;
		packVersion: string;
	};
}

export function mapPersistedDiagnosticReport(params: {
	report: DiagnosticReport;
	attempt: MissionAttempt;
	enrollment: Enrollment;
	careerTrack: CareerTrack;
	activePack: RoleKnowledgePack | null;
	rootSkills: SkillNode[];
	cvAsset: CvAssetJson | null;
	cachedCvText?: string | null;
	rkpTechStackTexts?: readonly string[];
	missingEvaluationQuestionNumbers?: number[];
	initialSkillMap: MappedDiagnosticReport["initialSkillMap"];
	readinessBaseline: MappedDiagnosticReport["readinessBaseline"];
	recommendedJourney: MappedDiagnosticReport["recommendedJourney"];
	disclaimer: string;
}): MappedDiagnosticReport {
	const {
		report,
		attempt,
		enrollment,
		careerTrack,
		rootSkills,
		initialSkillMap,
	} = params;
	const legacy = report.legacySkillGapReport;
	const skillSeedScores =
		legacy?.skillSeedScores ??
		report.skillAssessments.reduce<Record<string, number>>((scores, skill) => {
			if (skill.seededScore !== null) {
				scores[skill.skillNodeId] = skill.seededScore;
			}
			return scores;
		}, {});

	const missingEvaluationQuestionNumbers =
		params.missingEvaluationQuestionNumbers ?? [];
	const missingEvalSet = new Set(missingEvaluationQuestionNumbers);
	const skippedSet = new Set(report.skippedQuestionNumbers);

	const rawQuestionFeedback = report.questionFeedback.map((feedback) => {
		if (feedback.status !== "unassessed") {
			return feedback;
		}
		if (missingEvalSet.has(feedback.questionNumber)) {
			return {
				...feedback,
				strengthNote: null,
			};
		}
		return {
			...feedback,
			strengthNote: skippedSet.has(feedback.questionNumber)
				? "No response submitted, so this question was not assessed."
				: null,
		};
	});
	const questionFeedback = sanitizeQuestionFeedbackNotes(rawQuestionFeedback);

	const baseCvComparison =
		report.cvComparison ??
		resolveLegacyDiagnosticCvComparison({
			cvAsset: params.cvAsset,
		});
	const enrichedCvComparison = enrichCvComparisonWithCachedText({
		comparison: baseCvComparison,
		cachedCvText: params.cachedCvText ?? null,
		skillMapNodes: report.skillMapNodes,
	});
	const cvComparison = ensureCvComparisonOverview({
		comparison: enrichedCvComparison,
		cvAsset: params.cvAsset,
		cachedCvText: params.cachedCvText ?? null,
		trackContext: {
			careerTrack,
			activePack: params.activePack,
			rootSkills,
			skillMapNodes: report.skillMapNodes,
			rkpTechStackTexts: params.rkpTechStackTexts,
		},
	});
	const unassessedQuestionNumbers = report.skippedQuestionNumbers;
	const unassessedAreas =
		report.unassessedAreas.length > 0
			? report.unassessedAreas
			: unassessedQuestionNumbers.length > 0
				? [
						{
							areaId: "unassessed",
							areaTitle: "Unassessed questions",
							questionNumbers: unassessedQuestionNumbers,
						},
					]
				: [];

	const findings =
		questionFeedback.length > 0 || report.answeredCount === 0
			? sanitizeDiagnosticFindings({
					answeredCount: report.answeredCount,
					questionFeedback,
					rawFindings: report.findings,
					rawStrengthItems: report.findings?.strengthItems,
					rawSkillGapItems: report.findings?.skillGapItems,
					priorities: report.priorities,
				})
			: (report.findings ?? {
					strengths: {
						kind: "strengths",
						label: "Your strengths",
						headline: "No assessed strengths yet",
						detail: "No strength finding was persisted.",
						questionNumbers: [],
					},
					needsImprovement: {
						kind: "needs_improvement",
						label: "Needs improvement",
						headline: "Areas to improve",
						detail: "No improvement finding was persisted.",
						questionNumbers: [],
					},
					missingConcept: {
						kind: "missing_concept",
						label: "Missing concept",
						headline: "Missing concepts",
						detail: "No missing-concept finding was persisted.",
						questionNumbers: [],
					},
					communication: {
						kind: "communication",
						label: "Communication",
						headline: "Written communication",
						detail: "No observable communication finding was persisted.",
						questionNumbers: [],
					},
					strengthItems: [],
					skillGapItems: [],
				});

	const legacySkillGapReport = {
		strengths: legacy?.strengths ?? [findings.strengths.detail],
		weakConcepts: legacy?.weakConcepts ?? [findings.needsImprovement.detail],
		missingKnowledge: legacy?.missingKnowledge ?? [
			findings.missingConcept.detail,
		],
		communicationNotes: legacy?.communicationNotes ?? [
			findings.communication.detail,
		],
		recommendedPriorities:
			legacy?.recommendedPriorities ??
			report.priorities.map((priority) => priority.title),
		skillSeedScores,
	};

	const skills =
		report.skillAssessments.length > 0
			? report.skillAssessments
			: rootSkills.map((skill) => ({
					skillNodeId: skill.id,
					slug: skill.slug,
					name: skill.name,
					areaId: "general",
					weight: 0,
					isMustHave: skill.isMustHave,
					status:
						skillSeedScores[skill.id] !== undefined
							? ("developing" as const)
							: ("not_assessed" as const),
					seededScore: skillSeedScores[skill.id] ?? null,
					answeredQuestions: 0,
					totalQuestions: report.totalQuestions,
					conceptNotes: [],
				}));

	const evaluation = attempt.aiEvaluation;

	return {
		id: report.id,
		enrollmentId: enrollment.id,
		attemptId: report.attemptId,
		careerTrack: {
			id: careerTrack.id,
			name: careerTrack.name,
			title: careerTrack.name,
			slug: careerTrack.slug,
			icon: careerTrack.icon,
			packId: report.packId,
			packVersion: report.packVersion,
		},
		status: "initial_estimate",
		isInitialEstimate: true,
		generatorMode: report.generatorMode,
		disclaimer: params.disclaimer,
		answeredCount: report.answeredCount,
		totalQuestions: report.totalQuestions,
		skippedQuestionNumbers: unassessedQuestionNumbers,
		missingEvaluationQuestionNumbers,
		retryEligible: missingEvaluationQuestionNumbers.length > 0,
		overallScore:
			report.overallScore === null ? null : Number(report.overallScore),
		summary: report.summary,
		completedAt: report.analysisCompletedAt,
		generatedAt: report.updatedAt,
		submittedAt: attempt.submittedAt,
		findings,
		unassessedAreas,
		unassessedReportNote: report.unassessedReportNote,
		unassessedRankingNote: report.unassessedRankingNote,
		questionFeedback,
		skills,
		skillMapNodes: report.skillMapNodes,
		priorities: report.priorities,
		cvComparison,
		skillGapReport: legacySkillGapReport,
		initialSkillMap,
		readinessBaseline: params.readinessBaseline,
		recommendedJourney: params.recommendedJourney,
		cvAsset: params.cvAsset,
		evaluation: {
			strength: evaluation?.strength ?? findings.strengths.detail,
			improvementPoint:
				evaluation?.improvementPoint ?? findings.needsImprovement.detail,
			correctlyExplained: evaluation?.correctlyExplained ?? [],
			missingOrIncorrect: evaluation?.missingOrIncorrect ?? [],
			referenceExplanation:
				evaluation?.referenceExplanation ?? findings.missingConcept.detail,
			recommendedAction: evaluation?.recommendedAction,
		},
		aiMetadata: {
			provider: report.aiProvider,
			model: report.aiModel,
			promptVersion: report.promptVersion,
			packId: report.packId,
			packVersion: report.packVersion,
		},
	};
}
