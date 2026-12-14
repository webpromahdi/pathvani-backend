import type { Server } from "node:http";
import app from "./app.js";
import { getEnvConfig } from "./config/index.js";
import { closeDb } from "./db/index.js";
import { closeRedis } from "./lib/redis.js";
import { seedDefaultRoles } from "./utils/seed.js";

async function main(): Promise<void> {
	const config = getEnvConfig();

	await seedDefaultRoles();

	const server: Server = app.listen(config.PORT, () => {
		console.log(`Server is running on port ${config.PORT}`);
	});

	let shuttingDown = false;
	async function shutdown(signal: string): Promise<void> {
		if (shuttingDown) {
			return;
		}
		shuttingDown = true;
		console.log(`Received ${signal}. Shutting down gracefully...`);
		server.close(async () => {
			await Promise.allSettled([closeRedis(), closeDb()]);
			process.exit(0);
		});
	}

	process.on("SIGINT", () => {
		void shutdown("SIGINT");
	});

	process.on("SIGTERM", () => {
		void shutdown("SIGTERM");
	});
}

main().catch(async (error) => {
	console.error(
		"[Server] Failed to start:",
		error instanceof Error ? error.message : error,
	);
	await Promise.allSettled([closeRedis(), closeDb()]);
	process.exit(1);
});
