import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { isSafeTestDatabaseUrl } from "./helpers/test-env.js";

test("isSafeTestDatabaseUrl allows dedicated _test databases and rejects shared/live database names", () => {
	assert.equal(
		isSafeTestDatabaseUrl(
			"postgresql://test:test@127.0.0.1:5432/pathvani_test",
			false,
		),
		true,
	);
	assert.equal(
		isSafeTestDatabaseUrl("postgresql://test:test@127.0.0.1:5432/test", false),
		true,
	);
	assert.equal(
		isSafeTestDatabaseUrl(
			"postgresql://user:pass@ep-cool.neon.tech/neondb?sslmode=require",
			false,
		),
		false,
	);
	assert.equal(
		isSafeTestDatabaseUrl(
			"postgresql://user:pass@127.0.0.1:5432/pathvani",
			false,
		),
		false,
	);
	assert.equal(
		isSafeTestDatabaseUrl(
			"postgresql://user:pass@127.0.0.1:5432/postgres",
			false,
		),
		false,
	);
	assert.equal(isSafeTestDatabaseUrl("", false), false);
	assert.equal(isSafeTestDatabaseUrl(undefined, false), false);
});

test("NODE_ENV=test prevents src/config/index.ts from loading .env into process.env", () => {
	const script = `
import { getEnvConfig } from "./src/config/index.ts";
try {
	getEnvConfig();
	console.log(JSON.stringify({ loadedFromDotenv: true, db: process.env.DATABASE_URL ? "SET" : "UNSET" }));
} catch {
	console.log(JSON.stringify({ loadedFromDotenv: false, db: process.env.DATABASE_URL ? "SET" : "UNSET" }));
}
`;
	const cleanEnv: NodeJS.ProcessEnv = {
		PATH: process.env.PATH,
		SystemRoot: process.env.SystemRoot,
		NODE_ENV: "test",
	};

	const result = spawnSync(
		process.execPath,
		["--import", "tsx", "--input-type=module"],
		{
			input: script,
			encoding: "utf8",
			env: cleanEnv,
		},
	);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const lines = result.stdout
		.trim()
		.split(/\r?\n/)
		.filter((line) => line.startsWith("{"));
	const parsed = JSON.parse(lines[lines.length - 1] ?? "{}") as {
		loadedFromDotenv?: boolean;
		db?: string;
	};
	assert.equal(parsed.loadedFromDotenv, false);
	assert.equal(parsed.db, "UNSET");
});
