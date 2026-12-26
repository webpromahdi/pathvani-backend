import {
	and,
	asc,
	desc,
	eq,
	inArray,
	notInArray,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type PackProvenanceJson,
	type RoleKnowledgeChunk,
	roleKnowledgeChunks,
	type ScoringGuideJson,
	type SkillNode,
	skillNodes,
} from "../../db/schema/career-track.js";
import {
	type QuestMission,
	questMissions,
} from "../../db/schema/quest-mission.js";
import {
	estimateTokens,
	truncateToTokenBudget,
} from "../../lib/ai/token-budget.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";

export type RagDifficultyFilter = QuestMission["difficulty"];
export type RagChunkSectionType = RoleKnowledgeChunk["sectionType"];

export interface RetrievePackContextInput {
	careerTrackId: string;
	skillNodeIds?: string[];
	difficulty?: RagDifficultyFilter;
	queryText?: string;
	sectionTypes?: RagChunkSectionType[];
	maxSkillNodes?: number;
	maxMissions?: number;
	maxChunks?: number;
	maxContextTokens?: number;
	/** Exclude answer-key-sensitive chunks (e.g., pre-submission assessment mode, Doc §11.1). */
	excludeAnswerKeys?: boolean;
	/** Prefer specific chunk external codes (e.g., relatedQuestionCodes for a concept). */
	preferredExternalCodes?: string[];
	/** Exclude previously used chunk external codes to avoid repetition. */
	excludeExternalCodes?: string[];
}

export interface RetrievedPackChunkRef {
	id: string;
	externalCode: string;
	sectionType: RagChunkSectionType;
	skillCode: string | null;
	conceptCode: string | null;
	title: string;
	content: string;
	tokenCount: number;
}

export interface RetrievedPackContext {
	careerTrackId: string;
	careerTrackName: string;
	careerTrackSlug: string;
	careerTrackCategory: string;
	packId: string;
	packVersion: string;
	ragIndexRef: string | null;
	scoringGuide: ScoringGuideJson;
	provenance?: PackProvenanceJson;
	mustHaveSkillIds: string[];
	retrievedSkillNodes: Array<{
		id: string;
		parentId: string | null;
		nodeType: SkillNode["nodeType"];
		name: string;
		description: string | null;
		isMustHave: boolean;
		isCheckpointRequired: boolean;
		weight: string;
	}>;
	retrievedMissionIds: string[];
	retrievedChunks: RetrievedPackChunkRef[];
	/** Compact, deterministic, prompt-cache-friendly grounding block for the system prompt. */
	contextText: string;
	estimatedTokens: number;
	truncated: boolean;
}

const DEFAULT_MAX_SKILL_NODES = 18;
const DEFAULT_MAX_MISSIONS = 5;
const DEFAULT_MAX_CHUNKS = 8;
const DEFAULT_MAX_CONTEXT_TOKENS = 1800;

const DEFAULT_HIGH_SIGNAL_SECTIONS: readonly RagChunkSectionType[] = [
	"concept_record",
	"scoring_guide",
	"workplace_task",
	"interview_question",
	"common_misconceptions",
	"proficiency_expectation",
];

function extractSearchTerms(queryText: string): string[] {
	const words = queryText
		.toLowerCase()
		.replace(/[^a-z0-9+#.\s-]/g, " ")
		.split(/\s+/)
		.filter((w) => w.length >= 3);
	return Array.from(new Set(words)).slice(0, 15);
}

function scoreSkillNodeRelevance(
	node: SkillNode,
	terms: string[],
	mustHaveSet: Set<string>,
): number {
	let score = 0;
	if (node.isMustHave || mustHaveSet.has(node.id)) {
		score += 3;
	}
	if (node.isCheckpointRequired) {
		score += 2;
	}
	if (node.nodeType === "skill") {
		score += 1;
	}
	if (terms.length > 0) {
		const haystack =
			`${node.name} ${node.slug} ${node.description ?? ""}`.toLowerCase();
		for (const term of terms) {
			if (haystack.includes(term)) {
				score += 5;
			}
		}
	}
	return score;
}

function collectDescendantNodeIds(
	allNodes: readonly SkillNode[],
	seedNodeIds: readonly string[],
): string[] {
	const childrenByParent = new Map<string, string[]>();
	for (const node of allNodes) {
		if (node.parentId) {
			const bucket = childrenByParent.get(node.parentId) ?? [];
			bucket.push(node.id);
			childrenByParent.set(node.parentId, bucket);
		}
	}

	const visited = new Set<string>(seedNodeIds);
	const queue = [...seedNodeIds];
	while (queue.length > 0) {
		const current = queue.shift();
		if (!current) {
			continue;
		}
		const children = childrenByParent.get(current) ?? [];
		for (const childId of children) {
			if (!visited.has(childId)) {
				visited.add(childId);
				queue.push(childId);
			}
		}
	}

	return Array.from(visited);
}

function selectScopedSkillNodes(
	allNodes: SkillNode[],
	mustHaveSkillIds: string[],
	input: RetrievePackContextInput,
): SkillNode[] {
	const maxNodes = input.maxSkillNodes ?? DEFAULT_MAX_SKILL_NODES;
	if (allNodes.length === 0) {
		return [];
	}

	const nodeById = new Map<string, SkillNode>(allNodes.map((n) => [n.id, n]));
	const selectedMap = new Map<string, SkillNode>();

	// 1. If specific skillNodeIds were requested, include them + their ancestors & direct children.
	if (input.skillNodeIds && input.skillNodeIds.length > 0) {
		const requestedSet = new Set(input.skillNodeIds);
		for (const node of allNodes) {
			if (requestedSet.has(node.id)) {
				selectedMap.set(node.id, node);
				let parentId = node.parentId;
				while (parentId) {
					const parent = nodeById.get(parentId);
					if (!parent) {
						break;
					}
					selectedMap.set(parent.id, parent);
					parentId = parent.parentId;
				}
			}
			if (node.parentId && requestedSet.has(node.parentId)) {
				selectedMap.set(node.id, node);
			}
		}
	}

	// 2. If queryText is provided or no specific skillNodeIds were given, rank remaining nodes.
	if (selectedMap.size === 0 || input.queryText) {
		const terms = input.queryText ? extractSearchTerms(input.queryText) : [];
		const mustHaveSet = new Set(mustHaveSkillIds);

		const ranked = [...allNodes].sort((a, b) => {
			const diff =
				scoreSkillNodeRelevance(b, terms, mustHaveSet) -
				scoreSkillNodeRelevance(a, terms, mustHaveSet);
			if (diff !== 0) {
				return diff;
			}
			return a.sortOrder - b.sortOrder || a.name.localeCompare(b.name);
		});

		for (const node of ranked) {
			if (selectedMap.size >= maxNodes) {
				break;
			}
			selectedMap.set(node.id, node);
		}
	}

	return Array.from(selectedMap.values())
		.slice(0, maxNodes)
		.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

function formatScoringGuideCompact(guide: ScoringGuideJson): string {
	const levels = guide.levels
		.map(
			(l) => `L${l.level} ${l.label} (${l.normalizedScore}): ${l.description}`,
		)
		.join(" | ");
	const criteria = guide.criteria
		.map(
			(c) =>
				`- ${c.name} [key=${c.key}, weight=${c.weight}]: ${c.observableBehaviors.join("; ")}`,
		)
		.join("\n");
	const feedbackReqs =
		guide.feedbackRequirements.length > 0
			? `\nFeedback Requirements: ${guide.feedbackRequirements.join("; ")}`
			: "";

	return `Scoring Levels: ${levels}\nEvaluation Criteria:\n${criteria}${feedbackReqs}`;
}

function formatApprovedMissionReference(mission: QuestMission): string {
	const principles =
		mission.content.discoverStage?.keyPrinciples.slice(0, 4).join("; ") ?? "";
	const firstChallenge = mission.content.challenges[0];
	const requiredConcepts =
		firstChallenge?.requiredConcepts.slice(0, 6).join(", ") ?? "";
	const misconceptions = (
		mission.content.discoverStage?.commonMisconceptions ??
		firstChallenge?.commonMisconceptions ??
		[]
	)
		.slice(0, 4)
		.join("; ");

	const parts = [`- [${mission.difficulty}] ${mission.title}`];
	if (principles) {
		parts.push(`  Key Principles: ${principles}`);
	}
	if (requiredConcepts) {
		parts.push(`  Required Concepts: ${requiredConcepts}`);
	}
	if (misconceptions) {
		parts.push(`  Common Misconceptions: ${misconceptions}`);
	}
	return parts.join("\n");
}

function buildSanitizedOrTsQuery(queryText: string): string | null {
	const tokens = queryText
		.toLowerCase()
		.replace(/[^a-z0-9\s]/g, " ")
		.split(/\s+/)
		.filter((w) => w.length >= 2)
		.slice(0, 12);
	const unique = Array.from(new Set(tokens));
	if (unique.length === 0) {
		return null;
	}
	return unique.join(" | ");
}

function truncateCompact(value: string, maxChars: number): string {
	const cleaned = value.replace(/\s+/g, " ").trim();
	if (cleaned.length <= maxChars) {
		return cleaned;
	}
	return `${cleaned.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

function formatKnowledgeChunkCompact(chunk: RoleKnowledgeChunk): string {
	const tags = [
		chunk.externalCode,
		chunk.sectionType,
		chunk.skillCode,
		chunk.difficulty,
	]
		.filter((v): v is string => Boolean(v))
		.join(" | ");
	return `[${tags}] ${chunk.title}\n${chunk.content}`;
}

async function fetchCandidateKnowledgeChunks(params: {
	packId: string;
	expandedNodeIds: string[];
	input: RetrievePackContextInput;
}): Promise<RoleKnowledgeChunk[]> {
	const maxChunks = params.input.maxChunks ?? DEFAULT_MAX_CHUNKS;
	if (maxChunks <= 0) {
		return [];
	}

	const db = getDb();
	const baseConditions: SQL[] = [eq(roleKnowledgeChunks.packId, params.packId)];

	const allowedSections =
		params.input.sectionTypes && params.input.sectionTypes.length > 0
			? params.input.sectionTypes
			: [...DEFAULT_HIGH_SIGNAL_SECTIONS];
	baseConditions.push(
		inArray(roleKnowledgeChunks.sectionType, allowedSections),
	);

	if (params.input.difficulty) {
		const diffFilter = or(
			eq(roleKnowledgeChunks.difficulty, params.input.difficulty),
			sql`${roleKnowledgeChunks.difficulty} IS NULL`,
		);
		if (diffFilter) {
			baseConditions.push(diffFilter);
		}
	}

	if (params.input.excludeAnswerKeys) {
		baseConditions.push(
			sql`COALESCE((${roleKnowledgeChunks.metadata}->>'isAnswerKeySensitive')::boolean, false) = false`,
		);
	}

	if (
		params.input.excludeExternalCodes &&
		params.input.excludeExternalCodes.length > 0
	) {
		baseConditions.push(
			notInArray(
				roleKnowledgeChunks.externalCode,
				params.input.excludeExternalCodes,
			),
		);
	}

	const hasExplicitScope =
		Boolean(
			params.input.skillNodeIds && params.input.skillNodeIds.length > 0,
		) && params.expandedNodeIds.length > 0;
	const queryText = params.input.queryText?.trim();
	const collected: RoleKnowledgeChunk[] = [];
	const seenIds = new Set<string>();

	const appendUnique = (rows: readonly RoleKnowledgeChunk[]): void => {
		for (const row of rows) {
			if (seenIds.has(row.id)) {
				continue;
			}
			seenIds.add(row.id);
			collected.push(row);
			if (collected.length >= maxChunks * 2) {
				break;
			}
		}
	};

	// Strategy 0: Explicitly preferred external codes (e.g. relatedQuestionCodes for target concept)
	if (
		params.input.preferredExternalCodes &&
		params.input.preferredExternalCodes.length > 0
	) {
		const preferredRows = await db
			.select()
			.from(roleKnowledgeChunks)
			.where(
				and(
					...baseConditions,
					inArray(
						roleKnowledgeChunks.externalCode,
						params.input.preferredExternalCodes.slice(0, 12),
					),
				),
			)
			.orderBy(asc(roleKnowledgeChunks.sortOrder))
			.limit(maxChunks);
		appendUnique(preferredRows);
	}

	// Strategy 1: Native PostgreSQL Full-Text Search (GIN index) when queryText is provided
	if (queryText) {
		const orTsQuery = buildSanitizedOrTsQuery(queryText);
		if (orTsQuery) {
			const tsVectorExpr = sql`to_tsvector('english', ${roleKnowledgeChunks.title} || ' ' || ${roleKnowledgeChunks.content})`;
			const tsQueryExpr = sql`to_tsquery('english', ${orTsQuery})`;
			const ftsConditions: SQL[] = [
				...baseConditions,
				sql`${tsVectorExpr} @@ ${tsQueryExpr}`,
			];

			if (hasExplicitScope) {
				ftsConditions.push(
					inArray(roleKnowledgeChunks.skillNodeId, params.expandedNodeIds),
				);
			}

			const ftsRows = await db
				.select()
				.from(roleKnowledgeChunks)
				.where(and(...ftsConditions))
				.orderBy(
					desc(sql`ts_rank_cd(${tsVectorExpr}, ${tsQueryExpr})`),
					asc(roleKnowledgeChunks.sortOrder),
				)
				.limit(maxChunks * 2);
			appendUnique(ftsRows);

			// If scoped FTS was too narrow, broaden FTS across the entire active pack
			if (collected.length < maxChunks && hasExplicitScope) {
				const broadFtsRows = await db
					.select()
					.from(roleKnowledgeChunks)
					.where(and(...baseConditions, sql`${tsVectorExpr} @@ ${tsQueryExpr}`))
					.orderBy(
						desc(sql`ts_rank_cd(${tsVectorExpr}, ${tsQueryExpr})`),
						asc(roleKnowledgeChunks.sortOrder),
					)
					.limit(maxChunks * 2);
				appendUnique(broadFtsRows);
			}
		}
	}

	// Strategy 2: Deterministic structural lookup scoped to selected Skill/Concept nodes
	if (collected.length < maxChunks) {
		const structuralConditions: SQL[] = [...baseConditions];
		if (params.expandedNodeIds.length > 0) {
			structuralConditions.push(
				inArray(roleKnowledgeChunks.skillNodeId, params.expandedNodeIds),
			);
		}

		// Prioritize scoring guides & concept records first for compact grounding
		const sectionPriorityExpr = sql<number>`CASE ${roleKnowledgeChunks.sectionType}
			WHEN 'scoring_guide' THEN 1
			WHEN 'concept_record' THEN 2
			WHEN 'common_misconceptions' THEN 3
			WHEN 'proficiency_expectation' THEN 4
			WHEN 'workplace_task' THEN 5
			WHEN 'interview_question' THEN 6
			ELSE 7
		END`;

		const relevancePriorityExpr = sql<number>`CASE ${roleKnowledgeChunks.roleRelevance}
			WHEN 'essential' THEN 1
			WHEN 'recommended' THEN 2
			WHEN 'optional' THEN 3
			ELSE 4
		END`;

		const structuralRows = await db
			.select()
			.from(roleKnowledgeChunks)
			.where(and(...structuralConditions))
			.orderBy(
				asc(sectionPriorityExpr),
				asc(relevancePriorityExpr),
				asc(roleKnowledgeChunks.sortOrder),
			)
			.limit(maxChunks * 2);
		appendUnique(structuralRows);
	}

	return collected;
}

/**
 * DB-Only Scoped RAG Retriever (Doc §10.2 & §11.4).
 * Strictly retrieves approved PostgreSQL Role Knowledge Pack data (no online search),
 * pulls compact atomic chunks from `role_knowledge_chunks` via structural filtering and
 * PostgreSQL GIN Full-Text Search, and enforces a hard token budget with zero wasted tokens.
 */
export async function retrievePackContext(
	input: RetrievePackContextInput,
): Promise<RetrievedPackContext> {
	const { careerTrack, activePack } = await getActiveTrackWithPack(
		input.careerTrackId,
	);
	const db = getDb();

	const allNodes = await db
		.select()
		.from(skillNodes)
		.where(eq(skillNodes.careerTrackId, careerTrack.id))
		.orderBy(asc(skillNodes.sortOrder), asc(skillNodes.name));

	const selectedNodes = selectScopedSkillNodes(
		allNodes,
		activePack.mustHaveSkillIds,
		input,
	);
	const selectedNodeIds = selectedNodes.map((n) => n.id);

	const scopeSeedIds =
		input.skillNodeIds && input.skillNodeIds.length > 0
			? input.skillNodeIds
			: selectedNodeIds;
	const expandedNodeIds = collectDescendantNodeIds(allNodes, scopeSeedIds);

	const missionConditions = [
		eq(questMissions.careerTrackId, careerTrack.id),
		eq(questMissions.packId, activePack.id),
		eq(questMissions.reviewStatus, "approved"),
	];

	if (input.difficulty) {
		missionConditions.push(eq(questMissions.difficulty, input.difficulty));
	}

	if (input.skillNodeIds && input.skillNodeIds.length > 0) {
		missionConditions.push(
			inArray(
				questMissions.skillNodeId,
				expandedNodeIds.length > 0 ? expandedNodeIds : selectedNodeIds,
			),
		);
	}

	const maxMissions = input.maxMissions ?? DEFAULT_MAX_MISSIONS;
	const [approvedMissions, candidateChunks] = await Promise.all([
		maxMissions > 0
			? db
					.select()
					.from(questMissions)
					.where(and(...missionConditions))
					.orderBy(asc(questMissions.difficulty), asc(questMissions.title))
					.limit(maxMissions)
			: Promise.resolve([]),
		fetchCandidateKnowledgeChunks({
			packId: activePack.id,
			expandedNodeIds,
			input,
		}),
	]);

	const baseSections: string[] = [
		`=== ROLE KNOWLEDGE PACK ===`,
		`Career Track: ${careerTrack.name} (${careerTrack.category})`,
		`Pack Version: ${activePack.version} (ID: ${activePack.id})`,
		`Role Overview: ${truncateCompact(careerTrack.description, 320)}`,
		`\n=== APPROVED SCORING GUIDE ===`,
		formatScoringGuideCompact(activePack.scoringGuide),
	];

	if (selectedNodes.length > 0) {
		// Keep hierarchy compact when rich knowledge chunks are available so chunks get >=50% of the token budget.
		const hasChunks = candidateChunks.length > 0;
		const displayNodes = hasChunks ? selectedNodes.slice(0, 10) : selectedNodes;
		const skillLines = displayNodes.map((node) => {
			const flags = [
				node.nodeType,
				node.isMustHave ? "must-have" : null,
				node.isCheckpointRequired ? "checkpoint-required" : null,
			]
				.filter(Boolean)
				.join(", ");
			const desc = node.description
				? ` — ${truncateCompact(node.description, hasChunks ? 90 : 180)}`
				: "";
			return `- [${node.id}] ${node.name} (${flags})${desc}`;
		});
		baseSections.push(
			`\n=== SCOPED SKILL HIERARCHY ===\n${skillLines.join("\n")}`,
		);
	}

	if (approvedMissions.length > 0) {
		const missionLines = approvedMissions.map(formatApprovedMissionReference);
		baseSections.push(
			`\n=== APPROVED REFERENCE CONCEPTS ===\n${missionLines.join("\n")}`,
		);
	}

	const maxContextTokens = input.maxContextTokens ?? DEFAULT_MAX_CONTEXT_TOKENS;
	const maxChunks = input.maxChunks ?? DEFAULT_MAX_CHUNKS;

	// Token-aware chunk packing: only include complete chunks that fit within remaining budget
	const baseText = baseSections.join("\n");
	let remainingTokens = maxContextTokens - estimateTokens(baseText) - 20;
	const packedChunks: RoleKnowledgeChunk[] = [];
	const packedChunkBlocks: string[] = [];

	for (const chunk of candidateChunks) {
		if (packedChunks.length >= maxChunks) {
			break;
		}
		const formatted = formatKnowledgeChunkCompact(chunk);
		const blockTokens = estimateTokens(formatted) + 4;
		if (blockTokens <= remainingTokens) {
			packedChunks.push(chunk);
			packedChunkBlocks.push(formatted);
			remainingTokens -= blockTokens;
		}
	}

	if (packedChunkBlocks.length > 0) {
		baseSections.push(
			`\n=== SCOPED ROLE KNOWLEDGE CHUNKS ===\n${packedChunkBlocks.join("\n\n")}`,
		);
	}

	const bounded = truncateToTokenBudget(
		baseSections.join("\n"),
		maxContextTokens,
	);

	return {
		careerTrackId: careerTrack.id,
		careerTrackName: careerTrack.name,
		careerTrackSlug: careerTrack.slug,
		careerTrackCategory: careerTrack.category,
		packId: activePack.id,
		packVersion: activePack.version,
		ragIndexRef: activePack.ragIndexRef,
		scoringGuide: activePack.scoringGuide,
		provenance: activePack.provenance ?? [],
		mustHaveSkillIds: activePack.mustHaveSkillIds,
		retrievedSkillNodes: selectedNodes.map((node) => ({
			id: node.id,
			parentId: node.parentId,
			nodeType: node.nodeType,
			name: node.name,
			description: node.description,
			isMustHave: node.isMustHave,
			isCheckpointRequired: node.isCheckpointRequired,
			weight: node.weight,
		})),
		retrievedMissionIds: approvedMissions.map((m) => m.id),
		retrievedChunks: packedChunks.map((chunk) => ({
			id: chunk.id,
			externalCode: chunk.externalCode,
			sectionType: chunk.sectionType,
			skillCode: chunk.skillCode,
			conceptCode: chunk.conceptCode,
			title: chunk.title,
			content: chunk.content,
			tokenCount: chunk.tokenCount,
		})),
		contextText: bounded.text,
		estimatedTokens: bounded.estimatedTokens,
		truncated: bounded.truncated,
	};
}

export const ragService = {
	retrievePackContext,
};
