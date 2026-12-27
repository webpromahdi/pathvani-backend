import crypto from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { getEnvConfig } from "../config/index.js";
import { getDb, getPool } from "../db/index.js";
import { type BackgroundJobRun, backgroundJobRuns } from "../db/schema/jobs.js";
import { getRedisClient } from "../lib/redis.js";
import {
	getDhakaDateString,
	getIsoWeekdayOfDateKey,
	getMondayOfDhakaWeek,
} from "../utils/dhaka-date.js";

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const DEFAULT_LOCK_TTL_SECONDS = 300;
const TICK_INTERVAL_MS = 60_000;
const STARTUP_CATCHUP_DELAY_MS = 5_000;

export interface DhakaClockParts {
	dateKey: string;
	hour: number;
	minute: number;
	isoWeekday: number;
	mondayDateKey: string;
}

export interface JobExecutionMetrics {
	itemsProcessed: number;
	itemsSucceeded: number;
	itemsFailed: number;
	metadata?: Record<string, unknown>;
}

export interface IdempotentJobResult {
	jobName: string;
	runKey: string;
	skipped: boolean;
	skipReason?: "lock_busy" | "already_completed" | "already_running";
	run?: BackgroundJobRun;
	metrics?: JobExecutionMetrics;
	errorMessage?: string;
}

export interface ScheduledJobDefinition {
	jobName: string;
	shouldRunOnTick: (clock: DhakaClockParts) => boolean;
	runForDate: (asOfDate: Date) => Promise<IdempotentJobResult>;
}

export function getDhakaClockParts(date: Date = new Date()): DhakaClockParts {
	const shifted = new Date(date.getTime() + DHAKA_OFFSET_MS);
	const dateKey = getDhakaDateString(date);
	return {
		dateKey,
		hour: shifted.getUTCHours(),
		minute: shifted.getUTCMinutes(),
		isoWeekday: getIsoWeekdayOfDateKey(dateKey),
		mondayDateKey: getMondayOfDhakaWeek(dateKey),
	};
}

/**
 * Acquires a distributed lock via Redis (`SET lock:job:<name> NX EX 300`),
 * falling back seamlessly to a PostgreSQL session advisory lock when Redis
 * is unavailable so multi-instance deployments never double-execute jobs.
 */
async function withDistributedJobLock<T>(
	jobName: string,
	ttlSeconds: number,
	fn: () => Promise<T>,
): Promise<{ acquired: true; value: T } | { acquired: false }> {
	const lockKey = `lock:job:${jobName}`;
	const lockToken = crypto.randomUUID();

	// 1. Prefer Redis distributed lock
	try {
		const redis = await getRedisClient();
		if (redis.isReady) {
			const ok = await redis.set(lockKey, lockToken, {
				NX: true,
				EX: ttlSeconds,
			});
			if (!ok) {
				return { acquired: false };
			}
			const renewIntervalMs = Math.max(
				10_000,
				Math.floor((ttlSeconds * 1000) / 3),
			);
			const renewTimer = setInterval(() => {
				void redis
					.eval(
						`if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("expire", KEYS[1], ARGV[2]) else return 0 end`,
						{ keys: [lockKey], arguments: [lockToken, String(ttlSeconds)] },
					)
					.catch(() => {
						// Best-effort heartbeat renewal
					});
			}, renewIntervalMs);
			renewTimer.unref?.();
			try {
				const value = await fn();
				return { acquired: true, value };
			} finally {
				clearInterval(renewTimer);
				// Release only if our token still owns the lock
				await redis
					.eval(
						`if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`,
						{ keys: [lockKey], arguments: [lockToken] },
					)
					.catch(() => {
						// Best-effort lock release; TTL guarantees safety
					});
			}
		}
	} catch {
		// Fall through to PostgreSQL advisory lock when Redis is unreachable
	}

	// 2. Fallback: PostgreSQL session advisory lock on a dedicated pool client
	const pool = getPool();
	const client = await pool.connect();
	const pgLockKey = `pathvani:job:${jobName}`;
	let acquiredPg = false;
	try {
		const res = await client.query<{ locked: boolean }>(
			"SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
			[pgLockKey],
		);
		acquiredPg = res.rows[0]?.locked === true;
		if (!acquiredPg) {
			return { acquired: false };
		}
		const value = await fn();
		return { acquired: true, value };
	} finally {
		if (acquiredPg) {
			await client
				.query("SELECT pg_advisory_unlock(hashtext($1))", [pgLockKey])
				.catch(() => {
					// Ignore unlock errors on closing connection
				});
		}
		client.release();
	}
}

/**
 * Executes a background job with:
 * 1. Redis / PostgreSQL distributed lock (`lock:job:<jobName>`)
 * 2. Idempotent `background_job_runs.run_key` claim (`ON CONFLICT DO NOTHING`)
 * 3. Audit-friendly metrics & failure status persistence for clean retries
 */
export async function runIdempotentJob(params: {
	jobName: string;
	runKey: string;
	metadata?: Record<string, unknown>;
	force?: boolean;
	lockTtlSeconds?: number;
	execute: () => Promise<JobExecutionMetrics>;
}): Promise<IdempotentJobResult> {
	const {
		jobName,
		runKey,
		metadata = {},
		force = false,
		lockTtlSeconds = DEFAULT_LOCK_TTL_SECONDS,
		execute,
	} = params;

	const lockResult = await withDistributedJobLock(
		jobName,
		lockTtlSeconds,
		async (): Promise<IdempotentJobResult> => {
			const db = getDb();
			const now = new Date();

			const insertedRows = await db
				.insert(backgroundJobRuns)
				.values({
					jobName,
					runKey,
					status: "running",
					attemptCount: 1,
					itemsProcessed: 0,
					itemsSucceeded: 0,
					itemsFailed: 0,
					metadata,
					startedAt: now,
				})
				.onConflictDoNothing({
					target: backgroundJobRuns.runKey,
				})
				.returning();

			let runRow = insertedRows[0];

			if (!runRow) {
				const existingRows = await db
					.select()
					.from(backgroundJobRuns)
					.where(eq(backgroundJobRuns.runKey, runKey))
					.limit(1);
				const existing = existingRows[0];
				if (!existing) {
					return {
						jobName,
						runKey,
						skipped: true,
						skipReason: "already_running",
					};
				}

				if (existing.status === "completed" && !force) {
					return {
						jobName,
						runKey,
						skipped: true,
						skipReason: "already_completed",
						run: existing,
					};
				}

				if (existing.status === "running") {
					return {
						jobName,
						runKey,
						skipped: true,
						skipReason: "already_running",
						run: existing,
					};
				}

				const retriedRows = await db
					.update(backgroundJobRuns)
					.set({
						status: "running",
						attemptCount: sql`${backgroundJobRuns.attemptCount} + 1`,
						errorSummary: null,
						metadata: { ...existing.metadata, ...metadata },
						startedAt: now,
						completedAt: null,
					})
					.where(eq(backgroundJobRuns.id, existing.id))
					.returning();
				runRow = retriedRows[0] ?? existing;
			}

			try {
				const metrics = await execute();
				const completedRows = await db
					.update(backgroundJobRuns)
					.set({
						status: "completed",
						itemsProcessed: metrics.itemsProcessed,
						itemsSucceeded: metrics.itemsSucceeded,
						itemsFailed: metrics.itemsFailed,
						metadata: {
							...runRow.metadata,
							...(metrics.metadata ?? {}),
						},
						completedAt: new Date(),
					})
					.where(eq(backgroundJobRuns.id, runRow.id))
					.returning();

				return {
					jobName,
					runKey,
					skipped: false,
					run: completedRows[0] ?? runRow,
					metrics,
				};
			} catch (error) {
				const errorMessage =
					error instanceof Error
						? error.message.slice(0, 1000)
						: "Background job failed unexpectedly.";

				const failedRows = await db
					.update(backgroundJobRuns)
					.set({
						status: "failed",
						errorSummary: errorMessage,
						completedAt: new Date(),
					})
					.where(eq(backgroundJobRuns.id, runRow.id))
					.returning();

				return {
					jobName,
					runKey,
					skipped: false,
					run: failedRows[0] ?? runRow,
					errorMessage,
				};
			}
		},
	);

	if (!lockResult.acquired) {
		return {
			jobName,
			runKey,
			skipped: true,
			skipReason: "lock_busy",
		};
	}

	return lockResult.value;
}

let activeInterval: NodeJS.Timeout | null = null;
let activeStartupTimer: NodeJS.Timeout | null = null;
let tickInFlight = false;

export function startJobScheduler(
	jobs: readonly ScheduledJobDefinition[],
	options?: {
		onStartupCatchup?: (asOfDate: Date) => Promise<void>;
	},
): boolean {
	const config = getEnvConfig();
	if (!config.ENABLE_BACKGROUND_JOBS) {
		return false;
	}
	if (activeInterval !== null) {
		return true;
	}

	const runTick = async () => {
		if (tickInFlight) {
			return;
		}
		tickInFlight = true;
		try {
			const now = new Date();
			const clock = getDhakaClockParts(now);
			for (const job of jobs) {
				if (!job.shouldRunOnTick(clock)) {
					continue;
				}
				try {
					await job.runForDate(now);
				} catch (error) {
					console.error(
						`[Jobs] Unhandled error in ${job.jobName}:`,
						error instanceof Error ? error.message : error,
					);
				}
			}
		} finally {
			tickInFlight = false;
		}
	};

	if (options?.onStartupCatchup) {
		const catchup = options.onStartupCatchup;
		activeStartupTimer = setTimeout(() => {
			activeStartupTimer = null;
			void catchup(new Date()).catch((error) => {
				console.error(
					"[Jobs] Startup catch-up sweep failed:",
					error instanceof Error ? error.message : error,
				);
			});
		}, STARTUP_CATCHUP_DELAY_MS);
		activeStartupTimer.unref();
	}

	activeInterval = setInterval(() => {
		void runTick();
	}, TICK_INTERVAL_MS);
	activeInterval.unref();
	return true;
}

export function stopJobScheduler(): void {
	if (activeStartupTimer !== null) {
		clearTimeout(activeStartupTimer);
		activeStartupTimer = null;
	}
	if (activeInterval !== null) {
		clearInterval(activeInterval);
		activeInterval = null;
	}
	tickInFlight = false;
}
