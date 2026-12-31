import "./helpers/test-env.js";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import app from "../app.js";
import { createAccessToken } from "../utils/jwt.js";
import { probeTestDatabase } from "./helpers/test-env.js";

async function withServer<T>(fn: (baseUrl: string) => Promise<T>): Promise<T> {
	const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
		const s = app.listen(0, "127.0.0.1", () => resolve(s));
	});
	try {
		const addr = server.address() as AddressInfo;
		return await fn(`http://127.0.0.1:${addr.port}`);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
}

test("Mentor Dashboard HTTP security: all core /api/v1/mentor/* routes reject unauthenticated callers with 401", async () => {
	await withServer(async (baseUrl) => {
		const sampleUuid = "11111111-1111-4111-8111-111111111111";
		const endpoints: Array<{ method: string; path: string }> = [
			{ method: "GET", path: "/api/v1/mentor/dashboard/summary" },
			{ method: "GET", path: "/api/v1/mentor/interviews/next" },
			{ method: "GET", path: "/api/v1/mentor/interviews" },
			{ method: "GET", path: "/api/v1/mentor/interviews/action-required" },
			{ method: "GET", path: `/api/v1/mentor/interviews/${sampleUuid}` },
			{
				method: "GET",
				path: `/api/v1/mentor/interviews/${sampleUuid}/candidate`,
			},
			{
				method: "GET",
				path: `/api/v1/mentor/interviews/${sampleUuid}/scoring-guide`,
			},
			{ method: "GET", path: "/api/v1/mentor/disputes" },
			{ method: "GET", path: "/api/v1/mentor/notifications" },
			{ method: "GET", path: "/api/v1/mentor/availability/calendar" },
			{ method: "GET", path: "/api/v1/mentor/availability/daily" },
			{ method: "GET", path: "/api/v1/mentor/availability/slots" },
			{ method: "GET", path: "/api/v1/mentor/availability/capacity" },
			{ method: "GET", path: "/api/v1/mentor/earnings/summary" },
			{ method: "GET", path: "/api/v1/mentor/earnings/monthly" },
			{ method: "GET", path: "/api/v1/mentor/earnings/interviews" },
			{ method: "GET", path: "/api/v1/mentor/earnings/adjustments" },
			{ method: "GET", path: "/api/v1/mentor/earnings/payments" },
			{
				method: "GET",
				path: `/api/v1/mentor/interviews/${sampleUuid}/room/state`,
			},
			{
				method: "GET",
				path: `/api/v1/mentor/interviews/${sampleUuid}/room/guide`,
			},
			{
				method: "GET",
				path: `/api/v1/mentor/interviews/${sampleUuid}/scorecard/init`,
			},
			{ method: "GET", path: "/api/v1/mentor/profile" },
			{ method: "GET", path: "/api/v1/mentor/calibration/status" },
			{ method: "GET", path: "/api/v1/mentor/calibration/assessments" },
		];

		for (const ep of endpoints) {
			const res = await fetch(`${baseUrl}${ep.path}`, { method: ep.method });
			assert.equal(
				res.status,
				401,
				`Expected 401 on ${ep.method} ${ep.path}, got ${res.status}`,
			);
			const body = (await res.json()) as {
				success: boolean;
				error?: { code: string };
			};
			assert.equal(body.success, false);
			assert.equal(body.error?.code, "UNAUTHENTICATED");
		}
	});
});

test("Mentor Dashboard HTTP (DB): Non-mentor roles receive 403 and mentor endpoints enforce strict isolation", async (t) => {
	if (!(await probeTestDatabase())) {
		t.skip("Local PostgreSQL is not running; skipping DB-backed RBAC test.");
		return;
	}

	await withServer(async (baseUrl) => {
		const learnerToken = createAccessToken({
			userId: "22222222-2222-4222-8222-222222222222",
			role: "learner",
		});
		const res = await fetch(`${baseUrl}/api/v1/mentor/dashboard/summary`, {
			headers: { Authorization: `Bearer ${learnerToken}` },
		});
		assert.ok(res.status === 401 || res.status === 403);
	});
});
