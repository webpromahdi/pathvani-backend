import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type ScoringGuideJson,
	type SkillNode,
	skillNodes,
} from "../../db/schema/career-track.js";
import {
	type QuestMission,
	questMissions,
} from "../../db/schema/quest-mission.js";
import { truncateToTokenBudget } from "../../lib/ai/token-budget.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";

export type RagDifficultyFilter = QuestMission["difficulty"];

export interface RetrievePackContextInput {
	careerTrackId: string;
	skillNodeIds?: string[];
	difficulty?: RagDifficultyFilter;
	queryText?: string;
	maxSkillNodes?: number;
	maxMissions?: number;
	maxContextTokens?: number;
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
	/** Compact, deterministic, prompt-cache-friendly grounding block for the system prompt. */
	contextText: string;
	estimatedTokens: number;
	truncated: boolean;
}

const DEFAULT_MAX_SKILL_NODES = 18;
const DEFAULT_MAX_MISSIONS = 5;
const DEFAULT_MAX_CONTEXT_TOKENS = 1800;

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

/**
 * Phase 1 DB-Only Scoped RAG Retriever (Doc §10.2 & §11.4).
 * Strictly retrieves approved PostgreSQL Role Knowledge Pack data (no online search),
 * formats it compactly for prompt-cache efficiency, and enforces a hard token budget.
 * Designed behind one clean interface so Stage 8/14 can layer `pgvector` semantic
 * retrieval underneath without changing any callers.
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

	const missionConditions = [
		eq(questMissions.careerTrackId, careerTrack.id),
		eq(questMissions.packId, activePack.id),
		eq(questMissions.reviewStatus, "approved"),
	];

	if (input.difficulty) {
		missionConditions.push(eq(questMissions.difficulty, input.difficulty));
	}

	if (input.skillNodeIds && input.skillNodeIds.length > 0) {
		missionConditions.push(inArray(questMissions.skillNodeId, selectedNodeIds));
	}

	const maxMissions = input.maxMissions ?? DEFAULT_MAX_MISSIONS;
	const approvedMissions =
		maxMissions > 0
			? await db
					.select()
					.from(questMissions)
					.where(and(...missionConditions))
					.orderBy(asc(questMissions.difficulty), asc(questMissions.title))
					.limit(maxMissions)
			: [];

	const sections: string[] = [
		`=== ROLE KNOWLEDGE PACK ===`,
		`Career Track: ${careerTrack.name} (${careerTrack.category})`,
		`Pack Version: ${activePack.version} (ID: ${activePack.id})`,
		`Role Overview: ${careerTrack.description}`,
		`\n=== APPROVED SCORING GUIDE ===`,
		formatScoringGuideCompact(activePack.scoringGuide),
	];

	if (selectedNodes.length > 0) {
		const skillLines = selectedNodes.map((node) => {
			const flags = [
				node.nodeType,
				node.isMustHave ? "must-have" : null,
				node.isCheckpointRequired ? "checkpoint-required" : null,
			]
				.filter(Boolean)
				.join(", ");
			const desc = node.description ? ` — ${node.description}` : "";
			return `- [${node.id}] ${node.name} (${flags})${desc}`;
		});
		sections.push(`\n=== SCOPED SKILL HIERARCHY ===\n${skillLines.join("\n")}`);
	}

	if (approvedMissions.length > 0) {
		const missionLines = approvedMissions.map(formatApprovedMissionReference);
		sections.push(
			`\n=== APPROVED REFERENCE CONCEPTS ===\n${missionLines.join("\n")}`,
		);
	}

	const maxContextTokens = input.maxContextTokens ?? DEFAULT_MAX_CONTEXT_TOKENS;
	const bounded = truncateToTokenBudget(sections.join("\n"), maxContextTokens);

	return {
		careerTrackId: careerTrack.id,
		careerTrackName: careerTrack.name,
		careerTrackSlug: careerTrack.slug,
		careerTrackCategory: careerTrack.category,
		packId: activePack.id,
		packVersion: activePack.version,
		ragIndexRef: activePack.ragIndexRef,
		scoringGuide: activePack.scoringGuide,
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
		contextText: bounded.text,
		estimatedTokens: bounded.estimatedTokens,
		truncated: bounded.truncated,
	};
}

export const ragService = {
	retrievePackContext,
};
