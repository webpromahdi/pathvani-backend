import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getEnvConfig } from "../../config/index.js";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import type {
	RoleKnowledgePack,
	SkillNode,
} from "../../db/schema/career-track.js";
import {
	type DiagnosticQuestionFeedbackJson,
	type DiagnosticReport,
	diagnosticReports,
} from "../../db/schema/diagnose.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import {
	missionAttempts,
	questMissions,
} from "../../db/schema/quest-mission.js";
import { scoreLedger } from "../../db/schema/scoring.js";
import { resolveAiConfig } from "../../lib/ai/ai-model.factory.js";
import {
	type AllowedCvMimeType,
	cacheExtractedCvText,
	cvStorageService,
	extractRedactedCvText,
	getCachedCvText,
	isCvAssetExpired,
	MAX_CV_FILE_SIZE_BYTES,
} from "../../lib/storage/index.js";
import { AppError } from "../../utils/app-error.js";
import { aiGatewayService } from "../ai-gateway/ai-gateway.service.js";
import type { DiagnosticSkillGapInput } from "../ai-gateway/prompts/registry.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { careerQuestReviewService } from "../career-quest/career-quest-review.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	recalculateEnrollmentScoring,
	roundTo2,
	scoreLedgerService,
} from "../scoring/index.js";
import { mapMasteryScoreToStatus } from "../scoring/mastery.service.js";
import { resolveDiagnosticMissionConfig } from "./diagnose-config.service.js";
import { buildDiagnosticCvComparison } from "./diagnose-cv-comparison.service.js";
import { analyzeDiagnosticCvOverview } from "./diagnose-cv-overview.service.js";
import {
	sanitizeDiagnosticFindings,
	sanitizeQuestionFeedbackNotes,
} from "./diagnose-feedback.helper.js";
import { rankDiagnosticPriorities } from "./diagnose-priorities.service.js";
import { buildDiagnosticSkillMapNodes } from "./diagnose-skill-map.service.js";

function buildIntakeSummaryText(
	enrollment: Enrollment,
	profile: Record<string, unknown>,
): string {
	const intake = enrollment.intakeProfile;
	return [
		intake.educationalBackground
			? `Education: ${intake.educationalBackground}`
			: null,
		intake.technicalSkills?.length
			? `Technical Skills: ${intake.technicalSkills.join(", ")}`
			: null,
		intake.experience ? `Experience: ${intake.experience}` : null,
		typeof profile.city === "string" ? `City: ${profile.city}` : null,
	]
		.filter((value): value is string => value !== null)
		.join("; ");
}

function extractAnswerTextFromAttemptResponse(value: unknown): string {
	if (typeof value === "string") return value;
	if (value && typeof value === "object") {
		const candidate = value as Record<string, unknown>;
		if (typeof candidate.text === "string") return candidate.text;
		if (typeof candidate.optionId === "string") return candidate.optionId;
	}
	return "";
}

/**
 * Pure detector identifying question numbers that were answered by the learner
 * in `attempt.responses` yet persisted without an `"assessed"` evaluation in
 * `report.questionFeedback` (e.g. historical incomplete reports).
 */
export function findMissingEvaluatedQuestionNumbers(params: {
	attemptResponses: Record<string, unknown> | null | undefined;
	challengeIdsInOrder: readonly string[];
	questionFeedback: readonly Pick<
		DiagnosticQuestionFeedbackJson,
		"questionId" | "questionNumber" | "status" | "score"
	>[];
}): number[] {
	const responses =
		params.attemptResponses && typeof params.attemptResponses === "object"
			? params.attemptResponses
			: {};
	const feedbackById = new Map(
		params.questionFeedback.map((fb) => [fb.questionId, fb]),
	);
	const feedbackByNum = new Map(
		params.questionFeedback.map((fb) => [fb.questionNumber, fb]),
	);

	const missing: number[] = [];
	for (let idx = 0; idx < params.challengeIdsInOrder.length; idx += 1) {
		const challengeId = params.challengeIdsInOrder[idx];
		if (!challengeId) continue;
		const questionNumber = idx + 1;
		const answerText = extractAnswerTextFromAttemptResponse(
			responses[challengeId],
		).trim();
		if (!answerText) continue;

		const fb =
			feedbackById.get(challengeId) ?? feedbackByNum.get(questionNumber);
		if (fb?.status !== "assessed" || fb.score === null) {
			missing.push(questionNumber);
		}
	}
	return missing;
}

/**
 * Matches AI `questionEvaluations` back to authoritative answered questions:
 * 1) exact `questionId` match
 * 2) unambiguous `questionNumber` fallback when an LLM drifts `questionId`
 *    format (e.g. returning `"Q6"` instead of `"diag:api-development"`).
 */
export function matchQuestionEvaluationsToAnsweredQuestions<
	TQuestion extends { questionId: string; questionNumber: number },
	TEval extends { questionId: string; questionNumber: number },
>(
	answeredQuestions: readonly TQuestion[],
	evaluations: readonly TEval[],
): Map<string, TEval> {
	const answeredIds = new Set(answeredQuestions.map((q) => q.questionId));
	const answeredByNumber = new Map(
		answeredQuestions.map((q) => [q.questionNumber, q]),
	);

	const matched = new Map<string, TEval>();
	const unmatchedEvaluations: TEval[] = [];

	for (const evaluation of evaluations) {
		if (
			answeredIds.has(evaluation.questionId) &&
			!matched.has(evaluation.questionId)
		) {
			matched.set(evaluation.questionId, evaluation);
		} else {
			unmatchedEvaluations.push(evaluation);
		}
	}

	for (const evaluation of unmatchedEvaluations) {
		const target = answeredByNumber.get(evaluation.questionNumber);
		if (target && !matched.has(target.questionId)) {
			matched.set(target.questionId, evaluation);
		}
	}

	return matched;
}

async function resolveEffectiveCvTextForAnalysis(
	enrollment: Enrollment,
	cvTextOverride?: string,
): Promise<string | undefined> {
	if (cvTextOverride?.trim()) {
		return cvTextOverride.trim();
	}

	const cvAsset = enrollment.cvAsset;
	if (!cvAsset || isCvAssetExpired(cvAsset)) {
		return undefined;
	}

	const cached = await getCachedCvText(
		enrollment.id,
		cvAsset.extractedTextCacheKey,
		cvAsset.extractedTextDigest,
	);
	if (cached) {
		return cached;
	}

	if (
		cvAsset.extractionStatus === "unavailable" ||
		cvAsset.accessMode !== "authenticated" ||
		!cvAsset.mimeType
	) {
		return undefined;
	}

	// Best-effort on-demand re-extraction from private signed URL if ephemeral Redis cache evicted
	try {
		const signed = await cvStorageService.getSignedCvDownloadUrl(
			cvAsset.cloudinaryPublicId,
			60,
			{ fileName: cvAsset.fileName, accessMode: cvAsset.accessMode },
		);
		const response = await fetch(signed.url, {
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok) return undefined;
		const arrayBuffer = await response.arrayBuffer();
		if (
			arrayBuffer.byteLength === 0 ||
			arrayBuffer.byteLength > MAX_CV_FILE_SIZE_BYTES
		) {
			return undefined;
		}
		const downloadedBuffer = Buffer.from(arrayBuffer);
		if (
			typeof cvAsset.fileSize === "number" &&
			downloadedBuffer.byteLength !== cvAsset.fileSize
		) {
			return undefined;
		}
		if (cvAsset.fileSha256) {
			const downloadedSha256 = crypto
				.createHash("sha256")
				.update(downloadedBuffer)
				.digest("hex");
			if (downloadedSha256 !== cvAsset.fileSha256.toLowerCase()) {
				return undefined;
			}
		}
		const redacted = await extractRedactedCvText(
			downloadedBuffer,
			cvAsset.mimeType as AllowedCvMimeType,
		);
		if (!redacted) return undefined;
		await cacheExtractedCvText(
			enrollment.id,
			redacted,
			new Date(cvAsset.expiresAt),
		);
		return redacted;
	} catch {
		return undefined;
	}
}

export interface DiagnosticAnalysisStatusView {
	attemptId: string;
	reportId: string;
	analysisStatus: DiagnosticReport["analysisStatus"];
	analysisStage: string;
	analysisAttempts: number;
	answeredCount: number;
	totalQuestions: number;
	missingEvaluationQuestionNumbers: number[];
	retryEligible: boolean;
	generatorMode: DiagnosticReport["generatorMode"];
	error: { code: string; message: string } | null;
	reportAvailable: boolean;
}

export async function getDiagnosticAnalysisStatus(
	enrollment: Enrollment,
): Promise<DiagnosticAnalysisStatusView> {
	const db = getDb();
	const rows = await db
		.select({
			report: diagnosticReports,
			attempt: missionAttempts,
			mission: questMissions,
		})
		.from(diagnosticReports)
		.innerJoin(
			missionAttempts,
			eq(diagnosticReports.attemptId, missionAttempts.id),
		)
		.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
		.where(eq(diagnosticReports.enrollmentId, enrollment.id))
		.limit(1);
	const row = rows[0];
	if (!row) {
		throw new AppError(
			404,
			"DIAGNOSTIC_NOT_SUBMITTED",
			"No submitted diagnostic analysis was found.",
		);
	}

	const missingEvaluationQuestionNumbers =
		row.report.analysisStatus === "completed"
			? findMissingEvaluatedQuestionNumbers({
					attemptResponses: row.attempt.responses,
					challengeIdsInOrder: row.mission.content.challenges.map((c) => c.id),
					questionFeedback: row.report.questionFeedback,
				})
			: [];
	const failed = row.report.analysisStatus === "failed";
	const hasIncompleteEvaluations = missingEvaluationQuestionNumbers.length > 0;
	return {
		attemptId: row.report.attemptId,
		reportId: row.report.id,
		analysisStatus: row.report.analysisStatus,
		analysisStage: row.report.analysisStage,
		analysisAttempts: row.report.analysisAttempts,
		answeredCount: row.report.answeredCount,
		totalQuestions: row.report.totalQuestions,
		missingEvaluationQuestionNumbers,
		retryEligible:
			(failed && row.attempt.status === "submitted") ||
			(row.report.analysisStatus === "completed" && hasIncompleteEvaluations),
		generatorMode: row.report.generatorMode,
		error: failed
			? {
					code: row.report.lastErrorCode ?? "DIAGNOSTIC_ANALYSIS_FAILED",
					message:
						row.report.lastErrorMessage ??
						"We could not complete the diagnostic analysis.",
				}
			: null,
		reportAvailable: row.report.analysisStatus === "completed",
	};
}

function sanitizeFindingQuestionNumbers(
	rawNumbers: readonly number[],
	validAnsweredNumbers: ReadonlySet<number>,
): number[] {
	return Array.from(
		new Set(rawNumbers.filter((num) => validAnsweredNumbers.has(num))),
	).sort((a, b) => a - b);
}

function formatQuestionNumbersList(numbers: readonly number[]): string {
	if (numbers.length === 1) {
		return `question ${numbers[0]}`;
	}
	if (numbers.length === 2) {
		return `questions ${numbers[0]} and ${numbers[1]}`;
	}
	return `questions ${numbers.slice(0, -1).join(", ")} and ${numbers[numbers.length - 1]}`;
}

/**
 * Resolves skill weight and must-have flag authoritatively from the pinned Role Knowledge
 * Pack rather than mutable `skill_nodes` columns (F-03).
 */
export function resolvePinnedSkillWeightAndMustHave(
	skill: Pick<SkillNode, "id" | "weight" | "isMustHave">,
	pinnedPack: Pick<RoleKnowledgePack, "skillWeights" | "mustHaveSkillIds">,
): { weight: number; isMustHave: boolean } {
	const packWeight = pinnedPack.skillWeights?.[skill.id];
	const weight =
		typeof packWeight === "number" && Number.isFinite(packWeight)
			? packWeight
			: skill.weight
				? Number(skill.weight)
				: 0;
	const hasPackMustHaveList =
		Array.isArray(pinnedPack.mustHaveSkillIds) &&
		pinnedPack.mustHaveSkillIds.length > 0;
	const isMustHave = hasPackMustHaveList
		? pinnedPack.mustHaveSkillIds.includes(skill.id)
		: skill.isMustHave;
	return { weight, isMustHave };
}

export async function runDiagnosticAnalysis(params: {
	enrollment: Enrollment;
	attemptId: string;
	reportId: string;
	isRetry?: boolean;
	isIncompleteRepair?: boolean;
	alreadyPreparedRetry?: boolean;
	cvTextOverride?: string;
}): Promise<DiagnosticReport> {
	const db = getDb();
	const reportRows = await db
		.select()
		.from(diagnosticReports)
		.where(
			and(
				eq(diagnosticReports.id, params.reportId),
				eq(diagnosticReports.enrollmentId, params.enrollment.id),
			),
		)
		.limit(1);
	const report = reportRows[0];
	if (!report) {
		throw new AppError(
			404,
			"DIAGNOSTIC_NOT_STARTED",
			"Diagnostic report not found.",
		);
	}

	if (params.isRetry && !params.alreadyPreparedRetry) {
		await db
			.update(diagnosticReports)
			.set({
				analysisStatus: "processing",
				analysisStage: "evaluating_responses",
				analysisAttempts: report.analysisAttempts + 1,
				lastErrorCode: null,
				lastErrorMessage: null,
			})
			.where(eq(diagnosticReports.id, report.id));
	} else if (!params.alreadyPreparedRetry) {
		await db
			.update(diagnosticReports)
			.set({ analysisStage: "evaluating_responses" })
			.where(eq(diagnosticReports.id, report.id));
	}

	try {
		const attemptRows = await db
			.select({
				attempt: missionAttempts,
				mission: questMissions,
			})
			.from(missionAttempts)
			.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
			.where(eq(missionAttempts.id, params.attemptId))
			.limit(1);
		const current = attemptRows[0];
		if (!current) {
			throw new AppError(
				404,
				"DIAGNOSTIC_NOT_STARTED",
				"Submitted diagnostic attempt not found.",
			);
		}

		const [resolvedConfig, userRows] = await Promise.all([
			resolveDiagnosticMissionConfig(params.enrollment, current.attempt),
			db
				.select({ profile: users.profile })
				.from(users)
				.where(eq(users.id, params.enrollment.userId))
				.limit(1),
		]);
		const {
			careerTrack,
			pack: pinnedPack,
			rootSkills,
			assessmentAreas,
			challengeMappings,
		} = resolvedConfig;
		const rootSkillIds = new Set(rootSkills.map((skill) => skill.id));
		const responses =
			current.attempt.responses && typeof current.attempt.responses === "object"
				? current.attempt.responses
				: {};

		const unmappedAnsweredIssues: Array<{ path: string; message: string }> = [];
		const answeredQuestions = challengeMappings
			.map((mapping) => {
				const value = responses[mapping.challenge.id];
				let answer = "";
				if (typeof value === "string") answer = value;
				else if (value && typeof value === "object") {
					const candidate = value as Record<string, unknown>;
					if (typeof candidate.text === "string") answer = candidate.text;
					else if (typeof candidate.optionId === "string") {
						answer = candidate.optionId;
					}
				}
				if (!answer.trim()) return null;
				if (!mapping.skillNodeId || !rootSkillIds.has(mapping.skillNodeId)) {
					unmappedAnsweredIssues.push({
						path: `challenges[${mapping.questionNumber - 1}].skillNodeId`,
						message: `Answered question ${mapping.questionNumber} ("${mapping.challenge.id}") is not mapped to a valid root skill.`,
					});
					return null;
				}
				return {
					questionId: mapping.challenge.id,
					questionNumber: mapping.questionNumber,
					skillNodeId: mapping.skillNodeId,
					areaId: mapping.areaId,
					topic: mapping.topic,
					prompt: mapping.challenge.prompt,
					learnerAnswer: answer,
					referenceAnswer: mapping.challenge.referenceAnswer,
					requiredConcepts: mapping.challenge.requiredConcepts,
					commonMisconceptions: mapping.challenge.commonMisconceptions,
				};
			})
			.filter(
				(question): question is NonNullable<typeof question> =>
					question !== null,
			);
		if (unmappedAnsweredIssues.length > 0) {
			throw new AppError(
				409,
				"DIAGNOSTIC_CONTENT_INVALID",
				"One or more answered diagnostic questions have invalid skill mappings and cannot be evaluated safely.",
				unmappedAnsweredIssues,
			);
		}
		const answeredIds = new Set(
			answeredQuestions.map((question) => question.questionId),
		);
		const answeredQuestionNumberSet = new Set(
			answeredQuestions.map((question) => question.questionNumber),
		);
		const unansweredQuestions = challengeMappings
			.map((mapping) =>
				answeredIds.has(mapping.challenge.id)
					? null
					: {
							questionId: mapping.challenge.id,
							questionNumber: mapping.questionNumber,
							skillNodeId: mapping.skillNodeId,
							areaId: mapping.areaId,
							topic: mapping.topic,
						},
			)
			.filter(
				(question): question is NonNullable<typeof question> =>
					question !== null,
			);

		let aiData: Awaited<
			ReturnType<
				typeof aiGatewayService.executeWorkflow<"diagnostic_skill_gap">
			>
		>["data"];
		let aiMetadata: {
			generatorMode: DiagnosticReport["generatorMode"];
			provider: string | null;
			model: string | null;
			promptVersion: string;
		};
		let prefetchedCvOverviewResult: Awaited<
			ReturnType<typeof analyzeDiagnosticCvOverview>
		> | null = null;

		// Always resolve redacted CV text if available (used for grounded CV extraction even on 0-answer path; never affects grading)
		const effectiveCvText = await resolveEffectiveCvTextForAnalysis(
			params.enrollment,
			params.cvTextOverride,
		);

		// Phase 09 Zero-Answers Fast Path: bypass LLM & learner quota when 0 answers submitted
		if (answeredQuestions.length === 0) {
			let generatorMode: DiagnosticReport["generatorMode"] =
				"dev_deterministic_adapter";
			try {
				generatorMode = resolveAiConfig().generatorMode;
			} catch {
				generatorMode = "live_ai";
			}
			aiData = {
				overallScore: null,
				summary:
					"No answers were submitted, so this diagnostic provides no assessed baseline yet. Unanswered questions are not treated as incorrect.",
				questionEvaluations: [],
				strengthItems: [],
				skillGapItems: [],
				findings: {
					strengths: {
						headline: "No assessed strengths yet",
						detail:
							"No questions were answered, so no technical strengths were evaluated.",
						questionNumbers: [],
					},
					needsImprovement: {
						headline: "No weakness ranking",
						detail:
							"Unanswered questions are recorded as unassessed and are not treated as incorrect.",
						questionNumbers: [],
					},
					missingConcept: {
						headline: "No missing concepts inferred",
						detail:
							"No submitted responses were available to identify concept gaps.",
						questionNumbers: [],
					},
					communication: {
						headline: "No communication review",
						detail:
							"No written answers were submitted for observable communication review.",
						questionNumbers: [],
					},
				},
				priorities: [],
				skillSeedScores: {},
				cvClaimedSkills: [],
			};
			aiMetadata = {
				generatorMode,
				provider: null,
				model: null,
				promptVersion: "2.3.0",
			};
		} else {
			const aiInput: DiagnosticSkillGapInput = {
				careerTrackTitle: careerTrack.name,
				intakeSummary: buildIntakeSummaryText(
					params.enrollment,
					userRows[0]?.profile ?? {},
				),
				cvText: effectiveCvText,
				assessmentAreas: assessmentAreas.map((area) => ({
					id: area.id,
					skillNodeId: area.skillNodeId ?? null,
					title: area.title,
					description: area.description,
				})),
				answeredQuestions,
				unansweredQuestions,
			};

			// Run diagnostic skill-gap LLM and CV overview analysis concurrently to cut latency in half (F-16)
			const [aiResult, parallelCvOverview] = await Promise.all([
				aiGatewayService.executeWorkflow({
					workflow: "diagnostic_skill_gap",
					actorUserId: params.enrollment.userId,
					careerTrackId: params.enrollment.careerTrackId,
					enrollmentId: params.enrollment.id,
					input: aiInput,
					ragOptions: {
						skillNodeIds: Array.from(rootSkillIds),
						maxSkillNodes: 20,
						maxMissions: 0,
						maxChunks: 4,
						maxContextTokens: 900,
					},
					bypassCache: true,
				}),
				analyzeDiagnosticCvOverview({
					actorUserId: params.enrollment.userId,
					enrollmentId: params.enrollment.id,
					cvAsset: params.enrollment.cvAsset ?? null,
					cvText: effectiveCvText ?? null,
					trackContext: {
						careerTrack,
						activePack: pinnedPack,
						rootSkills,
					},
				}),
			]);
			prefetchedCvOverviewResult = parallelCvOverview;
			aiData = aiResult.data;
			aiMetadata = {
				generatorMode: aiResult.metadata.generatorMode,
				provider: aiResult.metadata.provider,
				model: aiResult.metadata.model,
				promptVersion: aiResult.metadata.promptVersion,
			};
		}

		const evaluationByQuestionId = matchQuestionEvaluationsToAnsweredQuestions(
			answeredQuestions,
			aiData.questionEvaluations,
		);

		if (answeredQuestions.length > 0) {
			const missingEvaluations = answeredQuestions.filter(
				(question) => !evaluationByQuestionId.has(question.questionId),
			);
			if (missingEvaluations.length > 0) {
				throw new AppError(
					502,
					"DIAGNOSTIC_INCOMPLETE_EVALUATION",
					"Diagnostic evaluation omitted one or more submitted answers. Retry analysis to evaluate all answered questions.",
					missingEvaluations.map((question) => ({
						path: `questionEvaluations.${question.questionId}`,
						message: `Missing evaluation for answered question ${question.questionNumber} ("${question.questionId}").`,
					})),
				);
			}
		}

		const sanitizedScores: Record<string, number> = {};
		const assessedSkillIds = new Set(
			answeredQuestions.map((question) => question.skillNodeId),
		);
		for (const [skillId, score] of Object.entries(aiData.skillSeedScores)) {
			if (rootSkillIds.has(skillId) && assessedSkillIds.has(skillId)) {
				sanitizedScores[skillId] = roundTo2(Math.max(0, Math.min(100, score)));
			}
		}
		// Backfill any assessed skill whose evaluation exists in questionEvaluations
		// even if the AI omitted its UUID from skillSeedScores (never seeds unassessed skills).
		for (const skillId of assessedSkillIds) {
			if (sanitizedScores[skillId] !== undefined) {
				continue;
			}
			const skillScores = answeredQuestions
				.filter((question) => question.skillNodeId === skillId)
				.map(
					(question) => evaluationByQuestionId.get(question.questionId)?.score,
				)
				.filter((score): score is number => typeof score === "number");
			if (skillScores.length > 0) {
				const avg =
					skillScores.reduce((sum, score) => sum + score, 0) /
					skillScores.length;
				sanitizedScores[skillId] = roundTo2(Math.max(0, Math.min(100, avg)));
			}
		}

		const rawPersistedQuestionFeedback = challengeMappings.map((mapping) => {
			const evaluation = evaluationByQuestionId.get(mapping.challenge.id);
			if (!evaluation) {
				return {
					questionNumber: mapping.questionNumber,
					questionId: mapping.challenge.id,
					topic: mapping.topic,
					skillNodeId: mapping.skillNodeId,
					areaId: mapping.areaId,
					status: "unassessed" as const,
					score: null,
					correctlyExplained: [],
					missingOrIncorrect: [],
					strengthNote:
						"No response submitted, so this question was not assessed.",
					improvementNote: null,
					communicationNote: null,
					referenceExplanation: null,
				};
			}
			return {
				questionNumber: mapping.questionNumber,
				questionId: mapping.challenge.id,
				topic: mapping.topic,
				// Always bind to authoritative server-resolved skill & area mappings
				skillNodeId: mapping.skillNodeId,
				areaId: mapping.areaId,
				status: "assessed" as const,
				score: roundTo2(Math.max(0, Math.min(100, evaluation.score))),
				correctlyExplained: evaluation.correctlyExplained,
				missingOrIncorrect: evaluation.missingOrIncorrect,
				strengthNote: evaluation.strengthNote,
				improvementNote: evaluation.improvementNote,
				communicationNote: evaluation.communicationNote,
				referenceExplanation: evaluation.referenceExplanation,
			};
		});
		const persistedQuestionFeedback = sanitizeQuestionFeedbackNotes(
			rawPersistedQuestionFeedback,
		);

		const skillMapNodes = buildDiagnosticSkillMapNodes({
			assessmentAreas,
			challengeMappings,
			answeredQuestionIds: answeredIds,
			questionFeedback: persistedQuestionFeedback,
		});
		const skillAssessments = rootSkills.map((skill) => {
			const score = sanitizedScores[skill.id];
			const answeredQuestionCount = answeredQuestions.filter(
				(question) => question.skillNodeId === skill.id,
			).length;
			const status =
				score === undefined
					? ("not_assessed" as const)
					: mapMasteryScoreToStatus(score, answeredQuestionCount, {
							hasNonDiagnosticEvidence: false,
						});
			const { weight, isMustHave } = resolvePinnedSkillWeightAndMustHave(
				skill,
				pinnedPack,
			);
			return {
				skillNodeId: skill.id,
				slug: skill.slug,
				name: skill.name,
				areaId:
					skill.assessmentAreaKey ??
					skillMapNodes.find((node) => node.skillNodeId === skill.id)?.areaId ??
					"general",
				weight,
				isMustHave,
				status,
				seededScore: score ?? null,
				answeredQuestions: answeredQuestionCount,
				totalQuestions: challengeMappings.filter(
					(mapping) => mapping.skillNodeId === skill.id,
				).length,
				conceptNotes: [],
			};
		});
		const overallScore =
			aiData.overallScore === null
				? null
				: roundTo2(Math.max(0, Math.min(100, aiData.overallScore)));
		const rawFindings = {
			strengths: {
				kind: "strengths" as const,
				label: "Your strengths",
				headline: aiData.findings.strengths.headline,
				detail: aiData.findings.strengths.detail,
				questionNumbers: sanitizeFindingQuestionNumbers(
					aiData.findings.strengths.questionNumbers,
					answeredQuestionNumberSet,
				),
			},
			needsImprovement: {
				kind: "needs_improvement" as const,
				label: "Needs improvement",
				headline: aiData.findings.needsImprovement.headline,
				detail: aiData.findings.needsImprovement.detail,
				questionNumbers: sanitizeFindingQuestionNumbers(
					aiData.findings.needsImprovement.questionNumbers,
					answeredQuestionNumberSet,
				),
			},
			missingConcept: {
				kind: "missing_concept" as const,
				label: "Missing concept",
				headline: aiData.findings.missingConcept.headline,
				detail: aiData.findings.missingConcept.detail,
				questionNumbers: sanitizeFindingQuestionNumbers(
					aiData.findings.missingConcept.questionNumbers,
					answeredQuestionNumberSet,
				),
			},
			communication: {
				kind: "communication" as const,
				label: "Communication",
				headline: aiData.findings.communication.headline,
				detail: aiData.findings.communication.detail,
				questionNumbers: sanitizeFindingQuestionNumbers(
					aiData.findings.communication.questionNumbers,
					answeredQuestionNumberSet,
				),
			},
		};
		const persistedFindings = sanitizeDiagnosticFindings({
			answeredCount: answeredQuestions.length,
			questionFeedback: persistedQuestionFeedback,
			rawFindings,
			rawStrengthItems: aiData.strengthItems,
			rawSkillGapItems: aiData.skillGapItems,
		});
		// Only areas with 0 answered questions are unassessed areas (prevents contradicting ranked priorities)
		const persistedUnassessedAreas = skillMapNodes
			.filter(
				(node) =>
					node.answeredQuestionNumbers.length === 0 &&
					node.unassessedQuestionNumbers.length > 0,
			)
			.map((node) => ({
				areaId: node.areaId,
				areaTitle: node.title,
				skillNodeId: node.skillNodeId,
				questionNumbers: node.unassessedQuestionNumbers,
			}));
		const unassessedReportNote =
			answeredQuestions.length === 0
				? "All diagnostic questions were left unanswered, so no areas were assessed."
				: persistedUnassessedAreas.length > 0
					? `${persistedUnassessedAreas
							.map(
								(area) =>
									`${area.areaTitle} was not assessed because ${formatQuestionNumbersList(area.questionNumbers)} ${area.questionNumbers.length === 1 ? "was" : "were"} skipped`,
							)
							.join("; ")}.`
					: unansweredQuestions.length > 0
						? `${unansweredQuestions.length} diagnostic question${unansweredQuestions.length === 1 ? " was" : "s were"} left unanswered and ${unansweredQuestions.length === 1 ? "was" : "were"} not assessed.`
						: null;

		const ranked = rankDiagnosticPriorities({
			answeredCount: answeredQuestions.length,
			totalQuestions: challengeMappings.length,
			questionFeedback: persistedQuestionFeedback,
			findings: persistedFindings,
			skillMapNodes,
			unassessedAreas: persistedUnassessedAreas,
			activePack: pinnedPack,
			rootSkills,
			aiSuggestedPriorities: aiData.priorities,
		});
		const legacyStrengths =
			persistedFindings.strengthItems &&
			persistedFindings.strengthItems.length > 0
				? persistedFindings.strengthItems.map(
						(item) => `${item.title}: ${item.detail}`,
					)
				: [persistedFindings.strengths.detail];
		const legacyWeak =
			persistedFindings.skillGapItems &&
			persistedFindings.skillGapItems.length > 0
				? persistedFindings.skillGapItems.map(
						(item) => `${item.title}: ${item.detail}`,
					)
				: [persistedFindings.needsImprovement.detail];
		const legacyMissing = [persistedFindings.missingConcept.detail];
		const legacyCommunication = [persistedFindings.communication.detail];
		const legacyPriorities = ranked.priorities.map(
			(priority) => `${priority.title}: ${priority.practiceNext}`,
		);

		const cvOverviewResult =
			prefetchedCvOverviewResult ??
			(await analyzeDiagnosticCvOverview({
				actorUserId: params.enrollment.userId,
				enrollmentId: params.enrollment.id,
				cvAsset: params.enrollment.cvAsset ?? null,
				cvText: effectiveCvText ?? null,
				trackContext: {
					careerTrack,
					activePack: pinnedPack,
					rootSkills,
					skillMapNodes,
				},
			}));

		const cvComparison = buildDiagnosticCvComparison({
			cvAsset: params.enrollment.cvAsset ?? null,
			cvTextAvailable: Boolean(effectiveCvText),
			cvUsedInAnalysis:
				Boolean(effectiveCvText) && answeredQuestions.length > 0,
			cvText: effectiveCvText,
			aiClaimedSkills: aiData.cvClaimedSkills ?? [],
			skillMapNodes,
			overviewResult: cvOverviewResult,
		});

		const scoringConfig = await getActiveConfiguration(
			"scoring_weights",
			params.enrollment.careerTrackId,
		);
		const now = new Date();
		const finalized = await db.transaction(async (tx) => {
			const lockedRows = await tx
				.select()
				.from(diagnosticReports)
				.where(eq(diagnosticReports.id, report.id))
				.for("update");
			const locked = lockedRows[0];
			if (!locked) {
				throw new AppError(
					404,
					"DIAGNOSTIC_NOT_STARTED",
					"Diagnostic report not found.",
				);
			}
			if (
				!params.isIncompleteRepair &&
				(locked.analysisStatus === "completed" || locked.ledgerSeededAt)
			) {
				return locked;
			}

			await tx
				.update(diagnosticReports)
				.set({
					analysisStatus: "completed",
					analysisStage: "completed",
					generatorMode: aiMetadata.generatorMode,
					aiProvider: aiMetadata.provider,
					aiModel: aiMetadata.model,
					promptVersion: aiMetadata.promptVersion,
					overallScore: overallScore?.toFixed(2) ?? null,
					summary: aiData.summary,
					findings: persistedFindings,
					questionFeedback: persistedQuestionFeedback,
					skillAssessments,
					skillMapNodes,
					unassessedAreas: persistedUnassessedAreas,
					unassessedReportNote,
					unassessedRankingNote: ranked.unassessedRankingNote,
					priorities: ranked.priorities,
					cvComparison,
					legacySkillGapReport: {
						strengths: Array.isArray(legacyStrengths)
							? legacyStrengths
							: [legacyStrengths],
						weakConcepts: Array.isArray(legacyWeak) ? legacyWeak : [legacyWeak],
						missingKnowledge: Array.isArray(legacyMissing)
							? legacyMissing
							: [legacyMissing],
						communicationNotes: legacyCommunication,
						recommendedPriorities: legacyPriorities,
						skillSeedScores: sanitizedScores,
					},
					ledgerSeededAt: locked.ledgerSeededAt ?? now,
					analysisCompletedAt: now,
				})
				.where(eq(diagnosticReports.id, report.id))
				.returning();

			await tx
				.update(missionAttempts)
				.set({
					status: "evaluated",
					currentStage: "completed",
					score: overallScore?.toFixed(2) ?? null,
					passed: false,
					aiEvaluation: {
						score: overallScore ?? 0,
						correctlyExplained: aiData.correctlyExplained ?? [],
						missingOrIncorrect: aiData.missingOrIncorrect ?? [],
						strength: persistedFindings.strengths.detail,
						improvementPoint: persistedFindings.needsImprovement.detail,
						referenceExplanation:
							aiData.referenceExplanation ??
							persistedFindings.missingConcept.detail,
						recommendedAction: legacyPriorities[0],
						skillGapReport: {
							strengths: Array.isArray(legacyStrengths)
								? legacyStrengths
								: [legacyStrengths],
							weakConcepts: Array.isArray(legacyWeak)
								? legacyWeak
								: [legacyWeak],
							missingKnowledge: Array.isArray(legacyMissing)
								? legacyMissing
								: [legacyMissing],
							communicationNotes: legacyCommunication,
							recommendedPriorities: legacyPriorities,
							skillSeedScores: sanitizedScores,
						},
					},
				})
				.where(eq(missionAttempts.id, params.attemptId));

			// Append-only score_ledger protection: never duplicate or mutate previously seeded diagnostic entries
			const existingDiagnosticLedgerRows = await tx
				.select({ skillNodeId: scoreLedger.skillNodeId })
				.from(scoreLedger)
				.where(
					and(
						eq(scoreLedger.enrollmentId, params.enrollment.id),
						eq(scoreLedger.missionAttemptId, params.attemptId),
						eq(scoreLedger.eventType, "diagnostic"),
					),
				);
			const alreadySeededSkillIds = new Set(
				existingDiagnosticLedgerRows
					.map((r) => r.skillNodeId)
					.filter((id): id is string => id !== null),
			);

			const ledgerBatchInputs = Object.entries(sanitizedScores)
				.filter(([skillNodeId]) => !alreadySeededSkillIds.has(skillNodeId))
				.map(([skillNodeId, seedScore]) => ({
					enrollmentId: params.enrollment.id,
					userId: params.enrollment.userId,
					careerTrackId: params.enrollment.careerTrackId,
					configId: scoringConfig.id,
					packId: report.packId,
					skillNodeId,
					eventType: "diagnostic" as const,
					missionAttemptId: params.attemptId,
					normalizedScore: seedScore,
					pointsDelta: 0,
					evidence: {
						summary: params.isIncompleteRepair
							? "Assessed initial diagnostic baseline estimate (incomplete report repair)."
							: "Assessed initial diagnostic baseline estimate.",
						packVersion: report.packVersion,
						calculationInputs: {
							source: "diagnose",
							isInitialEstimate: true,
							generatorMode: aiMetadata.generatorMode,
							...(params.isIncompleteRepair
								? { repairedMissingEvaluations: true }
								: {}),
						},
					},
				}));

			if (ledgerBatchInputs.length > 0) {
				await scoreLedgerService.appendLedgerEntriesBatch(
					ledgerBatchInputs,
					tx,
				);
			}
			await recalculateEnrollmentScoring(params.enrollment.id, {
				asOfDate: now,
				dbOrTx: tx,
			});

			// Seed diagnostic-derived Targeted Review items on write rather than mutating on GET (F-23)
			await careerQuestReviewService.syncTargetedReviewItems(
				params.enrollment,
				now,
				tx,
			);

			if (params.isIncompleteRepair) {
				await recordAuditLog(
					{
						category: "ai_gateway",
						actorUserId: params.enrollment.userId,
						targetType: "enrollment",
						targetId: params.enrollment.id,
						action: "diagnose.incomplete_report_repaired",
						metadata: {
							reportId: report.id,
							attemptId: params.attemptId,
							answeredCount: answeredQuestions.length,
						},
					},
					tx,
				);
			}

			return (
				await tx
					.select()
					.from(diagnosticReports)
					.where(eq(diagnosticReports.id, report.id))
					.limit(1)
			)[0];
		});

		if (!finalized) {
			throw new AppError(
				500,
				"DIAGNOSTIC_ANALYSIS_FAILED",
				"Diagnostic report could not be finalized.",
			);
		}
		return finalized;
	} catch (error) {
		const rawMessage =
			error instanceof Error ? error.message : "Diagnostic analysis failed.";
		const safeMessage =
			rawMessage.length > 300 ? `${rawMessage.slice(0, 297)}...` : rawMessage;
		const errorCode =
			error instanceof AppError ? error.code : "DIAGNOSTIC_ANALYSIS_FAILED";
		await db
			.update(diagnosticReports)
			.set({
				analysisStatus: "failed",
				lastErrorCode: errorCode,
				lastErrorMessage: safeMessage,
			})
			.where(eq(diagnosticReports.id, report.id));
		await recordAuditLog({
			category: "ai_gateway",
			actorUserId: params.enrollment.userId,
			targetType: "enrollment",
			targetId: params.enrollment.id,
			action: "diagnose.analysis_failed",
			metadata: {
				reportId: report.id,
				attemptId: params.attemptId,
				errorCode,
			},
		});
		if (error instanceof AppError) throw error;
		throw new AppError(
			502,
			"DIAGNOSTIC_ANALYSIS_FAILED",
			"We saved your Skill Test answers, but analysis could not complete right now. Please retry analysis.",
			[{ path: "retryEligible", message: "true" }],
		);
	}
}

export async function retryDiagnosticAnalysis(
	enrollment: Enrollment,
): Promise<DiagnosticReport> {
	const db = getDb();
	const prepared = await db.transaction(async (tx) => {
		const rows = await tx
			.select({
				report: diagnosticReports,
				attempt: missionAttempts,
				mission: questMissions,
			})
			.from(diagnosticReports)
			.innerJoin(
				missionAttempts,
				eq(diagnosticReports.attemptId, missionAttempts.id),
			)
			.innerJoin(questMissions, eq(missionAttempts.missionId, questMissions.id))
			.where(eq(diagnosticReports.enrollmentId, enrollment.id))
			.limit(1)
			.for("update");
		const row = rows[0];
		if (!row) {
			throw new AppError(
				404,
				"DIAGNOSTIC_NOT_SUBMITTED",
				"No submitted diagnostic was found.",
			);
		}

		let isIncompleteRepair = false;
		if (row.report.analysisStatus === "completed") {
			const missing = findMissingEvaluatedQuestionNumbers({
				attemptResponses: row.attempt.responses,
				challengeIdsInOrder: row.mission.content.challenges.map((c) => c.id),
				questionFeedback: row.report.questionFeedback,
			});
			if (missing.length === 0) {
				throw new AppError(
					409,
					"ANALYSIS_ALREADY_COMPLETED",
					"Diagnostic analysis has already completed.",
				);
			}
			isIncompleteRepair = true;
		}
		if (row.report.analysisStatus === "processing") {
			const staleThresholdMs = Math.max(
				90_000,
				getEnvConfig().AI_TIMEOUT_MS * 2 + 15_000,
			);
			const processingAgeMs = Date.now() - row.report.updatedAt.getTime();
			if (processingAgeMs < staleThresholdMs) {
				throw new AppError(
					409,
					"ANALYSIS_IN_PROGRESS",
					"Diagnostic analysis is currently processing.",
				);
			}
		}
		if (!isIncompleteRepair && row.attempt.status !== "submitted") {
			throw new AppError(
				409,
				"ANALYSIS_ALREADY_COMPLETED",
				"Only submitted diagnostic attempts with failed or incomplete analysis can be retried.",
			);
		}

		await tx
			.update(diagnosticReports)
			.set({
				analysisStatus: "processing",
				analysisStage: "evaluating_responses",
				analysisAttempts: row.report.analysisAttempts + 1,
				lastErrorCode: null,
				lastErrorMessage: null,
				updatedAt: new Date(),
			})
			.where(eq(diagnosticReports.id, row.report.id));

		return {
			reportId: row.report.id,
			attemptId: row.report.attemptId,
			isIncompleteRepair,
		};
	});

	return runDiagnosticAnalysis({
		enrollment,
		attemptId: prepared.attemptId,
		reportId: prepared.reportId,
		isRetry: true,
		isIncompleteRepair: prepared.isIncompleteRepair,
		alreadyPreparedRetry: true,
	});
}
