import { createClient, type RedisClientType } from "redis";
import { getEnvConfig } from "../config/index.js";

let client: RedisClientType | null = null;
let connectPromise: Promise<RedisClientType> | null = null;

export async function getRedisClient(): Promise<RedisClientType> {
	if (client?.isReady) {
		return client;
	}

	if (connectPromise) {
		return connectPromise;
	}

	if (!client) {
		const config = getEnvConfig();
		client = createClient({
			...(config.REDIS_USER ? { username: config.REDIS_USER } : {}),
			...(config.REDIS_PASSWORD ? { password: config.REDIS_PASSWORD } : {}),
			socket: {
				host: config.REDIS_HOST,
				port: config.REDIS_PORT,
				connectTimeout: 5000,
				reconnectStrategy: (retries: number) => {
					if (retries > 3) {
						return new Error("Max Redis reconnection attempts reached.");
					}
					return Math.min(retries * 100, 1000);
				},
			},
		});

		client.on("error", (err: Error) => {
			console.error("[Redis] Connection error:", err.message);
		});

		client.on("reconnecting", () => {
			console.warn("[Redis] Reconnecting...");
		});
	}

	const activeClient = client;

	if (!activeClient.isOpen) {
		connectPromise = activeClient
			.connect()
			.then(() => activeClient)
			.finally(() => {
				connectPromise = null;
			});
		return connectPromise;
	}

	return activeClient;
}

export async function closeRedis(): Promise<void> {
	if (client?.isOpen) {
		await client.quit();
	}
	client = null;
	connectPromise = null;
}
