import {
	and,
	asc,
	count,
	desc,
	eq,
	inArray,
	isNull,
	max,
	or,
	type SQL,
} from "drizzle-orm";
import { getDb } from "../../db/index.js";
import { careerTracks } from "../../db/schema/career-track.js";
import { type Configuration, configurations } from "../../db/schema/scoring.js";
import { AppError } from "../../utils/app-error.js";
import type { UserRole } from "../../utils/jwt.js";
import type { PaginationMeta } from "../../utils/send-response.js";
import { type DbOrTx, recordAuditLog } from "../audit-log/audit-log.service.js";
import {
	type ConfigType,
	type ConfigurationPayloadMap,
	type CreateConfigurationInput,
	type GetActiveConfigurationsQuery,
	type ListConfigurationsQuery,
	PUBLIC_SAFE_CONFIG_TYPES,
} from "./configuration.validation.js";

export interface TypedConfiguration<T extends ConfigType>
	extends Omit<Configuration, "configType" | "payload"> {
	configType: T;
	payload: ConfigurationPayloadMap[T];
}

export interface ListConfigurationsResult {
	items: Configuration[];
	meta: PaginationMeta;
}

interface PgErrorShape {
	code?: string;
	cause?: {
		code?: string;
	};
}

function isPgUniqueViolation(err: unknown): boolean {
	if (typeof err !== "object" || err === null) {
		return false;
	}
	const pgErr = err as PgErrorShape;
	return (pgErr.code ?? pgErr.cause?.code) === "23505";
}

export const CONFIG_CACHE_TTL_MS = 60_000;

interface CachedConfigEntry {
	value: Configuration;
	expiresAt: number;
}

const activeConfigCache = new Map<string, CachedConfigEntry>();

function buildConfigCacheKey(
	configType: ConfigType,
	careerTrackId?: string | null,
): string {
	return `${configType}:${careerTrackId ?? "global"}`;
}

export function clearConfigurationCache(configType?: ConfigType): void {
	if (!configType) {
		activeConfigCache.clear();
		return;
	}
	const prefix = `${configType}:`;
	for (const key of activeConfigCache.keys()) {
		if (key.startsWith(prefix)) {
			activeConfigCache.delete(key);
		}
	}
}

export function getCachedActiveConfigurationForTest<T extends ConfigType>(
	configType: T,
	careerTrackId?: string | null,
	nowMs: number = Date.now(),
): TypedConfiguration<T> | undefined {
	const key = buildConfigCacheKey(configType, careerTrackId);
	const entry = activeConfigCache.get(key);
	if (!entry) {
		return undefined;
	}
	if (entry.expiresAt <= nowMs) {
		activeConfigCache.delete(key);
		return undefined;
	}
	return entry.value as TypedConfiguration<T>;
}

export function setCachedActiveConfigurationForTest<T extends ConfigType>(
	configType: T,
	careerTrackId: string | null | undefined,
	value: TypedConfiguration<T>,
	nowMs: number = Date.now(),
): void {
	activeConfigCache.set(buildConfigCacheKey(configType, careerTrackId), {
		value,
		expiresAt: nowMs + CONFIG_CACHE_TTL_MS,
	});
}

export async function getActiveConfiguration<T extends ConfigType>(
	configType: T,
	careerTrackId?: string | null,
	dbOrTx?: DbOrTx,
): Promise<TypedConfiguration<T>> {
	if (!dbOrTx) {
		const cached = getCachedActiveConfigurationForTest(
			configType,
			careerTrackId,
		);
		if (cached) {
			return cached;
		}
	}

	const db = dbOrTx ?? getDb();

	const scopeCondition = careerTrackId
		? or(
				eq(configurations.careerTrackId, careerTrackId),
				isNull(configurations.careerTrackId),
			)
		: isNull(configurations.careerTrackId);

	const rows = await db
		.select()
		.from(configurations)
		.where(
			and(
				eq(configurations.configType, configType),
				eq(configurations.isActive, true),
				scopeCondition,
			),
		);

	const trackOverride = careerTrackId
		? rows.find((row) => row.careerTrackId === careerTrackId)
		: undefined;
	const globalDefault = rows.find((row) => row.careerTrackId === null);
	const resolved = trackOverride ?? globalDefault;

	if (!resolved) {
		throw new AppError(
			500,
			"CONFIGURATION_MISSING",
			`No active configuration found for "${configType}". Run the foundation seed script.`,
		);
	}

	if (!dbOrTx) {
		setCachedActiveConfigurationForTest(
			configType,
			careerTrackId,
			resolved as TypedConfiguration<T>,
		);
	}

	return resolved as TypedConfiguration<T>;
}

export async function getActiveConfigurations(
	query: GetActiveConfigurationsQuery,
	callerRole: UserRole,
): Promise<Configuration[]> {
	const isAdmin = callerRole === "platform_admin";

	if (query.configType) {
		if (!isAdmin && !PUBLIC_SAFE_CONFIG_TYPES.includes(query.configType)) {
			throw new AppError(
				403,
				"FORBIDDEN",
				"You do not have permission to view this configuration type.",
			);
		}
	}

	const db = getDb();
	const allowedTypes: ConfigType[] = query.configType
		? [query.configType]
		: isAdmin
			? [
					"scoring_weights",
					"unlock_thresholds",
					"xp_caps",
					"subscription_plans",
					"ai_limits",
					"freshness_rules",
					"pause_limits",
					"practice_credits",
					"career_quest_rules",
					"mentor_compensation",
					"admin_notification_rules",
				]
			: [...PUBLIC_SAFE_CONFIG_TYPES];

	const scopeCondition = query.careerTrackId
		? or(
				eq(configurations.careerTrackId, query.careerTrackId),
				isNull(configurations.careerTrackId),
			)
		: isNull(configurations.careerTrackId);

	const rows = await db
		.select()
		.from(configurations)
		.where(
			and(
				eq(configurations.isActive, true),
				inArray(configurations.configType, allowedTypes),
				scopeCondition,
			),
		)
		.orderBy(asc(configurations.configType));

	// Track-specific active configs override global active configs per configType
	const resolvedByType = new Map<ConfigType, Configuration>();
	for (const row of rows) {
		const existing = resolvedByType.get(row.configType);
		if (!existing || row.careerTrackId !== null) {
			resolvedByType.set(row.configType, row);
		}
	}

	return Array.from(resolvedByType.values());
}

export async function listConfigurations(
	query: ListConfigurationsQuery,
): Promise<ListConfigurationsResult> {
	const db = getDb();
	const conditions: SQL[] = [];

	if (query.configType) {
		conditions.push(eq(configurations.configType, query.configType));
	}
	if (query.careerTrackId) {
		conditions.push(eq(configurations.careerTrackId, query.careerTrackId));
	}
	if (query.isActive !== undefined) {
		conditions.push(eq(configurations.isActive, query.isActive));
	}

	const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
	const offset = (query.page - 1) * query.limit;

	const [countRows, items] = await Promise.all([
		db.select({ total: count() }).from(configurations).where(whereClause),
		db
			.select()
			.from(configurations)
			.where(whereClause)
			.orderBy(asc(configurations.configType), desc(configurations.version))
			.limit(query.limit)
			.offset(offset),
	]);

	const total = countRows[0]?.total ?? 0;

	return {
		items,
		meta: {
			page: query.page,
			limit: query.limit,
			total,
		},
	};
}

export async function publishConfigurationVersion(
	actorUserId: string,
	input: CreateConfigurationInput,
): Promise<Configuration> {
	const db = getDb();
	const careerTrackId = input.careerTrackId ?? null;

	try {
		const created = await db.transaction(async (tx) => {
			if (careerTrackId) {
				const trackRows = await tx
					.select({ id: careerTracks.id })
					.from(careerTracks)
					.where(eq(careerTracks.id, careerTrackId))
					.limit(1);

				if (!trackRows[0]) {
					throw new AppError(
						404,
						"CAREER_TRACK_NOT_FOUND",
						"Career track not found.",
					);
				}
			}

			const scopeCondition = careerTrackId
				? eq(configurations.careerTrackId, careerTrackId)
				: isNull(configurations.careerTrackId);

			const maxRows = await tx
				.select({ maxVersion: max(configurations.version) })
				.from(configurations)
				.where(
					and(eq(configurations.configType, input.configType), scopeCondition),
				);

			const previousVersion = maxRows[0]?.maxVersion ?? 0;
			const nextVersion = previousVersion + 1;

			await tx
				.update(configurations)
				.set({ isActive: false })
				.where(
					and(
						eq(configurations.configType, input.configType),
						scopeCondition,
						eq(configurations.isActive, true),
					),
				);

			const inserted = await tx
				.insert(configurations)
				.values({
					configType: input.configType,
					careerTrackId,
					version: nextVersion,
					isActive: true,
					payload: input.payload,
					createdBy: actorUserId,
					effectiveFrom: input.effectiveFrom
						? new Date(input.effectiveFrom)
						: new Date(),
				})
				.returning();

			const created = inserted[0];
			if (!created) {
				throw new AppError(
					500,
					"CONFIGURATION_CREATE_FAILED",
					"Failed to publish configuration version.",
				);
			}

			await recordAuditLog(
				{
					category: "admin_action",
					actorUserId,
					targetType: "configuration",
					targetId: created.id,
					action: "configuration.version_published",
					metadata: {
						configType: created.configType,
						careerTrackId: created.careerTrackId,
						version: created.version,
						previousVersion: previousVersion > 0 ? previousVersion : null,
					},
				},
				tx,
			);

			return created;
		});
		clearConfigurationCache(input.configType);
		return created;
	} catch (error) {
		if (isPgUniqueViolation(error)) {
			throw new AppError(
				409,
				"CONFIGURATION_VERSION_CONFLICT",
				"A concurrent configuration update occurred. Please retry.",
			);
		}
		throw error;
	}
}

export const configurationService = {
	getActiveConfiguration,
	getActiveConfigurations,
	listConfigurations,
	publishConfigurationVersion,
};
