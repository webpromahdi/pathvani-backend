import path from "node:path";
import dotenv from "dotenv";
import { z } from "zod";

if (process.env.NODE_ENV !== "test") {
	dotenv.config({ path: path.join(process.cwd(), ".env") });
}

const optionalNonEmptyString = z
	.string()
	.optional()
	.transform((value) => {
		const trimmed = value?.trim();
		return trimmed && trimmed.length > 0 ? trimmed : undefined;
	});

const booleanFlag = (defaultValue: boolean) =>
	z
		.enum(["true", "false"])
		.optional()
		.transform((value) =>
			value === undefined ? defaultValue : value === "true",
		);

const envSchema = z
	.object({
		NODE_ENV: z
			.enum(["development", "test", "production"])
			.default("development"),
		PORT: z.coerce.number().int().positive().default(5000),
		DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
		APP_URL: optionalNonEmptyString,
		FRONTEND_URL: z.url().default("http://localhost:3000"),

		// JWT configuration
		JWT_ACCESS_SECRET: z.string().min(1, "JWT_ACCESS_SECRET is required"),
		JWT_REFRESH_SECRET: z.string().min(1, "JWT_REFRESH_SECRET is required"),
		JWT_ACCESS_EXPIRES_IN: z.string().min(1).default("15m"),
		JWT_REFRESH_EXPIRES_IN: z.string().min(1).default("7d"),

		// Optional dedicated HMAC secret for OTP hashing (falls back to JWT_ACCESS_SECRET)
		OTP_SECRET: optionalNonEmptyString,

		// Redis configuration (same env keys as LifeDispatch)
		REDIS_HOST: z.string().min(1, "REDIS_HOST is required"),
		REDIS_PORT: z.coerce.number().int().positive().default(6379),
		REDIS_USER: optionalNonEmptyString,
		REDIS_PASSWORD: optionalNonEmptyString,

		// SMTP / Email configuration (same env keys as LifeDispatch)
		SMTP_USERNAME: z.string().min(1, "SMTP_USERNAME is required"),
		SMTP_PASSWORD: z.string().min(1, "SMTP_PASSWORD is required"),
		EMAIL_SENDER: z.string().min(1, "EMAIL_SENDER is required"),

		// Google OAuth 2.0 (optional until enabled; same env keys as LifeDispatch)
		GOOGLE_CLIENT_ID: optionalNonEmptyString,
		GOOGLE_CLIENT_SECRET: optionalNonEmptyString,
		GOOGLE_CLIENT_CALLBACK_URL: optionalNonEmptyString,

		// Optional default role seed credentials (used by src/utils/seed.ts on startup and foundation.seed.ts)
		SEED_ADMIN_EMAIL: optionalNonEmptyString,
		SEED_ADMIN_PASSWORD: optionalNonEmptyString,
		SEED_ADMIN_NAME: optionalNonEmptyString,
		SEED_LEARNER_EMAIL: optionalNonEmptyString,
		SEED_LEARNER_PASSWORD: optionalNonEmptyString,
		SEED_LEARNER_NAME: optionalNonEmptyString,
		SEED_MENTOR_EMAIL: optionalNonEmptyString,
		SEED_MENTOR_PASSWORD: optionalNonEmptyString,
		SEED_MENTOR_NAME: optionalNonEmptyString,
		SEED_RECRUITER_EMAIL: optionalNonEmptyString,
		SEED_RECRUITER_PASSWORD: optionalNonEmptyString,
		SEED_RECRUITER_NAME: optionalNonEmptyString,

		// Temporary CV & Profile Avatar File Storage (Cloudinary REST or local sandbox stub)
		STORAGE_PROVIDER: z.enum(["sandbox", "cloudinary"]).default("sandbox"),
		CLOUDINARY_CLOUD_NAME: optionalNonEmptyString,
		CLOUDINARY_API_KEY: optionalNonEmptyString,
		CLOUDINARY_API_SECRET: optionalNonEmptyString,
		CLOUDINARY_CV_FOLDER: z.string().trim().min(1).default("pathvani/cvs"),
		CLOUDINARY_AVATAR_FOLDER: z
			.string()
			.trim()
			.min(1)
			.default("pathvani/avatars"),

		// AI Gateway — LangChain multi-provider configuration + model tier routing
		AI_PROVIDER: z
			.enum(["auto", "sandbox", "google-genai", "gemini", "openai"])
			.default("auto"),
		AI_CUSTOM_PROVIDER: optionalNonEmptyString,
		GOOGLE_API_KEY: optionalNonEmptyString,
		GEMINI_API_KEY: optionalNonEmptyString,
		OPENAI_API_KEY: optionalNonEmptyString,
		AI_MODEL_FAST: optionalNonEmptyString,
		AI_MODEL_STANDARD: optionalNonEmptyString,
		AI_MODEL_REASONING: optionalNonEmptyString,
		AI_TEMPERATURE: z.coerce.number().min(0).max(1).default(0.2),
		AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
		AI_RESPONSE_CACHE_TTL_SECONDS: z.coerce
			.number()
			.int()
			.min(0)
			.max(86400)
			.default(3600),

		// Opt-in LangSmith observability (strictly disabled unless configured; PII redacted by default)
		LANGSMITH_TRACING: booleanFlag(false),
		LANGSMITH_API_KEY: optionalNonEmptyString,
		LANGSMITH_PROJECT: z.string().trim().min(1).default("pathvani-backend"),
		LANGSMITH_ENDPOINT: optionalNonEmptyString,
		LANGSMITH_REDACT_PII: booleanFlag(true),

		// Payments — SSLCommerz v4 + Sandbox adapter (compatible with LifeDispatch SSLCommerz env keys)
		PAYMENT_PROVIDER_MODE: z
			.enum(["auto", "sslcommerz", "sandbox"])
			.default("auto"),
		SSL_COMMERZ_STORE_ID: optionalNonEmptyString,
		SSL_COMMERZ_STORE_PASSWORD: optionalNonEmptyString,
		SSL_COMMERZ_IS_LIVE: booleanFlag(false),
		SSL_COMMERZ_RESTRICT_CHANNEL: booleanFlag(false),
		SSL_COMMERZ_TIMEOUT_MS: z.coerce
			.number()
			.int()
			.min(1000)
			.max(60000)
			.default(20000),

		// Live Video Provider (LiveKit Cloud / Self-Hosted SFU or Sandbox for tests/local dev)
		VIDEO_PROVIDER: z.enum(["sandbox", "livekit"]).default("sandbox"),
		LIVEKIT_URL: optionalNonEmptyString,
		LIVEKIT_API_KEY: optionalNonEmptyString,
		LIVEKIT_API_SECRET: optionalNonEmptyString,
		LIVEKIT_TOKEN_TTL_SECONDS: z.coerce
			.number()
			.int()
			.min(60)
			.max(86400)
			.default(3600),

		// Real-Time WebSockets & Interview Timers
		ENABLE_REALTIME_SOCKET: z.enum(["true", "false"]).optional(),
		INTERVIEW_RECONNECT_WINDOW_SECONDS: z.coerce
			.number()
			.int()
			.min(10)
			.max(300)
			.default(60),
		PEER_SHARED_TURN_DURATION_SECONDS: z.coerce
			.number()
			.int()
			.min(60)
			.max(1800)
			.default(300),
		PEER_PRIVATE_TURN_DURATION_SECONDS: z.coerce
			.number()
			.int()
			.min(60)
			.max(1800)
			.default(600),
		PRO_MENTOR_TURN_DURATION_SECONDS: z.coerce
			.number()
			.int()
			.min(60)
			.max(1800)
			.default(600),

		// Background jobs scheduler toggle (defaults true in dev/prod, false in test)
		ENABLE_BACKGROUND_JOBS: z.enum(["true", "false"]).optional(),
	})
	.superRefine((data, ctx) => {
		if (data.VIDEO_PROVIDER === "livekit") {
			if (
				!data.LIVEKIT_URL ||
				(!data.LIVEKIT_URL.startsWith("wss://") &&
					!data.LIVEKIT_URL.startsWith("https://"))
			) {
				ctx.addIssue({
					code: "custom",
					path: ["LIVEKIT_URL"],
					message:
						"LIVEKIT_URL (wss:// or https://) is required when VIDEO_PROVIDER=livekit",
				});
			}
			if (!data.LIVEKIT_API_KEY) {
				ctx.addIssue({
					code: "custom",
					path: ["LIVEKIT_API_KEY"],
					message: "LIVEKIT_API_KEY is required when VIDEO_PROVIDER=livekit",
				});
			}
			if (!data.LIVEKIT_API_SECRET) {
				ctx.addIssue({
					code: "custom",
					path: ["LIVEKIT_API_SECRET"],
					message: "LIVEKIT_API_SECRET is required when VIDEO_PROVIDER=livekit",
				});
			}
		}
	})
	.transform((data) => ({
		...data,
		ENABLE_BACKGROUND_JOBS:
			data.ENABLE_BACKGROUND_JOBS !== undefined
				? data.ENABLE_BACKGROUND_JOBS === "true"
				: data.NODE_ENV !== "test",
		ENABLE_REALTIME_SOCKET:
			data.ENABLE_REALTIME_SOCKET !== undefined
				? data.ENABLE_REALTIME_SOCKET === "true"
				: data.NODE_ENV !== "test",
	}));

export type EnvConfig = z.infer<typeof envSchema>;

let cachedConfig: EnvConfig | null = null;

export function resetEnvConfigCacheForTest(): void {
	if (process.env.NODE_ENV !== "test") {
		throw new Error(
			"resetEnvConfigCacheForTest may only be called in NODE_ENV=test",
		);
	}
	cachedConfig = null;
}

export function getEnvConfig(): EnvConfig {
	if (cachedConfig) {
		return cachedConfig;
	}

	const parsed = envSchema.safeParse(process.env);
	if (!parsed.success) {
		const issues = parsed.error.issues
			.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
			.join("; ");
		throw new Error(`Invalid environment configuration: ${issues}`);
	}

	cachedConfig = parsed.data;
	return cachedConfig;
}
