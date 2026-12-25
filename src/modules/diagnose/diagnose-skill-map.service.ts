import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type RoleKnowledgeChunk,
	roleKnowledgeChunks,
	type SkillNode,
	skillNodes,
} from "../../db/schema/career-track.js";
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
import {
	buildSkillAreaFeedback,
	buildSkillDescriptionAndTopics,
	buildUniqueSkillDisplayNames,
	buildUnassessedReasonCopy,
	clampDiagnosticProficiency,
	type DiagnosticSkillAssessmentStatus,
	extractSkillCodeFromSlug,
	parseRkpSkillContextMap,
	resolveSkillMapAssessmentStatus,
} from "./diagnose-skill-map.helper.js";

export interface DiagnosticSkillMapNodeView {
	areaId: string;
	skillNodeId: string | null;
	title: string;
	displayName?: string;
	description?: string;
	keyTopics?: string[];
	icon: string;
	proficiency:
		| "not_assessed"
		| "needs_improvement"
		| "developing"
		| "proficient"
		| "mastered";
	estimate: number | null;
	assessmentStatus?: DiagnosticSkillAssessmentStatus;
	feedback?: string | null;
	unassessedReason?: string | null;
	isMustHave?: boolean;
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
		coveredAreasCount: number;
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

export interface EnrichDiagnosticSkillMapNodesInput {
	nodes: readonly DiagnosticSkillMapNodeView[];
	assessmentAreas: readonly Pick<
		DiagnosticAssessmentAreaView,
		"id" | "skillNodeId" | "title" | "description"
	>[];
	allTrackSkillNodes: readonly Pick<
		SkillNode,
		| "id"
		| "parentId"
		| "nodeType"
		| "slug"
		| "name"
		| "description"
		| "assessmentAreaKey"
		| "sortOrder"
		| "isMustHave"
	>[];
	mustHaveSkillIds?: readonly string[];
	rkpChunks: readonly Pick<
		RoleKnowledgeChunk,
		"sectionType" | "skillCode" | "skillNodeId" | "content"
	>[];
	questionFeedback: readonly DiagnosticQuestionFeedbackJson[];
}

/**
 * Pure enrichment layer that attaches concise display names, beginner-friendly
 * descriptions, key topics, authoritative assessment-status distinctions, and
 * evidence-backed feedback to every curriculum skill node without mutating
 * underlying curriculum identifiers or assigning zero scores / Mastered status.
 */
export function enrichDiagnosticSkillMapNodes(
	input: EnrichDiagnosticSkillMapNodesInput,
): DiagnosticSkillMapNodeView[] {
	const {
		nodes,
		assessmentAreas,
		allTrackSkillNodes,
		mustHaveSkillIds = [],
		rkpChunks,
		questionFeedback,
	} = input;

	const mustHaveIdSet = new Set(mustHaveSkillIds);
	const rootSkills = allTrackSkillNodes.filter(
		(node) => node.nodeType === "skill" && node.parentId === null,
	);
	const topicsBySkillId = new Map<
		string,
		Array<Pick<SkillNode, "id" | "name" | "sortOrder">>
	>();
	const conceptsByTopicId = new Map<
		string,
		Array<Pick<SkillNode, "name" | "isMustHave" | "sortOrder">>
	>();

	for (const node of allTrackSkillNodes) {
		if (node.nodeType === "topic" && node.parentId) {
			const bucket = topicsBySkillId.get(node.parentId) ?? [];
			bucket.push(node);
			topicsBySkillId.set(node.parentId, bucket);
		} else if (node.nodeType === "concept" && node.parentId) {
			const bucket = conceptsByTopicId.get(node.parentId) ?? [];
			bucket.push(node);
			conceptsByTopicId.set(node.parentId, bucket);
		}
	}

	const rootSkillById = new Map(rootSkills.map((skill) => [skill.id, skill]));
	const rootSkillByKey = new Map<string, (typeof rootSkills)[number]>();
	for (const skill of rootSkills) {
		rootSkillByKey.set(skill.slug.toLowerCase(), skill);
		if (skill.assessmentAreaKey) {
			rootSkillByKey.set(skill.assessmentAreaKey.toLowerCase(), skill);
		}
	}

	const areaByKey = new Map(
		assessmentAreas.map((area) => [area.id.trim().toLowerCase(), area]),
	);

	const rkpMap = parseRkpSkillContextMap(rkpChunks);
	const displayNames = buildUniqueSkillDisplayNames(
		nodes.map((node) => node.title),
	);

	return nodes.map((node, index) => {
		const normalizedAreaKey = node.areaId.trim().toLowerCase();
		const matchedArea = areaByKey.get(normalizedAreaKey);
		const matchedSkill =
			(node.skillNodeId ? rootSkillById.get(node.skillNodeId) : undefined) ??
			(matchedArea?.skillNodeId
				? rootSkillById.get(matchedArea.skillNodeId)
				: undefined) ??
			rootSkillByKey.get(normalizedAreaKey) ??
			null;

		const resolvedSkillId = node.skillNodeId ?? matchedSkill?.id ?? null;
		const skillCode =
			extractSkillCodeFromSlug(matchedSkill?.slug) ??
			extractSkillCodeFromSlug(node.areaId);
		const rkpContext =
			(resolvedSkillId
				? rkpMap.bySkillNodeId.get(resolvedSkillId)
				: undefined) ??
			(skillCode ? rkpMap.bySkillCode.get(skillCode) : undefined) ??
			null;

		const childTopics = resolvedSkillId
			? (topicsBySkillId.get(resolvedSkillId) ?? [])
			: [];
		const childConcepts = childTopics.flatMap(
			(topic) => conceptsByTopicId.get(topic.id) ?? [],
		);

		const displayName = displayNames[index] ?? node.title;
		const { description, keyTopics } = buildSkillDescriptionAndTopics({
			displayName,
			rawTitle: node.title,
			skillDescription: matchedSkill?.description,
			areaDescription: matchedArea?.description,
			rkpContext,
			topics: childTopics,
			concepts: childConcepts,
		});

		const clampedProficiency = clampDiagnosticProficiency(node.proficiency);
		const assessmentStatus = resolveSkillMapAssessmentStatus({
			proficiency: clampedProficiency,
			estimate: node.estimate,
			questionNumbers: node.questionNumbers,
			answeredQuestionNumbers: node.answeredQuestionNumbers,
		});

		const finalProficiency =
			assessmentStatus === "assessed"
				? clampedProficiency
				: ("not_assessed" as const);
		const finalEstimate =
			assessmentStatus === "assessed" ? node.estimate : null;

		const nodeQuestionSet = new Set(node.questionNumbers);
		const matchingFeedback = questionFeedback.filter((fb) => {
			if (fb.areaId.trim().toLowerCase() === normalizedAreaKey) {
				return true;
			}
			if (resolvedSkillId && fb.skillNodeId === resolvedSkillId) {
				return true;
			}
			return nodeQuestionSet.has(fb.questionNumber);
		});

		const feedback = buildSkillAreaFeedback({
			assessmentStatus,
			proficiency: finalProficiency,
			questionFeedback: matchingFeedback,
		});

		const unassessedReason = buildUnassessedReasonCopy({
			assessmentStatus,
			questionNumbers: node.questionNumbers,
			answeredQuestionNumbers: node.answeredQuestionNumbers,
			unassessedQuestionNumbers: node.unassessedQuestionNumbers,
		});

		const isMustHave = Boolean(
			matchedSkill?.isMustHave ||
				(resolvedSkillId && mustHaveIdSet.has(resolvedSkillId)),
		);

		return {
			...node,
			skillNodeId: resolvedSkillId,
			displayName,
			description,
			keyTopics,
			proficiency: finalProficiency,
			estimate: finalEstimate,
			assessmentStatus,
			feedback,
			unassessedReason,
			isMustHave,
		};
	});
}

export async function buildDiagnosticSkillMap(params: {
	enrollment: Enrollment;
}): Promise<DiagnosticSkillMapView> {
	const { enrollment } = params;
	const db = getDb();
	const [{ careerTrack, activePack }, allTrackSkillNodes] = await Promise.all([
		getActiveTrackWithPack(enrollment.careerTrackId),
		db
			.select()
			.from(skillNodes)
			.where(eq(skillNodes.careerTrackId, enrollment.careerTrackId))
			.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name)),
	]);
	const rootOnly = allTrackSkillNodes.filter(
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

	const packIdForChunks = report.packId || activePack.id;
	const [attemptRows, progress, rkpChunks] = await Promise.all([
		db
			.select({
				attempt: missionAttempts,
				mission: questMissions,
			})
			.from(missionAttempts)
			.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
			.where(eq(missionAttempts.id, report.attemptId))
			.limit(1),
		getEnrollmentProgress(enrollment),
		packIdForChunks
			? db
					.select({
						sectionType: roleKnowledgeChunks.sectionType,
						skillCode: roleKnowledgeChunks.skillCode,
						skillNodeId: roleKnowledgeChunks.skillNodeId,
						content: roleKnowledgeChunks.content,
					})
					.from(roleKnowledgeChunks)
					.where(
						and(
							eq(roleKnowledgeChunks.packId, packIdForChunks),
							inArray(roleKnowledgeChunks.sectionType, [
								"responsibilities",
								"proficiency_expectation",
							]),
						),
					)
					.orderBy(asc(roleKnowledgeChunks.sortOrder))
			: Promise.resolve([]),
	]);
	const attempt = attemptRows[0];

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

	// Include any curriculum root skills not yet listed in configured assessment areas
	// so every Career Track curriculum skill area appears in the learner's Skill Map.
	const representedSkillIds = new Set(
		areas
			.map((area) => area.skillNodeId)
			.filter((id): id is string => id !== null),
	);
	const representedAreaKeys = new Set(
		areas.map((area) => area.id.trim().toLowerCase()),
	);
	for (const skill of rootOnly) {
		const slugKey = skill.slug.toLowerCase();
		const areaKey = skill.assessmentAreaKey?.toLowerCase();
		if (
			representedSkillIds.has(skill.id) ||
			representedAreaKeys.has(slugKey) ||
			(areaKey && representedAreaKeys.has(areaKey))
		) {
			continue;
		}
		areas.push({
			id: skill.assessmentAreaKey ?? skill.slug,
			skillNodeId: skill.id,
			title: skill.name,
			description: skill.description ?? "",
			icon: skill.icon ?? "code",
		});
	}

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

	const rebuiltNodes =
		challengeMappings.length > 0
			? buildDiagnosticSkillMapNodes({
					assessmentAreas: areas,
					challengeMappings,
					answeredQuestionIds,
					questionFeedback: report.questionFeedback,
				})
			: [];
	const rebuiltByAreaKey = new Map(
		rebuiltNodes.map((node) => [node.areaId.trim().toLowerCase(), node]),
	);

	let rawSkillMapNodes: DiagnosticSkillMapNodeView[];
	if (report.skillMapNodes.length > 0) {
		const persistedByAreaKey = new Map(
			report.skillMapNodes.map((node) => [
				node.areaId.trim().toLowerCase(),
				node,
			]),
		);

		rawSkillMapNodes = areas.map((area) => {
			const key = area.id.trim().toLowerCase();
			const persisted = persistedByAreaKey.get(key);
			const rebuilt = rebuiltByAreaKey.get(key);
			if (persisted) {
				// Preserve persisted node while reconciling any answered-but-unrated questions
				// or missing questionNumbers from the authoritative attempt mapping.
				if (rebuilt) {
					const mergedQuestionNumbers =
						persisted.questionNumbers.length > 0
							? persisted.questionNumbers
							: rebuilt.questionNumbers;
					const mergedAnswered = Array.from(
						new Set([
							...persisted.answeredQuestionNumbers,
							...rebuilt.answeredQuestionNumbers,
						]),
					).sort((a, b) => a - b);
					const answeredSet = new Set(mergedAnswered);
					const mergedUnassessed = mergedQuestionNumbers.filter(
						(num) => !answeredSet.has(num),
					);
					return {
						...persisted,
						questionNumbers: mergedQuestionNumbers,
						answeredQuestionNumbers: mergedAnswered,
						unassessedQuestionNumbers: mergedUnassessed,
					};
				}
				return persisted;
			}
			return (
				rebuilt ?? {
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
	} else {
		rawSkillMapNodes =
			rebuiltNodes.length > 0
				? rebuiltNodes
				: areas.map((area) => ({
						areaId: area.id,
						skillNodeId: area.skillNodeId ?? null,
						title: area.title,
						icon: area.icon ?? "code",
						proficiency: "not_assessed" as const,
						estimate: null,
						questionNumbers: [],
						answeredQuestionNumbers: [],
						unassessedQuestionNumbers: [],
					}));
	}

	const skillMapNodes = enrichDiagnosticSkillMapNodes({
		nodes: rawSkillMapNodes,
		assessmentAreas: areas,
		allTrackSkillNodes,
		mustHaveSkillIds: activePack.mustHaveSkillIds,
		rkpChunks,
		questionFeedback: report.questionFeedback,
	});

	const assessedAreasCount = skillMapNodes.filter(
		(node) => node.assessmentStatus === "assessed",
	).length;
	const coveredAreasCount = skillMapNodes.filter(
		(node) => node.questionNumbers.length > 0,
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
			coveredAreasCount,
		},
		skillMapNodes,
		hierarchy: progress.skillMap.skills,
	};
}
