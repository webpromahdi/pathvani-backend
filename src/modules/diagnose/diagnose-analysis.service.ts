import { and, eq } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type DiagnosticReport,
	diagnosticReports,
} from "../../db/schema/diagnose.js";
import { users } from "../../db/schema/auth.js";
import { missionAttempts, questMissions } from "../../db/schema/quest-mission.js";
import { skillNodes } from "../../db/schema/career-track.js";
import { getCachedCvText } from "../../lib/storage/index.js";
import { AppError } from "../../utils/app-error.js";
import { aiGatewayService } from "../ai-gateway/ai-gateway.service.js";
import type { DiagnosticSkillGapInput } from "../ai-gateway/prompts/registry.js";
import { recordAuditLog } from "../audit-log/audit-log.service.js";
import { getActiveTrackWithPack } from "../career-track/career-track.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import type { Enrollment } from "../../db/schema/enrollment.js";
import {
	recalculateEnrollmentScoring,
	roundTo2,
	scoreLedgerService,
} from "../scoring/index.js";
import { mapMasteryScoreToStatus } from "../scoring/mastery.service.js";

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
	].filter((value): value is string => value !== null).join("; ");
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
			"DIAGNOSTIC_NOT_STARTED",
			"No diagnostic analysis report was found.",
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

export async function runDiagnosticAnalysis(params: {
	enrollment: Enrollment;
	attemptId: string;
	reportId: string;
	isRetry?: boolean;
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
		throw new AppError(404, "DIAGNOSTIC_NOT_STARTED", "Diagnostic report not found.");
	}

	if (params.isRetry) {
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
	} else {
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

		const [{ activePack }, rootSkills, userRows] = await Promise.all([
			getActiveTrackWithPack(params.enrollment.careerTrackId),
			db
				.select()
				.from(skillNodes)
				.where(eq(skillNodes.careerTrackId, params.enrollment.careerTrackId)),
			db
				.select({ profile: users.profile })
				.from(users)
				.where(eq(users.id, params.enrollment.userId))
				.limit(1),
		]);
		const rootSkillIds = new Set(
			rootSkills
				.filter((skill) => skill.nodeType === "skill" && skill.parentId === null)
				.map((skill) => skill.id),
		);
		const responses =
			current.attempt.responses && typeof current.attempt.responses === "object"
				? current.attempt.responses
				: {};
		const challenges = current.mission.content.challenges;
		const answeredQuestions = challenges
			.map((challenge, index) => {
				const value = responses[challenge.id];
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
				return {
					questionId: challenge.id,
					questionNumber: index + 1,
					skillNodeId: challenge.skillNodeId ?? "",
					areaId: challenge.areaId ?? "general",
					topic: challenge.topic ?? challenge.prompt,
					prompt: challenge.prompt,
					learnerAnswer: answer,
					referenceAnswer: challenge.referenceAnswer,
					requiredConcepts: challenge.requiredConcepts,
					commonMisconceptions: challenge.commonMisconceptions,
				};
			})
			.filter(
				(
					question,
				): question is NonNullable<typeof question> =>
					question !== null &&
					typeof question.skillNodeId === "string" &&
					rootSkillIds.has(question.skillNodeId),
			);
		const answeredIds = new Set(
			answeredQuestions.map((question) => question.questionId),
		);
		const unansweredQuestions = challenges
			.map((challenge, index) =>
				answeredIds.has(challenge.id)
					? null
					: {
							questionId: challenge.id,
							questionNumber: index + 1,
							skillNodeId: challenge.skillNodeId ?? null,
							areaId: challenge.areaId ?? "general",
							topic: challenge.topic ?? challenge.prompt,
						},
			)
			.filter((question) => question !== null);

		const cvText = await getCachedCvText(
			params.enrollment.id,
			params.enrollment.cvAsset?.extractedTextCacheKey,
		);
		const aiInput: DiagnosticSkillGapInput = {
			careerTrackTitle: params.enrollment.careerTrackId,
			intakeSummary: buildIntakeSummaryText(
				params.enrollment,
				userRows[0]?.profile ?? {},
			),
			cvText: cvText ?? undefined,
			assessmentAreas:
				current.mission.content.assessmentAreas?.map((area) => ({
					id: area.id,
					skillNodeId: area.skillNodeId ?? null,
					title: area.title,
					description: area.description,
				})) ?? [],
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
				maxSkillNodes: 50,
				maxMissions: 3,
			},
			bypassCache: true,
		});

		const sanitizedScores: Record<string, number> = {};
		for (const [skillId, score] of Object.entries(
			aiResult.data.skillSeedScores,
		)) {
			if (rootSkillIds.has(skillId) && answeredQuestions.some((q) => q.skillNodeId === skillId)) {
				sanitizedScores[skillId] = roundTo2(Math.max(0, Math.min(100, score)));
			}
		}
		const questionEvaluations = aiResult.data.questionEvaluations.filter(
			(evaluation) => answeredIds.has(evaluation.questionId),
		);
		const assessmentAreas =
			current.mission.content.assessmentAreas ??
			rootSkills
				.filter((skill) => rootSkillIds.has(skill.id))
				.slice(0, 6)
				.map((skill) => ({
					id: skill.assessmentAreaKey ?? skill.slug,
					title: skill.name,
					description: skill.description ?? "",
					icon: skill.icon ?? "code",
					skillNodeId: skill.id,
				}));
		const skillMapNodes = assessmentAreas.slice(0, 6).map((area) => {
			const matching = challenges
				.map((challenge, index) => ({ challenge, questionNumber: index + 1 }))
				.filter(
					({ challenge }) =>
						challenge.areaId === area.id ||
						(area.skillNodeId &&
							challenge.skillNodeId === area.skillNodeId),
				);
			const answeredQuestionNumbers = matching
				.filter(({ challenge }) => answeredIds.has(challenge.id))
				.map(({ questionNumber }) => questionNumber);
			const questionNumbers = matching.map(
				({ questionNumber }) => questionNumber,
			);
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
		const skillAssessments = rootSkills
			.filter((skill) => rootSkillIds.has(skill.id))
			.map((skill) => {
				const score = sanitizedScores[skill.id];
				const answeredQuestionCount = answeredQuestions
					.filter((question) => question.skillNodeId === skill.id).length;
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
					weight: skill.weight
						? Number(skill.weight)
						: 0,
					isMustHave: skill.isMustHave,
					status,
					seededScore: score ?? null,
					answeredQuestions: answeredQuestionCount,
					totalQuestions: challenges.filter(
						(challenge) => challenge.skillNodeId === skill.id,
					).length,
					conceptNotes: [],
				};
			});
		const persistedQuestionFeedback = challenges.map((challenge, index) => {
			const evaluation = questionEvaluations.find(
				(item) => item.questionId === challenge.id,
			);
			if (!evaluation) {
				return {
					questionNumber: index + 1,
					questionId: challenge.id,
					topic: challenge.topic ?? challenge.prompt,
					skillNodeId: challenge.skillNodeId ?? null,
					areaId: challenge.areaId ?? "general",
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
				questionNumber: evaluation.questionNumber,
				questionId: evaluation.questionId,
				topic: challenge.topic ?? challenge.prompt,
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
			aiResult.data.overallScore === null
				? null
				: roundTo2(Math.max(0, Math.min(100, aiResult.data.overallScore)));
		const legacyStrengths =
			aiResult.data.strengths ?? aiResult.data.findings.strengths.detail;
		const legacyWeak =
			aiResult.data.weakConcepts ?? aiResult.data.findings.needsImprovement.detail;
		const legacyMissing =
			aiResult.data.missingKnowledge ?? aiResult.data.findings.missingConcept.detail;
		const legacyCommunication =
			aiResult.data.communicationNotes ??
			[aiResult.data.findings.communication.detail];
		const legacyPriorities =
			aiResult.data.recommendedPriorities ??
			aiResult.data.priorities.map((priority) => priority.title);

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
				throw new AppError(404, "DIAGNOSTIC_NOT_STARTED", "Diagnostic report not found.");
			}
			if (locked.analysisStatus === "completed" || locked.ledgerSeededAt) {
				return locked;
			}

			await tx
				.update(diagnosticReports)
				.set({
					analysisStatus: "completed",
					analysisStage: "completed",
					generatorMode: aiResult.metadata.generatorMode,
					aiProvider: aiResult.metadata.provider,
					aiModel: aiResult.metadata.model,
					promptVersion: aiResult.metadata.promptVersion,
					overallScore: overallScore?.toFixed(2) ?? null,
					summary: aiResult.data.summary,
					findings: {
						strengths: {
							kind: "strengths",
							label: "Strengths",
							headline: aiResult.data.findings.strengths.headline,
							detail: aiResult.data.findings.strengths.detail,
							questionNumbers: aiResult.data.findings.strengths.questionNumbers,
						},
						needsImprovement: {
							kind: "needs_improvement",
							label: "Needs Improvement",
							headline: aiResult.data.findings.needsImprovement.headline,
							detail: aiResult.data.findings.needsImprovement.detail,
							questionNumbers: aiResult.data.findings.needsImprovement.questionNumbers,
						},
						missingConcept: {
							kind: "missing_concept",
							label: "Missing Concept",
							headline: aiResult.data.findings.missingConcept.headline,
							detail: aiResult.data.findings.missingConcept.detail,
							questionNumbers: aiResult.data.findings.missingConcept.questionNumbers,
						},
						communication: {
							kind: "communication",
							label: "Communication",
							headline: aiResult.data.findings.communication.headline,
							detail: aiResult.data.findings.communication.detail,
							questionNumbers: aiResult.data.findings.communication.questionNumbers,
						},
					},
					questionFeedback: persistedQuestionFeedback,
					skillAssessments,
					skillMapNodes,
					unassessedAreas: skillMapNodes
						.filter((node) => node.unassessedQuestionNumbers.length > 0)
						.map((node) => ({
							areaId: node.areaId,
							areaTitle: node.title,
							skillNodeId: node.skillNodeId,
							questionNumbers: node.unassessedQuestionNumbers,
						})),
					unassessedReportNote:
						unansweredQuestions.length > 0
							? `${unansweredQuestions.length} diagnostic question${unansweredQuestions.length === 1 ? " was" : "s were"} not answered and were not assessed.`
							: null,
					unassessedRankingNote:
						unansweredQuestions.length > 0
							? "Unanswered areas were excluded from weakness rankings."
							: null,
					priorities: aiResult.data.priorities.map((priority, index) => ({
						id: `diagnostic-priority-${index + 1}`,
						rank: index + 1,
						skillNodeId: priority.skillNodeId,
						areaId: priority.areaId,
						title: priority.title,
						whatToImprove: priority.whatToImprove,
						whyItMatters: priority.whyItMatters,
						practiceNext: priority.practiceNext,
						questionNumbers: priority.questionNumbers,
						isMustHave: false,
					})),
					legacySkillGapReport: {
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
						correctlyExplained: aiResult.data.correctlyExplained ?? [],
						missingOrIncorrect: aiResult.data.missingOrIncorrect ?? [],
						strength: aiResult.data.strength ?? aiResult.data.findings.strengths.detail,
						improvementPoint:
							aiResult.data.improvementPoint ??
							aiResult.data.findings.needsImprovement.detail,
						referenceExplanation:
							aiResult.data.referenceExplanation ??
							aiResult.data.findings.missingConcept.detail,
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
								generatorMode: aiResult.metadata.generatorMode,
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
			return (await tx
				.select()
				.from(diagnosticReports)
				.where(eq(diagnosticReports.id, report.id))
				.limit(1))[0];
		});

		if (!finalized) {
			throw new AppError(500, "DIAGNOSTIC_ANALYSIS_FAILED", "Diagnostic report could not be finalized.");
		}
		return finalized;
	} catch (error) {
		const rawMessage =
			error instanceof Error ? error.message : "Diagnostic analysis failed.";
		const safeMessage =
			rawMessage.length > 300 ? rawMessage.slice(0, 297) + "..." : rawMessage;
		await db
			.update(diagnosticReports)
			.set({
				analysisStatus: "failed",
				lastErrorCode: "DIAGNOSTIC_ANALYSIS_FAILED",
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
				errorCode: "DIAGNOSTIC_ANALYSIS_FAILED",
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
	const rows = await db
		.select()
		.from(diagnosticReports)
		.where(eq(diagnosticReports.enrollmentId, enrollment.id))
		.limit(1)
		.for("update");
	const report = rows[0];
	if (!report) {
		throw new AppError(404, "DIAGNOSTIC_NOT_STARTED", "No submitted diagnostic was found.");
	}
	if (report.analysisStatus === "completed") {
		throw new AppError(
			409,
			"ANALYSIS_ALREADY_COMPLETED",
			"Diagnostic analysis has already completed.",
		);
	}
	if (report.analysisStatus === "processing") {
		throw new AppError(
			409,
			"ANALYSIS_IN_PROGRESS",
			"Diagnostic analysis is currently processing.",
		);
	}
	return runDiagnosticAnalysis({
		enrollment,
		attemptId: report.attemptId,
		reportId: report.id,
		isRetry: true,
	});
}
