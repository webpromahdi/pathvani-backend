import type {
	DiagnosticCvComparisonItemJson,
	DiagnosticCvComparisonJson,
	DiagnosticSkillMapNodeJson,
} from "../../db/schema/diagnose.js";
import type { CvAssetJson } from "../../db/schema/enrollment.js";

export interface AiCvClaimedSkillInput {
	skill: string;
	matchedAreaId?: string | null;
	matchedSkillNodeId?: string | null;
}

const MAX_CV_COMPARISON_ITEMS = 8;

const SKILL_AREA_HINT_ALIASES: ReadonlyArray<{
	skillTerms: readonly string[];
	areaTerms: readonly string[];
}> = [
	{
		skillTerms: ["html", "css", "web fundamentals", "dom", "http"],
		areaTerms: ["web fundamental", "web-fundamental"],
	},
	{
		skillTerms: ["javascript", "es6", "ecmascript"],
		areaTerms: ["javascript"],
	},
	{
		skillTerms: ["typescript"],
		areaTerms: ["typescript"],
	},
	{
		skillTerms: ["react", "next.js", "nextjs", "vue", "angular", "frontend"],
		areaTerms: ["frontend", "react"],
	},
	{
		skillTerms: ["node.js", "nodejs", "express", "nestjs", "backend"],
		areaTerms: ["backend", "server"],
	},
	{
		skillTerms: ["rest", "rest api", "rest apis", "graphql", "api", "apis"],
		areaTerms: ["api"],
	},
	{
		skillTerms: [
			"sql",
			"postgresql",
			"postgres",
			"mysql",
			"mongodb",
			"prisma",
			"drizzle",
			"database",
		],
		areaTerms: ["database", "data"],
	},
	{
		skillTerms: [
			"jwt",
			"oauth",
			"auth",
			"authentication",
			"authorization",
			"security",
		],
		areaTerms: ["auth", "security"],
	},
	{
		skillTerms: ["git", "github", "gitlab", "version control"],
		areaTerms: ["version control", "tooling", "git"],
	},
	{
		skillTerms: [
			"jest",
			"vitest",
			"playwright",
			"cypress",
			"testing",
			"debugging",
		],
		areaTerms: ["testing", "debugging", "quality"],
	},
	{
		skillTerms: [
			"docker",
			"kubernetes",
			"ci/cd",
			"aws",
			"deployment",
			"devops",
		],
		areaTerms: ["deployment", "operations", "devops"],
	},
];

function normalize(value: string | null | undefined): string {
	return (value ?? "").trim().toLowerCase();
}

function findMatchingSkillNode(
	claimed: AiCvClaimedSkillInput,
	skillMapNodes: readonly DiagnosticSkillMapNodeJson[],
): DiagnosticSkillMapNodeJson | null {
	if (claimed.matchedSkillNodeId) {
		const bySkillId = skillMapNodes.find(
			(node) => node.skillNodeId === claimed.matchedSkillNodeId,
		);
		if (bySkillId) return bySkillId;
	}

	const normalizedArea = normalize(claimed.matchedAreaId);
	if (normalizedArea) {
		const byArea = skillMapNodes.find(
			(node) => normalize(node.areaId) === normalizedArea,
		);
		if (byArea) return byArea;
	}

	const skillLower = normalize(claimed.skill);
	if (!skillLower) return null;

	const exactTitle = skillMapNodes.find(
		(node) =>
			normalize(node.title) === skillLower ||
			normalize(node.areaId) === skillLower,
	);
	if (exactTitle) return exactTitle;

	const substringMatch = skillMapNodes.find((node) => {
		const titleLower = normalize(node.title);
		return (
			(skillLower.length >= 4 && titleLower.includes(skillLower)) ||
			(titleLower.length >= 4 && skillLower.includes(titleLower))
		);
	});
	if (substringMatch) return substringMatch;

	for (const alias of SKILL_AREA_HINT_ALIASES) {
		const matchesSkill = alias.skillTerms.some(
			(term) => skillLower === term || skillLower.includes(term),
		);
		if (!matchesSkill) continue;
		const matchedNode = skillMapNodes.find((node) => {
			const haystack = `${normalize(node.title)} ${normalize(node.areaId)}`;
			return alias.areaTerms.some((areaTerm) => haystack.includes(areaTerm));
		});
		if (matchedNode) return matchedNode;
	}

	return null;
}

function mapNodeToTestResult(node: DiagnosticSkillMapNodeJson | null): {
	testResult: DiagnosticCvComparisonItemJson["testResult"];
	questionNumbers: number[];
} {
	if (!node) {
		return { testResult: "not_tested", questionNumbers: [] };
	}

	switch (node.proficiency) {
		case "proficient":
		case "mastered":
			return {
				testResult: "proficient",
				questionNumbers: [...node.answeredQuestionNumbers].sort(
					(a, b) => a - b,
				),
			};
		case "developing":
			return {
				testResult: "developing",
				questionNumbers: [...node.answeredQuestionNumbers].sort(
					(a, b) => a - b,
				),
			};
		case "needs_improvement":
			return {
				testResult: "needs_improvement",
				questionNumbers: [...node.answeredQuestionNumbers].sort(
					(a, b) => a - b,
				),
			};
		case "not_assessed":
			if (node.answeredQuestionNumbers.length > 0) {
				return {
					testResult: "no_result",
					questionNumbers: [...node.answeredQuestionNumbers].sort(
						(a, b) => a - b,
					),
				};
			}
			if (node.unassessedQuestionNumbers.length > 0) {
				return {
					testResult: "skipped",
					questionNumbers: [...node.unassessedQuestionNumbers].sort(
						(a, b) => a - b,
					),
				};
			}
			return { testResult: "not_tested", questionNumbers: [] };
	}
}

/**
 * Deterministically builds the persisted CV-vs-Skill-Test comparison from
 * AI-extracted CV skills and authoritative Skill Test results.
 * CV claims NEVER determine or boost proficiency levels.
 */
export function buildDiagnosticCvComparison(params: {
	cvAsset: CvAssetJson | null;
	cvTextAvailable: boolean;
	cvUsedInAnalysis: boolean;
	aiClaimedSkills: readonly AiCvClaimedSkillInput[];
	skillMapNodes: readonly DiagnosticSkillMapNodeJson[];
}): DiagnosticCvComparisonJson {
	const {
		cvAsset,
		cvTextAvailable,
		cvUsedInAnalysis,
		aiClaimedSkills,
		skillMapNodes,
	} = params;

	if (!cvTextAvailable) {
		const explicitlyUnavailable = cvAsset?.extractionStatus === "unavailable";
		if (explicitlyUnavailable) {
			return {
				status: "cv_text_unavailable",
				cvTextExtracted: false,
				cvUsedInAnalysis: false,
				items: [],
				note: "Readable text could not be extracted from your uploaded CV, so only your Skill Test answers were evaluated.",
			};
		}
		return {
			status: "cv_not_used",
			cvTextExtracted: cvAsset?.extractionStatus === "extracted",
			cvUsedInAnalysis: false,
			items: [],
			note: "Extracted CV text was not available during this evaluation, so only your Skill Test answers were assessed.",
		};
	}

	if (!cvUsedInAnalysis) {
		return {
			status: "cv_not_used",
			cvTextExtracted: true,
			cvUsedInAnalysis: false,
			items: [],
			note: "No Skill Test answers were submitted to compare against your CV.",
		};
	}

	const seenSkills = new Set<string>();
	const items: DiagnosticCvComparisonItemJson[] = [];

	for (const claimed of aiClaimedSkills) {
		const cleanSkill = claimed.skill.trim();
		if (!cleanSkill) continue;
		const key = cleanSkill.toLowerCase();
		if (seenSkills.has(key)) continue;
		seenSkills.add(key);

		const matchedNode = findMatchingSkillNode(claimed, skillMapNodes);
		const { testResult, questionNumbers } = mapNodeToTestResult(matchedNode);

		items.push({
			skill: cleanSkill,
			matchedAreaId: matchedNode?.areaId ?? claimed.matchedAreaId ?? null,
			matchedSkillNodeId:
				matchedNode?.skillNodeId ?? claimed.matchedSkillNodeId ?? null,
			matchedAreaTitle: matchedNode?.title ?? null,
			testResult,
			questionNumbers,
		});

		if (items.length >= MAX_CV_COMPARISON_ITEMS) {
			break;
		}
	}

	if (items.length === 0) {
		return {
			status: "no_cv_skills_detected",
			cvTextExtracted: true,
			cvUsedInAnalysis: true,
			items: [],
			note: "Your CV text was checked, but no specific technical skills could be clearly identified to compare with this test.",
		};
	}

	return {
		status: "compared",
		cvTextExtracted: true,
		cvUsedInAnalysis: true,
		items,
		note: "Skills listed on your CV are compared with your Skill Test answers. Only your test answers determine skill levels.",
	};
}

/**
 * Truthful read-time fallback for historical reports created before
 * `cvComparison` persistence existed. Never fabricates CV skills.
 */
export function resolveLegacyDiagnosticCvComparison(params: {
	cvAsset: CvAssetJson | null;
}): DiagnosticCvComparisonJson {
	if (params.cvAsset?.extractionStatus === "unavailable") {
		return {
			status: "cv_text_unavailable",
			cvTextExtracted: false,
			cvUsedInAnalysis: false,
			items: [],
			note: "Readable text could not be extracted from your uploaded CV. Your Skill Test answers still determine your skill levels.",
		};
	}

	return {
		status: "legacy_unconfirmed",
		cvTextExtracted:
			params.cvAsset?.extractionStatus === "extracted" ? true : null,
		cvUsedInAnalysis: null,
		items: [],
		note: "This report was generated before CV-to-answer skill comparison was recorded, so it cannot confirm whether CV text was used.",
	};
}
