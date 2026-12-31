import {
	and,
	count,
	desc,
	eq,
	gte,
	ilike,
	lte,
	or,
	type SQL,
} from "drizzle-orm";
import { type Database, getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import {
	type AuditLog,
	auditLogs,
	type NewAuditLog,
} from "../../db/schema/governance.js";
import { AppError } from "../../utils/app-error.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import type { ListAuditLogsQuery } from "./audit-log.validation.js";

export type DbTransaction = Parameters<
	Parameters<Database["transaction"]>[0]
>[0];
export type DbOrTx = Database | DbTransaction;

export interface RecordAuditLogInput {
	category: NewAuditLog["category"];
	actorUserId?: string | null;
	targetType: string;
	targetId?: string | null;
	action: string;
	metadata?: Record<string, unknown>;
}

export interface AuditLogWithActor extends AuditLog {
	actor: {
		id: string;
		fullName: string;
		email: string | null;
	} | null;
}

export interface ListAuditLogsResult {
	items: AuditLogWithActor[];
	meta: PaginationMeta;
}

const SENSITIVE_METADATA_KEY_PATTERN =
	/(password|secret|token|cookie|authorization|otp|hash)/i;

function sanitizeMetadataValue(value: unknown, depth = 0): unknown {
	if (depth > 4) {
		return "[TRUNCATED]";
	}
	if (Array.isArray(value)) {
		return value.map((item) => sanitizeMetadataValue(item, depth + 1));
	}
	if (value !== null && typeof value === "object") {
		const sanitized: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(
			value as Record<string, unknown>,
		)) {
			if (SENSITIVE_METADATA_KEY_PATTERN.test(key)) {
				continue;
			}
			sanitized[key] = sanitizeMetadataValue(entry, depth + 1);
		}
		return sanitized;
	}
	return value;
}

function sanitizeMetadata(
	metadata?: Record<string, unknown>,
): Record<string, unknown> {
	if (!metadata) {
		return {};
	}
	return sanitizeMetadataValue(metadata) as Record<string, unknown>;
}

export async function recordAuditLog(
	input: RecordAuditLogInput,
	dbOrTx: DbOrTx = getDb(),
): Promise<AuditLog> {
	const inserted = await dbOrTx
		.insert(auditLogs)
		.values({
			category: input.category,
			actorUserId: input.actorUserId ?? null,
			targetType: input.targetType,
			targetId: input.targetId ?? null,
			action: input.action,
			metadata: sanitizeMetadata(input.metadata),
		})
		.returning();

	const created = inserted[0];
	if (!created) {
		throw new AppError(
			500,
			"AUDIT_LOG_WRITE_FAILED",
			"Failed to record audit log entry.",
		);
	}

	return created;
}

export async function listAuditLogs(
	query: ListAuditLogsQuery,
): Promise<ListAuditLogsResult> {
	const db = getDb();
	const conditions: SQL[] = [];

	if (query.category) {
		conditions.push(eq(auditLogs.category, query.category));
	}
	if (query.actorUserId) {
		conditions.push(eq(auditLogs.actorUserId, query.actorUserId));
	}
	if (query.targetType) {
		conditions.push(eq(auditLogs.targetType, query.targetType));
	}
	if (query.targetId) {
		conditions.push(eq(auditLogs.targetId, query.targetId));
	}
	if (query.action) {
		conditions.push(eq(auditLogs.action, query.action));
	}
	if (query.from) {
		conditions.push(gte(auditLogs.createdAt, new Date(query.from)));
	}
	if (query.to) {
		conditions.push(lte(auditLogs.createdAt, new Date(query.to)));
	}
	if (query.search) {
		const pattern = `%${query.search.replace(/[\\%_]/g, "\\$&")}%`;
		const searchCond = or(
			ilike(auditLogs.action, pattern),
			ilike(auditLogs.targetType, pattern),
			ilike(users.fullName, pattern),
			ilike(users.email, pattern),
		);
		if (searchCond) {
			conditions.push(searchCond);
		}
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, rows] = await Promise.all([
		db
			.select({ total: count() })
			.from(auditLogs)
			.leftJoin(users, eq(auditLogs.actorUserId, users.id))
			.where(whereClause),
		db
			.select({
				log: auditLogs,
				actorFullName: users.fullName,
				actorEmail: users.email,
			})
			.from(auditLogs)
			.leftJoin(users, eq(auditLogs.actorUserId, users.id))
			.where(whereClause)
			.orderBy(desc(auditLogs.createdAt))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;

	return {
		items: rows.map((row) => ({
			...row.log,
			actor: row.log.actorUserId
				? {
						id: row.log.actorUserId,
						fullName: row.actorFullName ?? "System",
						email: row.actorEmail ?? null,
					}
				: null,
		})),
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

export const auditLogService = {
	recordAuditLog,
	listAuditLogs,
};
