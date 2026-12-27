const DEFAULT_SAFE_TEST_DATABASE_URL =
	"postgresql://test:test@127.0.0.1:5432/pathvani_test";
const BLOCKED_UNSAFE_TEST_DATABASE_URL =
	"postgresql://test:test@127.0.0.1:54399/pathvani_test_blocked";

/**
 * Verifies a PostgreSQL connection string targets a dedicated test database
 * (database name ending with `_test` or equal to `test`) so tests can never
 * accidentally mutate a shared development, staging, or production database.
 */
export function isSafeTestDatabaseUrl(
	url: string | undefined,
	allowUnsafeOverride = process.env.ALLOW_NON_TEST_DATABASE_IN_TESTS === "true",
): boolean {
	if (!url?.trim()) {
		return false;
	}
	if (allowUnsafeOverride) {
		return true;
	}
	try {
		const parsed = new URL(url.trim());
		const dbName = parsed.pathname.replace(/^\/+/, "").toLowerCase();
		return dbName === "test" || dbName.endsWith("_test");
	} catch {
		return false;
	}
}

export function initTestEnv(): void {
	process.env.NODE_ENV = "test";
	process.env.ENABLE_BACKGROUND_JOBS = "false";
	delete process.env.AI_CUSTOM_PROVIDER;
	process.env.AI_PROVIDER = "sandbox";
	process.env.STORAGE_PROVIDER = "sandbox";
	process.env.PAYMENT_PROVIDER_MODE = "sandbox";
	process.env.VIDEO_PROVIDER = "sandbox";
	process.env.ENABLE_REALTIME_SOCKET = "false";

	const candidateUrl =
		process.env.TEST_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();

	if (candidateUrl) {
		process.env.DATABASE_URL = isSafeTestDatabaseUrl(candidateUrl)
			? candidateUrl
			: BLOCKED_UNSAFE_TEST_DATABASE_URL;
	} else {
		process.env.DATABASE_URL = DEFAULT_SAFE_TEST_DATABASE_URL;
	}

	process.env.JWT_ACCESS_SECRET ??= "test-access-secret";
	process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";
	process.env.REDIS_HOST ??= "127.0.0.1";
	process.env.SMTP_USERNAME ??= "test";
	process.env.SMTP_PASSWORD ??= "test";
	process.env.EMAIL_SENDER ??= "test@example.com";
}

export async function probeTestDatabase(): Promise<boolean> {
	if (!isSafeTestDatabaseUrl(process.env.DATABASE_URL)) {
		return false;
	}
	if (process.env.DATABASE_URL === BLOCKED_UNSAFE_TEST_DATABASE_URL) {
		return false;
	}
	try {
		const { getPool } = await import("../../db/index.js");
		await getPool().query("SELECT 1");
		return true;
	} catch {
		return false;
	}
}

/**
 * Runs an isolated test teardown callback inside a transaction that explicitly
 * permits deleting append-only ledger rows (`score_ledger`, `xp_events`,
 * `audit_logs`, `practice_credit_ledger`) strictly for `_test` databases.
 */
export async function withTestLedgerCleanup<T>(
	fn: (tx: unknown) => Promise<T>,
): Promise<T> {
	if (!isSafeTestDatabaseUrl(process.env.DATABASE_URL)) {
		throw new Error("Refusing to run ledger cleanup outside a _test database.");
	}
	const { sql } = await import("drizzle-orm");
	const { getDb } = await import("../../db/index.js");
	return getDb().transaction(async (tx) => {
		await tx.execute(sql`SET LOCAL app.allow_test_ledger_cleanup = 'on'`);
		return fn(tx);
	});
}

initTestEnv();
