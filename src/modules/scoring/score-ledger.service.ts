import {
	and,
	asc,
	count,
	desc,
	eq,
	gte,
	inArray,
	lte,
	type SQL,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	roleKnowledgePacks,
	skillNodes,
} from "../../db/schema/career-track.js";
import {
	configurations,
	type LedgerEvidenceJson,
	ledgerEvidenceJsonSchema,
	type ScoreLedgerEntry,
	scoreLedger,
} from "../../db/schema/scoring.js";
import { AppError } from "../../utils/app-error.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { type DbOrTx, recordAuditLog } from "../audit-log/audit-log.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import { parseNumeric } from "./scoring.types.js";
import type { ListScoreLedgerQuery } from "./scoring.validation.js";

export type LedgerEventType = ScoreLedgerEntry["eventType"];

export interface AppendScoreLedgerInput {
	enrollmentId: string;
	userId: string;
	careerTrackId: string;
	configId?: string;
	packId?: string | null;
	skillNodeId?: string | null;
	eventType: LedgerEventType;
	missionAttemptId?: string | null;
	scorecardId?: string | null;
	sprintDayId?: string | null;
	correctsEntryId?: string | null;
	normalizedScore: number;
	pointsDelta?: number;
	evidence?: LedgerEvidenceJson;
}

export interface RecordScorecardCorrectionInput {
	correctsEntryId: string;
	enrollmentId: string;
	actorUserId: string;
	newNormalizedScore: number;
	pointsDelta?: number;
	correctionReason: string;
	supersedingScorecardId?: string | null;
	supersededScorecardId?: string | null;
	skillNodeId?: string | null;
	packId?: string | null;
	packVersion?: string;
	configId?: string;
	additionalCalculationInputs?: Record<string, unknown>;
}

export interface EffectiveScoreLedgerEntry {
	/** The root/original score_ledger row (never mutated). */
	originalEntry: ScoreLedgerEntry;
	/** The latest scorecard_correction row superseding originalEntry, or null if uncorrected. */
	latestCorrection: ScoreLedgerEntry | null;
	/** Effective normalized score (from latestCorrection if present, else originalEntry). */
	effectiveNormalizedScore: number;
	/** Effective skillNodeId (from latestCorrection if set, else originalEntry). */
	effectiveSkillNodeId: string | null;
	/** Total number of corrections chained on this entry. */
	correctionCount: number;
}

export interface EnrichedScoreLedgerItem {
	id: string;
	enrollmentId: string;
	userId: string;
	careerTrackId: string;
	configId: string;
	configVersion: number | null;
	configType: string | null;
	packId: string | null;
	packVersion: string | null;
	skillNodeId: string | null;
	skillNodeName: string | null;
	skillNodeType: string | null;
	eventType: LedgerEventType;
	missionAttemptId: string | null;
	scorecardId: string | null;
	sprintDayId: string | null;
	correctsEntryId: string | null;
	isSuperseded: boolean;
	isMasteryEligible: boolean;
	normalizedScore: number;
	pointsDelta: number;
	evidence: LedgerEvidenceJson;
	createdAt: Date;
}

export interface ListScoreLedgerResult {
	items: EnrichedScoreLedgerItem[];
	meta: PaginationMeta;
}

const CORRECTABLE_EVENT_TYPES: ReadonlySet<LedgerEventType> = new Set([
	"peer_scorecard",
	"mentor_scorecard",
	"scorecard_correction",
]);

function assertSingleLedgerSource(input: {
	missionAttemptId?: string | null;
	scorecardId?: string | null;
	sprintDayId?: string | null;
	correctsEntryId?: string | null;
}): void {
	const countPresent =
		(input.missionAttemptId ? 1 : 0) +
		(input.scorecardId ? 1 : 0) +
		(input.sprintDayId ? 1 : 0) +
		(input.correctsEntryId ? 1 : 0);

	if (countPresent > 1) {
		throw new AppError(
			422,
			"INVALID_LEDGER_SOURCE",
			"A Score Ledger entry may reference at most one source (missionAttemptId, scorecardId, sprintDayId, or correctsEntryId).",
		);
	}
}

function assertNormalizedScoreRange(score: number): void {
	if (!Number.isFinite(score) || score < 0 || score > 100) {
		throw new AppError(
			422,
			"INVALID_NORMALIZED_SCORE",
			"Normalized score must be a finite number between 0 and 100.",
		);
	}
}

function assertPointsDeltaRange(delta: number): void {
	if (!Number.isFinite(delta) || delta < -999.999 || delta > 999.999) {
		throw new AppError(
			422,
			"INVALID_POINTS_DELTA",
			"Points delta must be a finite number within [-999.999, 999.999].",
		);
	}
}

/**
 * Append-only Score Ledger insert. Never updates or deletes existing rows (Doc §7.15).
 */
export async function appendLedgerEntry(
	input: AppendScoreLedgerInput,
	dbOrTx: DbOrTx = getDb(),
): Promise<ScoreLedgerEntry> {
	assertSingleLedgerSource(input);
	assertNormalizedScoreRange(input.normalizedScore);

	const pointsDelta = input.pointsDelta ?? 0;
	assertPointsDeltaRange(pointsDelta);

	if (input.eventType === "scorecard_correction" && !input.correctsEntryId) {
		throw new AppError(
			422,
			"CORRECTION_TARGET_REQUIRED",
			"A scorecard_correction ledger entry must reference correctsEntryId.",
		);
	}

	const evidenceResult = ledgerEvidenceJsonSchema.safeParse(
		input.evidence ?? {},
	);
	if (!evidenceResult.success) {
		throw new AppError(
			422,
			"INVALID_LEDGER_EVIDENCE",
			"Invalid Score Ledger evidence payload.",
		);
	}

	const configId =
		input.configId ??
		(
			await getActiveConfiguration(
				"scoring_weights",
				input.careerTrackId,
				dbOrTx,
			)
		).id;

	const inserted = await dbOrTx
		.insert(scoreLedger)
		.values({
			enrollmentId: input.enrollmentId,
			userId: input.userId,
			careerTrackId: input.careerTrackId,
			configId,
			packId: input.packId ?? null,
			skillNodeId: input.skillNodeId ?? null,
			eventType: input.eventType,
			missionAttemptId: input.missionAttemptId ?? null,
			scorecardId: input.scorecardId ?? null,
			sprintDayId: input.sprintDayId ?? null,
			correctsEntryId: input.correctsEntryId ?? null,
			normalizedScore: input.normalizedScore.toFixed(3),
			pointsDelta: pointsDelta.toFixed(3),
			evidence: evidenceResult.data,
		})
		.returning();

	const created = inserted[0];
	if (!created) {
		throw new AppError(
			500,
			"SCORE_LEDGER_WRITE_FAILED",
			"Failed to append Score Ledger entry.",
		);
	}

	return created;
}

/**
 * Append-only batch Score Ledger insert (single multi-row SQL INSERT).
 * Validates every entry identically to `appendLedgerEntry` (Doc §7.15).
 */
export async function appendLedgerEntriesBatch(
	inputs: readonly AppendScoreLedgerInput[],
	dbOrTx: DbOrTx = getDb(),
): Promise<ScoreLedgerEntry[]> {
	if (inputs.length === 0) {
		return [];
	}

	const resolvedConfigByTrack = new Map<string, string>();
	const valuesToInsert: Array<typeof scoreLedger.$inferInsert> = [];

	for (const input of inputs) {
		assertSingleLedgerSource(input);
		assertNormalizedScoreRange(input.normalizedScore);

		const pointsDelta = input.pointsDelta ?? 0;
		assertPointsDeltaRange(pointsDelta);

		if (input.eventType === "scorecard_correction" && !input.correctsEntryId) {
			throw new AppError(
				422,
				"CORRECTION_TARGET_REQUIRED",
				"A scorecard_correction ledger entry must reference correctsEntryId.",
			);
		}

		const evidenceResult = ledgerEvidenceJsonSchema.safeParse(
			input.evidence ?? {},
		);
		if (!evidenceResult.success) {
			throw new AppError(
				422,
				"INVALID_LEDGER_EVIDENCE",
				"Invalid Score Ledger evidence payload.",
			);
		}

		let configId = input.configId;
		if (!configId) {
			const cached = resolvedConfigByTrack.get(input.careerTrackId);
			if (cached) {
				configId = cached;
			} else {
				const cfg = await getActiveConfiguration(
					"scoring_weights",
					input.careerTrackId,
					dbOrTx,
				);
				configId = cfg.id;
				resolvedConfigByTrack.set(input.careerTrackId, configId);
			}
		}

		valuesToInsert.push({
			enrollmentId: input.enrollmentId,
			userId: input.userId,
			careerTrackId: input.careerTrackId,
			configId,
			packId: input.packId ?? null,
			skillNodeId: input.skillNodeId ?? null,
			eventType: input.eventType,
			missionAttemptId: input.missionAttemptId ?? null,
			scorecardId: input.scorecardId ?? null,
			sprintDayId: input.sprintDayId ?? null,
			correctsEntryId: input.correctsEntryId ?? null,
			normalizedScore: input.normalizedScore.toFixed(3),
			pointsDelta: pointsDelta.toFixed(3),
			evidence: evidenceResult.data,
		});
	}

	return dbOrTx.insert(scoreLedger).values(valuesToInsert).returning();
}

/**
 * Appends an auditable Scorecard Correction entry to the append-only Score Ledger (Doc §7.15).
 * Because `score_ledger_single_source` allows at most one source FK per row, `correctsEntryId`
 * links to the prior ledger entry while superseding/superseded scorecard IDs are stored in evidence.
 */
export async function recordScorecardCorrection(
	input: RecordScorecardCorrectionInput,
	dbOrTx: DbOrTx = getDb(),
): Promise<ScoreLedgerEntry> {
	const trimmedReason = input.correctionReason.trim();
	if (trimmedReason.length < 3) {
		throw new AppError(
			422,
			"CORRECTION_REASON_REQUIRED",
			"A meaningful correction reason is required for Scorecard Corrections.",
		);
	}

	assertNormalizedScoreRange(input.newNormalizedScore);

	const targetRows = await dbOrTx
		.select()
		.from(scoreLedger)
		.where(eq(scoreLedger.id, input.correctsEntryId))
		.limit(1);

	const targetEntry = targetRows[0];
	if (!targetEntry) {
		throw new AppError(
			404,
			"LEDGER_ENTRY_NOT_FOUND",
			"Target Score Ledger entry for correction not found.",
		);
	}

	if (targetEntry.enrollmentId !== input.enrollmentId) {
		throw new AppError(
			403,
			"ENROLLMENT_MISMATCH",
			"Target Score Ledger entry does not belong to the specified enrollment.",
		);
	}

	if (!CORRECTABLE_EVENT_TYPES.has(targetEntry.eventType)) {
		throw new AppError(
			422,
			"LEDGER_ENTRY_NOT_CORRECTABLE",
			`Score Ledger entries of type "${targetEntry.eventType}" cannot be corrected via Scorecard Correction.`,
		);
	}

	const previousScore = parseNumeric(targetEntry.normalizedScore);
	const pointsDelta =
		input.pointsDelta ??
		Number((input.newNormalizedScore - previousScore).toFixed(3));

	const created = await appendLedgerEntry(
		{
			enrollmentId: targetEntry.enrollmentId,
			userId: targetEntry.userId,
			careerTrackId: targetEntry.careerTrackId,
			configId: input.configId,
			packId: input.packId ?? targetEntry.packId,
			skillNodeId: input.skillNodeId ?? targetEntry.skillNodeId,
			eventType: "scorecard_correction",
			correctsEntryId: targetEntry.id,
			normalizedScore: input.newNormalizedScore,
			pointsDelta,
			evidence: {
				summary: `Scorecard correction: ${trimmedReason}`,
				packVersion: input.packVersion ?? targetEntry.evidence.packVersion,
				calculationInputs: {
					correctedEventType: targetEntry.eventType,
					originalEntryId: targetEntry.id,
					previousNormalizedScore: previousScore,
					newNormalizedScore: input.newNormalizedScore,
					correctionReason: trimmedReason,
					supersedingScorecardId: input.supersedingScorecardId ?? null,
					supersededScorecardId:
						input.supersededScorecardId ?? targetEntry.scorecardId ?? null,
					...(input.additionalCalculationInputs ?? {}),
				},
			},
		},
		dbOrTx,
	);

	await recordAuditLog(
		{
			category: "score_correction",
			actorUserId: input.actorUserId,
			targetType: "score_ledger",
			targetId: created.id,
			action: "score_ledger.scorecard_correction_recorded",
			metadata: {
				enrollmentId: created.enrollmentId,
				careerTrackId: created.careerTrackId,
				correctsEntryId: targetEntry.id,
				correctedEventType: targetEntry.eventType,
				previousNormalizedScore: previousScore,
				newNormalizedScore: input.newNormalizedScore,
				supersedingScorecardId: input.supersedingScorecardId ?? null,
				supersededScorecardId:
					input.supersededScorecardId ?? targetEntry.scorecardId ?? null,
				correctionReason: trimmedReason,
			},
		},
		dbOrTx,
	);

	return created;
}

/**
 * Fetches all append-only Score Ledger entries for an enrollment ordered chronologically.
 */
export async function getEnrollmentLedgerEntries(
	enrollmentId: string,
	dbOrTx: DbOrTx = getDb(),
): Promise<ScoreLedgerEntry[]> {
	return dbOrTx
		.select()
		.from(scoreLedger)
		.where(eq(scoreLedger.enrollmentId, enrollmentId))
		.orderBy(asc(scoreLedger.createdAt), asc(scoreLedger.id));
}

/**
 * Resolves append-only Scorecard Correction chains without modifying historical rows.
 * If E1 is corrected by E2 (and optionally E2 by E3), E1's effective normalizedScore
 * becomes the latest correction's score while preserving E1's original eventType,
 * source FK, and chronological timestamp.
 */
export function resolveEffectiveLedgerEntries(
	entries: readonly ScoreLedgerEntry[],
): EffectiveScoreLedgerEntry[] {
	const byId = new Map<string, ScoreLedgerEntry>();
	for (const entry of entries) {
		byId.set(entry.id, entry);
	}

	const rootForEntry = new Map<string, string>();
	function findRootId(entryId: string): string {
		const cached = rootForEntry.get(entryId);
		if (cached) {
			return cached;
		}
		const visited = new Set<string>();
		let currentId = entryId;
		while (true) {
			if (visited.has(currentId)) {
				break;
			}
			visited.add(currentId);
			const current = byId.get(currentId);
			if (!current?.correctsEntryId || !byId.has(current.correctsEntryId)) {
				break;
			}
			currentId = current.correctsEntryId;
		}
		rootForEntry.set(entryId, currentId);
		return currentId;
	}

	const latestCorrectionByRoot = new Map<
		string,
		{ correction: ScoreLedgerEntry; count: number }
	>();

	for (const entry of entries) {
		if (entry.eventType !== "scorecard_correction" || !entry.correctsEntryId) {
			continue;
		}
		const rootId = findRootId(entry.id);
		if (rootId === entry.id) {
			continue;
		}
		const existing = latestCorrectionByRoot.get(rootId);
		if (!existing) {
			latestCorrectionByRoot.set(rootId, { correction: entry, count: 1 });
			continue;
		}
		const isNewer =
			entry.createdAt.getTime() > existing.correction.createdAt.getTime() ||
			(entry.createdAt.getTime() === existing.correction.createdAt.getTime() &&
				entry.id > existing.correction.id);
		latestCorrectionByRoot.set(rootId, {
			correction: isNewer ? entry : existing.correction,
			count: existing.count + 1,
		});
	}

	const result: EffectiveScoreLedgerEntry[] = [];
	for (const entry of entries) {
		if (entry.eventType === "scorecard_correction") {
			continue;
		}
		const chain = latestCorrectionByRoot.get(entry.id);
		const latestCorrection = chain?.correction ?? null;
		result.push({
			originalEntry: entry,
			latestCorrection,
			effectiveNormalizedScore: parseNumeric(
				latestCorrection
					? latestCorrection.normalizedScore
					: entry.normalizedScore,
			),
			effectiveSkillNodeId:
				latestCorrection?.skillNodeId ?? entry.skillNodeId ?? null,
			correctionCount: chain?.count ?? 0,
		});
	}

	return result;
}

const MASTERY_LEDGER_EVENT_TYPES: readonly LedgerEventType[] = [
	"diagnostic",
	"quest_mission",
	"chapter_checkpoint",
	"daily_quest",
	"mentor_scorecard",
];

const INFO_ONLY_LEDGER_EVENT_TYPES: readonly LedgerEventType[] = [
	"active_day",
	"peer_scorecard",
	"freshness_decay",
	"freshness_restore",
	"scorecard_correction",
];

/**
 * Paginated Score Ledger history for a learner enrollment (Doc §7.15–§7.16).
 */
export async function listLedgerEntries(
	enrollmentId: string,
	query: ListScoreLedgerQuery,
): Promise<ListScoreLedgerResult> {
	const db = getDb();
	const conditions: SQL[] = [eq(scoreLedger.enrollmentId, enrollmentId)];

	if (query.eventType) {
		conditions.push(eq(scoreLedger.eventType, query.eventType));
	}
	if (query.eligibility === "eligible") {
		conditions.push(
			inArray(scoreLedger.eventType, [...MASTERY_LEDGER_EVENT_TYPES]),
		);
	} else if (query.eligibility === "assisted_or_info") {
		conditions.push(
			inArray(scoreLedger.eventType, [...INFO_ONLY_LEDGER_EVENT_TYPES]),
		);
	}
	if (query.skillNodeId) {
		conditions.push(eq(scoreLedger.skillNodeId, query.skillNodeId));
	}
	if (query.from) {
		conditions.push(gte(scoreLedger.createdAt, new Date(query.from)));
	}
	if (query.to) {
		conditions.push(lte(scoreLedger.createdAt, new Date(query.to)));
	}

	const whereClause = and(...conditions);
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db.select({ total: count() }).from(scoreLedger).where(whereClause),
		db
			.select()
			.from(scoreLedger)
			.where(whereClause)
			.orderBy(desc(scoreLedger.createdAt), desc(scoreLedger.id))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;

	if (rows.length === 0) {
		return {
			items: [],
			meta: { page: query.page, limit: query.limit, total },
		};
	}

	const rowIds = rows.map((row) => row.id);
	const configIds = Array.from(new Set(rows.map((row) => row.configId)));
	const packIds = Array.from(
		new Set(
			rows.map((row) => row.packId).filter((id): id is string => id !== null),
		),
	);
	const skillNodeIds = Array.from(
		new Set(
			rows
				.map((row) => row.skillNodeId)
				.filter((id): id is string => id !== null),
		),
	);

	const [configRows, packRows, skillRows, correctingRows] = await Promise.all([
		db
			.select({
				id: configurations.id,
				version: configurations.version,
				configType: configurations.configType,
			})
			.from(configurations)
			.where(inArray(configurations.id, configIds)),
		packIds.length > 0
			? db
					.select({
						id: roleKnowledgePacks.id,
						version: roleKnowledgePacks.version,
					})
					.from(roleKnowledgePacks)
					.where(inArray(roleKnowledgePacks.id, packIds))
			: Promise.resolve([]),
		skillNodeIds.length > 0
			? db
					.select({
						id: skillNodes.id,
						name: skillNodes.name,
						nodeType: skillNodes.nodeType,
					})
					.from(skillNodes)
					.where(inArray(skillNodes.id, skillNodeIds))
			: Promise.resolve([]),
		db
			.select({ correctsEntryId: scoreLedger.correctsEntryId })
			.from(scoreLedger)
			.where(
				and(
					eq(scoreLedger.enrollmentId, enrollmentId),
					inArray(scoreLedger.correctsEntryId, rowIds),
				),
			),
	]);

	const configById = new Map(configRows.map((c) => [c.id, c]));
	const packById = new Map(packRows.map((p) => [p.id, p]));
	const skillById = new Map(skillRows.map((s) => [s.id, s]));
	const supersededIds = new Set(
		correctingRows
			.map((r) => r.correctsEntryId)
			.filter((id): id is string => id !== null),
	);

	const items: EnrichedScoreLedgerItem[] = rows.map((row) => {
		const config = configById.get(row.configId);
		const pack = row.packId ? packById.get(row.packId) : undefined;
		const skill = row.skillNodeId ? skillById.get(row.skillNodeId) : undefined;

		return {
			id: row.id,
			enrollmentId: row.enrollmentId,
			userId: row.userId,
			careerTrackId: row.careerTrackId,
			configId: row.configId,
			configVersion: config?.version ?? null,
			configType: config?.configType ?? null,
			packId: row.packId,
			packVersion: pack?.version ?? row.evidence.packVersion ?? null,
			skillNodeId: row.skillNodeId,
			skillNodeName: skill?.name ?? null,
			skillNodeType: skill?.nodeType ?? null,
			eventType: row.eventType,
			missionAttemptId: row.missionAttemptId,
			scorecardId: row.scorecardId,
			sprintDayId: row.sprintDayId,
			correctsEntryId: row.correctsEntryId,
			isSuperseded: supersededIds.has(row.id),
			isMasteryEligible: MASTERY_LEDGER_EVENT_TYPES.includes(row.eventType),
			normalizedScore: parseNumeric(row.normalizedScore),
			pointsDelta: parseNumeric(row.pointsDelta),
			evidence: row.evidence,
			createdAt: row.createdAt,
		};
	});

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

export const scoreLedgerService = {
	appendLedgerEntry,
	appendLedgerEntriesBatch,
	recordScorecardCorrection,
	getEnrollmentLedgerEntries,
	resolveEffectiveLedgerEntries,
	listLedgerEntries,
};
