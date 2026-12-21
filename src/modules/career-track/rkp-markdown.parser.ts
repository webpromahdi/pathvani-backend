import { z } from "zod";
import type {
	PackProvenanceJson,
	RkpChunkMetadataJson,
	RoleKnowledgeChunk,
	ScoringGuideJson,
} from "../../db/schema/career-track.js";
import { estimateTokens } from "../../lib/ai/token-budget.js";

export type RkpChunkSectionType = RoleKnowledgeChunk["sectionType"];
export type RkpChunkDifficulty = NonNullable<RoleKnowledgeChunk["difficulty"]>;
export type RkpRoleRelevance = NonNullable<RoleKnowledgeChunk["roleRelevance"]>;

export interface ParsedRkpConcept {
	code: string;
	skillCode: string;
	slug: string;
	name: string;
	stack: string | null;
	roleRelevance: RkpRoleRelevance;
	prerequisiteCodes: string[];
	sourceIds: string[];
	relatedQuestionCodes: string[];
	reviewStatus: string | null;
	technicalKnowledge: string;
	workedExample: string | null;
	misconception: string | null;
	rawContent: string;
}

export interface ParsedRkpSkill {
	code: string;
	slug: string;
	name: string;
	description: string;
	observableResponsibility: string | null;
	sortOrder: number;
	isMustHave: boolean;
	concepts: ParsedRkpConcept[];
}

export interface ParsedRkpChunkDraft {
	sectionType: RkpChunkSectionType;
	externalCode: string;
	skillCode: string | null;
	conceptCode: string | null;
	difficulty: RkpChunkDifficulty | null;
	roleRelevance: RkpRoleRelevance | null;
	title: string;
	content: string;
	tokenCount: number;
	sortOrder: number;
	metadata: RkpChunkMetadataJson;
}

export interface ParsedRkpDocument {
	trackName: string;
	trackSlug: string;
	shortDescription: string;
	packExternalId: string;
	version: string;
	researchDateIso: string;
	overview: string;
	responsibilities: string[];
	skills: ParsedRkpSkill[];
	scoringGuide: ScoringGuideJson;
	provenance: PackProvenanceJson;
	chunks: ParsedRkpChunkDraft[];
	stats: {
		totalSkills: number;
		totalConcepts: number;
		totalChunks: number;
		totalTokens: number;
		bySectionType: Record<string, number>;
	};
}

const STANDARD_SCORING_LEVELS: ScoringGuideJson["levels"] = [
	{
		level: 1,
		label: "Insufficient",
		normalizedScore: 0,
		description:
			"Major conceptual errors, missing fundamental understanding, or unable to explain core principles.",
	},
	{
		level: 2,
		label: "Developing",
		normalizedScore: 33.33,
		description:
			"Partial recall of terminology with noticeable gaps in reasoning, edge cases, or practical application.",
	},
	{
		level: 3,
		label: "Proficient",
		normalizedScore: 66.67,
		description:
			"Accurate explanation of core concepts and sound practical reasoning with minor omissions.",
	},
	{
		level: 4,
		label: "Advanced",
		normalizedScore: 100,
		description:
			"Clear, thorough, accurate technical reasoning covering trade-offs, edge cases, and production-ready judgment.",
	},
];

const URL_VALIDATOR = z.url();

// Matches concept IDs with 2+ alpha-numeric prefix segments + numeric suffix:
// e.g. AT-FND-001, CE-BASE-LIN-001, K-WEB-001, FE-REACT-004, UX-RES-001
const CONCEPT_CODE_PATTERN = "[A-Z0-9]+(?:-[A-Z0-9]+)+-\\d+";
const CONCEPT_HEADING_REGEX = new RegExp(
	`^###\\s+(${CONCEPT_CODE_PATTERN})\\s*(?:—|-)\\s*(.+)$`,
);

export function unescapeGoogleDocsMarkdown(raw: string): string {
	return raw
		.replace(/\r\n/g, "\n")
		.replace(/\r/g, "\n")
		.replace(/\\([\\`*_{}[\]()#+\-.!|:<>])/g, "$1")
		.replace(/[ \t]+$/gm, "");
}

export function slugify(value: string, maxLength = 120): string {
	const base = value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return base.slice(0, maxLength) || "item";
}

function truncateText(value: string, maxLength: number): string {
	const cleaned = value.replace(/\s+/g, " ").trim();
	if (cleaned.length <= maxLength) {
		return cleaned;
	}
	return `${cleaned.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

function stripOuterBold(line: string): string {
	const trimmed = line.trim();
	if (
		trimmed.startsWith("**") &&
		trimmed.endsWith("**") &&
		trimmed.length > 4
	) {
		return trimmed.slice(2, -2).trim();
	}
	return trimmed;
}

function normalizeSemver(rawVersion: string): string {
	const match = rawVersion.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
	if (!match) {
		return "1.0.0";
	}
	const major = match[1] ?? "1";
	const minor = match[2] ?? "0";
	const patch = match[3] ?? "0";
	return `${major}.${minor}.${patch}`;
}

function parseResearchDateIso(rawDate: string | null): string {
	if (!rawDate) {
		return new Date().toISOString();
	}
	const parsed = Date.parse(rawDate.trim());
	if (Number.isNaN(parsed)) {
		return new Date().toISOString();
	}
	return new Date(parsed).toISOString();
}

function mapDifficultyToken(token: string): RkpChunkDifficulty | null {
	const normalized = token.trim().toUpperCase();
	if (normalized === "B" || normalized === "BEGINNER") {
		return "beginner";
	}
	if (normalized === "I" || normalized === "INTERMEDIATE") {
		return "intermediate";
	}
	if (normalized === "A" || normalized === "ADVANCED") {
		return "advanced";
	}
	return null;
}

function mapRoleRelevance(raw: string | null | undefined): RkpRoleRelevance {
	const normalized = (raw ?? "").trim().toLowerCase();
	if (normalized.startsWith("essential") || normalized.startsWith("core")) {
		return "essential";
	}
	if (normalized.startsWith("recommended")) {
		return "recommended";
	}
	return "optional";
}

function splitCsvCodes(raw: string | undefined): string[] {
	if (!raw) {
		return [];
	}
	return raw
		.replace(/\.$/, "")
		.split(",")
		.map((part) => part.trim())
		.filter((part) => part.length > 0 && part.toUpperCase() !== "NONE");
}

function splitTopLevelSections(
	lines: readonly string[],
): Map<number, string[]> {
	const sections = new Map<number, string[]>();
	let currentSectionNumber: number | null = null;

	for (const line of lines) {
		const headingMatch = line.match(/^#\s+(\d+)\.\s+(.+)$/);
		if (headingMatch) {
			const num = Number.parseInt(headingMatch[1] ?? "", 10);
			if (!Number.isNaN(num)) {
				currentSectionNumber = num;
				if (!sections.has(num)) {
					sections.set(num, []);
				}
				continue;
			}
		}
		if (currentSectionNumber !== null) {
			sections.get(currentSectionNumber)?.push(line);
		}
	}

	return sections;
}

function cleanSectionBlock(lines: readonly string[]): string {
	return lines
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function parseResponsibilitiesMap(section2Lines: readonly string[]): {
	bySkillCode: Map<
		string,
		{ description: string; observableResponsibility: string | null }
	>;
	list: string[];
} {
	const bySkillCode = new Map<
		string,
		{ description: string; observableResponsibility: string | null }
	>();
	const list: string[] = [];

	for (const rawLine of section2Lines) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) {
			continue;
		}
		const match = line.match(/^(S\d+)\s+([^:]+):\s*(.+)$/);
		if (match) {
			const code = (match[1] ?? "").trim();
			const body = (match[3] ?? "").trim();
			const obsIdx = body.indexOf("Observable responsibility:");
			const description =
				obsIdx >= 0 ? body.slice(0, obsIdx).trim() : body.trim();
			const observableResponsibility =
				obsIdx >= 0
					? body.slice(obsIdx + "Observable responsibility:".length).trim()
					: null;
			bySkillCode.set(code, { description, observableResponsibility });
			list.push(
				truncateText(
					observableResponsibility
						? `${match[2]?.trim()}: ${observableResponsibility}`
						: `${match[2]?.trim()}: ${description}`,
					290,
				),
			);
		}
	}

	// Fallback for narrative Section 2 (e.g., FSWD semicolon-separated responsibilities)
	if (list.length === 0) {
		const firstParagraph = section2Lines.find(
			(l) => l.trim().length > 20 && !l.trim().startsWith("#"),
		);
		if (firstParagraph) {
			const parts = firstParagraph
				.split(";")
				.map((p) => p.trim().replace(/\.$/, ""))
				.filter((p) => p.length > 5);
			for (const p of parts) {
				list.push(truncateText(p.charAt(0).toUpperCase() + p.slice(1), 290));
			}
		}
	}

	return { bySkillCode, list };
}

function parseSkillsAndConcepts(
	section4Lines: readonly string[],
	respMap: Map<
		string,
		{ description: string; observableResponsibility: string | null }
	>,
): ParsedRkpSkill[] {
	const skills: ParsedRkpSkill[] = [];
	const skillsByCode = new Map<string, ParsedRkpSkill>();
	let currentSkill: ParsedRkpSkill | null = null;
	let currentSkillBodyLines: string[] = [];
	let currentConceptHeader: { code: string; name: string } | null = null;
	let currentConceptLines: string[] = [];

	const flushSkillSummary = (): void => {
		if (!currentSkill || currentSkillBodyLines.length === 0) {
			currentSkillBodyLines = [];
			return;
		}
		for (const rawLine of currentSkillBodyLines) {
			const line = rawLine.trim();
			if (line.startsWith("Concept inventory:")) {
				const text = line.slice("Concept inventory:".length).trim();
				if (text && currentSkill.description === currentSkill.name) {
					currentSkill.description = text;
				}
			} else if (line.startsWith("Observable evidence:")) {
				const text = line.slice("Observable evidence:".length).trim();
				if (text && !currentSkill.observableResponsibility) {
					currentSkill.observableResponsibility = text;
				}
			}
		}
		currentSkillBodyLines = [];
	};

	const flushConcept = (): void => {
		if (!currentConceptHeader) {
			return;
		}
		const joined = cleanSectionBlock(currentConceptLines);
		if (!joined) {
			currentConceptHeader = null;
			currentConceptLines = [];
			return;
		}

		let explicitSkillCode: string | null = null;
		let stack: string | null = null;
		let roleRelevance: RkpRoleRelevance = "essential";
		let prerequisiteCodes: string[] = [];
		let sourceIds: string[] = [];
		let reviewStatus: string | null = null;
		let technicalKnowledge = "";
		let workedExample: string | null = null;
		let misconception: string | null = null;
		let relatedQuestionCodes: string[] = [];

		for (const rawLine of currentConceptLines) {
			const line = rawLine.trim();
			if (!line) {
				continue;
			}
			if (line.startsWith("Skill:") && line.includes("|")) {
				const parts = line.split("|").map((p) => p.trim());
				for (const part of parts) {
					if (part.startsWith("Skill:")) {
						const skillVal = part.slice("Skill:".length).trim();
						const sMatch = skillVal.match(/^(S\d+)/);
						if (sMatch?.[1]) {
							explicitSkillCode = sMatch[1];
						}
					} else if (part.startsWith("Stack:")) {
						stack = part.slice("Stack:".length).trim();
					} else if (part.startsWith("Role relevance:")) {
						roleRelevance = mapRoleRelevance(
							part.slice("Role relevance:".length),
						);
					} else if (part.startsWith("Prerequisite IDs:")) {
						prerequisiteCodes = splitCsvCodes(
							part.slice("Prerequisite IDs:".length),
						);
					} else if (
						part.startsWith("Sources:") ||
						part.startsWith("Source:")
					) {
						sourceIds = splitCsvCodes(part.replace(/^Sources?:/, ""));
					} else if (
						part.startsWith("Review:") ||
						part.startsWith("Review status:")
					) {
						reviewStatus = part
							.replace(/^Review(?:\s+status)?:/, "")
							.replace(/\.$/, "")
							.trim();
					}
				}
			} else if (line.startsWith("Technical knowledge:")) {
				technicalKnowledge = line.slice("Technical knowledge:".length).trim();
			} else if (line.startsWith("Worked example / evidence:")) {
				workedExample = line.slice("Worked example / evidence:".length).trim();
			} else if (
				line.startsWith("Misconception / boundary:") ||
				line.startsWith("Misconception:")
			) {
				misconception = line
					.replace(/^Misconception(?:\s*\/\s*boundary)?:/, "")
					.trim();
			} else if (line.startsWith("Related questions:")) {
				relatedQuestionCodes = splitCsvCodes(
					line.slice("Related questions:".length),
				);
			}
		}

		const targetSkill =
			(explicitSkillCode ? skillsByCode.get(explicitSkillCode) : undefined) ??
			currentSkill;

		if (targetSkill) {
			// Avoid duplicate concepts within the same skill
			const alreadyExists = targetSkill.concepts.some(
				(c) => c.code === currentConceptHeader?.code,
			);
			if (!alreadyExists) {
				targetSkill.concepts.push({
					code: currentConceptHeader.code,
					skillCode: targetSkill.code,
					slug: slugify(currentConceptHeader.code),
					name: truncateText(currentConceptHeader.name, 155),
					stack,
					roleRelevance,
					prerequisiteCodes,
					sourceIds,
					relatedQuestionCodes,
					reviewStatus,
					technicalKnowledge: technicalKnowledge || joined,
					workedExample,
					misconception,
					rawContent: joined,
				});
			}
		}

		currentConceptHeader = null;
		currentConceptLines = [];
	};

	for (const line of section4Lines) {
		// Match both `## S01 — Name` and `### S01 — Name`
		const skillMatch = line.match(/^#{2,3}\s+(S\d+)\s*(?:—|-)\s*(.+)$/);
		if (skillMatch) {
			flushConcept();
			flushSkillSummary();
			const code = (skillMatch[1] ?? "").trim();
			const name = (skillMatch[2] ?? "").trim();
			const existingSkill = skillsByCode.get(code);
			if (existingSkill) {
				currentSkill = existingSkill;
			} else {
				const resp = respMap.get(code);
				currentSkill = {
					code,
					slug: slugify(`${code}-${name}`),
					name: truncateText(name, 155),
					description: resp?.description ?? name,
					observableResponsibility: resp?.observableResponsibility ?? null,
					sortOrder: skills.length + 1,
					isMustHave: true,
					concepts: [],
				};
				skills.push(currentSkill);
				skillsByCode.set(code, currentSkill);
			}
			continue;
		}

		const conceptMatch = line.match(CONCEPT_HEADING_REGEX);
		if (conceptMatch) {
			flushConcept();
			flushSkillSummary();
			currentConceptHeader = {
				code: (conceptMatch[1] ?? "").trim(),
				name: (conceptMatch[2] ?? "").trim(),
			};
			currentConceptLines = [];
			continue;
		}

		if (line.startsWith("## ")) {
			flushConcept();
			flushSkillSummary();
			continue;
		}

		if (currentConceptHeader) {
			currentConceptLines.push(line);
		} else if (currentSkill) {
			currentSkillBodyLines.push(line);
		}
	}

	flushConcept();
	flushSkillSummary();

	for (const skill of skills) {
		if (skill.concepts.length > 0) {
			const essentialCount = skill.concepts.filter(
				(c) => c.roleRelevance === "essential",
			).length;
			skill.isMustHave = essentialCount >= Math.ceil(skill.concepts.length / 2);
		}
	}

	return skills;
}

function parseProficiencyChunks(
	section8Lines: readonly string[],
	packExternalId: string,
	startOrder: number,
): ParsedRkpChunkDraft[] {
	const chunks: ParsedRkpChunkDraft[] = [];
	const seenCodes = new Set<string>();
	let order = startOrder;

	for (const rawLine of section8Lines) {
		const line = stripOuterBold(rawLine);
		// Matches both `S01 Title | Beginner: ...` and `S01 Title: Beginner — ...`
		const match = line.match(/^(S\d+)\s+([^|:]+?)\s*(?:\||:)\s*(Beginner.+)$/);
		if (!match) {
			continue;
		}
		const skillCode = (match[1] ?? "").trim();
		const externalCode = `PROF-${skillCode}`;
		if (seenCodes.has(externalCode)) {
			continue;
		}
		seenCodes.add(externalCode);
		const skillTitle = (match[2] ?? "").trim();
		const content = (match[3] ?? "").trim();
		const title = truncateText(
			`Proficiency Expectations — ${skillCode} ${skillTitle}`,
			250,
		);
		chunks.push({
			sectionType: "proficiency_expectation",
			externalCode,
			skillCode,
			conceptCode: null,
			difficulty: null,
			roleRelevance: null,
			title,
			content,
			tokenCount: estimateTokens(`${title}\n${content}`),
			sortOrder: order++,
			metadata: { packExternalId },
		});
	}

	return chunks;
}

function parseProjectsAndWorkplaceTasks(
	section9Lines: readonly string[],
	packExternalId: string,
	conceptSkillMap: Map<string, string>,
	startOrder: number,
): ParsedRkpChunkDraft[] {
	const chunks: ParsedRkpChunkDraft[] = [];
	let order = startOrder;

	let mode: "projects" | "tasks" = "projects";
	let currentProject: { code: string; name: string; lines: string[] } | null =
		null;
	let currentTask: {
		code: string;
		skillCode: string | null;
		conceptCode: string | null;
		prompt: string;
		lines: string[];
	} | null = null;

	const flushProject = (): void => {
		if (!currentProject) {
			return;
		}
		const content = cleanSectionBlock(currentProject.lines);
		if (content) {
			const skillsMatch = content.match(/Skills:\s*([^.\n]+)/);
			const conceptsMatch = content.match(/Concepts:\s*([^.\n]+)/);
			const skillCodes = splitCsvCodes(skillsMatch?.[1]);
			const conceptCodes = splitCsvCodes(conceptsMatch?.[1]);
			const resolvedSkill =
				skillCodes[0] ??
				(conceptCodes[0] ? conceptSkillMap.get(conceptCodes[0]) : undefined) ??
				null;
			const title = truncateText(
				`${currentProject.code} — ${currentProject.name}`,
				250,
			);
			chunks.push({
				sectionType: "practical_project",
				externalCode: currentProject.code,
				skillCode: resolvedSkill,
				conceptCode: conceptCodes[0] ?? null,
				difficulty: "intermediate",
				roleRelevance: "essential",
				title,
				content,
				tokenCount: estimateTokens(`${title}\n${content}`),
				sortOrder: order++,
				metadata: {
					packExternalId,
					skillCodes,
					conceptCodes,
				},
			});
		}
		currentProject = null;
	};

	const flushTask = (): void => {
		if (!currentTask) {
			return;
		}
		const extra = cleanSectionBlock(currentTask.lines);
		const conceptsMatch = extra.match(/Concepts:\s*([^.\n]+)/);
		const extraConcepts = splitCsvCodes(conceptsMatch?.[1]);
		const conceptCode = currentTask.conceptCode ?? extraConcepts[0] ?? null;
		const skillCode =
			currentTask.skillCode ??
			(conceptCode ? conceptSkillMap.get(conceptCode) : undefined) ??
			null;
		const content = extra
			? `Scenario: ${currentTask.prompt}\n${extra}`
			: `Scenario: ${currentTask.prompt}`;
		const title = truncateText(
			conceptCode
				? `${currentTask.code} (${conceptCode}) — ${currentTask.prompt}`
				: `${currentTask.code} — ${currentTask.prompt}`,
			250,
		);
		chunks.push({
			sectionType: "workplace_task",
			externalCode: currentTask.code,
			skillCode,
			conceptCode,
			difficulty: "intermediate",
			roleRelevance: "essential",
			title,
			content,
			tokenCount: estimateTokens(`${title}\n${content}`),
			sortOrder: order++,
			metadata: {
				packExternalId,
				conceptCodes: extraConcepts.length > 0 ? extraConcepts : undefined,
			},
		});
		currentTask = null;
	};

	const pipeTaskRegex = new RegExp(
		`^((?:WT|PT)-[A-Z0-9-]+)\\s*\\|\\s*(S\\d+)\\s*\\|\\s*(?:Concept:\\s*)?(${CONCEPT_CODE_PATTERN})\\s*(?:—|-)\\s*(.+)$`,
	);

	for (const rawLine of section9Lines) {
		const line = rawLine.trim();
		if (/^##\s+9\.1\b/i.test(line)) {
			flushProject();
			mode = "tasks";
			continue;
		}

		if (mode === "projects") {
			const projMatch = line.match(/^##\s+(P\d+)\s*(?:—|-)\s*(.+)$/);
			if (projMatch) {
				flushProject();
				currentProject = {
					code: (projMatch[1] ?? "").trim(),
					name: (projMatch[2] ?? "").trim(),
					lines: [],
				};
				continue;
			}
			if (currentProject && line) {
				currentProject.lines.push(line);
			}
		} else {
			// Format A: `WT-AT-001 | S01 | AT-FND-001 — ...` or `PT-BE-001 | S03 | Concept: BE-NODE-001 — ...`
			const pipeTaskMatch = line.match(pipeTaskRegex);
			if (pipeTaskMatch) {
				flushTask();
				currentTask = {
					code: (pipeTaskMatch[1] ?? "").trim(),
					skillCode: (pipeTaskMatch[2] ?? "").trim(),
					conceptCode: (pipeTaskMatch[3] ?? "").trim(),
					prompt: (pipeTaskMatch[4] ?? "").trim(),
					lines: [],
				};
				continue;
			}

			// Format B (FSWD): `### PT01 — Accessible form`
			const headingTaskMatch = line.match(
				/^###\s+((?:PT|WT)\d+)\s*(?:—|-)\s*(.+)$/,
			);
			if (headingTaskMatch) {
				flushTask();
				currentTask = {
					code: (headingTaskMatch[1] ?? "").trim(),
					skillCode: null,
					conceptCode: null,
					prompt: (headingTaskMatch[2] ?? "").trim(),
					lines: [],
				};
				continue;
			}

			if (currentTask && line) {
				currentTask.lines.push(line);
			}
		}
	}

	flushProject();
	flushTask();
	return chunks;
}

function parseInterviewQuestionChunks(
	section10Lines: readonly string[],
	packExternalId: string,
	startOrder: number,
): ParsedRkpChunkDraft[] {
	const chunks: ParsedRkpChunkDraft[] = [];
	const seenCodes = new Set<string>();
	let order = startOrder;

	let inPatternsSection = false;
	const patternLines: string[] = [];

	let currentQuestion: {
		code: string;
		skillCode: string;
		difficulty: RkpChunkDifficulty | null;
		questionCategory: string;
		conceptCode: string | null;
		roleRelevance: RkpRoleRelevance;
		sourceIds: string[];
		questionText: string;
		evidenceLines: string[];
	} | null = null;

	const flushQuestion = (): void => {
		if (!currentQuestion) {
			return;
		}
		if (seenCodes.has(currentQuestion.code)) {
			currentQuestion = null;
			return;
		}
		seenCodes.add(currentQuestion.code);
		const evidence = cleanSectionBlock(currentQuestion.evidenceLines);
		const content = evidence
			? `Question (${currentQuestion.questionCategory}): ${currentQuestion.questionText}\n${evidence}`
			: `Question (${currentQuestion.questionCategory}): ${currentQuestion.questionText}`;
		const title = truncateText(
			`${currentQuestion.code} [${currentQuestion.questionCategory}] — ${currentQuestion.questionText}`,
			250,
		);
		chunks.push({
			sectionType: "interview_question",
			externalCode: currentQuestion.code,
			skillCode: currentQuestion.skillCode,
			conceptCode: currentQuestion.conceptCode,
			difficulty: currentQuestion.difficulty,
			roleRelevance: currentQuestion.roleRelevance,
			title,
			content,
			tokenCount: estimateTokens(`${title}\n${content}`),
			sortOrder: order++,
			metadata: {
				packExternalId,
				questionCategory: currentQuestion.questionCategory,
				sourceIds: currentQuestion.sourceIds,
				isAnswerKeySensitive: true,
			},
		});
		currentQuestion = null;
	};

	// Matches Q-AT-FND-001, WEB-001 (bold stripped), X-WEB-001-01, etc.
	const questionLineRegex =
		/^([A-Z][A-Z0-9]*-[A-Z0-9-]+)\s*\|\s*(S\d+)\s*\|\s*(B|I|A|Beginner|Intermediate|Advanced)\s*\|(.+?)\s*(?:—|--)\s*(.+)$/;

	for (const rawLine of section10Lines) {
		const line = rawLine.trim();
		if (!line) {
			continue;
		}
		if (/^##\s+10\.\d+\s+Interview pattern/i.test(line)) {
			flushQuestion();
			inPatternsSection = true;
			continue;
		}
		if (line.startsWith("## ")) {
			flushQuestion();
			inPatternsSection = false;
			continue;
		}
		if (inPatternsSection) {
			patternLines.push(line);
			continue;
		}
		if (line.startsWith("### ")) {
			flushQuestion();
			continue;
		}

		const unbolded = stripOuterBold(line);
		const qMatch = unbolded.match(questionLineRegex);
		if (qMatch) {
			flushQuestion();
			const code = (qMatch[1] ?? "").trim();
			const skillCode = (qMatch[2] ?? "").trim();
			const difficulty = mapDifficultyToken(qMatch[3] ?? "");
			const metaSegment = qMatch[4] ?? "";
			const questionText = (qMatch[5] ?? "").trim();
			const parts = metaSegment.split("|").map((p) => p.trim());

			const questionCategory = parts[0] || "Concept";
			let conceptCode: string | null = null;
			let roleRelevance: RkpRoleRelevance = "essential";
			let sourceIds: string[] = [];

			for (const part of parts.slice(1)) {
				if (part.startsWith("Concept:") || part.startsWith("Concepts:")) {
					const codes = splitCsvCodes(part.replace(/^Concepts?:/, ""));
					conceptCode = codes[0] ?? null;
				} else if (part.startsWith("Role relevance:")) {
					roleRelevance = mapRoleRelevance(
						part.slice("Role relevance:".length),
					);
				} else if (part.startsWith("Source:") || part.startsWith("Sources:")) {
					const val = part.replace(/^Sources?:/, "").trim();
					sourceIds = splitCsvCodes(val);
				}
			}

			currentQuestion = {
				code,
				skillCode,
				difficulty,
				questionCategory,
				conceptCode,
				roleRelevance,
				sourceIds,
				questionText,
				evidenceLines: [],
			};
			continue;
		}

		if (currentQuestion) {
			currentQuestion.evidenceLines.push(line);
		}
	}

	flushQuestion();

	const patternsContent = cleanSectionBlock(patternLines);
	if (patternsContent) {
		const title = "Interview Patterns and Coverage Guidelines";
		chunks.push({
			sectionType: "interview_patterns",
			externalCode: "SEC-10-PATTERNS",
			skillCode: null,
			conceptCode: null,
			difficulty: null,
			roleRelevance: null,
			title,
			content: patternsContent,
			tokenCount: estimateTokens(`${title}\n${patternsContent}`),
			sortOrder: order++,
			metadata: { packExternalId },
		});
	}

	return chunks;
}

function parseAssessmentSection(
	section11Lines: readonly string[],
	packExternalId: string,
	conceptSkillMap: Map<string, string>,
	startOrder: number,
): ParsedRkpChunkDraft[] {
	const chunks: ParsedRkpChunkDraft[] = [];
	const seenCodes = new Set<string>();
	let order = startOrder;

	let mode: "guidelines" | "scoring_guides" | "fixtures" = "guidelines";
	const guidelineLines: string[] = [];

	let currentGuide: {
		code: string;
		skillCode: string | null;
		name: string;
		lines: string[];
	} | null = null;

	let currentFixture: {
		code: string;
		skillCode: string | null;
		conceptCode: string | null;
		prompt: string;
		lines: string[];
	} | null = null;

	const flushGuide = (): void => {
		if (!currentGuide) {
			return;
		}
		if (seenCodes.has(currentGuide.code)) {
			currentGuide = null;
			return;
		}
		const content = cleanSectionBlock(currentGuide.lines);
		if (content) {
			seenCodes.add(currentGuide.code);
			const title = truncateText(
				`${currentGuide.code} — ${currentGuide.name}`,
				250,
			);
			chunks.push({
				sectionType: "scoring_guide",
				externalCode: currentGuide.code,
				skillCode: currentGuide.skillCode,
				conceptCode: null,
				difficulty: null,
				roleRelevance: "essential",
				title,
				content,
				tokenCount: estimateTokens(`${title}\n${content}`),
				sortOrder: order++,
				metadata: { packExternalId },
			});
		}
		currentGuide = null;
	};

	const flushFixture = (): void => {
		if (!currentFixture) {
			return;
		}
		if (seenCodes.has(currentFixture.code)) {
			currentFixture = null;
			return;
		}
		seenCodes.add(currentFixture.code);
		const extra = cleanSectionBlock(currentFixture.lines);
		const content = extra
			? `Fixture: ${currentFixture.prompt}\n${extra}`
			: `Fixture: ${currentFixture.prompt}`;
		const refTag = currentFixture.conceptCode ?? currentFixture.skillCode;
		const title = truncateText(
			refTag
				? `${currentFixture.code} (${refTag}) — ${currentFixture.prompt}`
				: `${currentFixture.code} — ${currentFixture.prompt}`,
			250,
		);
		chunks.push({
			sectionType: "assessment_fixture",
			externalCode: currentFixture.code,
			skillCode: currentFixture.skillCode,
			conceptCode: currentFixture.conceptCode,
			difficulty: "intermediate",
			roleRelevance: "essential",
			title,
			content,
			tokenCount: estimateTokens(`${title}\n${content}`),
			sortOrder: order++,
			metadata: {
				packExternalId,
				isAnswerKeySensitive: true,
			},
		});
		currentFixture = null;
	};

	const fixtureLineRegex = /^((?:FX|F)-[A-Z0-9-]+)\s*\|(.+)$/;

	for (const rawLine of section11Lines) {
		const line = rawLine.trim();
		if (!line) {
			continue;
		}

		// Detect scoring guide headings anywhere in Section 11 (`### SG-AT-S01 — ...` or `### SG-S01 — ...`)
		const sgMatch = line.match(/^###\s+(SG-[A-Z0-9-]+)\s*(?:—|-)\s*(.+)$/);
		if (sgMatch) {
			flushFixture();
			flushGuide();
			mode = "scoring_guides";
			const code = (sgMatch[1] ?? "").trim();
			const skillMatch = code.match(/(S\d+)$/);
			currentGuide = {
				code,
				skillCode: skillMatch?.[1] ?? null,
				name: (sgMatch[2] ?? "").trim(),
				lines: [],
			};
			continue;
		}

		// Detect fixture lines anywhere in Section 11 (`FX-... | ...`)
		const unbolded = stripOuterBold(line);
		const fxMatch = unbolded.match(fixtureLineRegex);
		if (fxMatch) {
			flushGuide();
			flushFixture();
			mode = "fixtures";
			const code = (fxMatch[1] ?? "").trim();
			const rest = (fxMatch[2] ?? "").trim();

			// Split metadata from prompt at em-dash `—` if present, otherwise after last known metadata pipe
			let metaPart = "";
			let prompt = rest;
			const dashIdx = rest.indexOf("—");
			if (dashIdx >= 0) {
				metaPart = rest.slice(0, dashIdx);
				prompt = rest.slice(dashIdx + 1).trim();
			} else {
				const pipeParts = rest.split("|").map((p) => p.trim());
				const metaSegments: string[] = [];
				const promptSegments: string[] = [];
				for (const seg of pipeParts) {
					if (
						promptSegments.length === 0 &&
						(/^S\d+$/.test(seg) || /^Concepts?:/i.test(seg))
					) {
						metaSegments.push(seg);
					} else {
						promptSegments.push(seg);
					}
				}
				metaPart = metaSegments.join(" | ");
				prompt = promptSegments.join(" | ") || rest;
			}

			const skillMatch = metaPart.match(/\b(S\d+)\b/);
			const conceptMatch = metaPart.match(
				new RegExp(`Concepts?:\\s*(${CONCEPT_CODE_PATTERN})`, "i"),
			);
			const conceptCode = conceptMatch?.[1] ?? null;
			const resolvedSkillCode =
				skillMatch?.[1] ??
				(conceptCode ? conceptSkillMap.get(conceptCode) : undefined) ??
				null;

			currentFixture = {
				code,
				skillCode: resolvedSkillCode,
				conceptCode,
				prompt,
				lines: [],
			};
			continue;
		}

		// Section 11 H2 transitions
		if (line.startsWith("## ")) {
			flushGuide();
			flushFixture();
			if (/scoring guide/i.test(line) && !/template/i.test(line)) {
				mode = "scoring_guides";
			} else if (/fixture/i.test(line)) {
				mode = "fixtures";
			} else {
				mode = "guidelines";
				guidelineLines.push(line);
			}
			continue;
		}

		if (mode === "scoring_guides" && currentGuide) {
			currentGuide.lines.push(line);
		} else if (mode === "fixtures" && currentFixture) {
			currentFixture.lines.push(line);
		} else if (mode === "guidelines") {
			guidelineLines.push(line);
		}
	}

	flushGuide();
	flushFixture();

	const guidelinesContent = cleanSectionBlock(guidelineLines);
	if (guidelinesContent) {
		const title = "Assessment, Retrieval and Question Generation Guidelines";
		chunks.push({
			sectionType: "assessment_guidelines",
			externalCode: "SEC-11-GUIDELINES",
			skillCode: null,
			conceptCode: null,
			difficulty: null,
			roleRelevance: null,
			title,
			content: guidelinesContent,
			tokenCount: estimateTokens(`${title}\n${guidelinesContent}`),
			sortOrder: order++,
			metadata: { packExternalId },
		});
	}

	return chunks;
}

function parseMisconceptionChunks(
	section12Lines: readonly string[],
	packExternalId: string,
	conceptSkillMap: Map<string, string>,
	skillsByCode: Map<string, ParsedRkpSkill>,
	startOrder: number,
): ParsedRkpChunkDraft[] {
	const chunks: ParsedRkpChunkDraft[] = [];
	let order = startOrder;

	const hasSkillSubheadings = section12Lines.some((l) =>
		/^##\s+S\d+\b/.test(l.trim()),
	);

	if (hasSkillSubheadings) {
		let currentSkill: { code: string; name: string; lines: string[] } | null =
			null;
		const flush = (): void => {
			if (!currentSkill) {
				return;
			}
			const content = cleanSectionBlock(currentSkill.lines);
			if (content) {
				const title = truncateText(
					`Common Misconceptions — ${currentSkill.code} ${currentSkill.name}`,
					250,
				);
				chunks.push({
					sectionType: "common_misconceptions",
					externalCode: `MISC-${currentSkill.code}`,
					skillCode: currentSkill.code,
					conceptCode: null,
					difficulty: null,
					roleRelevance: null,
					title,
					content,
					tokenCount: estimateTokens(`${title}\n${content}`),
					sortOrder: order++,
					metadata: { packExternalId },
				});
			}
			currentSkill = null;
		};

		for (const rawLine of section12Lines) {
			const line = rawLine.trim();
			const match = line.match(/^##\s+(S\d+)\s+(?:—\s*)?(.+)$/);
			if (match) {
				flush();
				currentSkill = {
					code: (match[1] ?? "").trim(),
					name: (match[2] ?? "").trim(),
					lines: [],
				};
				continue;
			}
			if (currentSkill && line) {
				currentSkill.lines.push(line);
			}
		}
		flush();
		return chunks;
	}

	// Fallback format (FSWD): lines starting with `S01 — ...` and `K-WEB-001 | Misconception: ...`
	const linesBySkill = new Map<string, string[]>();
	const conceptMiscRegex = new RegExp(
		`^(${CONCEPT_CODE_PATTERN})\\s*\\|\\s*(.+)$`,
	);

	for (const rawLine of section12Lines) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) {
			continue;
		}
		const skillLineMatch = line.match(/^(S\d+)\s*(?:—|-)\s*(.+)$/);
		if (skillLineMatch?.[1]) {
			const bucket = linesBySkill.get(skillLineMatch[1]) ?? [];
			bucket.push(line);
			linesBySkill.set(skillLineMatch[1], bucket);
			continue;
		}
		const conceptLineMatch = line.match(conceptMiscRegex);
		if (conceptLineMatch?.[1]) {
			const skillCode = conceptSkillMap.get(conceptLineMatch[1]);
			if (skillCode) {
				const bucket = linesBySkill.get(skillCode) ?? [];
				bucket.push(line);
				linesBySkill.set(skillCode, bucket);
			}
		}
	}

	for (const [skillCode, skillLines] of linesBySkill.entries()) {
		const skillName = skillsByCode.get(skillCode)?.name ?? skillCode;
		const content = skillLines.join("\n");
		const title = truncateText(
			`Common Misconceptions — ${skillCode} ${skillName}`,
			250,
		);
		chunks.push({
			sectionType: "common_misconceptions",
			externalCode: `MISC-${skillCode}`,
			skillCode,
			conceptCode: null,
			difficulty: null,
			roleRelevance: null,
			title,
			content,
			tokenCount: estimateTokens(`${title}\n${content}`),
			sortOrder: order++,
			metadata: { packExternalId },
		});
	}

	return chunks;
}

function parseReferencesAndProvenance(
	section13Lines: readonly string[],
	researchDateIso: string,
	packExternalId: string,
	startOrder: number,
): { provenance: PackProvenanceJson; chunks: ParsedRkpChunkDraft[] } {
	const provenance: PackProvenanceJson = [];
	const seenRefIds = new Set<string>();
	const compactRefLines: string[] = [];

	// Supports both bare URLs and Markdown links `[url](url)`
	const refRegex =
		/^(T\d+|J\d+|I\d+)\s*(?:—|-)\s*(.+?):\s*(?:\[[^\]]*\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/\S+))/;

	for (const rawLine of section13Lines) {
		const line = rawLine.trim();
		const refMatch = line.match(refRegex);
		if (!refMatch) {
			continue;
		}
		const refId = (refMatch[1] ?? "").trim();
		if (seenRefIds.has(refId)) {
			continue;
		}
		const label = (refMatch[2] ?? "").trim();
		const rawUrl = (refMatch[3] ?? refMatch[4] ?? "")
			.replace(/[.;,]+$/, "")
			.trim();
		const urlResult = URL_VALIDATOR.safeParse(rawUrl);
		if (urlResult.success) {
			seenRefIds.add(refId);
			provenance.push({
				sourceUrl: urlResult.data,
				publisher: truncateText(`${refId} — ${label}`, 160),
				sourceType: refId.startsWith("T")
					? "official_documentation"
					: refId.startsWith("I")
						? "interview_pattern_reference"
						: "industry_job_evidence",
				verificationStatus: "pending",
				lastReviewedAt: researchDateIso,
			});
			compactRefLines.push(`${refId}: ${label} (${urlResult.data})`);
		}
	}

	const chunks: ParsedRkpChunkDraft[] = [];
	if (compactRefLines.length > 0) {
		const title = "Approved Learning Resources and Source Index";
		const content = compactRefLines.join("\n");
		chunks.push({
			sectionType: "references",
			externalCode: "SEC-13-REFS",
			skillCode: null,
			conceptCode: null,
			difficulty: null,
			roleRelevance: null,
			title,
			content,
			tokenCount: estimateTokens(`${title}\n${content}`),
			sortOrder: startOrder,
			metadata: { packExternalId },
		});
	}

	return { provenance, chunks };
}

function buildTrackScoringGuide(trackName: string): ScoringGuideJson {
	return {
		levels: STANDARD_SCORING_LEVELS,
		criteria: [
			{
				key: "technical_accuracy",
				name: "Technical Accuracy",
				weight: 0.35,
				observableBehaviors: [
					`Accurately explains core ${trackName} concepts, tools, and boundaries without factual distortion`,
					"Distinguishes verified evidence from assumptions and avoids common misconceptions",
				],
			},
			{
				key: "conceptual_understanding",
				name: "Conceptual Understanding",
				weight: 0.25,
				observableBehaviors: [
					"Explains why a method, technique, or boundary applies rather than reciting memorized definitions",
					"Correctly differentiates related terms, layers, and trade-offs",
				],
			},
			{
				key: "practical_reasoning",
				name: "Practical Reasoning & Problem Solving",
				weight: 0.25,
				observableBehaviors: [
					"Applies concepts to realistic workplace scenarios with safe boundaries, negative cases, and verifiable outcomes",
					"Identifies root causes, edge cases, and residual risks methodically",
				],
			},
			{
				key: "communication_clarity",
				name: "Communication Clarity",
				weight: 0.15,
				observableBehaviors: [
					"Structures written or verbal explanations logically with clear scope and actionable next steps",
				],
			},
		],
		feedbackRequirements: [
			"Identify concrete answer-specific technical strengths",
			"Identify actionable gaps and misconceptions tied to Role Knowledge Pack concepts",
			"Accept technically valid equivalent methods rather than requiring verbatim wording",
		],
	};
}

/**
 * Deterministic parser for Pathvani Role Knowledge Pack Markdown exports (Google Docs `.md`).
 * Converts a ~130+ page pack into structured Track/Skill/Concept metadata plus compact,
 * indexed, token-counted chunks for low-token scoped RAG retrieval (Doc §10.2 & §11.4).
 */
export function parseRoleKnowledgePackMarkdown(
	rawMarkdown: string,
): ParsedRkpDocument {
	const cleaned = unescapeGoogleDocsMarkdown(rawMarkdown);
	const lines = cleaned.split("\n");

	// Extract track title & subtitle from the first H2 line
	let trackName = "Unknown Career Track";
	let shortDescription = "";
	for (const line of lines.slice(0, 20)) {
		const h2Match = line.match(/^##\s+(.+?)\s*(?:—|-)\s*(.+)$/);
		if (h2Match && !line.toLowerCase().includes("contents")) {
			trackName = (h2Match[1] ?? "").trim();
			shortDescription = truncateText((h2Match[2] ?? "").trim(), 295);
			break;
		}
	}

	// Extract Pack ID, Version, and Research/Review Date from header block
	let packExternalId = `RKP-${slugify(trackName, 24).toUpperCase()}-001`;
	let version = "1.0.0";
	let researchDateRaw: string | null = null;

	for (const line of lines.slice(0, 25)) {
		const packMatch = line.match(/Pack ID:\s*([A-Z0-9-]+)/i);
		if (packMatch?.[1]) {
			packExternalId = packMatch[1].trim();
		}
		const versionMatch = line.match(/Version:\s*([^|\n]+)/i);
		if (versionMatch?.[1]) {
			version = normalizeSemver(versionMatch[1]);
		}
		const dateMatch = line.match(/(?:Research|Review) date:\s*([^|\n]+)/i);
		if (dateMatch?.[1]) {
			researchDateRaw = dateMatch[1].trim();
		}
	}

	const researchDateIso = parseResearchDateIso(researchDateRaw);
	const sections = splitTopLevelSections(lines);

	// Section 1: Overview
	const sec1Lines = sections.get(1) ?? [];
	const sec1OverviewOnly: string[] = [];
	for (const line of sec1Lines) {
		if (line.startsWith("## ")) {
			break;
		}
		sec1OverviewOnly.push(line);
	}
	const overview = truncateText(
		cleanSectionBlock(sec1OverviewOnly) || shortDescription || trackName,
		1950,
	);

	// Section 2: Responsibilities
	const sec2Lines = sections.get(2) ?? [];
	const { bySkillCode: respMap, list: responsibilities } =
		parseResponsibilitiesMap(sec2Lines);

	// Section 4: Skills & Concepts
	const sec4Lines = sections.get(4) ?? [];
	const skills = parseSkillsAndConcepts(sec4Lines, respMap);
	const skillsByCode = new Map(skills.map((s) => [s.code, s]));
	const conceptSkillMap = new Map<string, string>();
	for (const skill of skills) {
		for (const concept of skill.concepts) {
			conceptSkillMap.set(concept.code, skill.code);
		}
	}

	// Build atomic, token-counted chunks across all 13 sections
	const chunks: ParsedRkpChunkDraft[] = [];
	let sortOrder = 1;

	const pushSingletonChunk = (
		sectionType: RkpChunkSectionType,
		externalCode: string,
		title: string,
		sectionLines: readonly string[],
	): void => {
		const content = cleanSectionBlock(sectionLines);
		if (!content) {
			return;
		}
		chunks.push({
			sectionType,
			externalCode,
			skillCode: null,
			conceptCode: null,
			difficulty: null,
			roleRelevance: null,
			title: truncateText(title, 250),
			content,
			tokenCount: estimateTokens(`${title}\n${content}`),
			sortOrder: sortOrder++,
			metadata: { packExternalId },
		});
	};

	pushSingletonChunk(
		"role_overview",
		"SEC-01-OVERVIEW",
		`${trackName} — Role Overview and Market Evidence`,
		sec1Lines,
	);
	pushSingletonChunk(
		"responsibilities",
		"SEC-02-RESPONSIBILITIES",
		`${trackName} — Responsibilities and Real-World Tasks`,
		sec2Lines,
	);
	pushSingletonChunk(
		"career_path",
		"SEC-03-CAREER-PATH",
		`${trackName} — Career Path and Progression`,
		sections.get(3) ?? [],
	);

	// Section 4: One atomic chunk per Concept Record (per §11.1)
	for (const skill of skills) {
		for (const concept of skill.concepts) {
			const title = truncateText(`${concept.code} — ${concept.name}`, 250);
			const compactLines = [
				`Skill: ${skill.code} (${skill.name}) | Relevance: ${concept.roleRelevance}`,
				`Technical knowledge: ${concept.technicalKnowledge}`,
				concept.workedExample
					? `Worked example: ${concept.workedExample}`
					: null,
				concept.misconception
					? `Common misconception: ${concept.misconception}`
					: null,
				concept.prerequisiteCodes.length > 0
					? `Prerequisites: ${concept.prerequisiteCodes.join(", ")}`
					: null,
			].filter((item): item is string => item !== null);
			const content = compactLines.join("\n");
			chunks.push({
				sectionType: "concept_record",
				externalCode: concept.code,
				skillCode: skill.code,
				conceptCode: concept.code,
				difficulty: null,
				roleRelevance: concept.roleRelevance,
				title,
				content,
				tokenCount: estimateTokens(`${title}\n${content}`),
				sortOrder: sortOrder++,
				metadata: {
					packExternalId,
					stack: concept.stack ?? undefined,
					prerequisiteCodes: concept.prerequisiteCodes,
					sourceIds: concept.sourceIds,
					relatedQuestionCodes: concept.relatedQuestionCodes,
					reviewStatus: concept.reviewStatus ?? undefined,
				},
			});
		}
	}

	pushSingletonChunk(
		"tech_stack",
		"SEC-05-TECH-STACK",
		`${trackName} — Technology Stack and Tools`,
		sections.get(5) ?? [],
	);
	pushSingletonChunk(
		"skill_policy",
		"SEC-06-SKILL-POLICY",
		`${trackName} — Essential, Optional and Deprioritized Skills`,
		sections.get(6) ?? [],
	);
	pushSingletonChunk(
		"skill_dependencies",
		"SEC-07-DEPENDENCIES",
		`${trackName} — Skill Dependencies and Learning Sequence`,
		sections.get(7) ?? [],
	);

	// Section 8: Per-skill proficiency expectations
	const profChunks = parseProficiencyChunks(
		sections.get(8) ?? [],
		packExternalId,
		sortOrder,
	);
	chunks.push(...profChunks);
	sortOrder += profChunks.length;

	// Section 9: Practical projects + reusable workplace tasks
	const sec9Chunks = parseProjectsAndWorkplaceTasks(
		sections.get(9) ?? [],
		packExternalId,
		conceptSkillMap,
		sortOrder,
	);
	chunks.push(...sec9Chunks);
	sortOrder += sec9Chunks.length;

	// Section 10: Interview questions + patterns
	const sec10Chunks = parseInterviewQuestionChunks(
		sections.get(10) ?? [],
		packExternalId,
		sortOrder,
	);
	chunks.push(...sec10Chunks);
	sortOrder += sec10Chunks.length;

	// Section 11: Assessment guidelines, candidate scoring guides, assessment fixtures
	const sec11Chunks = parseAssessmentSection(
		sections.get(11) ?? [],
		packExternalId,
		conceptSkillMap,
		sortOrder,
	);
	chunks.push(...sec11Chunks);
	sortOrder += sec11Chunks.length;

	// Section 12: Common misconceptions per skill
	const sec12Chunks = parseMisconceptionChunks(
		sections.get(12) ?? [],
		packExternalId,
		conceptSkillMap,
		skillsByCode,
		sortOrder,
	);
	chunks.push(...sec12Chunks);
	sortOrder += sec12Chunks.length;

	// Section 13: Provenance & references index
	const { provenance, chunks: refChunks } = parseReferencesAndProvenance(
		sections.get(13) ?? [],
		researchDateIso,
		packExternalId,
		sortOrder,
	);
	chunks.push(...refChunks);

	// Guarantee unique externalCode across the entire pack
	const dedupedChunks: ParsedRkpChunkDraft[] = [];
	const seenExternalCodes = new Set<string>();
	for (const chunk of chunks) {
		if (seenExternalCodes.has(chunk.externalCode)) {
			continue;
		}
		seenExternalCodes.add(chunk.externalCode);
		dedupedChunks.push(chunk);
	}

	const bySectionType: Record<string, number> = {};
	let totalTokens = 0;
	for (const chunk of dedupedChunks) {
		bySectionType[chunk.sectionType] =
			(bySectionType[chunk.sectionType] ?? 0) + 1;
		totalTokens += chunk.tokenCount;
	}

	const totalConcepts = skills.reduce((sum, s) => sum + s.concepts.length, 0);

	return {
		trackName,
		trackSlug: slugify(trackName),
		shortDescription: shortDescription || truncateText(overview, 295),
		packExternalId,
		version,
		researchDateIso,
		overview,
		responsibilities,
		skills,
		scoringGuide: buildTrackScoringGuide(trackName),
		provenance,
		chunks: dedupedChunks,
		stats: {
			totalSkills: skills.length,
			totalConcepts,
			totalChunks: dedupedChunks.length,
			totalTokens,
			bySectionType,
		},
	};
}
