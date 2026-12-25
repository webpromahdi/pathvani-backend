import type {
	DiagnosticFindingJson,
	DiagnosticPriorityJson,
	DiagnosticQuestionFeedbackJson,
	DiagnosticReportFeedbackItemJson,
} from "../../db/schema/diagnose.js";
import { DIAGNOSTIC_PROFICIENCY_THRESHOLD } from "./diagnose-priorities.service.js";

/**
 * Patterns that represent generic praise, placeholder copy, or internal
 * evaluation meta-commentary rather than concrete technical evidence.
 */
const GENERIC_OR_META_FEEDBACK_PATTERNS: readonly RegExp[] = [
	/\bprompt\s+responsiveness\b/i,
	/\bdirect\s+responses?\s+to\s+(?:the\s+)?(?:diagnostic\s+)?prompt\b/i,
	/\bprovided\s+(?:a\s+)?(?:direct\s+)?response\b/i,
	/\bresponsive(?:ness)?\s+to\s+(?:the\s+)?(?:diagnostic\s+)?(?:prompt|question)\b/i,
	/\battempted\s+(?:to\s+)?(?:answer|respond|reason\s+through)\b/i,
	/\bengaged\s+with\s+(?:the\s+)?(?:diagnostic\s+)?(?:prompt|question)\b/i,
	/\bcompleted\s+(?:the\s+)?(?:diagnostic\s+)?(?:question|prompt)\b/i,
	/\bsubmitted\s+(?:a\s+)?(?:written\s+)?response\b/i,
	/^no\s+assessed\s+strengths?\b/i,
	/^no\s+strengths?\b/i,
	/^no\s+technical\s+strengths?\b/i,
	/^initial\s+technical\s+strengths?$/i,
	/^no\s+weakness\s+ranking\b/i,
	/^no\s+major\s+(?:gaps?|weaknesses?)\b/i,
	/^no\s+missing\s+concepts?\b/i,
	/^no\s+communication\s+(?:review|findings?)\b/i,
	/^no\s+(?:strength|improvement|missing-concept|observable\s+communication)\s+finding\s+was\s+persisted/i,
	/^not\s+assessed\b/i,
	/^none$/i,
	/^n\/a$/i,
];

const INTERNAL_EVALUATION_JARGON_PATTERNS: readonly RegExp[] = [
	/\bdiagnostic\s+prompt\b/i,
	/\bscoring\s+guide\b/i,
	/\bnormalized\s+score\b/i,
	/\brequired\s+concepts?\b/i,
	/\bassessment\s+rubric\b/i,
];

export function isGenericOrPlaceholderFeedbackText(
	text: string | null | undefined,
): boolean {
	const trimmed = text?.trim();
	if (!trimmed) {
		return true;
	}
	return GENERIC_OR_META_FEEDBACK_PATTERNS.some((pattern) =>
		pattern.test(trimmed),
	);
}

export function containsInternalEvaluationJargon(
	text: string | null | undefined,
): boolean {
	const trimmed = text?.trim();
	if (!trimmed) {
		return false;
	}
	return INTERNAL_EVALUATION_JARGON_PATTERNS.some((pattern) =>
		pattern.test(trimmed),
	);
}

function normalizeTitleKey(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
}

function formatReadableList(items: readonly string[]): string {
	const clean = items.map((s) => s.trim()).filter(Boolean);
	if (clean.length === 0) return "";
	if (clean.length === 1) return clean[0] ?? "";
	if (clean.length === 2) return `${clean[0]} and ${clean[1]}`;
	return `${clean.slice(0, -1).join(", ")}, and ${clean[clean.length - 1]}`;
}

function sanitizeQuestionNumbers(
	raw: readonly number[] | undefined,
	validAnsweredNumbers: ReadonlySet<number>,
): number[] {
	if (!raw || raw.length === 0) {
		return [];
	}
	return Array.from(
		new Set(raw.filter((num) => validAnsweredNumbers.has(num))),
	).sort((a, b) => a - b);
}

function questionHasGenuineStrengthEvidence(
	fb: DiagnosticQuestionFeedbackJson,
): boolean {
	if (fb.status !== "assessed") {
		return false;
	}
	const score = fb.score ?? 0;
	if (score >= DIAGNOSTIC_PROFICIENCY_THRESHOLD) {
		return true;
	}
	const hasValidExplained = fb.correctlyExplained.some(
		(item) => !isGenericOrPlaceholderFeedbackText(item),
	);
	return score >= 33.33 && hasValidExplained;
}

function questionHasGenuineGapEvidence(
	fb: DiagnosticQuestionFeedbackJson,
): boolean {
	if (fb.status !== "assessed") {
		return false;
	}
	if (fb.score !== null) {
		return fb.score < DIAGNOSTIC_PROFICIENCY_THRESHOLD;
	}
	const hasMissing = fb.missingOrIncorrect.some(
		(item) => !isGenericOrPlaceholderFeedbackText(item),
	);
	const hasNote = Boolean(
		fb.improvementNote &&
			!isGenericOrPlaceholderFeedbackText(fb.improvementNote),
	);
	return hasMissing || hasNote;
}

export function sanitizeQuestionFeedbackNotes(
	questionFeedback: readonly DiagnosticQuestionFeedbackJson[],
): DiagnosticQuestionFeedbackJson[] {
	return questionFeedback.map((fb) => {
		if (fb.status !== "assessed") {
			return fb;
		}
		const hasStrength = questionHasGenuineStrengthEvidence(fb);
		const cleanedStrengthNote =
			hasStrength &&
			fb.strengthNote &&
			!isGenericOrPlaceholderFeedbackText(fb.strengthNote) &&
			!containsInternalEvaluationJargon(fb.strengthNote)
				? fb.strengthNote.trim()
				: null;
		const cleanedImprovementNote =
			fb.improvementNote &&
			!isGenericOrPlaceholderFeedbackText(fb.improvementNote) &&
			!containsInternalEvaluationJargon(fb.improvementNote)
				? fb.improvementNote.trim()
				: null;
		const cleanedCommNote =
			fb.communicationNote &&
			!isGenericOrPlaceholderFeedbackText(fb.communicationNote) &&
			!containsInternalEvaluationJargon(fb.communicationNote)
				? fb.communicationNote.trim()
				: null;
		const cleanedExplained = hasStrength
			? fb.correctlyExplained.filter(
					(item) => !isGenericOrPlaceholderFeedbackText(item),
				)
			: [];

		return {
			...fb,
			correctlyExplained: cleanedExplained,
			strengthNote: cleanedStrengthNote,
			improvementNote: cleanedImprovementNote,
			communicationNote: cleanedCommNote,
		};
	});
}

function formatLearnerStrengthDetail(
	title: string,
	explained: readonly string[],
	strengthNote: string | null | undefined,
): string {
	const cleanNote = strengthNote?.trim();
	if (
		cleanNote &&
		!isGenericOrPlaceholderFeedbackText(cleanNote) &&
		!containsInternalEvaluationJargon(cleanNote)
	) {
		if (/^you\b/i.test(cleanNote) || /^your\b/i.test(cleanNote)) {
			return cleanNote;
		}
	}
	const cleanExplained = Array.from(
		new Set(
			explained
				.map((e) => e.trim())
				.filter((e) => e.length > 0 && !isGenericOrPlaceholderFeedbackText(e)),
		),
	).slice(0, 2);
	if (cleanExplained.length > 0) {
		return `You correctly explained ${formatReadableList(cleanExplained)}.`;
	}
	if (cleanNote && !isGenericOrPlaceholderFeedbackText(cleanNote)) {
		return cleanNote;
	}
	return `You demonstrated clear technical understanding of ${title}.`;
}

const LOWERCASE_TITLE_WORDS = new Set([
	"a",
	"an",
	"and",
	"as",
	"at",
	"by",
	"for",
	"in",
	"of",
	"on",
	"or",
	"the",
	"to",
	"vs",
	"with",
]);

function toShortConceptTitle(rawPhrase: string, fallback: string): string {
	const cleaned = rawPhrase
		.replace(
			/^(?:missing|lacks?|no|without|fails?\s+to\s+(?:explain|define|specify|cover|handle|include|mention)|does\s+not\s+(?:explain|define|specify|cover|handle|include|mention)|didn't\s+(?:explain|define|specify|cover|handle|include|mention)|did\s+not\s+(?:explain|define|specify|cover|handle|include|mention)|relies\s+(?:solely\s+|only\s+)?on|ignores?|omits?|overlooks?)\s+/i,
			"",
		)
		.replace(/^(?:a|an|the|ad-hoc|proper|clear|systematic)\s+/i, "")
		.replace(/[.;:!?]+$/, "")
		.trim();

	if (!cleaned) {
		return fallback.trim().slice(0, 80);
	}

	const words = cleaned.split(/\s+/).slice(0, 5);
	const titled = words
		.map((word, idx) => {
			if (/^[A-Z0-9]{2,}$/.test(word) || /[A-Z].*[A-Z]/.test(word)) {
				return word;
			}
			const lower = word.toLowerCase();
			if (idx > 0 && LOWERCASE_TITLE_WORDS.has(lower)) {
				return lower;
			}
			return lower.charAt(0).toUpperCase() + lower.slice(1);
		})
		.join(" ")
		.replace(/\s+(?:and|or|of|for|in|with|to)$/i, "")
		.trim();

	return (titled || fallback.trim()).slice(0, 80);
}

function lowerFirstPreservingAcronym(text: string): string {
	const trimmed = text.trim();
	if (!trimmed) return "";
	if (/^[A-Z0-9]{2,}\b/.test(trimmed)) {
		return trimmed;
	}
	return trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
}

function ensureTerminalPeriod(sentence: string): string {
	const trimmed = sentence.trim().replace(/[;:,]+$/, "");
	if (!trimmed) return "";
	return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Converts a legacy rubric fragment (e.g. "Relies solely on ad-hoc manual inspection"
 * or "Missing systematic verification and scope definition") into a specific,
 * beginner-friendly concept title and grammatical "You ..." explanation.
 */
function buildLegacyConceptGapFromPhrase(
	rawPhrase: string,
	fallbackTopic: string,
): {
	title: string;
	detail: string;
	category:
		| "weak_concept"
		| "missing_knowledge"
		| "incorrect_understanding"
		| "practical_gap";
} | null {
	const phrase = rawPhrase.trim().replace(/[.;]+$/, "");
	if (
		!phrase ||
		isGenericOrPlaceholderFeedbackText(phrase) ||
		containsInternalEvaluationJargon(phrase)
	) {
		return null;
	}

	// Already a direct learner-facing sentence
	if (/^you\b|^your\b/i.test(phrase)) {
		return {
			title: toShortConceptTitle(phrase, fallbackTopic),
			detail: ensureTerminalPeriod(phrase),
			category: "weak_concept",
		};
	}

	const reliesMatch = /^relies\s+(solely\s+|only\s+)?on\s+(.+)$/i.exec(phrase);
	if (reliesMatch?.[2]) {
		const modifier = reliesMatch[1] ? "only " : "";
		const target = lowerFirstPreservingAcronym(reliesMatch[2]);
		const title = /\b(?:inspect|check|verif|validat|test)/i.test(target)
			? "Validating Results"
			: toShortConceptTitle(reliesMatch[2], fallbackTopic);
		return {
			title,
			detail: ensureTerminalPeriod(
				`You relied ${modifier}on ${target} without explaining a more systematic approach`,
			),
			category: "practical_gap",
		};
	}

	const missingMatch = /^(?:missing|lacks?|no|without)\s+(.+)$/i.exec(phrase);
	if (missingMatch?.[1]) {
		const rest = lowerFirstPreservingAcronym(missingMatch[1]);
		return {
			title: toShortConceptTitle(missingMatch[1], fallbackTopic),
			detail: ensureTerminalPeriod(`You didn't explain ${rest} in your answer`),
			category: "missing_knowledge",
		};
	}

	const failsMatch =
		/^(?:fails?\s+to|does\s+not|did\s+not|didn't)\s+(.+)$/i.exec(phrase);
	if (failsMatch?.[1]) {
		const rest = lowerFirstPreservingAcronym(failsMatch[1]);
		return {
			title: toShortConceptTitle(failsMatch[1], fallbackTopic),
			detail: ensureTerminalPeriod(`You didn't ${rest} in your answer`),
			category: "missing_knowledge",
		};
	}

	const confusesMatch = /^confuses?\s+(.+)$/i.exec(phrase);
	if (confusesMatch?.[1]) {
		const rest = lowerFirstPreservingAcronym(confusesMatch[1]);
		return {
			title: toShortConceptTitle(confusesMatch[1], fallbackTopic),
			detail: ensureTerminalPeriod(`You confused ${rest} in your explanation`),
			category: "incorrect_understanding",
		};
	}

	const assumesMatch = /^assumes?\s+(.+)$/i.exec(phrase);
	if (assumesMatch?.[1]) {
		const rest = lowerFirstPreservingAcronym(assumesMatch[1]);
		return {
			title: toShortConceptTitle(assumesMatch[1], fallbackTopic),
			detail: ensureTerminalPeriod(
				`You assumed ${rest} without addressing the underlying constraints`,
			),
			category: "incorrect_understanding",
		};
	}

	const ignoresMatch = /^(?:ignores?|omits?|overlooks?)\s+(.+)$/i.exec(phrase);
	if (ignoresMatch?.[1]) {
		const rest = lowerFirstPreservingAcronym(ignoresMatch[1]);
		return {
			title: toShortConceptTitle(ignoresMatch[1], fallbackTopic),
			detail: ensureTerminalPeriod(`You didn't address ${rest} in your answer`),
			category: "missing_knowledge",
		};
	}

	const lowerPhrase = lowerFirstPreservingAcronym(phrase);
	return {
		title: toShortConceptTitle(phrase, fallbackTopic),
		detail: ensureTerminalPeriod(
			`You didn't cover ${lowerPhrase} in your answer`,
		),
		category: "missing_knowledge",
	};
}

function dedupeFeedbackItems(
	items: readonly DiagnosticReportFeedbackItemJson[],
	options?: { byTitleOnly?: boolean; maxItems?: number },
): DiagnosticReportFeedbackItemJson[] {
	const byTitleOnly = options?.byTitleOnly ?? false;
	const maxItems = options?.maxItems ?? 5;
	const byKey = new Map<string, DiagnosticReportFeedbackItemJson>();
	for (const item of items) {
		const titleKey = normalizeTitleKey(item.title);
		const dedupeKey =
			!byTitleOnly && item.skillNodeId
				? `skill:${item.skillNodeId}`
				: `title:${titleKey}`;
		const existing = byKey.get(dedupeKey);
		if (!existing) {
			byKey.set(dedupeKey, {
				...item,
				title: item.title.trim(),
				detail: item.detail.trim(),
				questionNumbers: Array.from(new Set(item.questionNumbers)).sort(
					(a, b) => a - b,
				),
			});
		} else {
			existing.questionNumbers = Array.from(
				new Set([...existing.questionNumbers, ...item.questionNumbers]),
			).sort((a, b) => a - b);
		}
	}
	return Array.from(byKey.values()).slice(0, maxItems);
}

export interface SanitizeDiagnosticFindingsInput {
	answeredCount: number;
	questionFeedback: readonly DiagnosticQuestionFeedbackJson[];
	rawFindings: DiagnosticFindingJson | null | undefined;
	rawStrengthItems?: readonly DiagnosticReportFeedbackItemJson[] | null;
	rawSkillGapItems?: readonly DiagnosticReportFeedbackItemJson[] | null;
	priorities?: readonly DiagnosticPriorityJson[];
}

/**
 * Enforces evidence-backed, learner-friendly diagnostic feedback:
 * - Never fabricates strengths when answers lack demonstrated technical evidence.
 * - Strips generic praise and internal evaluation jargon (e.g. "Prompt Responsiveness").
 * - Excludes skipped/unassessed questions from strengths and skill gaps.
 * - Combines overlapping findings across multiple answers without repetition.
 * - Works identically across all Career Tracks and safely sanitizes legacy reports.
 */
export function sanitizeDiagnosticFindings(
	input: SanitizeDiagnosticFindingsInput,
): DiagnosticFindingJson {
	const assessedFeedback = input.questionFeedback.filter(
		(fb) => fb.status === "assessed",
	);
	const answeredNumberSet = new Set(
		assessedFeedback.map((fb) => fb.questionNumber),
	);
	const feedbackByNumber = new Map(
		assessedFeedback.map((fb) => [fb.questionNumber, fb]),
	);

	if (input.answeredCount <= 0 || assessedFeedback.length === 0) {
		return {
			strengths: {
				kind: "strengths",
				label: "Your strengths",
				headline: "No assessed strengths yet",
				detail:
					"No questions were answered, so no technical strengths were evaluated.",
				questionNumbers: [],
			},
			needsImprovement: {
				kind: "needs_improvement",
				label: "Needs improvement",
				headline: "No weakness ranking",
				detail:
					"Skipped questions remain unassessed and do not count against you.",
				questionNumbers: [],
			},
			missingConcept: {
				kind: "missing_concept",
				label: "Missing concept",
				headline: "No missing concepts inferred",
				detail:
					"No submitted responses were available to identify concept gaps.",
				questionNumbers: [],
			},
			communication: {
				kind: "communication",
				label: "Communication",
				headline: "No communication review",
				detail:
					"No written answers were submitted for observable communication review.",
				questionNumbers: [],
			},
			strengthItems: [],
			skillGapItems: [],
		};
	}

	const strongQuestions = assessedFeedback.filter(
		questionHasGenuineStrengthEvidence,
	);
	const weakQuestions = assessedFeedback.filter(questionHasGenuineGapEvidence);
	const strongQuestionNumbers = new Set(
		strongQuestions.map((fb) => fb.questionNumber),
	);
	const weakQuestionNumbers = new Set(
		weakQuestions.map((fb) => fb.questionNumber),
	);

	// 1. Validate & sanitize AI-generated strengthItems
	const candidateStrengths: DiagnosticReportFeedbackItemJson[] = [];
	const incomingStrengths =
		input.rawStrengthItems ?? input.rawFindings?.strengthItems ?? [];

	for (const item of incomingStrengths) {
		if (
			isGenericOrPlaceholderFeedbackText(item.title) ||
			isGenericOrPlaceholderFeedbackText(item.detail) ||
			containsInternalEvaluationJargon(item.title) ||
			containsInternalEvaluationJargon(item.detail)
		) {
			continue;
		}
		const rawNums = item.questionNumbers ?? [];
		const validNums = sanitizeQuestionNumbers(rawNums, answeredNumberSet);
		// If the AI cited question numbers and none of them were actually answered, drop it
		if (rawNums.length > 0 && validNums.length === 0) {
			continue;
		}
		const supportingNums =
			validNums.length > 0
				? validNums.filter((n) => strongQuestionNumbers.has(n))
				: strongQuestions
						.filter(
							(fb) =>
								(item.skillNodeId && fb.skillNodeId === item.skillNodeId) ||
								(item.areaId && fb.areaId === item.areaId),
						)
						.map((fb) => fb.questionNumber);

		// Strict evidence gate: do not keep a strength unless backed by real demonstrated technical evidence
		if (strongQuestions.length === 0) {
			continue;
		}
		if (
			(validNums.length > 0 || item.skillNodeId || item.areaId) &&
			supportingNums.length === 0
		) {
			continue;
		}

		candidateStrengths.push({
			title: item.title.trim().slice(0, 80),
			detail: item.detail.trim().slice(0, 320),
			skillNodeId: item.skillNodeId ?? null,
			areaId: item.areaId ?? null,
			questionNumbers:
				supportingNums.length > 0
					? supportingNums
					: validNums.length > 0
						? validNums
						: [],
		});
	}

	// Fallback synthesis from genuine strong questionFeedback when AI omitted strengthItems
	if (candidateStrengths.length === 0 && strongQuestions.length > 0) {
		const grouped = new Map<
			string,
			{
				title: string;
				skillNodeId: string | null;
				areaId: string;
				explained: string[];
				notes: string[];
				questionNumbers: number[];
			}
		>();
		for (const fb of strongQuestions) {
			const key = fb.skillNodeId ?? fb.areaId;
			const existing = grouped.get(key);
			if (existing) {
				existing.explained.push(...fb.correctlyExplained);
				if (fb.strengthNote) existing.notes.push(fb.strengthNote);
				existing.questionNumbers.push(fb.questionNumber);
			} else {
				grouped.set(key, {
					title: fb.topic.trim().slice(0, 80),
					skillNodeId: fb.skillNodeId,
					areaId: fb.areaId,
					explained: [...fb.correctlyExplained],
					notes: fb.strengthNote ? [fb.strengthNote] : [],
					questionNumbers: [fb.questionNumber],
				});
			}
		}
		for (const bucket of grouped.values()) {
			candidateStrengths.push({
				title: bucket.title,
				detail: formatLearnerStrengthDetail(
					bucket.title,
					bucket.explained,
					bucket.notes[0],
				),
				skillNodeId: bucket.skillNodeId,
				areaId: bucket.areaId,
				questionNumbers: bucket.questionNumbers,
			});
		}
	}

	const strengthItems = dedupeFeedbackItems(candidateStrengths);

	// 2. Validate & sanitize AI-generated skillGapItems
	const candidateGaps: DiagnosticReportFeedbackItemJson[] = [];
	const incomingGaps =
		input.rawSkillGapItems ?? input.rawFindings?.skillGapItems ?? [];

	for (const item of incomingGaps) {
		if (
			isGenericOrPlaceholderFeedbackText(item.title) ||
			isGenericOrPlaceholderFeedbackText(item.detail) ||
			containsInternalEvaluationJargon(item.title) ||
			containsInternalEvaluationJargon(item.detail)
		) {
			continue;
		}
		const rawNums = item.questionNumbers ?? [];
		const validNums = sanitizeQuestionNumbers(rawNums, answeredNumberSet);
		// If the AI cited question numbers and none of them were actually answered, drop it
		if (rawNums.length > 0 && validNums.length === 0) {
			continue;
		}
		const supportingNums =
			validNums.length > 0
				? validNums.filter((n) => weakQuestionNumbers.has(n))
				: weakQuestions
						.filter(
							(fb) =>
								(item.skillNodeId && fb.skillNodeId === item.skillNodeId) ||
								(item.areaId && fb.areaId === item.areaId),
						)
						.map((fb) => fb.questionNumber);

		if (weakQuestions.length === 0) {
			continue;
		}
		if (
			(validNums.length > 0 || item.skillNodeId || item.areaId) &&
			supportingNums.length === 0
		) {
			continue;
		}

		candidateGaps.push({
			title: item.title.trim().slice(0, 80),
			detail: item.detail.trim().slice(0, 320),
			category: item.category ?? "weak_concept",
			skillNodeId: item.skillNodeId ?? null,
			areaId: item.areaId ?? null,
			questionNumbers:
				supportingNums.length > 0
					? supportingNums
					: validNums.length > 0
						? validNums
						: [],
		});
	}

	// Fallback synthesis for legacy reports (without persisted skillGapItems):
	// split weak question feedback into distinct, grammatical, concept-level gaps
	if (candidateGaps.length === 0 && weakQuestions.length > 0) {
		const sortedWeak = [...weakQuestions].sort((a, b) => {
			const scoreA = a.score ?? 50;
			const scoreB = b.score ?? 50;
			if (scoreA !== scoreB) return scoreA - scoreB;
			return a.questionNumber - b.questionNumber;
		});

		for (const fb of sortedWeak) {
			const rawPhrases = fb.missingOrIncorrect.flatMap((entry) =>
				entry
					.split(/\s*;\s*/)
					.map((part) => part.trim())
					.filter(Boolean),
			);

			let addedForQuestion = 0;
			for (const phrase of rawPhrases) {
				const parsed = buildLegacyConceptGapFromPhrase(phrase, fb.topic);
				if (!parsed) continue;
				candidateGaps.push({
					title: parsed.title,
					detail: parsed.detail,
					category:
						(fb.score ?? 50) === 0 && parsed.category === "missing_knowledge"
							? "incorrect_understanding"
							: parsed.category,
					skillNodeId: fb.skillNodeId,
					areaId: fb.areaId,
					questionNumbers: [fb.questionNumber],
				});
				addedForQuestion += 1;
			}

			if (addedForQuestion === 0) {
				const cleanNote = fb.improvementNote?.trim();
				const detail =
					cleanNote &&
					!isGenericOrPlaceholderFeedbackText(cleanNote) &&
					!containsInternalEvaluationJargon(cleanNote) &&
					/^you\b|^your\b/i.test(cleanNote)
						? ensureTerminalPeriod(cleanNote)
						: `You didn't provide enough technical detail to show clear understanding of ${toShortConceptTitle(fb.topic, fb.topic)}.`;
				candidateGaps.push({
					title: toShortConceptTitle(fb.topic, fb.topic),
					detail,
					category:
						(fb.score ?? 50) === 0 ? "incorrect_understanding" : "weak_concept",
					skillNodeId: fb.skillNodeId,
					areaId: fb.areaId,
					questionNumbers: [fb.questionNumber],
				});
			}
		}
	}

	// Deduplicate skill gaps by concept title so a single weak answer/skill can
	// surface multiple distinct concept-level gaps while combining true duplicates
	const skillGapItems = dedupeFeedbackItems(candidateGaps, {
		byTitleOnly: true,
		maxItems: 10,
	});

	// 3. Align legacy 4-bucket findings cleanly so existing API consumers stay consistent
	const firstStrength = strengthItems[0];
	const firstGap = skillGapItems[0];

	const rawComm = input.rawFindings?.communication;
	const commNums = sanitizeQuestionNumbers(
		rawComm?.questionNumbers,
		answeredNumberSet,
	);
	const questionCommNotes = assessedFeedback.filter(
		(fb) =>
			fb.communicationNote &&
			!isGenericOrPlaceholderFeedbackText(fb.communicationNote) &&
			!containsInternalEvaluationJargon(fb.communicationNote),
	);
	const validRawComm =
		rawComm &&
		!isGenericOrPlaceholderFeedbackText(rawComm.headline) &&
		!isGenericOrPlaceholderFeedbackText(rawComm.detail) &&
		!containsInternalEvaluationJargon(rawComm.detail);

	const communicationFinding = validRawComm
		? {
				kind: "communication" as const,
				label: "Communication",
				headline: rawComm.headline.trim(),
				detail: rawComm.detail.trim(),
				questionNumbers:
					commNums.length > 0
						? commNums
						: questionCommNotes.map((fb) => fb.questionNumber),
			}
		: questionCommNotes.length > 0
			? {
					kind: "communication" as const,
					label: "Communication",
					headline: "Written explanation clarity",
					detail: questionCommNotes[0]?.communicationNote ?? "",
					questionNumbers: questionCommNotes.map((fb) => fb.questionNumber),
				}
			: {
					kind: "communication" as const,
					label: "Communication",
					headline: "No communication review",
					detail:
						"There was not enough written detail to review technical communication.",
					questionNumbers: [],
				};

	// Ensure every question number referenced in legacy findings is strictly assessed
	const allStrengthNums = Array.from(
		new Set(strengthItems.flatMap((item) => item.questionNumbers)),
	).sort((a, b) => a - b);
	const allGapNums = Array.from(
		new Set(skillGapItems.flatMap((item) => item.questionNumbers)),
	).sort((a, b) => a - b);

	const missingConceptItems = skillGapItems.filter(
		(item) =>
			item.category === "missing_knowledge" ||
			item.questionNumbers.some(
				(num) =>
					(feedbackByNumber.get(num)?.missingOrIncorrect.length ?? 0) > 0,
			),
	);
	const firstMissing = missingConceptItems[0] ?? firstGap;

	return {
		strengths: firstStrength
			? {
					kind: "strengths",
					label: "Your strengths",
					headline: firstStrength.title,
					detail: firstStrength.detail,
					questionNumbers: allStrengthNums,
				}
			: {
					kind: "strengths",
					label: "Your strengths",
					headline: "No assessed strengths yet",
					detail:
						"Your submitted answers did not yet show enough technical evidence of a clear strength.",
					questionNumbers: [],
				},
		needsImprovement: firstGap
			? {
					kind: "needs_improvement",
					label: "Needs improvement",
					headline: firstGap.title,
					detail: firstGap.detail,
					questionNumbers: allGapNums,
				}
			: {
					kind: "needs_improvement",
					label: "Needs improvement",
					headline: "No major gaps identified",
					detail: "Your assessed answers met baseline proficiency.",
					questionNumbers: [],
				},
		missingConcept: firstMissing
			? {
					kind: "missing_concept",
					label: "Missing concept",
					headline: firstMissing.title,
					detail: firstMissing.detail,
					questionNumbers: firstMissing.questionNumbers,
				}
			: {
					kind: "missing_concept",
					label: "Missing concept",
					headline: "No missing concepts inferred",
					detail:
						"No major missing concepts were observed in your submitted answers.",
					questionNumbers: [],
				},
		communication: communicationFinding,
		strengthItems,
		skillGapItems,
	};
}
