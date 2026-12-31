import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express, type Request, type Response } from "express";
import helmet from "helmet";
import passport from "passport";
import { getEnvConfig } from "./config/index.js";
import { configurePassport } from "./lib/passport.js";
import { errorHandler } from "./middleware/error-handler.js";
import { notFoundHandler } from "./middleware/not-found.js";
import { requestIdMiddleware } from "./middleware/request-id.js";
import { adminRoutes } from "./modules/admin/admin.routes.js";
import { aiGatewayRoutes } from "./modules/ai-gateway/ai-gateway.routes.js";
import { auditLogRoutes } from "./modules/audit-log/audit-log.routes.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { batchRoutes } from "./modules/batch/batch.routes.js";
import { careerQuestRoutes } from "./modules/career-quest/career-quest.routes.js";
import { careerTrackRoutes } from "./modules/career-track/career-track.routes.js";
import { configurationRoutes } from "./modules/configuration/configuration.routes.js";
import { diagnoseRoutes } from "./modules/diagnose/diagnose.routes.js";
import { enrollmentRoutes } from "./modules/enrollment/enrollment.routes.js";
import { learnerRoutes } from "./modules/enrollment/learner.routes.js";
import { interviewRoutes } from "./modules/interview/interview.routes.js";
import { mentorRoutes } from "./modules/mentor/mentor.routes.js";
import { paymentRoutes } from "./modules/payment/payment.routes.js";
import { scoringRoutes } from "./modules/scoring/scoring.routes.js";
import { sprintRoutes } from "./modules/sprint/sprint.routes.js";
import { userRoutes } from "./modules/user/user.routes.js";

configurePassport();

const app: Express = express();

// Trust first proxy (Vercel / reverse proxies) so req.ip and secure cookies work accurately
app.set("trust proxy", 1);

app.use(helmet());
app.use(requestIdMiddleware);

const allowedOrigins = [
	"http://localhost:3000",
	"http://localhost:5173",
	"http://127.0.0.1:3000",
	"http://127.0.0.1:5173",
];

let configuredFrontendUrl: string | undefined;
try {
	configuredFrontendUrl = getEnvConfig().FRONTEND_URL.trim().replace(/\/$/, "");
} catch {
	configuredFrontendUrl = process.env.FRONTEND_URL?.trim().replace(/\/$/, "");
}
if (configuredFrontendUrl && !allowedOrigins.includes(configuredFrontendUrl)) {
	allowedOrigins.push(configuredFrontendUrl);
}

app.use(
	cors({
		origin: (origin, callback) => {
			// Allow non-browser clients (Postman, curl, mobile apps)
			if (!origin) {
				return callback(null, true);
			}
			if (allowedOrigins.includes(origin)) {
				return callback(null, true);
			}
			return callback(null, false);
		},
		credentials: true,
		methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
		allowedHeaders: [
			"Content-Type",
			"Authorization",
			"X-Requested-With",
			"Accept",
			"Origin",
			"Idempotency-Key",
			"X-Request-Id",
		],
		exposedHeaders: ["X-Request-Id"],
	}),
);

app.use(cookieParser());
app.use(
	express.json({
		limit: "1mb",
		type: ["application/json", "application/webhook+json"],
		verify: (req, _res, buf) => {
			if (req.url?.startsWith("/api/v1/interviews/webhooks/livekit")) {
				(req as Request & { rawBody?: string }).rawBody = buf.toString("utf8");
			}
		},
	}),
);
app.use(express.urlencoded({ extended: true }));
app.use(passport.initialize());

app.get("/", (_req: Request, res: Response) => {
	res.status(200).json({
		success: true,
		message: "Pathvani backend is running",
	});
});

app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/audit-logs", auditLogRoutes);
app.use("/api/v1/configurations", configurationRoutes);
app.use("/api/v1/users", userRoutes);
app.use("/api/v1/career-tracks", careerTrackRoutes);
app.use("/api/v1/batches", batchRoutes);
app.use("/api/v1/enrollments", enrollmentRoutes);
app.use("/api/v1/learner", learnerRoutes);
app.use("/api/v1/ai-gateway", aiGatewayRoutes);
app.use("/api/v1/scoring", scoringRoutes);
app.use("/api/v1/diagnose", diagnoseRoutes);
app.use("/api/v1/payments", paymentRoutes);
app.use("/api/v1/sprints", sprintRoutes);
app.use("/api/v1/career-quest", careerQuestRoutes);
app.use("/api/v1/interviews", interviewRoutes);
app.use("/api/v1/mentor", mentorRoutes);
app.use("/api/v1/admin", adminRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
