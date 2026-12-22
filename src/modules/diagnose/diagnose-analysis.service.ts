import { and, eq } from "drizzle-orm";
import { getEnvConfig } from "../../config/index.js";
import { getDb } from "../../db/index.js";
import { users } from "../../db/schema/auth.js";
import {
	type DiagnosticReport,
	diagnosticReports,
} from "../../db/schema/diagnose.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import {
	missionAttempts,
	questMissions,
} from "../../db/schema/quest-mission.js";
import { resolveAiConfig } from "../../lib/ai/ai-model.factory.js";
import { getCachedCvText } from "../../lib/storage/index.js";
import { AppError } from "../../utils/app-error.js";
import { aiGatewayService } from "../ai-gateway/ai-gateway.service.js";
import type { DiagnosticSkillGapInput } from "../ai-gateway/prompts/registry.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	recalculateEnrollmentScoring,
	roundTo2,
	scoreLedgerService,
} from "../scoring/index.js";
import { mapMasteryScoreToStatus } from "../scoring/mastery.service.js";
import { resolveDiagnosticMissionConfig } from "./diagnose-config.service.js";
import { rankDiagnosticPriorities } from "./diagnose-priorities.service.js";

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

export interface DiagnosticAnalysisStatusView {
	attemptId: string;
	reportId: string;
	analysisStatus: DiagnosticReport["analysisStatus"];
	analysisStage: string;
	analysisAttempts: number;
	answeredCount: number;
	totalQuestions: number;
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
		})
		.from(diagnosticReports)
		.innerJoin(
			missionAttempts,
			eq(diagnosticReports.attemptId, missionAttempts.id),
		)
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

	const failed = row.report.analysisStatus === "failed";
	return {
		attemptId: row.report.attemptId,
		reportId: row.report.id,
		analysisStatus: row.report.analysisStatus,
		analysisStage: row.report.analysisStage,
		analysisAttempts: row.report.analysisAttempts,
		answeredCount: row.report.answeredCount,
		totalQuestions: row.report.totalQuestions,
		retryEligible: failed && row.attempt.status === "submitted",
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

export async function runDiagnosticAnalysis(params: {
	enrollment: Enrollment;
	attemptId: string;
	reportId: string;
	isRetry?: boolean;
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
			};
			aiMetadata = {
				generatorMode,
				provider: null,
				model: null,
				promptVersion: "2.0.0",
			};
		} else {
			const cachedCvText = await getCachedCvText(
				params.enrollment.id,
				params.enrollment.cvAsset?.extractedTextCacheKey,
			);
			const effectiveCvText =
				params.cvTextOverride ?? cachedCvText ?? undefined;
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

			const aiResult = await aiGatewayService.executeWorkflow({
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
			});
			aiData = aiResult.data;
			aiMetadata = {
				generatorMode: aiResult.metadata.generatorMode,
				provider: aiResult.metadata.provider,
				model: aiResult.metadata.model,
				promptVersion: aiResult.metadata.promptVersion,
			};
		}

		const sanitizedScores: Record<string, number> = {};
		for (const [skillId, score] of Object.entries(aiData.skillSeedScores)) {
			if (
				rootSkillIds.has(skillId) &&
				answeredQuestions.some((q) => q.skillNodeId === skillId)
			) {
				sanitizedScores[skillId] = roundTo2(Math.max(0, Math.min(100, score)));
			}
		}
		const questionEvaluations = aiData.questionEvaluations.filter(
			(evaluation) => answeredIds.has(evaluation.questionId),
		);
		const skillMapNodes = assessmentAreas.slice(0, 6).map((area) => {
			const matching = challengeMappings.filter(
				(mapping) =>
					mapping.areaId === area.id ||
					(area.skillNodeId !== null &&
						mapping.skillNodeId === area.skillNodeId),
			);
			const answeredQuestionNumbers = matching
				.filter((mapping) => answeredIds.has(mapping.challenge.id))
				.map((mapping) => mapping.questionNumber);
			const questionNumbers = matching.map((mapping) => mapping.questionNumber);
			const answeredSet = new Set(answeredQuestionNumbers);
			const unassessedQuestionNumbers = questionNumbers.filter(
				(number) => !answeredSet.has(number),
			);
			const scores = questionEvaluations
				.filter((evaluation) =>
					answeredQuestionNumbers.includes(evaluation.questionNumber),
				)
				.map((evaluation) => evaluation.score);
			const estimate =
				scores.length > 0
					? roundTo2(
							scores.reduce((sum, score) => sum + score, 0) / scores.length,
						)
					: null;
			return {
				areaId: area.id,
				skillNodeId: area.skillNodeId ?? null,
				title: area.title,
				icon: area.icon ?? "code",
				proficiency:
					estimate === null
						? ("not_assessed" as const)
						: mapMasteryScoreToStatus(
								estimate,
								answeredQuestionNumbers.length,
								{ hasNonDiagnosticEvidence: false },
							),
				estimate,
				questionNumbers,
				answeredQuestionNumbers,
				unassessedQuestionNumbers,
			};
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
			return {
				skillNodeId: skill.id,
				slug: skill.slug,
				name: skill.name,
				areaId:
					skill.assessmentAreaKey ??
					skillMapNodes.find((node) => node.skillNodeId === skill.id)?.areaId ??
					"general",
				weight: skill.weight ? Number(skill.weight) : 0,
				isMustHave: skill.isMustHave,
				status,
				seededScore: score ?? null,
				answeredQuestions: answeredQuestionCount,
				totalQuestions: challengeMappings.filter(
					(mapping) => mapping.skillNodeId === skill.id,
				).length,
				conceptNotes: [],
			};
		});
		const persistedQuestionFeedback = challengeMappings.map((mapping) => {
			const evaluation = questionEvaluations.find(
				(item) => item.questionId === mapping.challenge.id,
			);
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
				questionId: evaluation.questionId,
				topic: mapping.topic,
				skillNodeId: evaluation.skillNodeId,
				areaId: evaluation.areaId,
				status: "assessed" as const,
				score: evaluation.score,
				correctlyExplained: evaluation.correctlyExplained,
				missingOrIncorrect: evaluation.missingOrIncorrect,
				strengthNote: evaluation.strengthNote,
				improvementNote: evaluation.improvementNote,
				communicationNote: evaluation.communicationNote,
				referenceExplanation: evaluation.referenceExplanation,
			};
		});
		const overallScore =
			aiData.overallScore === null
				? null
				: roundTo2(Math.max(0, Math.min(100, aiData.overallScore)));
		const persistedFindings = {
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
			questionFeedback: persistedQuestionFeedback,
			findings: persistedFindings,
			skillMapNodes,
			unassessedAreas: persistedUnassessedAreas,
			activePack: pinnedPack,
			rootSkills,
			aiSuggestedPriorities: aiData.priorities,
		});
		const legacyStrengths =
			aiData.strengths ?? aiData.findings.strengths.detail;
		const legacyWeak =
			aiData.weakConcepts ?? aiData.findings.needsImprovement.detail;
		const legacyMissing =
			aiData.missingKnowledge ?? aiData.findings.missingConcept.detail;
		const legacyCommunication = aiData.communicationNotes ?? [
			aiData.findings.communication.detail,
		];
		const legacyPriorities = ranked.priorities.map(
			(priority) => `${priority.title}: ${priority.practiceNext}`,
		);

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
			if (locked.analysisStatus === "completed" || locked.ledgerSeededAt) {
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
					ledgerSeededAt: now,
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
						strength: aiData.strength ?? aiData.findings.strengths.detail,
						improvementPoint:
							aiData.improvementPoint ??
							aiData.findings.needsImprovement.detail,
						referenceExplanation:
							aiData.referenceExplanation ??
							aiData.findings.missingConcept.detail,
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

			for (const [skillNodeId, seedScore] of Object.entries(sanitizedScores)) {
				await scoreLedgerService.appendLedgerEntry(
					{
						enrollmentId: params.enrollment.id,
						userId: params.enrollment.userId,
						careerTrackId: params.enrollment.careerTrackId,
						configId: scoringConfig.id,
						packId: report.packId,
						skillNodeId,
						eventType: "diagnostic",
						missionAttemptId: params.attemptId,
						normalizedScore: seedScore,
						pointsDelta: 0,
						evidence: {
							summary: "Assessed initial diagnostic baseline estimate.",
							packVersion: report.packVersion,
							calculationInputs: {
								source: "diagnose",
								isInitialEstimate: true,
								generatorMode: aiMetadata.generatorMode,
							},
						},
					},
					tx,
				);
			}
			await recalculateEnrollmentScoring(params.enrollment.id, {
				asOfDate: now,
				dbOrTx: tx,
			});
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
			})
			.from(diagnosticReports)
			.innerJoin(
				missionAttempts,
				eq(diagnosticReports.attemptId, missionAttempts.id),
			)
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
		if (row.report.analysisStatus === "completed") {
			throw new AppError(
				409,
				"ANALYSIS_ALREADY_COMPLETED",
				"Diagnostic analysis has already completed.",
			);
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
		if (row.attempt.status !== "submitted") {
			throw new AppError(
				409,
				"ANALYSIS_ALREADY_COMPLETED",
				"Only submitted diagnostic attempts with failed analysis can be retried.",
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
		};
	});

	return runDiagnosticAnalysis({
		enrollment,
		attemptId: prepared.attemptId,
		reportId: prepared.reportId,
		isRetry: true,
		alreadyPreparedRetry: true,
	});
}
