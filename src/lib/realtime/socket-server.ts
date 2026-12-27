import type { Server as HttpServer } from "node:http";
import { createAdapter } from "@socket.io/redis-streams-adapter";
import { type Namespace, Server as SocketIOServer } from "socket.io";
import { z } from "zod";
import { getEnvConfig } from "../../config/index.js";
import { type UserRole, verifyAccessToken } from "../../utils/jwt.js";
import { getRedisClient } from "../redis.js";

export interface InterviewSocketUser {
	userId: string;
	role: UserRole;
}

export interface InterviewSocketHandlers {
	onLobbySubscribe?: (
		user: InterviewSocketUser,
		roomId: string,
	) => Promise<{ allowed: boolean; snapshot?: unknown; errorMessage?: string }>;
	onSessionSubscribe?: (
		user: InterviewSocketUser,
		roomId: string,
	) => Promise<{ allowed: boolean; snapshot?: unknown; errorMessage?: string }>;
	onSessionHeartbeat?: (
		user: InterviewSocketUser,
		roomId: string,
	) => Promise<void>;
}

export interface SocketEmitter {
	emitToLobby(roomId: string, event: string, payload: unknown): void;
	emitToSession(roomId: string, event: string, payload: unknown): void;
	emitToUser(userId: string, event: string, payload: unknown): void;
}

const roomSubscribeSchema = z
	.object({
		roomId: z.uuid("Invalid roomId"),
	})
	.strict();

let ioInstance: SocketIOServer | null = null;
let interviewNamespace: Namespace | null = null;
let redisAdapterClient: Awaited<ReturnType<typeof getRedisClient>> | null =
	null;
let registeredHandlers: InterviewSocketHandlers = {};
let customEmitterForTest: SocketEmitter | null = null;

function extractCookieValue(
	cookieHeader: string | undefined,
	name: string,
): string | null {
	if (!cookieHeader) return null;
	const parts = cookieHeader.split(";");
	for (const part of parts) {
		const [rawKey, ...rawVal] = part.trim().split("=");
		if (rawKey === name) {
			return decodeURIComponent(rawVal.join("="));
		}
	}
	return null;
}

function resolveAllowedOrigins(): string[] {
	const origins = [
		"http://localhost:3000",
		"http://localhost:5173",
		"http://127.0.0.1:3000",
		"http://127.0.0.1:5173",
	];
	try {
		const configured = getEnvConfig().FRONTEND_URL.trim().replace(/\/$/, "");
		if (configured && !origins.includes(configured)) {
			origins.push(configured);
		}
	} catch {
		// Fall back to localhost defaults during isolated tests
	}
	return origins;
}

export function setInterviewSocketHandlers(
	handlers: InterviewSocketHandlers,
): void {
	registeredHandlers = handlers;
}

export function setSocketEmitterForTest(emitter: SocketEmitter | null): void {
	if (process.env.NODE_ENV !== "test") {
		throw new Error(
			"setSocketEmitterForTest may only be called in NODE_ENV=test",
		);
	}
	customEmitterForTest = emitter;
}

export async function initRealtimeServer(
	httpServer: HttpServer,
	options?: { useRedisAdapter?: boolean },
): Promise<SocketIOServer> {
	if (ioInstance) {
		return ioInstance;
	}

	const io = new SocketIOServer(httpServer, {
		cors: {
			origin: resolveAllowedOrigins(),
			credentials: true,
		},
		connectionStateRecovery: {
			maxDisconnectionDuration: 2 * 60 * 1000,
			skipMiddlewares: false,
		},
	});

	const shouldUseRedis =
		options?.useRedisAdapter ?? process.env.NODE_ENV !== "test";
	if (shouldUseRedis) {
		try {
			const baseClient = await getRedisClient();
			const dup = baseClient.duplicate();
			dup.on("error", (err: Error) => {
				console.error("[Socket.IO Redis Adapter] Error:", err.message);
			});
			await dup.connect();
			redisAdapterClient = dup;
			io.adapter(createAdapter(dup));
		} catch (error) {
			console.warn(
				"[Socket.IO] Redis Streams adapter unavailable; falling back to in-memory adapter:",
				error instanceof Error ? error.message : error,
			);
		}
	}

	const nsp = io.of("/interviews");

	nsp.use((socket, next) => {
		const authToken =
			typeof socket.handshake.auth?.token === "string"
				? socket.handshake.auth.token.trim()
				: null;
		const headerAuth =
			typeof socket.handshake.headers.authorization === "string"
				? socket.handshake.headers.authorization.replace(/^Bearer\s+/i, "")
				: null;
		const cookieToken = extractCookieValue(
			socket.handshake.headers.cookie,
			"accessToken",
		);

		const token = authToken || headerAuth || cookieToken;
		if (!token) {
			next(new Error("UNAUTHENTICATED"));
			return;
		}

		const verified = verifyAccessToken(token);
		if (!verified.success) {
			next(new Error("INVALID_TOKEN"));
			return;
		}

		socket.data.userId = verified.data.sub;
		socket.data.role = verified.data.role;
		next();
	});

	nsp.on("connection", (socket) => {
		const userId = String(socket.data.userId ?? "");
		const role = socket.data.role as UserRole;
		const user: InterviewSocketUser = { userId, role };

		// Private per-user room for strictly isolated AI guides & scorecard drafts
		void socket.join(`user:${userId}`);

		socket.on("lobby:subscribe", async (rawPayload: unknown) => {
			const parsed = roomSubscribeSchema.safeParse(rawPayload);
			if (!parsed.success) {
				socket.emit("interview:error", {
					code: "VALIDATION_ERROR",
					message: "Invalid roomId for lobby subscription.",
				});
				return;
			}
			const { roomId } = parsed.data;
			if (registeredHandlers.onLobbySubscribe) {
				const decision = await registeredHandlers.onLobbySubscribe(
					user,
					roomId,
				);
				if (!decision.allowed) {
					socket.emit("interview:error", {
						code: "FORBIDDEN",
						message:
							decision.errorMessage ??
							"You are not permitted to join this lobby.",
					});
					return;
				}
				await socket.join(`lobby:${roomId}`);
				if (decision.snapshot !== undefined) {
					socket.emit("lobby:snapshot", decision.snapshot);
				}
				return;
			}
			await socket.join(`lobby:${roomId}`);
		});

		socket.on("session:subscribe", async (rawPayload: unknown) => {
			const parsed = roomSubscribeSchema.safeParse(rawPayload);
			if (!parsed.success) {
				socket.emit("interview:error", {
					code: "VALIDATION_ERROR",
					message: "Invalid roomId for session subscription.",
				});
				return;
			}
			const { roomId } = parsed.data;
			if (registeredHandlers.onSessionSubscribe) {
				const decision = await registeredHandlers.onSessionSubscribe(
					user,
					roomId,
				);
				if (!decision.allowed) {
					socket.emit("interview:error", {
						code: "FORBIDDEN",
						message:
							decision.errorMessage ??
							"You are not permitted to join this live session.",
					});
					return;
				}
				await socket.join(`session:${roomId}`);
				if (decision.snapshot !== undefined) {
					socket.emit("session:snapshot", decision.snapshot);
				}
				return;
			}
			await socket.join(`session:${roomId}`);
		});

		socket.on("session:heartbeat", async (rawPayload: unknown) => {
			const parsed = roomSubscribeSchema.safeParse(rawPayload);
			if (!parsed.success) return;
			if (registeredHandlers.onSessionHeartbeat) {
				await registeredHandlers.onSessionHeartbeat(user, parsed.data.roomId);
			}
		});
	});

	ioInstance = io;
	interviewNamespace = nsp;
	return io;
}

export function emitToLobby(
	roomId: string,
	event: string,
	payload: unknown,
): void {
	if (customEmitterForTest) {
		customEmitterForTest.emitToLobby(roomId, event, payload);
		return;
	}
	interviewNamespace?.to(`lobby:${roomId}`).emit(event, payload);
}

export function emitToSession(
	roomId: string,
	event: string,
	payload: unknown,
): void {
	if (customEmitterForTest) {
		customEmitterForTest.emitToSession(roomId, event, payload);
		return;
	}
	interviewNamespace?.to(`session:${roomId}`).emit(event, payload);
}

export function emitToUser(
	userId: string,
	event: string,
	payload: unknown,
): void {
	if (customEmitterForTest) {
		customEmitterForTest.emitToUser(userId, event, payload);
		return;
	}
	interviewNamespace?.to(`user:${userId}`).emit(event, payload);
}

export async function closeRealtimeServer(): Promise<void> {
	if (ioInstance) {
		await new Promise<void>((resolve) => {
			ioInstance?.close(() => resolve());
		});
		ioInstance = null;
		interviewNamespace = null;
	}
	if (redisAdapterClient) {
		try {
			if (redisAdapterClient.isOpen) {
				await redisAdapterClient.quit();
			}
		} catch {
			// Ignore close errors during shutdown
		}
		redisAdapterClient = null;
	}
}
