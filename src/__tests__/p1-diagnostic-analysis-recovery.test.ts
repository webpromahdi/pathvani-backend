import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	REGISTERED_JOBS,
	triggerStaleDiagnosticRecovery,
} from "../jobs/index.js";
import {
	buildStaleDiagnosticRecoveryRunKey,
	isDiagnosticReportStuckProcessing,
	STALE_DIAGNOSTIC_RECOVERY_JOB_NAME,
	staleDiagnosticRecoveryJobDefinition,
} from "../jobs/stale-diagnostic-recovery.job.js";
import type { DbOrTx } from "../modules/audit-log/audit-log.service.js";
import { scoreLedgerService } from "../modules/scoring/score-ledger.service.js";

test("F-16: appendLedgerEntriesBatch inserts N diagnostic entries in a single SQL round-trip", async () => {
	let insertCalls = 0;
	let insertedValuesCount = 0;
	const now = new Date("2026-12-27T00:00:00.000Z");

	const fakeTx = {
		insert() {
			insertCalls += 1;
			return {
				values(rows: Array<Record<string, unknown>>) {
					insertedValuesCount = rows.length;
					return {
						async returning() {
							return rows.map((row, idx) => ({
								id: `00000000-0000-4000-8000-00000000001${idx}`,
								...row,
								createdAt: now,
								updatedAt: now,
							}));
						},
					};
				},
			};
		},
	} as unknown as DbOrTx;

	const emptyResult = await scoreLedgerService.appendLedgerEntriesBatch(
		[],
		fakeTx,
	);
	assert.deepEqual(emptyResult, []);
	assert.equal(insertCalls, 0);

	const entries = [1, 2, 3, 4, 5, 6].map((idx) => ({
		enrollmentId: "e1000000-0000-4000-8000-000000000001",
		userId: "u1000000-0000-4000-8000-000000000001",
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		configId: "f1000000-0000-4000-8000-000000000001",
		packId: "a1000000-0000-4000-8000-000000000001",
		skillNodeId: `b1000000-0000-4000-8000-00000000000${idx}`,
		eventType: "diagnostic" as const,
		missionAttemptId: "d1000000-0000-4000-8000-000000000001",
		normalizedScore: 60 + idx,
		pointsDelta: 0,
		evidence: { summary: "Assessed initial diagnostic baseline estimate." },
	}));

	const created = await scoreLedgerService.appendLedgerEntriesBatch(
		entries,
		fakeTx,
	);
	assert.equal(insertCalls, 1);
	assert.equal(insertedValuesCount, 6);
	assert.equal(created.length, 6);
});

test("F-16: stale_diagnostic_recovery job is registered and detects orphaned processing reports cleanly", () => {
	assert.equal(typeof triggerStaleDiagnosticRecovery, "function");
	const registered = REGISTERED_JOBS.find(
		(job) => job.jobName === STALE_DIAGNOSTIC_RECOVERY_JOB_NAME,
	);
	assert.equal(registered, staleDiagnosticRecoveryJobDefinition);

	const now = new Date("2026-12-27T12:10:00.000Z");
	assert.equal(
		isDiagnosticReportStuckProcessing(
			{
				analysisStatus: "processing",
				updatedAt: new Date(now.getTime() - 45_000),
			},
			now,
			180_000,
		),
		false,
	);
	assert.equal(
		isDiagnosticReportStuckProcessing(
			{
				analysisStatus: "processing",
				updatedAt: new Date(now.getTime() - 4 * 60_000),
			},
			now,
			180_000,
		),
		true,
	);
	assert.equal(
		isDiagnosticReportStuckProcessing(
			{
				analysisStatus: "completed",
				updatedAt: new Date(now.getTime() - 10 * 60_000),
			},
			now,
			180_000,
		),
		false,
	);

	// 2026-12-27T12:10:00Z -> 18:10 Asia/Dhaka
	assert.equal(
		buildStaleDiagnosticRecoveryRunKey(now),
		"stale_diagnostic_recovery:2026-12-27T18:10",
	);
	assert.equal(
		staleDiagnosticRecoveryJobDefinition.shouldRunOnTick({
			dateKey: "2026-12-27",
			mondayDateKey: "2026-12-21",
			isoWeekday: 7,
			hour: 18,
			minute: 10,
		}),
		true,
	);
	assert.equal(
		staleDiagnosticRecoveryJobDefinition.shouldRunOnTick({
			dateKey: "2026-12-27",
			mondayDateKey: "2026-12-21",
			isoWeekday: 7,
			hour: 18,
			minute: 11,
		}),
		false,
	);
});
