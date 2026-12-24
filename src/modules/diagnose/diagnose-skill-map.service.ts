import { eq } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { skillNodes } from "../../db/schema/career-track.js";
import {
	type DiagnosticQuestionFeedbackJson,
	diagnosticReports,
} from "../../db/schema/diagnose.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import {
	missionAttempts,
	questMissions,
} from "../../db/schema/quest-mission.js";
import { AppError } from "../../utils/app-error.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { mapMasteryScoreToStatus } from "../scoring/mastery.service.js";
import { getEnrollmentProgress } from "../scoring/scoring.service.js";
import {
	type DiagnosticAssessmentAreaView,
	mapDiagnosticChallenges,
	type ResolvedDiagnosticChallengeMapping,
} from "./diagnose-config.service.js";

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

function hasNonEmptyResponse(response: unknown): boolean {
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
}

/**
 * Pure builder mapping every diagnostic question to its single authoritative
 * configured assessment area without arbitrary `.slice(0, 6)` truncation or
 * zero-score fallbacks for unassessed questions.
 */
export function buildDiagnosticSkillMapNodes(params: {
	assessmentAreas: readonly Pick<
		DiagnosticAssessmentAreaView,
		"id" | "skillNodeId" | "title" | "icon"
	>[];
	challengeMappings: readonly Pick<
		ResolvedDiagnosticChallengeMapping,
		"challenge" | "questionNumber" | "skillNodeId" | "areaId"
	>[];
	answeredQuestionIds: ReadonlySet<string>;
	questionFeedback: readonly Pick<
		DiagnosticQuestionFeedbackJson,
		"questionId" | "questionNumber" | "status" | "score"
	>[];
}): DiagnosticSkillMapNodeView[] {
	const {
		assessmentAreas,
		challengeMappings,
		answeredQuestionIds,
		questionFeedback,
	} = params;

	const areaKeySet = new Set(
		assessmentAreas.map((area) => area.id.trim().toLowerCase()),
	);
	const feedbackByQuestionId = new Map(
		questionFeedback.map((item) => [item.questionId, item]),
	);
	const feedbackByQuestionNumber = new Map(
		questionFeedback.map((item) => [item.questionNumber, item]),
	);

	// Assign each challenge to its single authoritative configured assessment area:
	// 1) exact (case-insensitive) areaId match
	// 2) fallback to skillNodeId match only when areaId did not match any configured area
	const mappingsByAreaKey = new Map<
		string,
		Array<
			Pick<
				ResolvedDiagnosticChallengeMapping,
				"challenge" | "questionNumber" | "skillNodeId" | "areaId"
			>
		>
	>();
	for (const area of assessmentAreas) {
		mappingsByAreaKey.set(area.id.trim().toLowerCase(), []);
	}

	const areaKeyBySkillId = new Map<string, string>();
	for (const area of assessmentAreas) {
		if (area.skillNodeId && !areaKeyBySkillId.has(area.skillNodeId)) {
			areaKeyBySkillId.set(area.skillNodeId, area.id.trim().toLowerCase());
		}
	}

	for (const mapping of challengeMappings) {
		const explicitKey = mapping.areaId.trim().toLowerCase();
		const targetKey = areaKeySet.has(explicitKey)
			? explicitKey
			: mapping.skillNodeId
				? areaKeyBySkillId.get(mapping.skillNodeId)
				: undefined;
		if (targetKey) {
			mappingsByAreaKey.get(targetKey)?.push(mapping);
		}
	}

	return assessmentAreas.map((area) => {
		const areaKey = area.id.trim().toLowerCase();
		const matching = mappingsByAreaKey.get(areaKey) ?? [];
		const questionNumbers = matching.map((mapping) => mapping.questionNumber);
		const answeredMappings = matching.filter((mapping) =>
			answeredQuestionIds.has(mapping.challenge.id),
		);
		const answeredQuestionNumbers = answeredMappings.map(
			(mapping) => mapping.questionNumber,
		);
		const answeredSet = new Set(answeredQuestionNumbers);
		const unassessedQuestionNumbers = questionNumbers.filter(
			(questionNumber) => !answeredSet.has(questionNumber),
		);

		const scores = answeredMappings
			.map((mapping) => {
				const fb =
					feedbackByQuestionId.get(mapping.challenge.id) ??
					feedbackByQuestionNumber.get(mapping.questionNumber);
				return fb && fb.status === "assessed" ? fb.score : null;
			})
			.filter((score): score is number => score !== null);

		const estimate =
			scores.length > 0
				? Math.round(
						(scores.reduce((sum, score) => sum + score, 0) / scores.length) *
							100,
					) / 100
				: null;

		return {
			areaId: area.id,
			skillNodeId: area.skillNodeId ?? null,
			title: area.title,
			icon: area.icon ?? "code",
			proficiency:
				estimate === null
					? ("not_assessed" as const)
					: mapMasteryScoreToStatus(estimate, scores.length, {
							hasNonDiagnosticEvidence: false,
						}),
			estimate,
			questionNumbers,
			answeredQuestionNumbers,
			unassessedQuestionNumbers,
		};
	});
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

	const rootSkillByKey = new Map<string, (typeof rootOnly)[number]>();
	for (const skill of rootOnly) {
		rootSkillByKey.set(skill.slug.toLowerCase(), skill);
		if (skill.assessmentAreaKey) {
			rootSkillByKey.set(skill.assessmentAreaKey.toLowerCase(), skill);
		}
	}

	const rawConfiguredAreas =
		attempt?.mission.content.assessmentAreas &&
		attempt.mission.content.assessmentAreas.length > 0
			? attempt.mission.content.assessmentAreas
			: careerTrack.metadata.assessmentAreas &&
					careerTrack.metadata.assessmentAreas.length > 0
				? careerTrack.metadata.assessmentAreas
				: [];

	const areas: DiagnosticAssessmentAreaView[] =
		rawConfiguredAreas.length > 0
			? rawConfiguredAreas.map((area) => ({
					id: area.id,
					skillNodeId:
						area.skillNodeId ??
						rootSkillByKey.get(area.id.toLowerCase())?.id ??
						null,
					title: area.title,
					description: area.description,
					icon: area.icon ?? "code",
				}))
			: rootOnly.map((skill) => ({
					id: skill.assessmentAreaKey ?? skill.slug,
					title: skill.name,
					description: skill.description ?? "",
					icon: skill.icon ?? "code",
					skillNodeId: skill.id,
				}));

	const challengeMappings = attempt
		? mapDiagnosticChallenges({
				mission: attempt.mission,
				rootSkills: rootOnly,
				assessmentAreas: areas,
			})
		: [];

	const answeredQuestionIds = new Set(
		challengeMappings
			.filter((mapping) => {
				const hasResp = hasNonEmptyResponse(
					attempt?.attempt.responses?.[mapping.challenge.id],
				);
				if (hasResp) {
					return true;
				}
				return report.questionFeedback.some(
					(fb) =>
						fb.questionId === mapping.challenge.id && fb.status === "assessed",
				);
			})
			.map((mapping) => mapping.challenge.id),
	);

	let skillMapNodes: DiagnosticSkillMapNodeView[];
	if (report.skillMapNodes.length > 0) {
		const persistedByAreaKey = new Map(
			report.skillMapNodes.map((node) => [
				node.areaId.trim().toLowerCase(),
				node,
			]),
		);
		const missingConfiguredAreas = areas.filter(
			(area) => !persistedByAreaKey.has(area.id.trim().toLowerCase()),
		);
		if (missingConfiguredAreas.length === 0 || challengeMappings.length === 0) {
			skillMapNodes = report.skillMapNodes;
		} else {
			// Backfill configured areas truncated by legacy `.slice(0, 6)` at read time without mutating DB
			const rebuiltNodes = buildDiagnosticSkillMapNodes({
				assessmentAreas: areas,
				challengeMappings,
				answeredQuestionIds,
				questionFeedback: report.questionFeedback,
			});
			const rebuiltByAreaKey = new Map(
				rebuiltNodes.map((node) => [node.areaId.trim().toLowerCase(), node]),
			);
			skillMapNodes = areas.map((area) => {
				const key = area.id.trim().toLowerCase();
				return (
					persistedByAreaKey.get(key) ??
					rebuiltByAreaKey.get(key) ?? {
						areaId: area.id,
						skillNodeId: area.skillNodeId ?? null,
						title: area.title,
						icon: area.icon ?? "code",
						proficiency: "not_assessed" as const,
						estimate: null,
						questionNumbers: [],
						answeredQuestionNumbers: [],
						unassessedQuestionNumbers: [],
					}
				);
			});
		}
	} else {
		skillMapNodes = buildDiagnosticSkillMapNodes({
			assessmentAreas: areas,
			challengeMappings,
			answeredQuestionIds,
			questionFeedback: report.questionFeedback,
		});
	}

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
