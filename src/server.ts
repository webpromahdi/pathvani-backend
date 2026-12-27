import { createServer, type Server } from "node:http";
import app from "./app.js";
import { getEnvConfig } from "./config/index.js";
import { closeDb, getPool } from "./db/index.js";
import { startBackgroundJobs, stopBackgroundJobs } from "./jobs/index.js";
import { verifyEmailConnection } from "./lib/email.js";
import {
	closeRealtimeServer,
	initRealtimeServer,
} from "./lib/realtime/socket-server.js";
import { closeRedis, getRedisClient } from "./lib/redis.js";
import { waitForActiveMissionGenerations } from "./modules/career-quest/career-quest-ai.service.js";
import { registerInterviewSocketHandlers } from "./modules/interview/live-session.service.js";
import { seedDefaultRoles } from "./utils/seed.js";

async function main(): Promise<void> {
	const config = getEnvConfig();

	await getPool().query("SELECT 1");
	console.log("Database connected successfully.");

	const redis = await getRedisClient();
	await redis.ping();
	console.log("Redis connected successfully.");

	await verifyEmailConnection();
	console.log("Nodemailer connected successfully.");

	await seedDefaultRoles();

	if (startBackgroundJobs()) {
		console.log("Background job scheduler started (Asia/Dhaka).");
	}

	const server: Server = createServer(app);
	if (config.ENABLE_REALTIME_SOCKET) {
		registerInterviewSocketHandlers();
		await initRealtimeServer(server);
		console.log("Realtime Socket.IO server attached (/interviews).");
	}
	server.listen(config.PORT, () => {
		console.log(`Server is running on port ${config.PORT}`);
	});

	let shuttingDown = false;
	async function shutdown(signal: string): Promise<void> {
		if (shuttingDown) {
			return;
		}
		shuttingDown = true;
		console.log(`Received ${signal}. Shutting down gracefully...`);
		stopBackgroundJobs();
		await closeRealtimeServer();
		if (server.listening) {
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
			});
		}
		await waitForActiveMissionGenerations();
		await Promise.allSettled([closeRedis(), closeDb()]);
		process.exit(0);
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
	stopBackgroundJobs();
	await closeRealtimeServer();
	await Promise.allSettled([closeRedis(), closeDb()]);
	process.exit(1);
});
