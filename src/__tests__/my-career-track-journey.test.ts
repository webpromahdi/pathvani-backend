import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";

let server: import("node:http").Server | undefined;
let baseUrl = "";

before(async () => {
	process.env.NODE_ENV = "test";
	process.env.AI_PROVIDER = "sandbox";
	process.env.STORAGE_PROVIDER = "sandbox";
	process.env.DATABASE_URL ??= "postgresql://test:test@127.0.0.1:5432/pathvani_test";
	process.env.JWT_ACCESS_SECRET ??= "test-access-secret";
	process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";
	process.env.REDIS_HOST ??= "127.0.0.1";
	process.env.SMTP_USERNAME ??= "test";
	process.env.SMTP_PASSWORD ??= "test";
	process.env.EMAIL_SENDER ??= "test@example.com";

	const { default: app } = await import("../app.js");
	server = app.listen(0);
	await new Promise<void>((resolve) => server?.once("listening", resolve));
	const address = server.address() as AddressInfo;
	baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
	if (server) {
		await new Promise<void>((resolve, reject) =>
			server?.close((error) => (error ? reject(error) : resolve())),
		);
	}
});

test("health endpoint exposes the standard success envelope", async () => {
	const response = await fetch(`${baseUrl}/`);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		success: true,
		message: "Pathvani backend is running",
	});
});

test("protected learner routes require authentication", async () => {
	const response = await fetch(
		`${baseUrl}/api/v1/diagnose/enrollments/00000000-0000-4000-8000-000000000001/session`,
	);
	assert.equal(response.status, 401);
	const body = (await response.json()) as {
		success: boolean;
		error?: { code?: string };
	};
	assert.equal(body.success, false);
	assert.equal(body.error?.code, "UNAUTHENTICATED");
});
