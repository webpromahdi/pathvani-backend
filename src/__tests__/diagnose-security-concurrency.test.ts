import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import zlib from "node:zlib";
import { validateCvBuffer } from "../lib/storage/cv-storage.service.js";
import {
	DefaultCvTextExtractor,
	isValidDocxZip,
} from "../lib/storage/cv-text-extractor.js";
import { SandboxStorageAdapter } from "../lib/storage/sandbox-storage.adapter.js";
import {
	diagnosticQuestionSetOutputSchema,
	diagnosticSkillGapV2OutputSchema,
} from "../modules/ai-gateway/ai-gateway.validation.js";
import { PROMPT_REGISTRY } from "../modules/ai-gateway/prompts/registry.js";
import type { RetrievedPackContext } from "../modules/ai-gateway/rag.service.js";
import {
	saveDiagnosticDraftBodySchema,
	submitDiagnosticBodySchema,
} from "../modules/diagnose/diagnose.validation.js";
import { rankDiagnosticPriorities } from "../modules/diagnose/diagnose-priorities.service.js";
import {
	completeIntakeProfileSchema,
	saveIntakeDraftSchema,
	switchEnrollmentCareerTrackSchema,
} from "../modules/enrollment/enrollment.validation.js";
import { mapMasteryScoreToStatus } from "../modules/scoring/mastery.service.js";
import { AppError } from "../utils/app-error.js";

let server: import("node:http").Server | undefined;
let baseUrl = "";

before(async () => {
	process.env.NODE_ENV = "test";
	process.env.AI_PROVIDER = "sandbox";
	process.env.STORAGE_PROVIDER = "sandbox";
	process.env.DATABASE_URL ??=
		"postgresql://test:test@127.0.0.1:5432/pathvani_test";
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
	const { closeDb } = await import("../db/index.js");
	await closeDb();
});

function buildMinimalZip(
	entries: Array<{ name: string; content: Buffer }>,
): Buffer {
	const localParts: Buffer[] = [];
	const centralParts: Buffer[] = [];
	let offset = 0;

	for (const entry of entries) {
		const nameBuf = Buffer.from(entry.name, "utf8");
		const compressed = zlib.deflateRawSync(entry.content);

		const localHeader = Buffer.alloc(30);
		localHeader.writeUInt32LE(0x04034b50, 0);
		localHeader.writeUInt16LE(20, 4);
		localHeader.writeUInt16LE(0, 6);
		localHeader.writeUInt16LE(8, 8);
		localHeader.writeUInt32LE(compressed.length, 18);
		localHeader.writeUInt32LE(entry.content.length, 22);
		localHeader.writeUInt16LE(nameBuf.length, 26);
		localHeader.writeUInt16LE(0, 28);

		localParts.push(localHeader, nameBuf, compressed);

		const centralHeader = Buffer.alloc(46);
		centralHeader.writeUInt32LE(0x02014b50, 0);
		centralHeader.writeUInt16LE(20, 4);
		centralHeader.writeUInt16LE(20, 6);
		centralHeader.writeUInt16LE(0, 8);
		centralHeader.writeUInt16LE(8, 10);
		centralHeader.writeUInt32LE(compressed.length, 20);
		centralHeader.writeUInt32LE(entry.content.length, 24);
		centralHeader.writeUInt16LE(nameBuf.length, 28);
		centralHeader.writeUInt32LE(offset, 42);

		centralParts.push(centralHeader, nameBuf);
		offset += localHeader.length + nameBuf.length + compressed.length;
	}

	const centralDir = Buffer.concat(centralParts);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(centralDir.length, 12);
	eocd.writeUInt32LE(offset, 16);
	eocd.writeUInt16LE(0, 20);

	return Buffer.concat([...localParts, centralDir, eocd]);
}

test("all protected learner journey, enrollment, and diagnose endpoints reject unauthenticated callers with 401", async () => {
	const fakeId = "00000000-0000-4000-8000-000000000001";
	const routes: Array<{ method: string; path: string }> = [
		{ method: "GET", path: "/api/v1/learner/journey" },
		{
			method: "GET",
			path: `/api/v1/enrollments/${fakeId}/career-track-overview`,
		},
		{ method: "PATCH", path: `/api/v1/enrollments/${fakeId}/career-track` },
		{
			method: "PATCH",
			path: `/api/v1/enrollments/${fakeId}/intake-profile/draft`,
		},
		{ method: "PUT", path: `/api/v1/enrollments/${fakeId}/intake-profile` },
		{ method: "GET", path: `/api/v1/diagnose/enrollments/${fakeId}/status` },
		{ method: "GET", path: `/api/v1/diagnose/enrollments/${fakeId}/cv` },
		{ method: "DELETE", path: `/api/v1/diagnose/enrollments/${fakeId}/cv` },
		{ method: "GET", path: `/api/v1/diagnose/enrollments/${fakeId}/session` },
		{ method: "POST", path: `/api/v1/diagnose/enrollments/${fakeId}/start` },
		{ method: "PATCH", path: `/api/v1/diagnose/enrollments/${fakeId}/draft` },
		{ method: "GET", path: `/api/v1/diagnose/enrollments/${fakeId}/review` },
		{ method: "POST", path: `/api/v1/diagnose/enrollments/${fakeId}/submit` },
		{
			method: "GET",
			path: `/api/v1/diagnose/enrollments/${fakeId}/analysis-status`,
		},
		{
			method: "POST",
			path: `/api/v1/diagnose/enrollments/${fakeId}/retry-analysis`,
		},
		{ method: "GET", path: `/api/v1/diagnose/enrollments/${fakeId}/report` },
		{ method: "GET", path: `/api/v1/diagnose/enrollments/${fakeId}/skill-map` },
		{
			method: "GET",
			path: `/api/v1/diagnose/enrollments/${fakeId}/priorities`,
		},
	];

	for (const route of routes) {
		const res = await fetch(`${baseUrl}${route.path}`, {
			method: route.method,
		});
		assert.equal(res.status, 401, `${route.method} ${route.path} expected 401`);
		const body = (await res.json()) as {
			success: boolean;
			error?: { code?: string };
		};
		assert.equal(body.success, false);
		assert.equal(body.error?.code, "UNAUTHENTICATED");
	}
});

test("Zod boundary schemas enforce strict validation across onboarding, draft, and partial submit", () => {
	assert.equal(
		saveIntakeDraftSchema.safeParse({
			educationalBackground: "B",
			technicalSkills: [],
		}).success,
		true,
	);
	assert.equal(
		completeIntakeProfileSchema.safeParse({
			educationalBackground: "B",
			technicalSkills: [],
		}).success,
		false,
	);
	assert.equal(
		completeIntakeProfileSchema.safeParse({
			educationalBackground: "BSc in CSE",
			technicalSkills: ["TypeScript", "Node.js"],
			unknownExtraKey: true,
		}).success,
		false,
	);
	assert.equal(
		switchEnrollmentCareerTrackSchema.safeParse({
			careerTrackSlug: "backend-developer",
		}).success,
		true,
	);
	assert.equal(switchEnrollmentCareerTrackSchema.safeParse({}).success, false);

	// Draft supports flag-only & index updates without requiring responses, plus optimistic version
	assert.equal(
		saveDiagnosticDraftBodySchema.safeParse({
			flaggedQuestionIds: ["be-q2"],
			currentIndex: 1,
			expectedVersion: 3,
		}).success,
		true,
	);
	assert.equal(saveDiagnosticDraftBodySchema.safeParse({}).success, false);
	assert.equal(
		saveDiagnosticDraftBodySchema.safeParse({
			responses: {
				"be-q1": "x".repeat(4001),
			},
		}).success,
		false,
	);

	// Submit explicitly allows 0 answers (empty payload) and structured responses
	assert.equal(submitDiagnosticBodySchema.safeParse({}).success, true);
	assert.equal(
		submitDiagnosticBodySchema.safeParse({
			responses: {
				"be-q1": {
					questionId: "be-q1",
					type: "text",
					text: "Runtime validation guards unknown HTTP payloads.",
				},
			},
			flaggedQuestionIds: ["be-q4"],
		}).success,
		true,
	);
});

test("CV upload validation enforces PDF/DOCX magic bytes, 5 MB limit, and forbids audio/video", async () => {
	// Valid PDF
	const validPdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n", "ascii");
	const pdfCheck = validateCvBuffer({
		buffer: validPdf,
		originalName: "My Resume (2026).pdf",
		mimeType: "application/pdf",
	});
	assert.equal(pdfCheck.mimeType, "application/pdf");
	assert.match(pdfCheck.sanitizedFileName, /\.pdf$/);

	// Valid DOCX with word/document.xml + text extraction
	const docxXml =
		'<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Backend Engineer experienced in TypeScript, Node.js, and PostgreSQL.</w:t></w:r></w:p></w:body></w:document>';
	const validDocx = buildMinimalZip([
		{ name: "word/document.xml", content: Buffer.from(docxXml, "utf8") },
	]);
	assert.equal(isValidDocxZip(validDocx), true);
	const docxCheck = validateCvBuffer({
		buffer: validDocx,
		originalName: "candidate.docx",
		mimeType:
			"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	});
	assert.equal(docxCheck.sanitizedFileName, "candidate.docx");
	const extracted = await new DefaultCvTextExtractor().extractText(
		validDocx,
		docxCheck.mimeType,
	);
	assert.match(extracted ?? "", /TypeScript, Node\.js, and PostgreSQL/);

	// Audio/video forbidden (Doc §12.2)
	assert.throws(
		() =>
			validateCvBuffer({
				buffer: Buffer.from("fake-video"),
				originalName: "interview.mp4",
				mimeType: "video/mp4",
			}),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 400 &&
			err.code === "MEDIA_STORAGE_FORBIDDEN",
	);

	// Unsupported MIME (.txt)
	assert.throws(
		() =>
			validateCvBuffer({
				buffer: Buffer.from("plain text cv"),
				originalName: "cv.txt",
				mimeType: "text/plain",
			}),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 422 &&
			err.code === "UNSUPPORTED_FILE_TYPE",
	);

	// Empty file
	assert.throws(
		() =>
			validateCvBuffer({
				buffer: Buffer.alloc(0),
				originalName: "empty.pdf",
				mimeType: "application/pdf",
			}),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 422 &&
			err.code === "EMPTY_FILE",
	);

	// Spoofed PDF magic bytes
	assert.throws(
		() =>
			validateCvBuffer({
				buffer: Buffer.from("NOT_A_PDF_HEADER"),
				originalName: "spoofed.pdf",
				mimeType: "application/pdf",
			}),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 422 &&
			err.code === "INVALID_CV_FILE_CONTENT",
	);

	// Spoofed DOCX (ZIP missing word/document.xml)
	const fakeZip = buildMinimalZip([
		{ name: "not-a-docx.txt", content: Buffer.from("hello") },
	]);
	assert.throws(
		() =>
			validateCvBuffer({
				buffer: fakeZip,
				originalName: "spoofed.docx",
				mimeType:
					"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			}),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 422 &&
			err.code === "INVALID_CV_FILE_CONTENT",
	);

	// > 5 MB file
	assert.throws(
		() =>
			validateCvBuffer({
				buffer: Buffer.alloc(5 * 1024 * 1024 + 1, 0x25),
				originalName: "huge.pdf",
				mimeType: "application/pdf",
			}),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 413 &&
			err.code === "FILE_TOO_LARGE",
	);

	// Sandbox adapter upload, signed download URL, and delete lifecycle
	const sandbox = new SandboxStorageAdapter();
	const now = new Date();
	const uploaded = await sandbox.uploadCv({
		buffer: validPdf,
		sanitizedFileName: "resume.pdf",
		mimeType: "application/pdf",
		publicId: "test_pub_1",
		folder: "pathvani/cvs",
		purpose: "diagnostic_temp",
		uploadedAt: now,
		expiresAt: new Date(now.getTime() + 3600 * 1000),
	});
	assert.equal(uploaded.fileSize, validPdf.byteLength);
	assert.equal(uploaded.accessMode, "sandbox");
	const signed = await sandbox.getSignedDownloadUrl(
		uploaded.cloudinaryPublicId,
		300,
	);
	assert.ok(signed.url.includes("token="));
	const deleted = await sandbox.deleteFile(uploaded.cloudinaryPublicId);
	assert.equal(deleted.deleted, true);
	sandbox.clearAll();
});

test("production fail-closed AI guard blocks sandbox AI with 503 AI_PROVIDER_NOT_CONFIGURED", () => {
	const script = `
import { resolveAiConfig } from "./src/lib/ai/ai-model.factory.ts";
try {
	resolveAiConfig();
	console.error("UNEXPECTED_SUCCESS");
	process.exit(2);
} catch (err) {
	console.log(JSON.stringify({ statusCode: err.statusCode, code: err.code }));
	process.exit(0);
}
`;
	const result = spawnSync(
		process.execPath,
		["--import", "tsx", "--input-type=module"],
		{
			input: script,
			encoding: "utf8",
			env: {
				...process.env,
				NODE_ENV: "production",
				AI_PROVIDER: "auto",
				GOOGLE_API_KEY: "",
				GEMINI_API_KEY: "",
				OPENAI_API_KEY: "",
				DATABASE_URL: "postgresql://test:test@127.0.0.1:5432/pathvani_test",
				JWT_ACCESS_SECRET: "prod-test-secret-1",
				JWT_REFRESH_SECRET: "prod-test-secret-2",
				REDIS_HOST: "127.0.0.1",
				SMTP_USERNAME: "test",
				SMTP_PASSWORD: "test",
				EMAIL_SENDER: "test@example.com",
			},
		},
	);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	const lines = result.stdout
		.trim()
		.split(/\r?\n/)
		.filter((line) => line.startsWith("{"));
	const parsed = JSON.parse(lines[lines.length - 1] ?? "{}") as {
		statusCode?: number;
		code?: string;
	};
	assert.equal(parsed.statusCode, 503);
	assert.equal(parsed.code, "AI_PROVIDER_NOT_CONFIGURED");
});

test("deterministic dev AI adapters produce schema-valid identical outputs for diagnostic workflows", () => {
	const skillId = "00000000-0000-4000-8000-000000000001";
	const rag: RetrievedPackContext = {
		careerTrackId: "c1000000-0000-4000-8000-000000000001",
		careerTrackName: "Backend Developer",
		careerTrackSlug: "backend-developer",
		careerTrackCategory: "Software Engineering",
		packId: "p1000000-0000-4000-8000-000000000001",
		packVersion: "1.0.0",
		ragIndexRef: "rkp:backend-developer:v1.0.0",
		scoringGuide: {
			levels: [],
			criteria: [],
			feedbackRequirements: [],
		},
		mustHaveSkillIds: [skillId],
		contextText: "Scoped pack context",
		estimatedTokens: 120,
		truncated: false,
		retrievedSkillNodes: [
			{
				id: skillId,
				parentId: null,
				name: "Node.js & TypeScript",
				nodeType: "skill",
				description: "Runtime and typing",
				isMustHave: true,
				isCheckpointRequired: false,
				weight: "20.00",
			},
		],
		retrievedMissionIds: [],
		retrievedChunks: [],
	};

	const gapInput = {
		careerTrackTitle: "Backend Developer",
		assessmentAreas: [
			{
				id: "nodejs-and-typescript",
				skillNodeId: skillId,
				title: "Node.js & TypeScript",
				description: "Runtime and typing",
			},
		],
		answeredQuestions: [
			{
				questionId: "be-q1",
				questionNumber: 1,
				skillNodeId: skillId,
				areaId: "nodejs-and-typescript",
				topic: "Runtime validation",
				prompt: "Why validate inputs?",
				learnerAnswer:
					"TypeScript types are erased at runtime, so runtime schema parsing at the HTTP boundary prevents malformed data.",
				referenceAnswer: "Validate untrusted inputs with Zod.",
				requiredConcepts: [
					"TypeScript types erased at runtime",
					"runtime schema parsing",
				],
				commonMisconceptions: [],
			},
		],
		unansweredQuestions: [],
	};

	const run1 = PROMPT_REGISTRY.diagnostic_skill_gap.sandboxGenerator(
		gapInput,
		rag,
	);
	const run2 = PROMPT_REGISTRY.diagnostic_skill_gap.sandboxGenerator(
		gapInput,
		rag,
	);
	assert.deepEqual(run1, run2);
	assert.equal(diagnosticSkillGapV2OutputSchema.safeParse(run1).success, true);

	const draftedSet = PROMPT_REGISTRY.diagnostic_question_set.sandboxGenerator(
		{ questionCount: 6, estimatedMinutes: 25 },
		rag,
	);
	assert.equal(
		diagnosticQuestionSetOutputSchema.safeParse(draftedSet).success,
		true,
	);
	assert.equal(draftedSet.challenges.length, 6);
});

test("diagnostic-only mastery never awards mastered", () => {
	assert.equal(
		mapMasteryScoreToStatus(92, 1, {
			hasNonDiagnosticEvidence: false,
		}),
		"proficient",
	);
	assert.equal(
		mapMasteryScoreToStatus(92, 1, {
			hasNonDiagnosticEvidence: true,
		}),
		"mastered",
	);
});

test("zero-answer submission produces no ranked priorities", () => {
	const result = rankDiagnosticPriorities({
		answeredCount: 0,
		questionFeedback: [],
		findings: null,
		skillMapNodes: [],
		unassessedAreas: [],
		activePack: null,
		rootSkills: [],
		aiSuggestedPriorities: [],
	});
	assert.deepEqual(result.priorities, []);
	assert.match(result.unassessedRankingNote ?? "", /all questions/i);
});

test("unassessed areas are strictly excluded from priorities and generate accurate ranking notice", () => {
	const result = rankDiagnosticPriorities({
		answeredCount: 1,
		questionFeedback: [
			{
				questionNumber: 1,
				questionId: "be-q1",
				topic: "Node.js",
				skillNodeId: "00000000-0000-4000-8000-000000000001",
				areaId: "nodejs-and-typescript",
				status: "assessed",
				score: 40,
				correctlyExplained: [],
				missingOrIncorrect: ["event loop"],
				strengthNote: null,
				improvementNote: "Explain event loop blocking",
				communicationNote: null,
				referenceExplanation: null,
			},
		],
		findings: null,
		skillMapNodes: [
			{
				areaId: "nodejs-and-typescript",
				skillNodeId: "00000000-0000-4000-8000-000000000001",
				title: "Node.js",
				icon: "code",
				proficiency: "needs_improvement",
				estimate: 40,
				questionNumbers: [1],
				answeredQuestionNumbers: [1],
				unassessedQuestionNumbers: [],
			},
			{
				areaId: "postgresql-and-sql",
				skillNodeId: "00000000-0000-4000-8000-000000000002",
				title: "PostgreSQL & SQL",
				icon: "database",
				proficiency: "not_assessed",
				estimate: null,
				questionNumbers: [4, 7],
				answeredQuestionNumbers: [],
				unassessedQuestionNumbers: [4, 7],
			},
		],
		unassessedAreas: [
			{
				areaId: "postgresql-and-sql",
				areaTitle: "PostgreSQL & SQL",
				questionNumbers: [4, 7],
			},
		],
		activePack: null,
		rootSkills: [],
		aiSuggestedPriorities: [
			{
				skillNodeId: "00000000-0000-4000-8000-000000000002",
				areaId: "postgresql-and-sql",
				title: "Hallucinated skipped priority",
				whatToImprove: "Should be filtered out",
				whyItMatters: "Unassessed",
				practiceNext: "Should not appear",
				questionNumbers: [4, 7],
			},
			{
				skillNodeId: "00000000-0000-4000-8000-000000000001",
				areaId: "nodejs-and-typescript",
				title: "Event loop",
				whatToImprove: "Explain blocking work",
				whyItMatters: "Prevents API timeouts",
				practiceNext: "Write a worked example",
				questionNumbers: [1],
			},
		],
	});
	assert.equal(result.priorities.length, 1);
	assert.equal(result.priorities[0]?.areaId, "nodejs-and-typescript");
	assert.match(
		result.unassessedRankingNote ?? "",
		/PostgreSQL & SQL was left out of this ranking because questions 4 and 7 were unanswered\./,
	);
});
