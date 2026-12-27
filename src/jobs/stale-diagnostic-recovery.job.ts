import { and, eq, inArray, lte } from "drizzle-orm";
import { getEnvConfig } from "../config/index.js";
import { getDb } from "../db/index.js";
import {
	type DiagnosticReport,
	diagnosticReports,
} from "../db/schema/diagnose.js";
import {
	getDhakaClockParts,
	type IdempotentJobResult,
	runIdempotentJob,
	type ScheduledJobDefinition,
} from "./job-runner.js";

export const STALE_DIAGNOSTIC_RECOVERY_JOB_NAME = "stale_diagnostic_recovery";

export function resolveStaleDiagnosticThresholdMs(): number {
	const timeoutMs = getEnvConfig().AI_TIMEOUT_MS;
	return Math.max(180_000, timeoutMs * 3 + 30_000);
}

export function isDiagnosticReportStuckProcessing(
	row: Pick<DiagnosticReport, "analysisStatus" | "updatedAt">,
	now: Date = new Date(),
	thresholdMs: number = resolveStaleDiagnosticThresholdMs(),
): boolean {
	if (row.analysisStatus !== "processing") {
		return false;
	}
	return now.getTime() - row.updatedAt.getTime() > thresholdMs;
}

export function buildStaleDiagnosticRecoveryRunKey(asOfDate: Date): string {
	const clock = getDhakaClockParts(asOfDate);
	const hh = String(clock.hour).padStart(2, "0");
	const bucketMinute = String(Math.floor(clock.minute / 5) * 5).padStart(
		2,
		"0",
	);
	return `${STALE_DIAGNOSTIC_RECOVERY_JOB_NAME}:${clock.dateKey}T${hh}:${bucketMinute}`;
}

export interface StaleDiagnosticRecoveryResult {
	scanned: number;
	recoveredCount: number;
	recoveredReportIds: string[];
}

/**
 * Transitions orphaned `diagnostic_reports` stuck in `processing` past the stale threshold
 * to `failed` cleanly so learners can immediately retry analysis (F-16).
 */
export async function recoverStaleProcessingDiagnosticReports(
	now: Date = new Date(),
	options?: {
		limit?: number;
		enrollmentId?: string;
		thresholdMs?: number;
	},
): Promise<StaleDiagnosticRecoveryResult> {
	const db = getDb();
	const limit = Math.min(200, Math.max(1, options?.limit ?? 50));
	const thresholdMs =
		options?.thresholdMs ?? resolveStaleDiagnosticThresholdMs();
	const cutoff = new Date(now.getTime() - thresholdMs);

	const candidates = await db
		.select({
			id: diagnosticReports.id,
			analysisStatus: diagnosticReports.analysisStatus,
			updatedAt: diagnosticReports.updatedAt,
		})
		.from(diagnosticReports)
		.where(
			and(
				eq(diagnosticReports.analysisStatus, "processing"),
				lte(diagnosticReports.updatedAt, cutoff),
				...(options?.enrollmentId
					? [eq(diagnosticReports.enrollmentId, options.enrollmentId)]
					: []),
			),
		)
		.limit(limit);

	const staleIds = candidates
		.filter((row) => isDiagnosticReportStuckProcessing(row, now, thresholdMs))
		.map((row) => row.id);

	if (staleIds.length === 0) {
		return {
			scanned: candidates.length,
			recoveredCount: 0,
			recoveredReportIds: [],
		};
	}

	const updated = await db
		.update(diagnosticReports)
		.set({
			analysisStatus: "failed",
			lastErrorCode: "ANALYSIS_STALE_TIMEOUT",
			lastErrorMessage:
				"Diagnostic analysis timed out before completing. Retry analysis to generate your Skill-Gap Report.",
		})
		.where(
			and(
				inArray(diagnosticReports.id, staleIds),
				eq(diagnosticReports.analysisStatus, "processing"),
			),
		)
		.returning({ id: diagnosticReports.id });

	return {
		scanned: candidates.length,
		recoveredCount: updated.length,
		recoveredReportIds: updated.map((r) => r.id),
	};
}

export async function runStaleDiagnosticRecoveryJob(options?: {
	asOfDate?: Date;
	limit?: number;
	enrollmentId?: string;
	runKey?: string;
	force?: boolean;
}): Promise<IdempotentJobResult> {
	const asOfDate = options?.asOfDate ?? new Date();
	const runKey =
		options?.runKey ?? buildStaleDiagnosticRecoveryRunKey(asOfDate);
	const limit = options?.limit ?? 50;

	return runIdempotentJob({
		jobName: STALE_DIAGNOSTIC_RECOVERY_JOB_NAME,
		runKey,
		force: options?.force,
		metadata: {
			asOfDate: asOfDate.toISOString(),
			limit,
			...(options?.enrollmentId ? { enrollmentId: options.enrollmentId } : {}),
		},
		execute: async () => {
			const result = await recoverStaleProcessingDiagnosticReports(asOfDate, {
				limit,
				enrollmentId: options?.enrollmentId,
			});
			return {
				itemsProcessed: result.scanned,
				itemsSucceeded: result.recoveredCount,
				itemsFailed: 0,
				metadata: {
					scanned: result.scanned,
					recoveredCount: result.recoveredCount,
				},
			};
		},
	});
}

export const staleDiagnosticRecoveryJobDefinition: ScheduledJobDefinition = {
	jobName: STALE_DIAGNOSTIC_RECOVERY_JOB_NAME,
	shouldRunOnTick: (clock) => clock.minute % 5 === 0,
	runForDate: (asOfDate) => runStaleDiagnosticRecoveryJob({ asOfDate }),
};
