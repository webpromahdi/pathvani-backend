import { eq } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { skillNodes } from "../../db/schema/career-track.js";
import { diagnosticReports } from "../../db/schema/diagnose.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import {
	missionAttempts,
	questMissions,
} from "../../db/schema/quest-mission.js";
import { AppError } from "../../utils/app-error.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { mapMasteryScoreToStatus } from "../scoring/mastery.service.js";
import { getEnrollmentProgress } from "../scoring/scoring.service.js";

export interface DiagnosticSkillMapNodeView {
	areaId: string;
	skillNodeId: string | null;
	title: string;
	icon: string;
	proficiency:
		| "not_assessed"
		| "needs_improvement"
		| "developing"
		| "proficient"
		| "mastered";
	estimate: number | null;
	questionNumbers: number[];
	answeredQuestionNumbers: number[];
	unassessedQuestionNumbers: number[];
}

export interface DiagnosticSkillMapView {
	enrollmentId: string;
	attemptId: string | null;
	careerTrack: {
		id: string;
		slug: string;
		name: string;
		title: string;
		icon: string;
		packId: string;
		packVersion: string;
	};
	isInitialEstimate: true;
	disclaimer: string;
	verificationBoundary: {
		mentorStatus: "pending";
		isProfessionallyVerified: false;
		qualifyingProfessionalInterviews: 0;
	};
	summary: {
		overallMastery: number;
		assessedAreasCount: number;
		totalAreasCount: number;
		unassessedAreasCount: number;
	};
	skillMapNodes: DiagnosticSkillMapNodeView[];
	hierarchy: Awaited<
		ReturnType<typeof getEnrollmentProgress>
	>["skillMap"]["skills"];
}

export async function buildDiagnosticSkillMap(params: {
	enrollment: Enrollment;
}): Promise<DiagnosticSkillMapView> {
	const { enrollment } = params;
	const db = getDb();
	const [{ careerTrack }, rootSkills] = await Promise.all([
		getActiveTrackWithPack(enrollment.careerTrackId),
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId)),
	]);
	const rootOnly = rootSkills.filter(
		(skill) => skill.nodeType === "skill" && skill.parentId === null,
	);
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
		);
	}

	const attemptRows = await db
		.select({
			attempt: missionAttempts,
			mission: questMissions,
		})
		.from(missionAttempts)
		.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
		.where(eq(missionAttempts.id, report.attemptId))
		.limit(1);
	const attempt = attemptRows[0];
	const progress = await getEnrollmentProgress(enrollment);

	const configuredAreas =
		careerTrack.metadata.assessmentAreas?.slice(0, 6) ?? [];
	const areas =
		configuredAreas.length > 0
			? configuredAreas
			: rootOnly.slice(0, 6).map((skill) => ({
					id: skill.assessmentAreaKey ?? skill.slug,
					title: skill.name,
					description: skill.description ?? "",
					icon: skill.icon ?? "code",
					skillNodeId: skill.id,
				}));

	const challenges = attempt?.mission.content.challenges ?? [];
	const skillMapNodes: DiagnosticSkillMapNodeView[] =
		report.skillMapNodes.length > 0
			? report.skillMapNodes
			: areas.slice(0, 6).map((area) => {
					const matching = challenges
						.map((challenge, index) => ({
							challenge,
							questionNumber: index + 1,
						}))
						.filter(
							({ challenge }) =>
								challenge.areaId === area.id ||
								(area.skillNodeId &&
									challenge.skillNodeId === area.skillNodeId),
						);
					const questionNumbers = matching.map(
						({ questionNumber }) => questionNumber,
					);
					const answeredQuestionNumbers = matching
						.filter(({ challenge }) => {
							const response = attempt?.attempt.responses?.[challenge.id];
							if (typeof response === "string") {
								return response.trim().length > 0;
							}
							if (response && typeof response === "object") {
								const candidate = response as Record<string, unknown>;
								if (typeof candidate.text === "string") {
									return candidate.text.trim().length > 0;
								}
								if (typeof candidate.optionId === "string") {
									return candidate.optionId.trim().length > 0;
								}
							}
							return false;
						})
						.map(({ questionNumber }) => questionNumber);
					const answeredSet = new Set(answeredQuestionNumbers);
					const unassessedQuestionNumbers = questionNumbers.filter(
						(questionNumber) => !answeredSet.has(questionNumber),
					);

					if (answeredQuestionNumbers.length === 0) {
						return {
							areaId: area.id,
							skillNodeId: area.skillNodeId ?? null,
							title: area.title,
							icon: area.icon ?? "code",
							proficiency: "not_assessed" as const,
							estimate: null,
							questionNumbers,
							answeredQuestionNumbers,
							unassessedQuestionNumbers,
						};
					}

					const scores = report.questionFeedback
						.filter(
							(feedback) =>
								feedback.status === "assessed" &&
								answeredQuestionNumbers.includes(feedback.questionNumber),
						)
						.map((feedback) => feedback.score)
						.filter((score): score is number => score !== null);
					const estimate =
						scores.length > 0
							? Math.round(
									(scores.reduce((sum, score) => sum + score, 0) /
										scores.length) *
										100,
								) / 100
							: 0;
					const proficiency = mapMasteryScoreToStatus(
						estimate,
						answeredQuestionNumbers.length,
						{ hasNonDiagnosticEvidence: false },
					);

					return {
						areaId: area.id,
						skillNodeId: area.skillNodeId ?? null,
						title: area.title,
						icon: area.icon ?? "code",
						proficiency,
						estimate,
						questionNumbers,
						answeredQuestionNumbers,
						unassessedQuestionNumbers,
					};
				});

	const assessedAreasCount = skillMapNodes.filter(
		(node) => node.answeredQuestionNumbers.length > 0,
	).length;

	return {
		enrollmentId: enrollment.id,
		attemptId: report.attemptId,
		careerTrack: {
			id: careerTrack.id,
			slug: careerTrack.slug,
			name: careerTrack.name,
			title: careerTrack.name,
			icon: careerTrack.icon,
			packId: report.packId,
			packVersion: report.packVersion,
		},
		isInitialEstimate: true,
		disclaimer:
			"This map is an initial estimate based on your Skill Test, not a professionally verified assessment.",
		verificationBoundary: {
			mentorStatus: "pending",
			isProfessionallyVerified: false,
			qualifyingProfessionalInterviews: 0,
		},
		summary: {
			overallMastery: progress.overview.overallMastery,
			assessedAreasCount,
			totalAreasCount: skillMapNodes.length,
			unassessedAreasCount: skillMapNodes.length - assessedAreasCount,
		},
		skillMapNodes,
		hierarchy: progress.skillMap.skills,
	};
}
