import type { PackProvenanceJson } from "../../db/schema/career-track.js";
import type {
	QuestChallengeJson,
	QuestChallengeRetryVariantJson,
	QuestMissionContentJson,
} from "../../db/schema/quest-mission.js";
import type {
	CareerQuestChallengesOutput,
	CareerQuestDiscoverOutput,
	CareerQuestRetryVariantOutput,
} from "../ai-gateway/ai-gateway.validation.js";

export interface SemanticValidationIssue {
	code: string;
	severity: "error" | "warning";
	path: string;
	message: string;
}

export interface SemanticValidationReport {
	valid: boolean;
	issues: SemanticValidationIssue[];
	normalizedContent?: QuestMissionContentJson;
}

const DISALLOWED_NON_TECHNICAL_PATTERNS: readonly RegExp[] = [
	/\b(?:facial\s+expression|emotion\s+recognition|body\s+language|eye\s+contact\s+score|personality\s+trait|iq\s+score)\b/i,
	/\b(?:you\s+are\s+lazy|stupid|incompetent|hopeless|terrible\s+engineer)\b/i,
];

function tokenizeForSimilarity(text: string): Set<string> {
	const cleaned = text
		.toLowerCase()
		.replace(/[^a-z0-9\s]/g, " ")
		.split(/\s+/)
		.filter((w) => w.length >= 3);
	return new Set(cleaned);
}

export function computeTextJaccardSimilarity(a: string, b: string): number {
	const setA = tokenizeForSimilarity(a);
	const setB = tokenizeForSimilarity(b);
	if (setA.size === 0 || setB.size === 0) {
		return 0;
	}
	let intersection = 0;
	for (const token of setA) {
		if (setB.has(token)) {
			intersection += 1;
		}
	}
	const union = setA.size + setB.size - intersection;
	return union === 0 ? 0 : intersection / union;
}

function containsDisallowedLanguage(text: string): boolean {
	return DISALLOWED_NON_TECHNICAL_PATTERNS.some((pattern) =>
		pattern.test(text),
	);
}

function normalizePointsToHundred(
	challenges: QuestChallengeJson[],
): QuestChallengeJson[] {
	if (challenges.length === 0) {
		return challenges;
	}
	const sum = challenges.reduce((acc, ch) => acc + ch.maxPoints, 0);
	if (Math.abs(sum - 100) <= 0.01) {
		return challenges;
	}
	const base = Math.floor(100 / challenges.length);
	const rem = 100 - base * challenges.length;
	return challenges.map((ch, idx) => ({
		...ch,
		maxPoints: base + (idx < rem ? 1 : 0),
	}));
}

/**
 * Semantic + business-rule validator for AI-generated Career Quest missions (Prompt §5).
 * Goes beyond Zod schema compliance to verify:
 * 1. Choice option integrity (`correctOptionId` / `correctOptionIds` match `choiceOptions`, no duplicate IDs/labels)
 * 2. Simpler practice option integrity
 * 3. Points sum normalization (= 100)
 * 4. Prompt deduplication against existing track/chapter prompts and within the mission
 * 5. Role Knowledge Pack grounding & verified provenance URL enforcement
 * 6. Absence of prohibited personality/emotion inference or shaming phrases (Doc §12.4)
 */
export function validateAndNormalizeGeneratedMission(params: {
	discover: CareerQuestDiscoverOutput;
	challengesOutput: CareerQuestChallengesOutput;
	allowedProvenance: PackProvenanceJson;
	existingPrompts: readonly string[];
	retrievedChunkCodes: ReadonlySet<string>;
	estimatedMinutes: number;
}): SemanticValidationReport {
	const {
		discover,
		challengesOutput,
		allowedProvenance,
		existingPrompts,
		retrievedChunkCodes,
		estimatedMinutes,
	} = params;

	const issues: SemanticValidationIssue[] = [];
	const allowedUrls = new Set(
		allowedProvenance
			.filter((p) => p.verificationStatus === "verified")
			.map((p) => p.sourceUrl),
	);

	// Check Discover stage for prohibited language & unverified URLs
	const discoverTextBlob = [
		discover.title,
		discover.missionBrief,
		discover.workplaceContext,
		discover.discoverStage.definition,
		...discover.discoverStage.keyPrinciples,
		...discover.discoverStage.commonMisconceptions,
	].join(" ");

	if (containsDisallowedLanguage(discoverTextBlob)) {
		issues.push({
			code: "DISALLOWED_LANGUAGE",
			severity: "error",
			path: "discoverStage",
			message:
				"Discover content contains prohibited non-technical, shaming, or personality/emotion inference language.",
		});
	}

	const safeResources = (
		discover.discoverStage.recommendedResources ?? []
	).filter((res) => allowedUrls.size === 0 || allowedUrls.has(res.url));
	if (
		allowedUrls.size > 0 &&
		safeResources.length <
			(discover.discoverStage.recommendedResources ?? []).length
	) {
		issues.push({
			code: "UNVERIFIED_RESOURCE_FILTERED",
			severity: "warning",
			path: "discoverStage.recommendedResources",
			message:
				"Filtered external resource URLs not present in verified Role Knowledge Pack provenance.",
		});
	}

	const normalizedChallenges: QuestChallengeJson[] = [];
	const seenChallengeIds = new Set<string>();
	const seenPromptsInMission: string[] = [];

	for (let idx = 0; idx < challengesOutput.challenges.length; idx += 1) {
		const ch = challengesOutput.challenges[idx];
		if (!ch) {
			continue;
		}
		const pathPrefix = `challenges[${idx}]`;

		// Ensure unique challenge IDs
		const safeId = seenChallengeIds.has(ch.id) ? `${ch.id}-${idx + 1}` : ch.id;
		seenChallengeIds.add(safeId);

		// Disallowed language check
		const challengeText = [
			ch.prompt,
			ch.scenario ?? "",
			ch.referenceAnswer,
			ch.hint,
			ch.workedExample,
			ch.takeawayTip,
		].join(" ");
		if (containsDisallowedLanguage(challengeText)) {
			issues.push({
				code: "DISALLOWED_LANGUAGE",
				severity: "error",
				path: pathPrefix,
				message:
					"Challenge contains prohibited personality/emotion inference or shaming wording.",
			});
		}

		// Duplicate prompt check within mission
		for (const priorPrompt of seenPromptsInMission) {
			if (computeTextJaccardSimilarity(ch.prompt, priorPrompt) >= 0.84) {
				issues.push({
					code: "DUPLICATE_CHALLENGE_IN_MISSION",
					severity: "error",
					path: `${pathPrefix}.prompt`,
					message:
						"Challenge prompt duplicates another challenge within the same mission.",
				});
			}
		}
		seenPromptsInMission.push(ch.prompt);

		// Duplicate prompt check against existing track/chapter prompts
		for (const existing of existingPrompts) {
			if (computeTextJaccardSimilarity(ch.prompt, existing) >= 0.88) {
				issues.push({
					code: "DUPLICATE_EXISTING_PROMPT",
					severity: "error",
					path: `${pathPrefix}.prompt`,
					message:
						"Challenge prompt closely duplicates an existing Career Quest challenge.",
				});
				break;
			}
		}

		// Response-mode structural integrity
		if (
			ch.responseMode === "single_choice" ||
			ch.responseMode === "multiple_choice"
		) {
			const opts = ch.choiceOptions ?? [];
			if (opts.length < 3) {
				issues.push({
					code: "INSUFFICIENT_CHOICE_OPTIONS",
					severity: "error",
					path: `${pathPrefix}.choiceOptions`,
					message: `${ch.responseMode} requires at least 3 distinct options.`,
				});
			}

			const optionIds = new Set<string>();
			const optionLabels = new Set<string>();
			for (const opt of opts) {
				if (optionIds.has(opt.id)) {
					issues.push({
						code: "DUPLICATE_OPTION_ID",
						severity: "error",
						path: `${pathPrefix}.choiceOptions`,
						message: `Duplicate option ID "${opt.id}".`,
					});
				}
				optionIds.add(opt.id);

				const normLabel = opt.label.trim().toLowerCase();
				if (optionLabels.has(normLabel)) {
					issues.push({
						code: "DUPLICATE_OPTION_LABEL",
						severity: "error",
						path: `${pathPrefix}.choiceOptions`,
						message: `Duplicate option text "${opt.label.slice(0, 50)}".`,
					});
				}
				optionLabels.add(normLabel);
			}

			if (ch.responseMode === "single_choice") {
				if (!ch.correctOptionId || !optionIds.has(ch.correctOptionId)) {
					issues.push({
						code: "INVALID_CORRECT_OPTION_ID",
						severity: "error",
						path: `${pathPrefix}.correctOptionId`,
						message:
							"single_choice must specify a correctOptionId present in choiceOptions.",
					});
				}
			} else {
				const correctIds = ch.correctOptionIds ?? [];
				if (
					correctIds.length < 1 ||
					correctIds.some((id) => !optionIds.has(id))
				) {
					issues.push({
						code: "INVALID_CORRECT_OPTION_IDS",
						severity: "error",
						path: `${pathPrefix}.correctOptionIds`,
						message:
							"multiple_choice must specify valid correctOptionIds all present in choiceOptions.",
					});
				}
			}
		}

		if (ch.responseMode === "code_response") {
			if (!ch.codeStarter && !ch.code?.content) {
				issues.push({
					code: "MISSING_CODE_CONTEXT",
					severity: "warning",
					path: `${pathPrefix}.codeStarter`,
					message:
						"code_response challenge has no starter code; learner will write from scratch.",
				});
			}
		}

		if (ch.simplerPractice) {
			const spIds = new Set(ch.simplerPractice.options.map((o) => o.id));
			if (!spIds.has(ch.simplerPractice.correctOptionId)) {
				issues.push({
					code: "INVALID_SIMPLER_PRACTICE_OPTION",
					severity: "error",
					path: `${pathPrefix}.simplerPractice.correctOptionId`,
					message:
						"simplerPractice.correctOptionId must exist in simplerPractice.options.",
				});
			}
		}

		// Filter sourceChunkCodes to retrieved chunks if available
		const validChunkCodes =
			retrievedChunkCodes.size > 0
				? (ch.sourceChunkCodes ?? []).filter((code) =>
						retrievedChunkCodes.has(code),
					)
				: (ch.sourceChunkCodes ?? []);

		normalizedChallenges.push({
			id: safeId,
			shortTitle: ch.shortTitle,
			challengeType: ch.challengeType,
			responseMode: ch.responseMode,
			prompt: ch.prompt.trim(),
			...(ch.scenario ? { scenario: ch.scenario.trim() } : {}),
			...(ch.code ? { code: ch.code } : {}),
			...(ch.codeStarter ? { codeStarter: ch.codeStarter } : {}),
			...(ch.codeLanguage ? { codeLanguage: ch.codeLanguage } : {}),
			...(ch.choiceOptions ? { choiceOptions: ch.choiceOptions } : {}),
			...(ch.correctOptionId ? { correctOptionId: ch.correctOptionId } : {}),
			...(ch.correctOptionIds
				? { correctOptionIds: Array.from(new Set(ch.correctOptionIds)) }
				: {}),
			...(ch.placeholder ? { placeholder: ch.placeholder } : {}),
			...(ch.minWords ? { minWords: ch.minWords } : {}),
			referenceAnswer: ch.referenceAnswer.trim(),
			...(ch.keyFormula ? { keyFormula: ch.keyFormula.trim() } : {}),
			takeawayTip: ch.takeawayTip.trim(),
			requiredConcepts: ch.requiredConcepts.map((c) => c.trim()),
			conceptCriteria: ch.conceptCriteria,
			commonMisconceptions: ch.commonMisconceptions ?? [],
			hint: ch.hint.trim(),
			workedExample: ch.workedExample.trim(),
			...(ch.simplerPractice ? { simplerPractice: ch.simplerPractice } : {}),
			followUpQuestions: ch.followUpQuestions ?? [],
			sourceChunkCodes: validChunkCodes,
			maxPoints: ch.maxPoints,
		});
	}

	const hasErrors = issues.some((i) => i.severity === "error");
	if (hasErrors) {
		return { valid: false, issues };
	}

	const balancedChallenges = normalizePointsToHundred(normalizedChallenges);

	const normalizedContent: QuestMissionContentJson = {
		briefHeadline: discover.briefHeadline.trim(),
		missionBrief: discover.missionBrief.trim(),
		workplaceContext: discover.workplaceContext.trim(),
		expectedOutcome: discover.expectedOutcome.trim(),
		learningOutcomes: discover.learningOutcomes.map((o) => o.trim()),
		discoverStage: {
			definition: discover.discoverStage.definition.trim(),
			conceptCards: discover.discoverStage.conceptCards,
			workedExample: discover.discoverStage.workedExample,
			keyPrinciples: discover.discoverStage.keyPrinciples.map((p) => p.trim()),
			terminology: discover.discoverStage.terminologyItems.map(
				(item) => `${item.term}: ${item.meaning}`,
			),
			terminologyItems: discover.discoverStage.terminologyItems,
			...(discover.discoverStage.example
				? { example: discover.discoverStage.example.trim() }
				: {}),
			...(discover.discoverStage.codeExample
				? { codeExample: discover.discoverStage.codeExample }
				: {}),
			commonMisconceptions: discover.discoverStage.commonMisconceptions.map(
				(m) => m.trim(),
			),
			whenUsed: discover.discoverStage.whenUsed.trim(),
			interviewAngle: discover.discoverStage.interviewAngle.trim(),
			recommendedResources: safeResources,
		},
		challenges: balancedChallenges,
		estimatedMinutes,
		scoringGuideRef: challengesOutput.scoringGuideRef,
		technicalVersion: challengesOutput.technicalVersion ?? "2026.2",
	};

	return {
		valid: true,
		issues,
		normalizedContent,
	};
}

export function validateRetryVariant(params: {
	variant: CareerQuestRetryVariantOutput;
	originalPrompt: string;
	expectedResponseMode:
		| "single_choice"
		| "multiple_choice"
		| "text"
		| "code_response";
}): {
	valid: boolean;
	issues: SemanticValidationIssue[];
	normalized?: QuestChallengeRetryVariantJson;
} {
	const { variant, originalPrompt, expectedResponseMode } = params;
	const issues: SemanticValidationIssue[] = [];

	if (
		containsDisallowedLanguage(`${variant.prompt} ${variant.referenceAnswer}`)
	) {
		issues.push({
			code: "DISALLOWED_LANGUAGE",
			severity: "error",
			path: "prompt",
			message: "Retry variant contains prohibited language.",
		});
	}

	if (computeTextJaccardSimilarity(variant.prompt, originalPrompt) >= 0.85) {
		issues.push({
			code: "RETRY_TOO_SIMILAR",
			severity: "error",
			path: "prompt",
			message:
				"Equivalent retry variant repeats the original prompt too closely.",
		});
	}

	if (variant.responseMode !== expectedResponseMode) {
		issues.push({
			code: "RESPONSE_MODE_MISMATCH",
			severity: "error",
			path: "responseMode",
			message: `Expected responseMode "${expectedResponseMode}" but received "${variant.responseMode}".`,
		});
	}

	if (
		variant.responseMode === "single_choice" ||
		variant.responseMode === "multiple_choice"
	) {
		const opts = variant.choiceOptions ?? [];
		const optIds = new Set(opts.map((o) => o.id));
		if (opts.length < 3) {
			issues.push({
				code: "INSUFFICIENT_CHOICE_OPTIONS",
				severity: "error",
				path: "choiceOptions",
				message: "Choice retry variant requires at least 3 options.",
			});
		}
		if (
			variant.responseMode === "single_choice" &&
			(!variant.correctOptionId || !optIds.has(variant.correctOptionId))
		) {
			issues.push({
				code: "INVALID_CORRECT_OPTION_ID",
				severity: "error",
				path: "correctOptionId",
				message: "Retry single_choice must have a valid correctOptionId.",
			});
		}
		if (
			variant.responseMode === "multiple_choice" &&
			(!variant.correctOptionIds ||
				variant.correctOptionIds.length === 0 ||
				variant.correctOptionIds.some((id) => !optIds.has(id)))
		) {
			issues.push({
				code: "INVALID_CORRECT_OPTION_IDS",
				severity: "error",
				path: "correctOptionIds",
				message: "Retry multiple_choice must have valid correctOptionIds.",
			});
		}
	}

	if (issues.some((i) => i.severity === "error")) {
		return { valid: false, issues };
	}

	return {
		valid: true,
		issues,
		normalized: {
			prompt: variant.prompt.trim(),
			...(variant.scenario ? { scenario: variant.scenario.trim() } : {}),
			...(variant.code ? { code: variant.code } : {}),
			responseMode: variant.responseMode,
			...(variant.choiceOptions
				? { choiceOptions: variant.choiceOptions }
				: {}),
			...(variant.correctOptionId
				? { correctOptionId: variant.correctOptionId }
				: {}),
			...(variant.correctOptionIds
				? { correctOptionIds: Array.from(new Set(variant.correctOptionIds)) }
				: {}),
			referenceAnswer: variant.referenceAnswer.trim(),
			requiredConcepts: variant.requiredConcepts,
			conceptCriteria: variant.conceptCriteria,
		},
	};
}
