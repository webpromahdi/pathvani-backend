import crypto from "node:crypto";
import type { Request, RequestHandler } from "express";
import {
	type ClientRateLimitInfo,
	ipKeyGenerator,
	type Options,
	rateLimit,
	type Store,
} from "express-rate-limit";
import { getRedisClient } from "../lib/redis.js";

const RATE_LIMIT_INCR_LUA = `
local hits = redis.call('INCR', KEYS[1])
local windowMs = tonumber(ARGV[1])
if hits == 1 then
  redis.call('PEXPIRE', KEYS[1], windowMs)
end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], windowMs)
  pttl = windowMs
end
return {hits, pttl}
`;

const MAX_MEMORY_ENTRIES = 10_000;

interface MemoryHitEntry {
	hits: number;
	resetTime: number;
}

class RedisWithMemoryFallbackStore implements Store {
	public readonly prefix: string;
	public readonly localKeys = false;
	private windowMs = 15 * 60 * 1000;
	private readonly memory = new Map<string, MemoryHitEntry>();

	constructor(prefix: string) {
		this.prefix = prefix;
	}

	init(options: Options): void {
		this.windowMs = options.windowMs;
	}

	private namespacedKey(key: string): string {
		return `rl:${this.prefix}:${key}`;
	}

	private async tryGetRedis() {
		if (process.env.NODE_ENV === "test") {
			return null;
		}
		try {
			const redis = await getRedisClient();
			return redis.isReady ? redis : null;
		} catch {
			return null;
		}
	}

	private pruneMemory(now: number): void {
		if (this.memory.size < MAX_MEMORY_ENTRIES) {
			return;
		}
		for (const [k, entry] of this.memory.entries()) {
			if (entry.resetTime <= now) {
				this.memory.delete(k);
			}
		}
	}

	private incrementMemory(key: string): ClientRateLimitInfo {
		const now = Date.now();
		this.pruneMemory(now);
		const existing = this.memory.get(key);
		if (!existing || existing.resetTime <= now) {
			const entry: MemoryHitEntry = {
				hits: 1,
				resetTime: now + this.windowMs,
			};
			this.memory.set(key, entry);
			return {
				totalHits: 1,
				resetTime: new Date(entry.resetTime),
			};
		}
		existing.hits += 1;
		return {
			totalHits: existing.hits,
			resetTime: new Date(existing.resetTime),
		};
	}

	async increment(key: string): Promise<ClientRateLimitInfo> {
		const fullKey = this.namespacedKey(key);
		const redis = await this.tryGetRedis();
		if (redis) {
			try {
				const raw = (await redis.eval(RATE_LIMIT_INCR_LUA, {
					keys: [fullKey],
					arguments: [String(this.windowMs)],
				})) as [number | string, number | string];
				const totalHits = Number(raw[0]) || 1;
				const pttl = Math.max(0, Number(raw[1]) || this.windowMs);
				return {
					totalHits,
					resetTime: new Date(Date.now() + pttl),
				};
			} catch {
				// Fall through to in-memory fallback on Redis error
			}
		}
		return this.incrementMemory(fullKey);
	}

	async decrement(key: string): Promise<void> {
		const fullKey = this.namespacedKey(key);
		const redis = await this.tryGetRedis();
		if (redis) {
			try {
				await redis.decr(fullKey);
				return;
			} catch {
				// Fall through to memory
			}
		}
		const existing = this.memory.get(fullKey);
		if (existing && existing.hits > 0) {
			existing.hits -= 1;
		}
	}

	async resetKey(key: string): Promise<void> {
		const fullKey = this.namespacedKey(key);
		const redis = await this.tryGetRedis();
		if (redis) {
			try {
				await redis.del(fullKey);
			} catch {
				// Ignore Redis reset error
			}
		}
		this.memory.delete(fullKey);
	}
}

export interface RateLimiterOptions {
	windowMs?: number;
	max?: number;
	message?: string;
	prefix?: string;
}

export function createRateLimiter({
	windowMs = 15 * 60 * 1000,
	max = 10,
	message = "Too many requests. Please try again later.",
	prefix,
}: RateLimiterOptions = {}): RequestHandler {
	const resolvedPrefix = prefix ?? `lim_${crypto.randomUUID().slice(0, 8)}`;
	return rateLimit({
		windowMs,
		limit: max,
		standardHeaders: true,
		legacyHeaders: false,
		validate: { xForwardedForHeader: false },
		store: new RedisWithMemoryFallbackStore(resolvedPrefix),
		keyGenerator: (req: Request): string => ipKeyGenerator(req.ip ?? "unknown"),
		handler: (_req, res) => {
			res.status(429).json({
				success: false,
				message,
				error: {
					code: "RATE_LIMIT_EXCEEDED",
				},
			});
		},
	});
}
