import type {
	RoleKnowledgeChunk,
	SkillNode,
} from "../../db/schema/career-track.js";
import type { DiagnosticQuestionFeedbackJson } from "../../db/schema/diagnose.js";
import {
	containsInternalEvaluationJargon,
	isGenericOrPlaceholderFeedbackText,
	sanitizeQuestionFeedbackNotes,
} from "./diagnose-feedback.helper.js";

export type DiagnosticSkillAssessmentStatus =
	| "assessed"
	| "skipped"
	| "outside_test_coverage"
	| "insufficient_evidence";

export type DiagnosticInitialProficiency =
	| "not_assessed"
	| "needs_improvement"
	| "developing"
	| "proficient";

const GENERIC_TRAILING_CLAUSE_PATTERNS: readonly RegExp[] = [
	/^engineering\s+lifecycle$/i,
	/^classical\s+algorithms$/i,
	/^alternative\s+(?:frameworks|datastores)$/i,
	/^modular\s+application\s+design$/i,
	/^professional\s+(?:communication|practice|ethics)$/i,
	/^engineering\s+judgment$/i,
	/^system\s+troubleshooting$/i,
	/^operational\s+(?:reliability|automation)$/i,
	/^reproducible\s+pipelines$/i,
	/^applied\s+generative\s+ai$/i,
	/^query\s+fundamentals$/i,
	/^shared\s+responsibility$/i,
	/^client-side\s+application\s+engineering$/i,
	/^end-to-end\s+integration$/i,
	/^defensive\s+architecture$/i,
	/^threat\s+intelligence$/i,
	/^business\s+trade-offs$/i,
	/^portfolio\s+and\s+ethics$/i,
	/^sustainability$/i,
	/^workload\s+orchestration$/i,
	/^supply-chain\s+security$/i,
	/^configuration\s+management$/i,
	/^analytical\s+automation$/i,
	/^report\s+delivery$/i,
	/^feature\s+engineering$/i,
	/^data\s+protection$/i,
	/^disaster\s+recovery$/i,
];

const PROPER_TECH_TERM_REGEX =
	/^(?:[A-Z0-9]{2,}|[A-Z][a-z]+[A-Z][A-Za-z0-9]*|[a-z]+[A-Z][A-Za-z0-9]*|Python|React|Next\.js|Node\.js|Express(?:\.js)?|Django|Spring|Angular|Vue(?:\.js)?|Svelte|Flutter|Kotlin|Swift|Rust|Ruby|Java|Scala|Redis|Docker|Kubernetes|Terraform|Ansible|Git(?:Hub|Lab|Ops)?|Linux|Windows|macOS|Bash|Playwright|Selenium|Figma|Excel|Pandas|Drizzle|Prisma|Prometheus|CloudTrail|Flexbox|Azure|Google\s+Cloud|Power\s*BI|NestJS|Kafka|Nginx|Linux)\b/;

const ACTION_VERB_PREFIX_REGEX =
	/^(?:adopt|analyze|apply|assess|automate|build|choose|collect|communicate|compare|configure|connect|create|debug|define|deliver|deploy|design|develop|diagnose|document|enforce|estimate|evaluate|explain|explore|extract|frame|handle|identify|implement|integrate|interpret|inventory|investigate|learn|maintain|manage|measure|model|monitor|observe|operate|organize|package|perform|plan|practice|prepare|preserve|prevent|prioritize|produce|profile|protect|prove|provision|recognize|report|reproduce|resolve|review|select|specify|summarize|test|trace|train|translate|troubleshoot|understand|use|validate|verify|work|write)\b/i;

export function unescapeMarkdownText(raw: string | null | undefined): string {
	if (!raw) return "";
	return raw
		.replace(/\\+([\\`*_{}[\]()#+\-.!|:<>'&])/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
}

function ensureTerminalPeriod(sentence: string): string {
	const trimmed = sentence.trim().replace(/[;:,]+$/, "");
	if (!trimmed) return "";
	return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function capitalizeSentenceStart(text: string): string {
	const trimmed = text.trim();
	if (!trimmed) return "";
	if (PROPER_TECH_TERM_REGEX.test(trimmed)) {
		return trimmed;
	}
	return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function lowerFirstPreservingAcronym(text: string): string {
	const trimmed = text.trim();
	if (!trimmed) return "";
	if (PROPER_TECH_TERM_REGEX.test(trimmed)) {
		return trimmed;
	}
	return trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
}

function formatReadableList(items: readonly string[]): string {
	const clean = items.map((item) => item.trim()).filter(Boolean);
	if (clean.length === 0) return "";
	if (clean.length === 1) return clean[0] ?? "";
	if (clean.length === 2) return `${clean[0]} and ${clean[1]}`;
	return `${clean.slice(0, -1).join(", ")}, and ${clean[clean.length - 1]}`;
}

/**
 * Diagnostic-only evidence can never award Mastered status.
 */
export function clampDiagnosticProficiency(
	proficiency:
		| "not_assessed"
		| "needs_improvement"
		| "developing"
		| "proficient"
		| "mastered",
): DiagnosticInitialProficiency {
	if (proficiency === "mastered") {
		return "proficient";
	}
	return proficiency;
}

/**
 * Produces a concise, readable display label for any curriculum skill area
 * without mutating underlying curriculum identifiers (`id`, `slug`, `areaId`, `title`).
 */
export function formatConciseSkillDisplayName(rawTitle: string): string {
	const cleaned = unescapeMarkdownText(rawTitle);
	if (!cleaned) return "";

	// Replace a single trailing " and " with " & " for crispness when already short
	const compactAnd = cleaned.includes("&")
		? cleaned
		: cleaned.replace(/\s+and\s+/i, " & ");

	if (compactAnd.length <= 36) {
		return compactAnd;
	}

	const clauses = cleaned
		.split(/\s*,\s*|\s+and\s+/i)
		.map((part) => part.trim())
		.filter(Boolean);

	if (clauses.length <= 1) {
		return compactAnd;
	}

	// Trim trailing generic boilerplate clauses while preserving at least one meaningful clause
	const trimmedClauses = [...clauses];
	while (trimmedClauses.length > 1) {
		const last = trimmedClauses[trimmedClauses.length - 1];
		if (
			last &&
			GENERIC_TRAILING_CLAUSE_PATTERNS.some((pattern) => pattern.test(last))
		) {
			trimmedClauses.pop();
		} else {
			break;
		}
	}

	const first = trimmedClauses[0] ?? clauses[0] ?? cleaned;
	if (trimmedClauses.length === 1) {
		if (first.length >= 10) {
			return first;
		}
		// Short primary term like "React" or "Git" — pair with a trimmed second clause
		const second = clauses[1];
		if (second) {
			const shortenedSecond = second
				.replace(/\bApplication\s+/i, "")
				.replace(/\bOperational\s+/i, "")
				.replace(/\bWorkload\s+/i, "")
				.replace(/\bSystem\s+/i, "")
				.trim();
			return `${first} & ${shortenedSecond}`;
		}
		return first;
	}

	const joinClauses = (parts: readonly string[]): string => {
		if (parts.length === 0) return cleaned;
		if (parts.length === 1) return parts[0] ?? cleaned;
		const head = parts.slice(0, -1).join(", ");
		const tail = parts[parts.length - 1] ?? "";
		return head.includes("&") || tail.includes("&")
			? `${head} and ${tail}`
			: `${head} & ${tail}`;
	};

	const fullTrimmed = joinClauses(trimmedClauses);
	if (fullTrimmed.length <= 38) {
		return fullTrimmed;
	}

	if (trimmedClauses.length >= 3) {
		const firstThree = joinClauses(trimmedClauses.slice(0, 3));
		if (firstThree.length <= 36) {
			return firstThree;
		}
	}

	// Avoid leaving a dangling hyphenated modifier like "Human-Centered" without its noun
	const secondClause = trimmedClauses[1] ?? "";
	if (/(?:Centered|Driven|Based|Oriented|First)$/i.test(secondClause)) {
		const lastClause = trimmedClauses[trimmedClauses.length - 1] ?? "";
		if (lastClause && lastClause !== secondClause) {
			const merged = joinClauses([first, lastClause]);
			if (merged.length <= 38) {
				return merged;
			}
		}
	}

	const firstTwo = joinClauses(trimmedClauses.slice(0, 2));
	if (firstTwo.length <= 38) {
		return firstTwo;
	}

	const firstAndLast = joinClauses([
		first,
		trimmedClauses[trimmedClauses.length - 1] ?? "",
	]);
	if (firstAndLast.length <= 38) {
		return firstAndLast;
	}

	return first.length >= 10 ? first : firstTwo;
}

/**
 * Guarantees unique display names across all skills in a Career Track:
 * if two distinct skills condense to the same label, fall back to their full unescaped titles.
 */
export function buildUniqueSkillDisplayNames(
	rawTitles: readonly string[],
): string[] {
	const candidates = rawTitles.map((title) =>
		formatConciseSkillDisplayName(title),
	);
	const counts = new Map<string, number>();
	for (const candidate of candidates) {
		const key = candidate.toLowerCase();
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}

	return candidates.map((candidate, idx) => {
		if ((counts.get(candidate.toLowerCase()) ?? 0) > 1) {
			return unescapeMarkdownText(rawTitles[idx] ?? candidate);
		}
		return candidate;
	});
}

export interface ParsedSkillRkpContext {
	responsibilityDescription: string | null;
	observableResponsibility: string | null;
	workDomains: string[];
	proficiencyBeginner: string | null;
	proficiencyIntermediate: string | null;
}

function splitTopicCsv(raw: string): string[] {
	return unescapeMarkdownText(raw)
		.replace(/\.$/, "")
		.split(/\s*,\s*|\s*;\s*/)
		.map((item) => item.trim().replace(/^and\s+/i, ""))
		.filter((item) => item.length >= 2);
}

/**
 * Extracts per-skill responsibility, work-domain, and beginner/intermediate
 * proficiency sentences from Role Knowledge Pack chunks (`responsibilities` and
 * `proficiency_expectation`).
 */
export function parseRkpSkillContextMap(
	chunks: readonly Pick<
		RoleKnowledgeChunk,
		"sectionType" | "skillCode" | "skillNodeId" | "content"
	>[],
): {
	bySkillCode: Map<string, ParsedSkillRkpContext>;
	bySkillNodeId: Map<string, ParsedSkillRkpContext>;
} {
	const bySkillCode = new Map<string, ParsedSkillRkpContext>();
	const bySkillNodeId = new Map<string, ParsedSkillRkpContext>();

	const getOrCreateByCode = (code: string): ParsedSkillRkpContext => {
		const key = code.toUpperCase();
		let entry = bySkillCode.get(key);
		if (!entry) {
			entry = {
				responsibilityDescription: null,
				observableResponsibility: null,
				workDomains: [],
				proficiencyBeginner: null,
				proficiencyIntermediate: null,
			};
			bySkillCode.set(key, entry);
		}
		return entry;
	};

	for (const chunk of chunks) {
		const content = unescapeMarkdownText(chunk.content);
		if (!content) continue;

		if (chunk.sectionType === "responsibilities") {
			// Handles multi-line or single-paragraph `S01 Title: ... S02 Title: ...` chunks
			const segmentMatches = content.matchAll(
				/(S\d{1,2})\s+([^:]{2,140}):\s*([\s\S]*?)(?=(?:\s+S\d{1,2}\s+[A-Z])|$)/g,
			);
			for (const match of segmentMatches) {
				const code = match[1]?.trim();
				const body = match[3]?.trim();
				if (!code || !body) continue;
				const entry = getOrCreateByCode(code);

				let descPart = body;
				const workDomainsMatch = /\bWork\s+domains?:\s*([^.]+)\.?/i.exec(body);
				if (workDomainsMatch?.[1]) {
					entry.workDomains = splitTopicCsv(workDomainsMatch[1]);
					descPart = descPart.slice(0, workDomainsMatch.index).trim();
				}

				const obsMatch = /\bObservable\s+responsibility:\s*(.+)$/i.exec(
					descPart,
				);
				if (obsMatch?.[1]) {
					entry.observableResponsibility = obsMatch[1].trim();
					descPart = descPart.slice(0, obsMatch.index).trim();
				}

				if (descPart) {
					entry.responsibilityDescription = descPart;
				}
			}
		} else if (chunk.sectionType === "proficiency_expectation") {
			const code = chunk.skillCode?.trim().toUpperCase() ?? null;
			const entry = code
				? getOrCreateByCode(code)
				: {
						responsibilityDescription: null,
						observableResponsibility: null,
						workDomains: [],
						proficiencyBeginner: null,
						proficiencyIntermediate: null,
					};

			const beginnerMatch =
				/\bBeginner\s*(?:—|:|-)\s*([\s\S]+?)(?=\s+Intermediate\b|\s+Advanced\b|$)/i.exec(
					content,
				);
			if (beginnerMatch?.[1]) {
				entry.proficiencyBeginner = beginnerMatch[1].trim();
			}

			const intermediateMatch =
				/\bIntermediate\s*(?:—|:|-)\s*([\s\S]+?)(?=\s+Advanced\b|$)/i.exec(
					content,
				);
			if (intermediateMatch?.[1]) {
				entry.proficiencyIntermediate = intermediateMatch[1].trim();
			}

			if (chunk.skillNodeId && !bySkillNodeId.has(chunk.skillNodeId)) {
				bySkillNodeId.set(chunk.skillNodeId, entry);
			}
		}
	}

	return { bySkillCode, bySkillNodeId };
}

export function extractSkillCodeFromSlug(
	slug: string | null | undefined,
): string | null {
	if (!slug) return null;
	const match = /^(s\d{1,2})(?:-|$)/i.exec(slug.trim());
	return match?.[1] ? match[1].toUpperCase() : null;
}

function isKeywordListText(text: string): boolean {
	const cleaned = text.trim();
	if (!cleaned) return false;
	const commaCount = (cleaned.match(/,/g) ?? []).length;
	if (commaCount < 3) return false;
	return !ACTION_VERB_PREFIX_REGEX.test(cleaned);
}

function condenseConceptToKeyTopic(rawName: string): string {
	const cleaned = unescapeMarkdownText(rawName)
		.replace(/\s*—\s*Core Chapter$/i, "")
		.replace(/\s*:\s*.*$/, "")
		.trim();
	if (!cleaned) return "";
	// Avoid embedding internal commas inside a single key-topic chip (splits awkwardly in CSV display)
	const withoutInternalComma = cleaned.includes(",")
		? (cleaned.split(",")[0]?.trim() ?? cleaned)
		: cleaned;
	if (withoutInternalComma.length <= 32) {
		return withoutInternalComma;
	}
	const firstPart = withoutInternalComma.split(
		/\s+and\s+|\s+versus\s+|\s+vs\.?\s+/i,
	)[0];
	if (firstPart && firstPart.trim().length >= 5) {
		return firstPart.trim();
	}
	return withoutInternalComma.slice(0, 32).trim();
}

function formatKeyTopicLabel(raw: string, isFirst: boolean): string {
	const cleaned = unescapeMarkdownText(raw)
		.replace(/^(?:and|or)\s+/i, "")
		.replace(/[.;:]+$/, "")
		.trim();
	if (!cleaned) return "";
	if (isFirst) {
		return capitalizeSentenceStart(cleaned);
	}
	if (PROPER_TECH_TERM_REGEX.test(cleaned)) {
		return cleaned;
	}
	return lowerFirstPreservingAcronym(cleaned);
}

/**
 * Derives a concise, beginner-friendly 1-sentence skill description and 3–5 scannable
 * key topics from curriculum `skill_nodes`, `assessmentAreas`, and Role Knowledge Pack chunks.
 */
export function buildSkillDescriptionAndTopics(params: {
	displayName: string;
	rawTitle: string;
	skillDescription: string | null | undefined;
	areaDescription: string | null | undefined;
	rkpContext: ParsedSkillRkpContext | null | undefined;
	topics: readonly Pick<SkillNode, "name" | "sortOrder">[];
	concepts: readonly Pick<SkillNode, "name" | "isMustHave" | "sortOrder">[];
}): {
	description: string;
	keyTopics: string[];
} {
	const {
		displayName,
		rawTitle,
		skillDescription,
		areaDescription,
		rkpContext,
		topics,
		concepts,
	} = params;

	const rawDesc = unescapeMarkdownText(
		skillDescription?.trim() || areaDescription?.trim() || "",
	);

	let descriptionCandidate = rawDesc;
	let embeddedWorkDomains: string[] = [];

	const workDomainsMatch = /\bWork\s+domains?:\s*([\s\S]+)$/i.exec(rawDesc);
	if (workDomainsMatch?.[1]) {
		embeddedWorkDomains = splitTopicCsv(workDomainsMatch[1]);
		descriptionCandidate = rawDesc.slice(0, workDomainsMatch.index).trim();
	}

	let keywordListTopics: string[] = [];
	if (isKeywordListText(descriptionCandidate)) {
		keywordListTopics = splitTopicCsv(descriptionCandidate);
		descriptionCandidate = "";
	}

	// Fall back to RKP responsibility / proficiency expectations if description was missing or purely a keyword list
	if (!descriptionCandidate && rkpContext) {
		const rkpDesc = rkpContext.responsibilityDescription
			? unescapeMarkdownText(rkpContext.responsibilityDescription)
			: "";
		if (rkpDesc && !isKeywordListText(rkpDesc)) {
			descriptionCandidate = rkpDesc;
		} else if (rkpContext.observableResponsibility) {
			descriptionCandidate = unescapeMarkdownText(
				rkpContext.observableResponsibility,
			);
		} else if (rkpContext.proficiencyBeginner) {
			descriptionCandidate = unescapeMarkdownText(
				rkpContext.proficiencyBeginner,
			);
		} else if (rkpContext.proficiencyIntermediate) {
			descriptionCandidate = unescapeMarkdownText(
				rkpContext.proficiencyIntermediate,
			);
		}
	}

	if (!descriptionCandidate) {
		descriptionCandidate = `Learn core concepts and practical workflows in ${lowerFirstPreservingAcronym(displayName)}.`;
	}

	const description = ensureTerminalPeriod(
		capitalizeSentenceStart(descriptionCandidate.slice(0, 180)),
	);

	// Assemble 3-5 concise key topics from the richest available curriculum/RKP source
	const rawTopicCandidates: string[] = [];

	if (embeddedWorkDomains.length > 0) {
		rawTopicCandidates.push(...embeddedWorkDomains);
	} else if (rkpContext && rkpContext.workDomains.length > 0) {
		rawTopicCandidates.push(...rkpContext.workDomains);
	} else if (keywordListTopics.length > 0) {
		rawTopicCandidates.push(...keywordListTopics);
	}

	const sortedConcepts = [...concepts].sort(
		(a, b) =>
			Number(b.isMustHave) - Number(a.isMustHave) || a.sortOrder - b.sortOrder,
	);
	for (const concept of sortedConcepts) {
		const condensed = condenseConceptToKeyTopic(concept.name);
		if (condensed) {
			rawTopicCandidates.push(condensed);
		}
	}

	const sortedTopics = [...topics].sort((a, b) => a.sortOrder - b.sortOrder);
	for (const topic of sortedTopics) {
		if (/—\s*Core Chapter$/i.test(topic.name)) {
			continue;
		}
		const condensed = condenseConceptToKeyTopic(topic.name);
		if (condensed) {
			rawTopicCandidates.push(condensed);
		}
	}

	const normalizedTitleKeys = new Set([
		displayName.trim().toLowerCase(),
		unescapeMarkdownText(rawTitle).trim().toLowerCase(),
	]);

	const seenKeys = new Set<string>();
	const keyTopics: string[] = [];
	let totalChars = 0;

	for (const rawCandidate of rawTopicCandidates) {
		if (keyTopics.length >= 5) break;
		const cleaned = unescapeMarkdownText(rawCandidate)
			.replace(/\.$/, "")
			.trim();
		if (!cleaned || cleaned.length < 2) continue;
		const key = cleaned.toLowerCase();
		if (seenKeys.has(key) || normalizedTitleKeys.has(key)) continue;

		const formatted = formatKeyTopicLabel(cleaned, keyTopics.length === 0);
		if (!formatted) continue;
		if (keyTopics.length >= 3 && totalChars + formatted.length > 105) {
			break;
		}

		seenKeys.add(key);
		keyTopics.push(formatted);
		totalChars += formatted.length + 2;
	}

	return {
		description,
		keyTopics,
	};
}

/**
 * Authoritatively distinguishes assessed skills from the 3 unassessed causes:
 * - `outside_test_coverage`: curriculum skill had no questions in the initial Skill Test
 * - `skipped`: test covered the skill, and learner skipped all questions for it
 * - `insufficient_evidence`: learner answered question(s), yet no evaluation/estimate exists
 */
export function resolveSkillMapAssessmentStatus(params: {
	proficiency:
		| "not_assessed"
		| "needs_improvement"
		| "developing"
		| "proficient"
		| "mastered";
	estimate: number | null;
	questionNumbers: readonly number[];
	answeredQuestionNumbers: readonly number[];
}): DiagnosticSkillAssessmentStatus {
	const { proficiency, estimate, questionNumbers, answeredQuestionNumbers } =
		params;

	if (
		proficiency !== "not_assessed" &&
		estimate !== null &&
		answeredQuestionNumbers.length > 0
	) {
		return "assessed";
	}

	if (questionNumbers.length === 0) {
		return "outside_test_coverage";
	}

	if (answeredQuestionNumbers.length === 0) {
		return "skipped";
	}

	return "insufficient_evidence";
}

export function buildUnassessedReasonCopy(params: {
	assessmentStatus: DiagnosticSkillAssessmentStatus;
	questionNumbers: readonly number[];
	answeredQuestionNumbers: readonly number[];
	unassessedQuestionNumbers: readonly number[];
}): string | null {
	const {
		assessmentStatus,
		questionNumbers,
		answeredQuestionNumbers,
		unassessedQuestionNumbers,
	} = params;

	switch (assessmentStatus) {
		case "assessed":
			return null;
		case "outside_test_coverage":
			return "This area wasn't covered in your initial Skill Test.";
		case "skipped": {
			const count =
				unassessedQuestionNumbers.length > 0
					? unassessedQuestionNumbers.length
					: questionNumbers.length;
			return count === 1
				? "You skipped the question for this area."
				: `You skipped all ${count} questions for this area.`;
		}
		case "insufficient_evidence": {
			const count = answeredQuestionNumbers.length;
			return count <= 1
				? "Your answer didn't provide enough assessment evidence to estimate a level yet."
				: "Your answers didn't provide enough assessment evidence to estimate a level yet.";
		}
	}
}

function phraseMissingItemAsLearnerAction(rawPhrase: string): string | null {
	const phrase = unescapeMarkdownText(rawPhrase).replace(/[.;]+$/, "");
	if (
		!phrase ||
		isGenericOrPlaceholderFeedbackText(phrase) ||
		containsInternalEvaluationJargon(phrase)
	) {
		return null;
	}
	if (/^you\b|^your\b/i.test(phrase)) {
		return phrase;
	}

	const reliesMatch = /^relies\s+(solely\s+|only\s+)?on\s+(.+)$/i.exec(phrase);
	if (reliesMatch?.[2]) {
		const modifier = reliesMatch[1] ? "only " : "";
		return `relied ${modifier}on ${lowerFirstPreservingAcronym(reliesMatch[2])}`;
	}

	const missingMatch = /^(?:missing|lacks?|no|without)\s+(.+)$/i.exec(phrase);
	if (missingMatch?.[1]) {
		return `didn't cover ${lowerFirstPreservingAcronym(missingMatch[1])}`;
	}

	const failsMatch =
		/^(?:fails?\s+to|does\s+not|did\s+not|didn't)\s+(.+)$/i.exec(phrase);
	if (failsMatch?.[1]) {
		return `didn't ${lowerFirstPreservingAcronym(failsMatch[1])}`;
	}

	const confusesMatch = /^confuses?\s+(.+)$/i.exec(phrase);
	if (confusesMatch?.[1]) {
		return `confused ${lowerFirstPreservingAcronym(confusesMatch[1])}`;
	}

	const ignoresMatch = /^(?:ignores?|omits?|overlooks?)\s+(.+)$/i.exec(phrase);
	if (ignoresMatch?.[1]) {
		return `didn't address ${lowerFirstPreservingAcronym(ignoresMatch[1])}`;
	}

	return `didn't cover ${lowerFirstPreservingAcronym(phrase)}`;
}

/**
 * Builds concise, personalized learner-facing feedback ("Your result") strictly from
 * actual persisted assessment evidence (`questionFeedback`) for an assessed skill area.
 * Returns `null` for any unassessed skill area.
 */
export function buildSkillAreaFeedback(params: {
	assessmentStatus: DiagnosticSkillAssessmentStatus;
	proficiency: DiagnosticInitialProficiency;
	questionFeedback: readonly DiagnosticQuestionFeedbackJson[];
}): string | null {
	const { assessmentStatus, proficiency, questionFeedback } = params;
	if (assessmentStatus !== "assessed") {
		return null;
	}

	const sanitized = sanitizeQuestionFeedbackNotes(
		questionFeedback.filter((fb) => fb.status === "assessed"),
	);

	const strengthNotes: string[] = [];
	const improvementNotes: string[] = [];
	const explainedPoints: string[] = [];
	const missingPoints: string[] = [];

	for (const fb of sanitized) {
		if (fb.strengthNote?.trim()) {
			strengthNotes.push(unescapeMarkdownText(fb.strengthNote));
		}
		if (fb.improvementNote?.trim()) {
			improvementNotes.push(unescapeMarkdownText(fb.improvementNote));
		}
		for (const item of fb.correctlyExplained) {
			const clean = unescapeMarkdownText(item);
			if (clean && !isGenericOrPlaceholderFeedbackText(clean)) {
				explainedPoints.push(clean);
			}
		}
		for (const item of fb.missingOrIncorrect) {
			const clean = unescapeMarkdownText(item);
			if (clean && !isGenericOrPlaceholderFeedbackText(clean)) {
				missingPoints.push(clean);
			}
		}
	}

	const uniqueExplained = Array.from(new Set(explainedPoints)).slice(0, 2);
	const uniqueMissing = Array.from(new Set(missingPoints)).slice(0, 2);

	const directLearnerNote = (notes: readonly string[]): string | null =>
		notes.find((note) => /^you\b|^your\b/i.test(note)) ?? null;

	if (proficiency === "proficient") {
		const directStrength = directLearnerNote(strengthNotes);
		if (directStrength) {
			return ensureTerminalPeriod(directStrength.slice(0, 240));
		}
		if (uniqueExplained.length > 0) {
			return ensureTerminalPeriod(
				`You clearly explained ${formatReadableList(uniqueExplained.map(lowerFirstPreservingAcronym))}`,
			);
		}
		if (strengthNotes[0]) {
			return ensureTerminalPeriod(strengthNotes[0].slice(0, 240));
		}
		return "Your answer showed solid foundational understanding in this area.";
	}

	// Developing or Needs improvement: prioritize concrete learner-facing gap evidence
	const directImprovement = directLearnerNote(improvementNotes);
	if (directImprovement) {
		if (proficiency === "developing" && uniqueExplained.length > 0) {
			const firstStrength = lowerFirstPreservingAcronym(
				uniqueExplained[0] ?? "",
			);
			if (
				firstStrength &&
				!directImprovement.toLowerCase().includes(firstStrength.toLowerCase())
			) {
				return ensureTerminalPeriod(
					`You explained ${firstStrength}. ${directImprovement}`.slice(0, 240),
				);
			}
		}
		return ensureTerminalPeriod(directImprovement.slice(0, 240));
	}

	// Synthesize natural second-person feedback from actual missingOrIncorrect evidence
	const phrasedGaps = uniqueMissing
		.map(phraseMissingItemAsLearnerAction)
		.filter((item): item is string => item !== null);

	if (phrasedGaps.length > 0) {
		const gapClause =
			phrasedGaps.length === 1
				? `You ${phrasedGaps[0]}`
				: `You ${phrasedGaps[0]}, and ${phrasedGaps[1]}`;
		if (proficiency === "developing" && uniqueExplained.length > 0) {
			const strengthPart = lowerFirstPreservingAcronym(
				uniqueExplained[0] ?? "",
			);
			return ensureTerminalPeriod(
				`You explained ${strengthPart}, but ${lowerFirstPreservingAcronym(gapClause)}`.slice(
					0,
					240,
				),
			);
		}
		return ensureTerminalPeriod(gapClause.slice(0, 240));
	}

	if (improvementNotes[0]) {
		return ensureTerminalPeriod(improvementNotes[0].slice(0, 240));
	}

	if (proficiency === "developing") {
		return "Your answer showed early familiarity, with room to strengthen key concepts in this area.";
	}
	return "Your answer showed key gaps in core concepts for this area.";
}
