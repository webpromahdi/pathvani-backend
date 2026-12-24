import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type CareerTrack,
	careerTracks,
	type RoleKnowledgePack,
	roleKnowledgePacks,
	type SkillNode,
	skillNodes,
} from "../../db/schema/career-track.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import {
	type MissionAttempt,
	type QuestChallengeJson,
	type QuestMission,
	questMissionContentJsonSchema,
	questMissions,
} from "../../db/schema/quest-mission.js";
import { AppError, type ErrorDetail } from "../../utils/app-error.js";
import {
	deriveTrackAssessmentAreas,
	getActiveTrackWithPack,
	getTrackSkillTree,
} from "../career-track/career-track.service.js";

export const DEFAULT_DIAGNOSTIC_ESTIMATED_MINUTES = 25;

export const DEFAULT_DIAGNOSTIC_INSTRUCTIONS: readonly string[] = [
	"Work on your own, without AI or outside help.",
	"Your answers save automatically. You can exit and resume.",
	"Review your answers before you submit.",
];

export const DEFAULT_WRITTEN_RESPONSE_SPEC = {
	type: "text" as const,
	placeholder: "Write your answer here...",
	minWords: 20,
	maxLength: 2000,
};

export type DiagnosticQuestionFormat =
	| "multiple_choice"
	| "short_explanation"
	| "conceptual_comparison"
	| "technical_reasoning"
	| "code_analysis"
	| "role_scenario";

const VALID_QUESTION_FORMATS: ReadonlySet<string> = new Set([
	"multiple_choice",
	"short_explanation",
	"conceptual_comparison",
	"technical_reasoning",
	"code_analysis",
	"role_scenario",
]);

export interface DiagnosticResponseSpec {
	type: "text" | "single_choice";
	placeholder?: string;
	minWords?: number;
	maxLength?: number;
	options?: string[];
}

export interface DiagnosticAssessmentAreaView {
	id: string;
	skillNodeId: string | null;
	title: string;
	description: string;
	icon: string;
}

export interface LearnerDiagnosticQuestion {
	id: string;
	questionNumber: number;
	skillNodeId: string | null;
	areaId: string;
	topic: string;
	format: DiagnosticQuestionFormat;
	prompt: string;
	scenario?: string;
	code?: {
		language: string;
		content: string;
	};
	response: DiagnosticResponseSpec;
	maxPoints: number;
}

export interface LearnerDiagnosticAssessment {
	id: string;
	careerTrackId: string;
	careerTrackSlug: string;
	title: string;
	version: string;
	packId: string;
	packVersion: string;
	description: string;
	estimatedMinutes: number;
	timeLimitMinutes: number | null;
	instructions: string[];
	questionCount: number;
	questionFormats: DiagnosticQuestionFormat[];
	assessmentAreas: DiagnosticAssessmentAreaView[];
	questions: LearnerDiagnosticQuestion[];
}

export interface ResolvedDiagnosticChallengeMapping {
	challenge: QuestChallengeJson;
	questionNumber: number;
	skillNodeId: string | null;
	skillName: string | null;
	areaId: string;
	topic: string;
	format: DiagnosticQuestionFormat;
	response: DiagnosticResponseSpec;
}

export interface ResolvedDiagnosticMissionConfig {
	careerTrack: CareerTrack;
	pack: RoleKnowledgePack;
	mission: QuestMission;
	rootSkills: SkillNode[];
	assessmentAreas: DiagnosticAssessmentAreaView[];
	challengeMappings: ResolvedDiagnosticChallengeMapping[];
	pinnedToAttempt: boolean;
}

function parseSemverParts(version: string): [number, number, number] | null {
	const match = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(version.trim());
	if (!match) {
		return null;
	}
	return [
		Number.parseInt(match[1] ?? "0", 10),
		Number.parseInt(match[2] ?? "0", 10),
		Number.parseInt(match[3] ?? "0", 10),
	];
}

function compareSemverDesc(a: string, b: string): number {
	const parsedA = parseSemverParts(a);
	const parsedB = parseSemverParts(b);
	if (parsedA && parsedB) {
		for (let i = 0; i < 3; i += 1) {
			const diff = (parsedB[i] ?? 0) - (parsedA[i] ?? 0);
			if (diff !== 0) {
				return diff;
			}
		}
		return 0;
	}
	return b.localeCompare(a);
}

export function resolveLegacyChallengeRootSkill(
	challengeId: string,
	missionSkillNodeId: string | null,
	rootSkills: readonly SkillNode[],
): SkillNode | null {
	const cleaned = challengeId.replace(/^diag:/i, "").toLowerCase();
	const exactMatch = rootSkills.find(
		(skill) => skill.slug.toLowerCase() === cleaned,
	);
	if (exactMatch) {
		return exactMatch;
	}

	const substringMatch = rootSkills.find((skill) =>
		cleaned.includes(skill.slug.toLowerCase()),
	);
	if (substringMatch) {
		return substringMatch;
	}

	if (missionSkillNodeId) {
		const byMissionSkill = rootSkills.find(
			(skill) => skill.id === missionSkillNodeId,
		);
		if (byMissionSkill) {
			return byMissionSkill;
		}
	}

	return null;
}

function resolveQuestionFormat(
	challenge: QuestChallengeJson,
): DiagnosticQuestionFormat {
	if (challenge.format && VALID_QUESTION_FORMATS.has(challenge.format)) {
		return challenge.format;
	}

	switch (challenge.challengeType) {
		case "mcq":
			return "multiple_choice";
		case "definition":
		case "conceptual":
			return "short_explanation";
		case "comparison":
			return "conceptual_comparison";
		case "reasoning":
		case "follow_up":
			return "technical_reasoning";
		case "code_analysis":
		case "debugging":
			return "code_analysis";
		case "scenario_based":
		case "practical":
			return "role_scenario";
	}
}

function resolveResponseSpec(
	challenge: QuestChallengeJson,
	format: DiagnosticQuestionFormat,
): DiagnosticResponseSpec {
	if (challenge.responseSpec) {
		const spec: DiagnosticResponseSpec = {
			type: challenge.responseSpec.type,
			...(challenge.responseSpec.placeholder !== undefined
				? { placeholder: challenge.responseSpec.placeholder }
				: {}),
			...(challenge.responseSpec.minWords !== undefined
				? { minWords: challenge.responseSpec.minWords }
				: {}),
			...(challenge.responseSpec.maxLength !== undefined
				? { maxLength: challenge.responseSpec.maxLength }
				: {}),
		};
		if (
			spec.type === "single_choice" &&
			challenge.options &&
			challenge.options.length > 0
		) {
			spec.options = [...challenge.options];
		}
		return spec;
	}

	if (format === "multiple_choice") {
		return {
			type: "single_choice",
			...(challenge.options && challenge.options.length > 0
				? { options: [...challenge.options] }
				: {}),
		};
	}

	return { ...DEFAULT_WRITTEN_RESPONSE_SPEC };
}

export function mapDiagnosticChallenges(params: {
	mission: QuestMission;
	rootSkills: readonly SkillNode[];
	assessmentAreas: readonly DiagnosticAssessmentAreaView[];
}): ResolvedDiagnosticChallengeMapping[] {
	const { mission, rootSkills, assessmentAreas } = params;
	const rootSkillById = new Map<string, SkillNode>(
		rootSkills.map((skill) => [skill.id, skill]),
	);
	const rootSkillByAreaKey = new Map<string, SkillNode>();
	for (const skill of rootSkills) {
		rootSkillByAreaKey.set(skill.slug.toLowerCase(), skill);
		if (skill.assessmentAreaKey) {
			rootSkillByAreaKey.set(skill.assessmentAreaKey.toLowerCase(), skill);
		}
	}

	const areaById = new Map<string, DiagnosticAssessmentAreaView>(
		assessmentAreas.map((area) => [area.id.toLowerCase(), area]),
	);
	const areaBySkillId = new Map<string, DiagnosticAssessmentAreaView>();
	for (const area of assessmentAreas) {
		if (area.skillNodeId) {
			areaBySkillId.set(area.skillNodeId, area);
		}
	}

	return mission.content.challenges.map((challenge, idx) => {
		let matchedSkill: SkillNode | null = null;

		if (challenge.skillNodeId) {
			matchedSkill = rootSkillById.get(challenge.skillNodeId) ?? null;
		}
		if (!matchedSkill && challenge.areaId) {
			const matchedArea = areaById.get(challenge.areaId.toLowerCase());
			if (matchedArea?.skillNodeId) {
				matchedSkill = rootSkillById.get(matchedArea.skillNodeId) ?? null;
			}
			if (!matchedSkill) {
				matchedSkill =
					rootSkillByAreaKey.get(challenge.areaId.toLowerCase()) ?? null;
			}
		}
		if (!matchedSkill) {
			matchedSkill = resolveLegacyChallengeRootSkill(
				challenge.id,
				mission.skillNodeId,
				rootSkills,
			);
		}

		const resolvedSkillNodeId =
			matchedSkill?.id ?? challenge.skillNodeId ?? null;

		const matchedArea =
			(challenge.areaId
				? areaById.get(challenge.areaId.toLowerCase())
				: undefined) ??
			(resolvedSkillNodeId
				? areaBySkillId.get(resolvedSkillNodeId)
				: undefined) ??
			(matchedSkill?.assessmentAreaKey
				? areaById.get(matchedSkill.assessmentAreaKey.toLowerCase())
				: undefined) ??
			(matchedSkill
				? areaById.get(matchedSkill.slug.toLowerCase())
				: undefined);

		const areaId =
			matchedArea?.id ||
			challenge.areaId?.trim() ||
			matchedSkill?.assessmentAreaKey ||
			matchedSkill?.slug ||
			"general";

		const format = resolveQuestionFormat(challenge);
		const response = resolveResponseSpec(challenge, format);
		const topic =
			challenge.topic?.trim() ||
			matchedArea?.title ||
			matchedSkill?.name ||
			challenge.id;

		return {
			challenge,
			questionNumber: idx + 1,
			skillNodeId: resolvedSkillNodeId,
			skillName: matchedSkill?.name ?? null,
			areaId,
			topic,
			format,
			response,
		};
	});
}

export interface DiagnosticMissionIntegrityResult {
	valid: boolean;
	issues: ErrorDetail[];
}

/**
 * Serve-time structural and mapping validator for diagnostic mission content.
 * Ensures invalid or unmapped diagnostic questions never silently produce
 * incomplete learner assessments or drop assessment evidence.
 */
export function validateDiagnosticMissionIntegrity(params: {
	mission: Pick<QuestMission, "id" | "title" | "skillNodeId" | "content">;
	rootSkills: readonly SkillNode[];
	assessmentAreas: readonly DiagnosticAssessmentAreaView[];
	challengeMappings?: readonly ResolvedDiagnosticChallengeMapping[];
}): DiagnosticMissionIntegrityResult {
	const { mission, rootSkills, assessmentAreas } = params;
	const issues: ErrorDetail[] = [];

	const parsedContent = questMissionContentJsonSchema.safeParse(
		mission.content,
	);
	if (!parsedContent.success) {
		for (const zodIssue of parsedContent.error.issues) {
			issues.push({
				path: `content.${zodIssue.path.map(String).join(".") || "root"}`,
				message: zodIssue.message,
			});
		}
		return { valid: false, issues };
	}

	const rootSkillIds = new Set(rootSkills.map((skill) => skill.id));

	if (assessmentAreas.length === 0) {
		issues.push({
			path: "assessmentAreas",
			message:
				"Diagnostic assessment must define at least one configured assessment area.",
		});
	}

	const seenAreaIds = new Set<string>();
	const configuredAreaById = new Map<string, DiagnosticAssessmentAreaView>();
	const configuredAreaBySkillId = new Map<
		string,
		DiagnosticAssessmentAreaView
	>();
	for (let i = 0; i < assessmentAreas.length; i += 1) {
		const area = assessmentAreas[i];
		if (!area) continue;
		const normalizedId = area.id.trim().toLowerCase();
		if (!normalizedId) {
			issues.push({
				path: `assessmentAreas[${i}].id`,
				message: "Assessment area ID cannot be empty.",
			});
			continue;
		}
		if (seenAreaIds.has(normalizedId)) {
			issues.push({
				path: `assessmentAreas[${i}].id`,
				message: `Duplicate assessment area ID "${area.id}".`,
			});
		} else {
			seenAreaIds.add(normalizedId);
			configuredAreaById.set(normalizedId, area);
		}

		if (
			area.skillNodeId &&
			rootSkillIds.size > 0 &&
			!rootSkillIds.has(area.skillNodeId)
		) {
			issues.push({
				path: `assessmentAreas[${i}].skillNodeId`,
				message: `Assessment area "${area.id}" references unknown root skill "${area.skillNodeId}".`,
			});
		}
		if (area.skillNodeId && !configuredAreaBySkillId.has(area.skillNodeId)) {
			configuredAreaBySkillId.set(area.skillNodeId, area);
		}
	}

	const mappings =
		params.challengeMappings ??
		mapDiagnosticChallenges({
			mission: mission as QuestMission,
			rootSkills,
			assessmentAreas,
		});

	const seenChallengeIds = new Set<string>();
	for (let i = 0; i < mappings.length; i += 1) {
		const mapping = mappings[i];
		if (!mapping) continue;
		const challenge = mapping.challenge;
		const pathPrefix = `challenges[${i}]`;
		const trimmedId = challenge.id.trim();

		if (!trimmedId) {
			issues.push({
				path: `${pathPrefix}.id`,
				message: `Question ${mapping.questionNumber} has an empty challenge ID.`,
			});
		} else if (seenChallengeIds.has(trimmedId)) {
			issues.push({
				path: `${pathPrefix}.id`,
				message: `Duplicate diagnostic challenge ID "${trimmedId}" at question ${mapping.questionNumber}.`,
			});
		} else {
			seenChallengeIds.add(trimmedId);
		}

		if (!challenge.prompt.trim()) {
			issues.push({
				path: `${pathPrefix}.prompt`,
				message: `Question ${mapping.questionNumber} ("${trimmedId}") has an empty prompt.`,
			});
		}

		if (!challenge.referenceAnswer.trim()) {
			issues.push({
				path: `${pathPrefix}.referenceAnswer`,
				message: `Question ${mapping.questionNumber} ("${trimmedId}") is missing a referenceAnswer for evaluation.`,
			});
		}

		const isChoiceQuestion =
			mapping.format === "multiple_choice" ||
			challenge.challengeType === "mcq" ||
			mapping.response.type === "single_choice";
		if (isChoiceQuestion) {
			const validOptions = (challenge.options ?? []).filter(
				(opt) => opt.trim().length > 0,
			);
			if (validOptions.length < 2) {
				issues.push({
					path: `${pathPrefix}.options`,
					message: `Multiple-choice question ${mapping.questionNumber} ("${trimmedId}") must define at least 2 non-empty options.`,
				});
			}
		}

		if (
			challenge.code !== undefined &&
			(!challenge.code.language.trim() || !challenge.code.content.trim())
		) {
			issues.push({
				path: `${pathPrefix}.code`,
				message: `Question ${mapping.questionNumber} ("${trimmedId}") has an incomplete code block.`,
			});
		}

		// Validate challenge-to-skill mapping against the track's root skills
		if (challenge.skillNodeId && !rootSkillIds.has(challenge.skillNodeId)) {
			issues.push({
				path: `${pathPrefix}.skillNodeId`,
				message: `Question ${mapping.questionNumber} ("${trimmedId}") references skillNodeId "${challenge.skillNodeId}", which is not a valid root skill for this Career Track.`,
			});
		} else if (!mapping.skillNodeId || !rootSkillIds.has(mapping.skillNodeId)) {
			issues.push({
				path: `${pathPrefix}.skillNodeId`,
				message: `Question ${mapping.questionNumber} ("${trimmedId}") could not be mapped to a valid root skill for this Career Track.`,
			});
		}

		// Validate challenge-to-assessment-area mapping against configured areas
		const explicitAreaKey = challenge.areaId?.trim().toLowerCase();
		if (explicitAreaKey && !configuredAreaById.has(explicitAreaKey)) {
			issues.push({
				path: `${pathPrefix}.areaId`,
				message: `Question ${mapping.questionNumber} ("${trimmedId}") references areaId "${challenge.areaId}", which is not in the Career Track's configured assessment areas.`,
			});
		} else {
			const resolvedAreaKey = mapping.areaId.trim().toLowerCase();
			const matchesConfiguredArea =
				configuredAreaById.has(resolvedAreaKey) ||
				(mapping.skillNodeId !== null &&
					configuredAreaBySkillId.has(mapping.skillNodeId));
			if (!matchesConfiguredArea) {
				issues.push({
					path: `${pathPrefix}.areaId`,
					message: `Question ${mapping.questionNumber} ("${trimmedId}") does not map to any configured assessment area.`,
				});
			}
		}
	}

	return {
		valid: issues.length === 0,
		issues,
	};
}

export function assertDiagnosticMissionIntegrity(params: {
	mission: Pick<QuestMission, "id" | "title" | "skillNodeId" | "content">;
	rootSkills: readonly SkillNode[];
	assessmentAreas: readonly DiagnosticAssessmentAreaView[];
	challengeMappings?: readonly ResolvedDiagnosticChallengeMapping[];
}): void {
	const result = validateDiagnosticMissionIntegrity(params);
	if (!result.valid) {
		throw new AppError(
			409,
			"DIAGNOSTIC_CONTENT_INVALID",
			"This diagnostic assessment has invalid content or skill-area mappings and cannot be served safely.",
			result.issues,
		);
	}
}

/**
 * Strictly whitelist-only learner projection for Skill Test session & execution payloads.
 * NEVER copies `referenceAnswer`, `requiredConcepts`, `commonMisconceptions`, `hint`,
 * `workedExample`, `retryVariantPrompt`, `followUpQuestions`, or `scoringGuide`.
 */
export function buildLearnerDiagnosticAssessment(
	resolved: ResolvedDiagnosticMissionConfig,
): LearnerDiagnosticAssessment {
	const { careerTrack, pack, mission, assessmentAreas, challengeMappings } =
		resolved;

	const questions: LearnerDiagnosticQuestion[] = challengeMappings.map(
		(mapping) => {
			const item: LearnerDiagnosticQuestion = {
				id: mapping.challenge.id,
				questionNumber: mapping.questionNumber,
				skillNodeId: mapping.skillNodeId,
				areaId: mapping.areaId,
				topic: mapping.topic,
				format: mapping.format,
				prompt: mapping.challenge.prompt,
				response: mapping.response,
				maxPoints: mapping.challenge.maxPoints,
			};

			if (mapping.challenge.scenario !== undefined) {
				item.scenario = mapping.challenge.scenario;
			}
			if (mapping.challenge.code !== undefined) {
				item.code = {
					language: mapping.challenge.code.language,
					content: mapping.challenge.code.content,
				};
			}

			return item;
		},
	);

	const derivedFormats = Array.from(new Set(questions.map((q) => q.format)));
	const declaredFormats = (mission.content.questionFormats ?? []).filter(
		(fmt): fmt is DiagnosticQuestionFormat => VALID_QUESTION_FORMATS.has(fmt),
	);
	const questionFormats =
		declaredFormats.length > 0
			? Array.from(new Set(declaredFormats))
			: derivedFormats;

	const instructions =
		mission.content.instructions && mission.content.instructions.length > 0
			? [...mission.content.instructions]
			: [...DEFAULT_DIAGNOSTIC_INSTRUCTIONS];

	return {
		id: mission.id,
		careerTrackId: careerTrack.id,
		careerTrackSlug: careerTrack.slug,
		title: mission.title,
		version: mission.contentVersion,
		packId: pack.id,
		packVersion: pack.version,
		description: mission.content.missionBrief,
		estimatedMinutes:
			mission.content.estimatedMinutes ?? DEFAULT_DIAGNOSTIC_ESTIMATED_MINUTES,
		timeLimitMinutes:
			mission.content.timeLimitMinutes !== undefined
				? mission.content.timeLimitMinutes
				: null,
		instructions,
		questionCount: questions.length,
		questionFormats,
		assessmentAreas: assessmentAreas.map((area) => ({
			id: area.id,
			skillNodeId: area.skillNodeId,
			title: area.title,
			description: area.description,
			icon: area.icon,
		})),
		questions,
	};
}

async function loadTrackRootSkills(
	careerTrackId: string,
): Promise<SkillNode[]> {
	const db = getDb();
	return db
		.select()
		.from(skillNodes)
		.where(
			and(
				eq(skillNodes.careerTrackId, careerTrackId),
				eq(skillNodes.nodeType, "skill"),
				isNull(skillNodes.parentId),
			),
		)
		.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name));
}

export async function findLatestApprovedDiagnosticMissionForPack(
	careerTrackId: string,
	activePackId: string,
): Promise<QuestMission> {
	const db = getDb();
	const rows = await db
		.select()
		.from(questMissions)
		.where(
			and(
				eq(questMissions.careerTrackId, careerTrackId),
				eq(questMissions.missionType, "diagnostic"),
				eq(questMissions.reviewStatus, "approved"),
				eq(questMissions.packId, activePackId),
			),
		)
		.orderBy(desc(questMissions.updatedAt), desc(questMissions.createdAt));

	const sorted = [...rows].sort((a, b) => {
		const semverCmp = compareSemverDesc(a.contentVersion, b.contentVersion);
		if (semverCmp !== 0) {
			return semverCmp;
		}
		return b.updatedAt.getTime() - a.updatedAt.getTime();
	});

	const selected = sorted[0];
	if (!selected) {
		throw new AppError(
			404,
			"DIAGNOSTIC_MISSION_NOT_FOUND",
			"No approved diagnostic assessment is available for this Career Track's active Role Knowledge Pack yet.",
		);
	}

	return selected;
}

/**
 * Resolves the diagnostic mission and Role Knowledge Pack for an enrollment.
 * - If `existingAttempt` is present: ALWAYS loads the exact `missionId` and `packId`
 *   pinned on the attempt (immutable across later pack or mission upgrades).
 * - If no attempt exists yet: loads the latest `approved` diagnostic `quest_missions`
 *   bound to the track's `approved` active Role Knowledge Pack.
 */
export async function resolveDiagnosticMissionConfig(
	enrollment: Enrollment,
	existingAttempt?: Pick<MissionAttempt, "missionId" | "packId"> | null,
): Promise<ResolvedDiagnosticMissionConfig> {
	const db = getDb();

	let careerTrack: CareerTrack;
	let pack: RoleKnowledgePack;
	let mission: QuestMission;
	let pinnedToAttempt = false;

	if (existingAttempt) {
		pinnedToAttempt = true;
		const [trackRows, packRows, missionRows] = await Promise.all([
			db
				.select()
				.from(careerTracks)
				.where(eq(careerTracks.id, enrollment.careerTrackId))
				.limit(1),
			db
				.select()
				.from(roleKnowledgePacks)
				.where(eq(roleKnowledgePacks.id, existingAttempt.packId))
				.limit(1),
			db
				.select()
				.from(questMissions)
				.where(eq(questMissions.id, existingAttempt.missionId))
				.limit(1),
		]);

		const foundTrack = trackRows[0];
		const foundPack = packRows[0];
		const foundMission = missionRows[0];

		if (!foundTrack) {
			throw new AppError(
				404,
				"CAREER_TRACK_NOT_FOUND",
				"Career track not found.",
			);
		}
		if (!foundPack) {
			throw new AppError(
				409,
				"CAREER_TRACK_NO_ACTIVE_PACK",
				"The Role Knowledge Pack pinned to this diagnostic attempt could not be found.",
			);
		}
		if (!foundMission) {
			throw new AppError(
				404,
				"DIAGNOSTIC_MISSION_NOT_FOUND",
				"The diagnostic mission pinned to this attempt could not be found.",
			);
		}

		careerTrack = foundTrack;
		pack = foundPack;
		mission = foundMission;
	} else {
		const active = await getActiveTrackWithPack(enrollment.careerTrackId);
		careerTrack = active.careerTrack;
		pack = active.activePack;
		mission = await findLatestApprovedDiagnosticMissionForPack(
			careerTrack.id,
			pack.id,
		);
	}

	const [rootSkills, skillTree] = await Promise.all([
		loadTrackRootSkills(careerTrack.id),
		getTrackSkillTree(careerTrack.id),
	]);

	const { assessmentAreas: derivedAreas } = deriveTrackAssessmentAreas(
		careerTrack,
		skillTree,
	);
	const rawAreas =
		mission.content.assessmentAreas &&
		mission.content.assessmentAreas.length > 0
			? mission.content.assessmentAreas
			: derivedAreas;

	const rootSkillByKey = new Map<string, SkillNode>();
	for (const skill of rootSkills) {
		rootSkillByKey.set(skill.slug.toLowerCase(), skill);
		if (skill.assessmentAreaKey) {
			rootSkillByKey.set(skill.assessmentAreaKey.toLowerCase(), skill);
		}
	}

	const assessmentAreas: DiagnosticAssessmentAreaView[] = rawAreas.map(
		(area) => ({
			id: area.id,
			skillNodeId:
				area.skillNodeId ??
				rootSkillByKey.get(area.id.toLowerCase())?.id ??
				null,
			title: area.title,
			description: area.description,
			icon: area.icon,
		}),
	);

	const challengeMappings = mapDiagnosticChallenges({
		mission,
		rootSkills,
		assessmentAreas,
	});

	assertDiagnosticMissionIntegrity({
		mission,
		rootSkills,
		assessmentAreas,
		challengeMappings,
	});

	return {
		careerTrack,
		pack,
		mission,
		rootSkills,
		assessmentAreas,
		challengeMappings,
		pinnedToAttempt,
	};
}

export const diagnoseConfigService = {
	resolveDiagnosticMissionConfig,
	findLatestApprovedDiagnosticMissionForPack,
	mapDiagnosticChallenges,
	validateDiagnosticMissionIntegrity,
	assertDiagnosticMissionIntegrity,
	buildLearnerDiagnosticAssessment,
	resolveLegacyChallengeRootSkill,
};
