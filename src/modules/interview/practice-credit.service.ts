import { desc, eq } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { enrollments } from "../../db/schema/enrollment.js";
import {
	type PracticeCreditLedgerEntry,
	practiceCreditLedger,
} from "../../db/schema/interview.js";
import { AppError } from "../../utils/app-error.js";
import type { DbOrTx } from "../audit-log/audit-log.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	DEFAULT_CONFIGURATION_PAYLOADS,
	practiceCreditsPayloadSchema,
} from "../configuration/configuration.validation.js";

export type PracticeCreditEventType = PracticeCreditLedgerEntry["eventType"];

/**
 * Pure balance transition enforcing non-negative floor and max credit cap.
 */
export function computeNextPracticeCreditBalance(params: {
	currentBalance: number;
	delta: number;
	maxCredits: number;
}): number {
	const { currentBalance, delta, maxCredits } = params;
	if (delta < 0 && currentBalance + delta < 0) {
		throw new AppError(
			409,
			"INSUFFICIENT_PRACTICE_CREDITS",
			"Insufficient Practice Credits for this action.",
		);
	}
	const rawNext = currentBalance + delta;
	if (delta > 0) {
		return Math.min(maxCredits, rawNext);
	}
	return Math.max(0, rawNext);
}

export async function loadPracticeCreditsConfig(dbOrTx: DbOrTx = getDb()) {
	try {
		const active = await getActiveConfiguration(
			"practice_credits",
			null,
			dbOrTx,
		);
		const parsed = practiceCreditsPayloadSchema.safeParse(active.payload);
		if (parsed.success) {
			return parsed.data;
		}
	} catch {
		// Fall back to versioned defaults if config row is absent in isolated dev DB.
	}
	return DEFAULT_CONFIGURATION_PAYLOADS.practice_credits;
}

export async function getPracticeCreditBalance(
	enrollmentId: string,
	dbOrTx: DbOrTx = getDb(),
): Promise<number> {
	const [latest] = await dbOrTx
		.select({ balanceAfter: practiceCreditLedger.balanceAfter })
		.from(practiceCreditLedger)
		.where(eq(practiceCreditLedger.enrollmentId, enrollmentId))
		.orderBy(desc(practiceCreditLedger.createdAt))
		.limit(1);

	if (latest) {
		return latest.balanceAfter;
	}
	const cfg = await loadPracticeCreditsConfig(dbOrTx);
	return cfg.initialCredits;
}

/**
 * Append-only Practice Credit mutation protected by `enrollments` row lock
 * and idempotency key deduplication. Never UPDATEs or DELETEs ledger rows.
 */
export async function recordPracticeCreditEvent(
	input: {
		enrollmentId: string;
		userId: string;
		interviewId?: string | null;
		eventType: PracticeCreditEventType;
		delta: number;
		idempotencyKey: string;
		note?: string;
	},
	dbOrTx: DbOrTx = getDb(),
): Promise<PracticeCreditLedgerEntry> {
	const execute = async (tx: DbOrTx): Promise<PracticeCreditLedgerEntry> => {
		const [existing] = await tx
			.select()
			.from(practiceCreditLedger)
			.where(eq(practiceCreditLedger.idempotencyKey, input.idempotencyKey))
			.limit(1);
		if (existing) {
			return existing;
		}

		// Lock owning enrollment row to serialize concurrent credit transitions
		await tx
			.select({ id: enrollments.id })
			.from(enrollments)
			.where(eq(enrollments.id, input.enrollmentId))
			.for("update");

		const cfg = await loadPracticeCreditsConfig(tx);
		const currentBalance = await getPracticeCreditBalance(
			input.enrollmentId,
			tx,
		);
		const balanceAfter = computeNextPracticeCreditBalance({
			currentBalance,
			delta: input.delta,
			maxCredits: cfg.maxCredits,
		});

		const [inserted] = await tx
			.insert(practiceCreditLedger)
			.values({
				enrollmentId: input.enrollmentId,
				userId: input.userId,
				interviewId: input.interviewId ?? null,
				eventType: input.eventType,
				delta: input.delta,
				balanceAfter,
				idempotencyKey: input.idempotencyKey,
				note: input.note ?? null,
			})
			.returning();

		if (!inserted) {
			throw new AppError(
				500,
				"CREDIT_LEDGER_INSERT_FAILED",
				"Failed to record practice credit event.",
			);
		}
		return inserted;
	};

	if (dbOrTx === getDb()) {
		return getDb().transaction(async (tx) => execute(tx));
	}
	return execute(dbOrTx);
}
