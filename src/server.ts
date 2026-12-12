import app from "./app.js";
import { closeDb } from "./db/index.js";
import { getEnvConfig } from "./lib/config.js";
import { closeRedis } from "./lib/redis.js";

const config = getEnvConfig();

const server = app.listen(config.PORT, () => {
	console.log(`Server is running on port ${config.PORT}`);
});

async function shutdown(signal: string): Promise<void> {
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
