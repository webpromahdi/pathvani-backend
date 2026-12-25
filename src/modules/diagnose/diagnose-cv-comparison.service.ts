import type {
	DiagnosticCvComparisonItemJson,
	DiagnosticCvComparisonJson,
	DiagnosticCvExtractedDetailsJson,
	DiagnosticCvOverviewJson,
	DiagnosticCvSourceFileJson,
	DiagnosticSkillMapNodeJson,
} from "../../db/schema/diagnose.js";
import type { CvAssetJson } from "../../db/schema/enrollment.js";
import {
	extractGroundedCvDetails,
	extractGroundedCvSkills,
} from "./diagnose-cv-extractor.service.js";
import {
	buildDiagnosticCvOverviewDeterministic,
	type CvOverviewTrackContext,
	type DeterministicCvOverviewResult,
} from "./diagnose-cv-overview.service.js";

export interface AiCvClaimedSkillInput {
	skill: string;
	matchedAreaId?: string | null;
	matchedSkillNodeId?: string | null;
}

const MAX_CV_COMPARISON_ITEMS = 25;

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
			"google cloud",
			"azure",
			"terraform",
			"deployment",
			"devops",
		],
		areaTerms: ["deployment", "operations", "devops", "cloud"],
	},
	{
		skillTerms: [
			"python",
			"pandas",
			"numpy",
			"scikit-learn",
			"pytorch",
			"tensorflow",
			"machine learning",
			"deep learning",
			"nlp",
			"opencv",
		],
		areaTerms: [
			"python",
			"data",
			"preprocessing",
			"machine learning",
			"modeling",
			"prediction",
		],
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

function hasAnyExtractedDetails(
	details: DiagnosticCvExtractedDetailsJson | undefined,
): boolean {
	if (!details) return false;
	return (
		details.skills.length > 0 ||
		details.education.length > 0 ||
		details.experience.length > 0 ||
		details.projects.length > 0 ||
		details.certifications.length > 0
	);
}

/**
 * Deterministically builds the persisted CV-vs-Skill-Test comparison from
 * AI-extracted CV skills, grounded CV text extraction, and authoritative Skill Test results.
 * CV claims NEVER determine or boost proficiency levels.
 */
export function buildDiagnosticCvComparison(params: {
	cvAsset: CvAssetJson | null;
	cvTextAvailable: boolean;
	cvUsedInAnalysis: boolean;
	cvText?: string | null;
	aiClaimedSkills: readonly AiCvClaimedSkillInput[];
	skillMapNodes: readonly DiagnosticSkillMapNodeJson[];
	overviewResult?: DeterministicCvOverviewResult | null;
}): DiagnosticCvComparisonJson {
	const {
		cvAsset,
		cvTextAvailable,
		cvUsedInAnalysis,
		cvText,
		aiClaimedSkills,
		skillMapNodes,
		overviewResult,
	} = params;

	const sourceFile: DiagnosticCvSourceFileJson | null =
		overviewResult?.sourceFile ??
		(cvAsset
			? {
					fileName: cvAsset.fileName,
					uploadedAt: cvAsset.uploadedAt,
					expiresAt: cvAsset.expiresAt,
					extractionStatus: cvAsset.extractionStatus ?? null,
				}
			: null);
	const overview: DiagnosticCvOverviewJson | undefined =
		overviewResult?.overview;

	const trackAreaTitles = skillMapNodes.map((node) => ({
		title: node.title,
		areaId: node.areaId,
	}));

	const groundedDetails =
		overviewResult?.extractedDetails ??
		(cvText ? extractGroundedCvDetails(cvText, trackAreaTitles) : undefined);
	const groundedSkillMatches = cvText
		? extractGroundedCvSkills(cvText, trackAreaTitles)
		: [];

	if (!cvTextAvailable) {
		const explicitlyUnavailable = cvAsset?.extractionStatus === "unavailable";
		if (explicitlyUnavailable) {
			return {
				status: "cv_text_unavailable",
				cvTextExtracted: false,
				cvUsedInAnalysis: false,
				items: [],
				...(overview ? { overview } : {}),
				...(sourceFile ? { sourceFile } : {}),
				note: "Readable text could not be extracted from your uploaded CV, so only your Skill Test answers were evaluated.",
			};
		}
		return {
			status: "cv_not_used",
			cvTextExtracted: cvAsset?.extractionStatus === "extracted",
			cvUsedInAnalysis: false,
			items: [],
			...(overview ? { overview } : {}),
			...(sourceFile ? { sourceFile } : {}),
			note: "Extracted CV text was not available during this evaluation, so only your Skill Test answers were assessed.",
		};
	}

	if (overview?.documentStatus === "incorrect_document") {
		return {
			status: "no_cv_skills_detected",
			cvTextExtracted: true,
			cvUsedInAnalysis: false,
			items: [],
			overview,
			...(sourceFile ? { sourceFile } : {}),
			note: overview.alignmentExplanation,
		};
	}

	const overviewSkills = overview
		? [
				...overview.skillCategories.relevant,
				...overview.skillCategories.transferable,
				...overview.skillCategories.other,
			]
		: [];

	const combinedClaims: AiCvClaimedSkillInput[] = [
		...aiClaimedSkills,
		...overviewSkills.map((skill) => ({
			skill,
			matchedAreaId: null,
			matchedSkillNodeId: null,
		})),
		...groundedSkillMatches.map((match) => ({
			skill: match.skill,
			matchedAreaId: null,
			matchedSkillNodeId: null,
		})),
	];

	const seenSkills = new Set<string>();
	const items: DiagnosticCvComparisonItemJson[] = [];

	for (const claimed of combinedClaims) {
		const cleanSkill = claimed.skill.trim();
		if (!cleanSkill) continue;
		const key = cleanSkill.toLowerCase();
		if (seenSkills.has(key)) continue;
		seenSkills.add(key);

		const matchedNode = findMatchingSkillNode(claimed, skillMapNodes);
		const { testResult, questionNumbers } = cvUsedInAnalysis
			? mapNodeToTestResult(matchedNode)
			: {
					testResult:
						matchedNode && matchedNode.unassessedQuestionNumbers.length > 0
							? ("skipped" as const)
							: ("not_tested" as const),
					questionNumbers: matchedNode
						? [...matchedNode.unassessedQuestionNumbers].sort((a, b) => a - b)
						: [],
				};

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

	const mergedSkills = Array.from(
		new Set([
			...overviewSkills,
			...items.map((item) => item.skill),
			...(groundedDetails?.skills ?? []),
		]),
	);
	const extractedDetails: DiagnosticCvExtractedDetailsJson | undefined =
		groundedDetails || mergedSkills.length > 0
			? {
					skills: mergedSkills,
					education: groundedDetails?.education ?? [],
					experience: groundedDetails?.experience ?? [],
					projects: groundedDetails?.projects ?? [],
					certifications: groundedDetails?.certifications ?? [],
					detectedSections:
						groundedDetails?.detectedSections ??
						(mergedSkills.length > 0 ? ["Skills"] : []),
				}
			: undefined;

	if (!cvUsedInAnalysis) {
		return {
			status: "cv_not_used",
			cvTextExtracted: true,
			cvUsedInAnalysis: false,
			items,
			...(hasAnyExtractedDetails(extractedDetails) ? { extractedDetails } : {}),
			...(overview ? { overview } : {}),
			...(sourceFile ? { sourceFile } : {}),
			note: "No Skill Test answers were submitted to compare against your CV.",
		};
	}

	if (items.length === 0) {
		return {
			status: "no_cv_skills_detected",
			cvTextExtracted: true,
			cvUsedInAnalysis: true,
			items: [],
			...(hasAnyExtractedDetails(extractedDetails) ? { extractedDetails } : {}),
			...(overview ? { overview } : {}),
			...(sourceFile ? { sourceFile } : {}),
			note:
				overview?.documentStatus === "insufficient_info"
					? overview.alignmentExplanation
					: "Your CV text was checked, but no specific technical skills could be clearly identified to compare with this test.",
		};
	}

	return {
		status: "compared",
		cvTextExtracted: true,
		cvUsedInAnalysis: true,
		items,
		...(hasAnyExtractedDetails(extractedDetails) ? { extractedDetails } : {}),
		...(overview ? { overview } : {}),
		...(sourceFile ? { sourceFile } : {}),
		note: "Skills listed on your CV are compared with your Skill Test answers. Only your test answers determine skill levels.",
	};
}

/**
 * Truthful read-time enrichment for reports persisted before `extractedDetails`
 * existed, when redacted CV text is still available in the ephemeral cache.
 * Never fabricates CV skills or details.
 */
export function enrichCvComparisonWithCachedText(params: {
	comparison: DiagnosticCvComparisonJson;
	cachedCvText: string | null;
	skillMapNodes: readonly DiagnosticSkillMapNodeJson[];
}): DiagnosticCvComparisonJson {
	const { comparison, cachedCvText, skillMapNodes } = params;
	if (!cachedCvText?.trim()) {
		return comparison;
	}
	if (
		comparison.extractedDetails &&
		hasAnyExtractedDetails(comparison.extractedDetails) &&
		comparison.items.length > 0
	) {
		return comparison;
	}

	const trackAreaTitles = skillMapNodes.map((node) => ({
		title: node.title,
		areaId: node.areaId,
	}));
	const groundedDetails = extractGroundedCvDetails(
		cachedCvText,
		trackAreaTitles,
	);
	const mergedSkills = Array.from(
		new Set([
			...comparison.items.map((item) => item.skill),
			...groundedDetails.skills,
		]),
	);

	// If persisted comparison already had items, preserve them and only attach grounded extractedDetails
	if (comparison.items.length > 0) {
		return {
			...comparison,
			extractedDetails: {
				...groundedDetails,
				skills: mergedSkills,
			},
		};
	}

	// If persisted comparison had no items (e.g. legacy report or sparse extraction) while cached CV text exists,
	// deterministically map grounded CV skills against the persisted skillMapNodes
	const groundedMatches = extractGroundedCvSkills(
		cachedCvText,
		trackAreaTitles,
	);
	if (
		groundedMatches.length === 0 &&
		!hasAnyExtractedDetails(groundedDetails)
	) {
		return comparison;
	}

	const items: DiagnosticCvComparisonItemJson[] = groundedMatches
		.slice(0, MAX_CV_COMPARISON_ITEMS)
		.map((match) => {
			const matchedNode = findMatchingSkillNode(
				{ skill: match.skill },
				skillMapNodes,
			);
			const { testResult, questionNumbers } = mapNodeToTestResult(matchedNode);
			return {
				skill: match.skill,
				matchedAreaId: matchedNode?.areaId ?? null,
				matchedSkillNodeId: matchedNode?.skillNodeId ?? null,
				matchedAreaTitle: matchedNode?.title ?? null,
				testResult,
				questionNumbers,
			};
		});

	return {
		...comparison,
		status: items.length > 0 ? "compared" : comparison.status,
		cvTextExtracted: true,
		items,
		extractedDetails: {
			...groundedDetails,
			skills: mergedSkills,
		},
		note:
			items.length > 0
				? "Skills listed on your CV are compared with your Skill Test answers. Only your test answers determine skill levels."
				: comparison.note,
	};
}

/**
 * Ensures any persisted or legacy `DiagnosticCvComparisonJson` includes an
 * up-to-date, strictly grounded `overview` and `sourceFile` for "Your CV Overview".
 */
export function ensureCvComparisonOverview(params: {
	comparison: DiagnosticCvComparisonJson;
	cvAsset: CvAssetJson | null;
	cachedCvText?: string | null;
	trackContext: CvOverviewTrackContext;
	now?: Date;
}): DiagnosticCvComparisonJson {
	const { comparison, cvAsset, cachedCvText, trackContext, now } = params;

	const sourceFile: DiagnosticCvSourceFileJson | null = cvAsset
		? {
				fileName: cvAsset.fileName,
				uploadedAt: cvAsset.uploadedAt,
				expiresAt: cvAsset.expiresAt,
				extractionStatus: cvAsset.extractionStatus ?? null,
			}
		: (comparison.sourceFile ?? null);

	if (comparison.overview) {
		return {
			...comparison,
			...(sourceFile ? { sourceFile } : {}),
		};
	}

	const deterministic = buildDiagnosticCvOverviewDeterministic({
		cvAsset,
		cvText: cachedCvText,
		persistedDetails: comparison.extractedDetails ?? null,
		persistedSkills: comparison.items.map((item) => item.skill),
		existingSourceFile: sourceFile,
		trackContext,
		now,
	});

	return {
		...comparison,
		...(hasAnyExtractedDetails(deterministic.extractedDetails)
			? { extractedDetails: deterministic.extractedDetails }
			: {}),
		overview: deterministic.overview,
		...(deterministic.sourceFile
			? { sourceFile: deterministic.sourceFile }
			: {}),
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
