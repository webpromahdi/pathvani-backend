import { z } from "zod";
import { configTypeEnum } from "../../db/schema/scoring.js";

export const configTypeSchema = z.enum(configTypeEnum.enumValues);
export type ConfigType = z.infer<typeof configTypeSchema>;

export const PUBLIC_SAFE_CONFIG_TYPES: readonly ConfigType[] = [
	"scoring_weights",
	"unlock_thresholds",
	"subscription_plans",
	"freshness_rules",
	"pause_limits",
	"practice_credits",
	"career_quest_rules",
] as const;

export const scoringWeightsPayloadSchema = z
	.object({
		mode: z.enum(["full_45_15_40", "pre_peer_60_0_40"]),
		practiceWeight: z.number().min(0).max(100),
		peerWeight: z.number().min(0).max(100),
		mentorWeight: z.number().min(0).max(100),
		practiceInternal: z
			.object({
				mastery: z.number().min(0).max(1),
				consistency: z.number().min(0).max(1),
			})
			.strict()
			.refine((v) => Math.abs(v.mastery + v.consistency - 1) < 0.0001, {
				message: "practiceInternal.mastery + consistency must equal 1",
			}),
		peerInternal: z
			.object({
				participation: z.number().min(0).max(1),
				performance: z.number().min(0).max(1),
				contribution: z.number().min(0).max(1),
			})
			.strict()
			.refine(
				(v) =>
					Math.abs(v.participation + v.performance + v.contribution - 1) <
					0.0001,
				{
					message:
						"peerInternal.participation + performance + contribution must equal 1",
				},
			),
		consistencyWindowDays: z.number().int().min(7).max(90),
		consistencyHalfLifeDays: z.number().int().min(1).max(60),
		activeDayMinMinutes: z.number().int().min(1).max(180),
		masteryBestOfLast: z
			.object({
				best: z.number().int().min(1).max(10),
				last: z.number().int().min(1).max(20),
			})
			.strict()
			.refine((v) => v.best <= v.last, {
				message: "masteryBestOfLast.best cannot exceed last",
			}),
		mentorBestOfLast: z
			.object({
				best: z.number().int().min(1).max(10),
				last: z.number().int().min(1).max(20),
			})
			.strict()
			.refine((v) => v.best <= v.last, {
				message: "mentorBestOfLast.best cannot exceed last",
			}),
		peerTrimmedLast: z.number().int().min(3).max(20),
		peerMinDistinctEvaluators: z.number().int().min(1).max(10),
	})
	.strict()
	.refine(
		(v) =>
			Math.abs(v.practiceWeight + v.peerWeight + v.mentorWeight - 100) < 0.0001,
		{
			message: "practiceWeight + peerWeight + mentorWeight must equal 100",
		},
	);

export const unlockThresholdsPayloadSchema = z
	.object({
		mockInterviewMinPreMentorScore: z.number().min(0).max(60),
		mockInterviewRequireAllCheckpoints: z.boolean(),
		passportMinQualifyingInterviews: z.number().int().min(1).max(20),
		passportValidityMonths: z.number().int().min(1).max(36),
		verifiedJobsInitialReadinessScore: z.number().min(0).max(100),
		verifiedJobsContinuedReadinessScore: z.number().min(0).max(100),
		verifiedJobsMinQualifyingInterviews: z.number().int().min(1).max(20),
		mentorScoreValidityMonths: z.number().int().min(1).max(36),
		mentorAssessmentLevels: z
			.object({
				proficientMin: z.number().min(1).max(99),
				jobReadyMin: z.number().min(1).max(100),
			})
			.strict()
			.refine((v) => v.jobReadyMin > v.proficientMin, {
				message: "jobReadyMin must be greater than proficientMin",
			}),
	})
	.strict()
	.refine(
		(v) =>
			v.verifiedJobsInitialReadinessScore >=
			v.verifiedJobsContinuedReadinessScore,
		{
			message:
				"verifiedJobsInitialReadinessScore must be >= verifiedJobsContinuedReadinessScore",
		},
	);

export const xpCapsPayloadSchema = z
	.object({
		dailyXpCap: z.number().int().min(10).max(10000),
		maxXpPerMissionRepeat: z.number().int().min(0).max(500),
		maxScoredRepeatsPerMissionPerDay: z.number().int().min(1).max(20),
		dailyQuestXp: z.number().int().min(1).max(500),
		chapterCheckpointXp: z.number().int().min(1).max(1000),
	})
	.strict();

export const passBenefitSchema = z
	.object({
		id: z.string().trim().min(1).max(64),
		label: z.string().trim().min(2).max(160),
	})
	.strict();

export type PassBenefit = z.infer<typeof passBenefitSchema>;

export const DEFAULT_THREE_MONTH_PASS_BENEFITS: readonly PassBenefit[] = [
	{ id: "sprint", label: "Personalized weekly Sprint" },
	{ id: "career_quest", label: "Career Quest & practice" },
	{ id: "ai_coach", label: "AI Coach & feedback" },
	{ id: "peer_interviews", label: "Peer mock interviews & Squad Rooms" },
	{ id: "cv_studio", label: "CV Studio" },
	{ id: "pro_interviews", label: "Professional mock interviews" },
	{ id: "readiness_passport", label: "Readiness Passport eligibility" },
] as const;

export const subscriptionPlansPayloadSchema = z
	.object({
		threeMonthPass: z
			.object({
				planName: z.string().trim().min(2).max(120).default("3-Month Pass"),
				durationMonths: z.number().int().min(1).max(12).default(3),
				durationDays: z.number().int().min(30).max(365),
				pricePoisha: z.number().int().positive(),
				currency: z.literal("BDT"),
				isIllustrative: z.boolean().default(true),
				maxProInterviewsTotal: z.number().int().min(1).max(52),
				maxProInterviewsPerWeek: z.number().int().min(1).max(7),
				interviewDurationMinutes: z.number().int().min(5).max(60),
				refundCutoffCompletedProInterviews: z.number().int().min(0).max(20),
				benefits: z.array(passBenefitSchema).optional(),
				serviceConditions: z
					.array(z.string().trim().min(5).max(500))
					.optional(),
				refundPolicyDisclosure: z.string().trim().min(10).max(1200).optional(),
			})
			.strict(),
	})
	.strict();

export const aiLimitsPayloadSchema = z
	.object({
		dailyRequestsPerLearner: z.number().int().min(1).max(1000),
		hourlyRequestsPerLearner: z.number().int().min(1).max(200),
		checkpointMaxAttemptsPerWeek: z.number().int().min(1).max(20),
		coachDailyMessagesPerLearner: z.number().int().min(1).max(500),
		cvAnalysisDailyLimit: z.number().int().min(1).max(50),
		cvRetentionDays: z.number().int().min(1).max(365),
	})
	.strict();

export const freshnessRulesPayloadSchema = z
	.object({
		gracePeriodDays: z.number().int().min(1).max(180),
		dailyDecayPercent: z.number().min(0.1).max(20),
		floorRatioOfBestScore: z.number().min(0.1).max(1),
		restoreOnPassScoreMin: z.number().min(1).max(100),
	})
	.strict();

export const pauseLimitsPayloadSchema = z
	.object({
		maxSelfDeclaredRestDaysPerWeek: z.number().int().min(0).max(7),
		maxSelfDeclaredExamPauseDaysPerPass: z.number().int().min(0).max(60),
		maxSelfDeclaredHolidayPauseDaysPerPass: z.number().int().min(0).max(60),
		requireAdminApprovalAboveDays: z.number().int().min(1).max(60),
	})
	.strict();

export const practiceCreditsPayloadSchema = z
	.object({
		initialCredits: z.number().int().min(1).max(20),
		maxCredits: z.number().int().min(1).max(50),
		noShowPenalty: z.number().int().min(1).max(10),
		completedInterviewReward: z.number().int().min(0).max(10),
		minCreditsToBook: z.number().int().min(0).max(10),
		maxScoredInterviewsSamePartnerIn28Days: z.number().int().min(1).max(10),
		freeCancellationWindowHours: z.number().int().min(0).max(72),
	})
	.strict()
	.refine((v) => v.initialCredits <= v.maxCredits, {
		message: "initialCredits cannot exceed maxCredits",
	});

export const careerRoadMilestoneConfigSchema = z
	.object({
		id: z.string().trim().min(1).max(64),
		level: z.number().int().min(1).max(100),
		title: z.string().trim().min(2).max(120),
		xpRequired: z.number().int().min(0),
		rewardLabel: z.string().trim().min(2).max(120),
		rewardDetail: z.string().trim().min(2).max(300),
	})
	.strict();

export const careerQuestRulesPayloadSchema = z
	.object({
		defaultPassThreshold: z.number().int().min(40).max(100),
		checkpointPassThreshold: z.number().int().min(50).max(100),
		reviewPassScoreMin: z.number().int().min(50).max(100),
		reviewIntervalsDays: z
			.array(z.number().int().min(1).max(180))
			.min(1)
			.max(10),
		reviewMasteryConsecutivePasses: z.number().int().min(1).max(10),
		autoApproveValidatedRkpMissions: z.boolean(),
		maxChallengesPerStandardMission: z.number().int().min(1).max(6),
		maxChallengesPerCheckpoint: z.number().int().min(1).max(8),
		maxChallengesPerDailyQuest: z.number().int().min(1).max(4),
		careerRoadMilestones: z
			.array(careerRoadMilestoneConfigSchema)
			.min(2)
			.max(20),
	})
	.strict();

export const mentorCompensationPayloadSchema = z
	.object({
		baseRatePerInterviewPoisha: z.number().int().positive().max(100_000_00),
		qualityIncentiveBonusPoisha: z.number().int().min(0).max(50_000_00),
		disputedPenaltyDeductionPoisha: z.number().int().min(0).max(50_000_00),
		currency: z.literal("BDT"),
		minScorecardNoteLengthForBonus: z.number().int().min(20).max(2000),
		stagedReleaseHoldDays: z.number().int().min(0).max(60),
	})
	.strict();

export const adminNotificationRulesPayloadSchema = z
	.object({
		batchCapacityWarningPercent: z.number().min(50).max(100),
		mentorCalibrationExpiryLeadDays: z.number().int().min(1).max(90),
		reviewQueueSlaHours: z.number().int().min(1).max(720),
		enableFraudSignalAlerts: z.boolean(),
		enablePaymentRiskAlerts: z.boolean(),
		enableTechnicalIssueAlerts: z.boolean(),
	})
	.strict();

export interface ConfigurationPayloadMap {
	scoring_weights: z.infer<typeof scoringWeightsPayloadSchema>;
	unlock_thresholds: z.infer<typeof unlockThresholdsPayloadSchema>;
	xp_caps: z.infer<typeof xpCapsPayloadSchema>;
	subscription_plans: z.infer<typeof subscriptionPlansPayloadSchema>;
	ai_limits: z.infer<typeof aiLimitsPayloadSchema>;
	freshness_rules: z.infer<typeof freshnessRulesPayloadSchema>;
	pause_limits: z.infer<typeof pauseLimitsPayloadSchema>;
	practice_credits: z.infer<typeof practiceCreditsPayloadSchema>;
	career_quest_rules: z.infer<typeof careerQuestRulesPayloadSchema>;
	mentor_compensation: z.infer<typeof mentorCompensationPayloadSchema>;
	admin_notification_rules: z.infer<typeof adminNotificationRulesPayloadSchema>;
}

export const DEFAULT_CONFIGURATION_PAYLOADS: ConfigurationPayloadMap = {
	scoring_weights: {
		mode: "full_45_15_40",
		practiceWeight: 45,
		peerWeight: 15,
		mentorWeight: 40,
		practiceInternal: {
			mastery: 0.75,
			consistency: 0.25,
		},
		peerInternal: {
			participation: 0.4,
			performance: 0.45,
			contribution: 0.15,
		},
		consistencyWindowDays: 28,
		consistencyHalfLifeDays: 14,
		activeDayMinMinutes: 10,
		masteryBestOfLast: { best: 3, last: 5 },
		mentorBestOfLast: { best: 3, last: 5 },
		peerTrimmedLast: 5,
		peerMinDistinctEvaluators: 3,
	},
	unlock_thresholds: {
		mockInterviewMinPreMentorScore: 51,
		mockInterviewRequireAllCheckpoints: true,
		passportMinQualifyingInterviews: 3,
		passportValidityMonths: 12,
		verifiedJobsInitialReadinessScore: 95,
		verifiedJobsContinuedReadinessScore: 90,
		verifiedJobsMinQualifyingInterviews: 3,
		mentorScoreValidityMonths: 12,
		mentorAssessmentLevels: {
			proficientMin: 60,
			jobReadyMin: 80,
		},
	},
	xp_caps: {
		dailyXpCap: 300,
		maxXpPerMissionRepeat: 10,
		maxScoredRepeatsPerMissionPerDay: 2,
		dailyQuestXp: 50,
		chapterCheckpointXp: 100,
	},
	subscription_plans: {
		threeMonthPass: {
			planName: "3-Month Pass",
			durationMonths: 3,
			durationDays: 90,
			pricePoisha: 299900,
			currency: "BDT",
			isIllustrative: true,
			maxProInterviewsTotal: 13,
			maxProInterviewsPerWeek: 1,
			interviewDurationMinutes: 10,
			refundCutoffCompletedProInterviews: 3,
			benefits: [...DEFAULT_THREE_MONTH_PASS_BENEFITS],
			serviceConditions: [
				"One-time payment valid for 3 calendar months (Asia/Dhaka) with no automatic renewal.",
				"Successful payment automatically places you into an eligible open Batch for your selected Career Track.",
				"Includes up to 13 professional Mock Interviews (1 per eligible week, 10 minutes each); unused weeks do not carry forward.",
				"Preparation pauses protect Consistency and Freshness but do not extend pass expiry.",
				"When a pass expires, your diagnostic results, score history, achievements, valid Readiness Passports, and eligible Verified Jobs access remain preserved.",
			],
			refundPolicyDisclosure:
				"Refund review is eligible only before completing 3 professional mock interviews, or for verified Pathvani service-delivery failures.",
		},
	},
	ai_limits: {
		dailyRequestsPerLearner: 50,
		hourlyRequestsPerLearner: 15,
		checkpointMaxAttemptsPerWeek: 3,
		coachDailyMessagesPerLearner: 30,
		cvAnalysisDailyLimit: 5,
		cvRetentionDays: 30,
	},
	freshness_rules: {
		gracePeriodDays: 21,
		dailyDecayPercent: 1,
		floorRatioOfBestScore: 0.8,
		restoreOnPassScoreMin: 70,
	},
	pause_limits: {
		maxSelfDeclaredRestDaysPerWeek: 2,
		maxSelfDeclaredExamPauseDaysPerPass: 14,
		maxSelfDeclaredHolidayPauseDaysPerPass: 7,
		requireAdminApprovalAboveDays: 7,
	},
	practice_credits: {
		initialCredits: 3,
		maxCredits: 5,
		noShowPenalty: 1,
		completedInterviewReward: 1,
		minCreditsToBook: 1,
		maxScoredInterviewsSamePartnerIn28Days: 2,
		freeCancellationWindowHours: 2,
	},
	career_quest_rules: {
		defaultPassThreshold: 70,
		checkpointPassThreshold: 70,
		reviewPassScoreMin: 70,
		reviewIntervalsDays: [1, 3, 7, 14, 30],
		reviewMasteryConsecutivePasses: 3,
		autoApproveValidatedRkpMissions: true,
		maxChallengesPerStandardMission: 3,
		maxChallengesPerCheckpoint: 4,
		maxChallengesPerDailyQuest: 2,
		careerRoadMilestones: [
			{
				id: "road-1",
				level: 1,
				title: "Starter Pace",
				xpRequired: 0,
				rewardLabel: "Quest Log",
				rewardDetail: "Begin your Career Quest learning pathway.",
			},
			{
				id: "road-2",
				level: 2,
				title: "Concept Builder",
				xpRequired: 150,
				rewardLabel: "Foundation Marker",
				rewardDetail: "Completed initial core concept practice.",
			},
			{
				id: "road-3",
				level: 3,
				title: "Steady Practitioner",
				xpRequired: 350,
				rewardLabel: "Practice Badge Frame",
				rewardDetail: "Sustained practice across multiple concepts.",
			},
			{
				id: "road-4",
				level: 4,
				title: "Checkpoint Challenger",
				xpRequired: 650,
				rewardLabel: "Bonus Practice Drills",
				rewardDetail: "Consistent work toward chapter milestones.",
			},
			{
				id: "road-5",
				level: 5,
				title: "Interview Contender",
				xpRequired: 1000,
				rewardLabel: "Preparation Marker",
				rewardDetail: "Deep Career Quest practice commitment.",
			},
			{
				id: "road-6",
				level: 6,
				title: "Track Finisher",
				xpRequired: 1500,
				rewardLabel: "Completion Accent",
				rewardDetail:
					"Completed extensive preparation practice across the track.",
			},
		],
	},
	mentor_compensation: {
		baseRatePerInterviewPoisha: 25000,
		qualityIncentiveBonusPoisha: 5000,
		disputedPenaltyDeductionPoisha: 10000,
		currency: "BDT",
		minScorecardNoteLengthForBonus: 120,
		stagedReleaseHoldDays: 7,
	},
	admin_notification_rules: {
		batchCapacityWarningPercent: 85,
		mentorCalibrationExpiryLeadDays: 14,
		reviewQueueSlaHours: 48,
		enableFraudSignalAlerts: true,
		enablePaymentRiskAlerts: true,
		enableTechnicalIssueAlerts: true,
	},
};

const isoDateTimeField = z.iso.datetime({ offset: true }).or(z.iso.datetime());

const baseCreateFields = {
	careerTrackId: z.uuid("Invalid careerTrackId").nullable().optional(),
	effectiveFrom: isoDateTimeField.optional(),
};

export const createConfigurationSchema = z.discriminatedUnion("configType", [
	z
		.object({
			configType: z.literal("scoring_weights"),
			payload: scoringWeightsPayloadSchema,
			...baseCreateFields,
		})
		.strict(),
	z
		.object({
			configType: z.literal("unlock_thresholds"),
			payload: unlockThresholdsPayloadSchema,
			...baseCreateFields,
		})
		.strict(),
	z
		.object({
			configType: z.literal("xp_caps"),
			payload: xpCapsPayloadSchema,
			...baseCreateFields,
		})
		.strict(),
	z
		.object({
			configType: z.literal("subscription_plans"),
			payload: subscriptionPlansPayloadSchema,
			...baseCreateFields,
		})
		.strict(),
	z
		.object({
			configType: z.literal("ai_limits"),
			payload: aiLimitsPayloadSchema,
			...baseCreateFields,
		})
		.strict(),
	z
		.object({
			configType: z.literal("freshness_rules"),
			payload: freshnessRulesPayloadSchema,
			...baseCreateFields,
		})
		.strict(),
	z
		.object({
			configType: z.literal("pause_limits"),
			payload: pauseLimitsPayloadSchema,
			...baseCreateFields,
		})
		.strict(),
	z
		.object({
			configType: z.literal("practice_credits"),
			payload: practiceCreditsPayloadSchema,
			...baseCreateFields,
		})
		.strict(),
	z
		.object({
			configType: z.literal("career_quest_rules"),
			payload: careerQuestRulesPayloadSchema,
			...baseCreateFields,
		})
		.strict(),
	z
		.object({
			configType: z.literal("mentor_compensation"),
			payload: mentorCompensationPayloadSchema,
			...baseCreateFields,
		})
		.strict(),
	z
		.object({
			configType: z.literal("admin_notification_rules"),
			payload: adminNotificationRulesPayloadSchema,
			...baseCreateFields,
		})
		.strict(),
]);

export const getActiveConfigurationsQuerySchema = z
	.object({
		configType: configTypeSchema.optional(),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
	})
	.strict();

export const listConfigurationsQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		configType: configTypeSchema.optional(),
		careerTrackId: z.uuid("Invalid careerTrackId").optional(),
		isActive: z
			.enum(["true", "false"])
			.transform((value) => value === "true")
			.optional(),
	})
	.strict();

export type CreateConfigurationInput = z.infer<
	typeof createConfigurationSchema
>;
export type GetActiveConfigurationsQuery = z.infer<
	typeof getActiveConfigurationsQuerySchema
>;
export type ListConfigurationsQuery = z.infer<
	typeof listConfigurationsQuerySchema
>;
