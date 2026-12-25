import { z } from "zod";
import { reviewRequestStatusEnum } from "../../db/schema/governance.js";
import { getDhakaDateString } from "../../utils/dhaka-date.js";
import { diffCalendarDays } from "../scoring/scoring.types.js";
import { isValidCalendarDate } from "./sprint.types.js";

const calendarDateField = z
	.string()
	.trim()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format")
	.refine(isValidCalendarDate, {
		message: "Date must be a valid calendar date",
	});

const preferredStudyDaysField = z
	.array(z.number().int().min(1).max(7))
	.min(1, "Select at least 1 study day per week")
	.max(7, "Cannot select more than 7 study days per week")
	.refine((days) => new Set(days).size === days.length, {
		message: "preferredStudyDays must not contain duplicate weekdays",
	});

export const enrollmentIdParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
	})
	.strict();

export const weekNumberParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
		weekNumber: z.coerce
			.number()
			.int("Week number must be an integer")
			.min(1, "Week number must be at least 1")
			.max(104, "Week number must be at most 104"),
	})
	.strict();

export const pauseDateParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
		calendarDate: calendarDateField,
	})
	.strict();

export const resumePauseParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
		pauseId: z.uuid("Invalid pause ID"),
	})
	.strict();

export const resumePauseBodySchema = z
	.object({
		note: z.string().trim().min(2).max(300).optional(),
	})
	.strict();

export const reviewRequestIdParamsSchema = z
	.object({
		reviewRequestId: z.uuid("Invalid review request ID"),
	})
	.strict();

export const generationIdParamsSchema = z
	.object({
		enrollmentId: z.uuid("Invalid enrollment ID"),
		generationId: z.uuid("Invalid generation ID"),
	})
	.strict();

export const sprintPreferencesBodySchema = z
	.object({
		preferredStudyDays: preferredStudyDaysField,
		dailyMinutes: z
			.number()
			.int("dailyMinutes must be a whole number")
			.min(10, "dailyMinutes must be at least 10 minutes")
			.max(240, "dailyMinutes cannot exceed 240 minutes"),
		dailyMinuteOverrides: z
			.record(
				z.string(),
				z
					.number()
					.int("Override minutes must be a whole number")
					.min(10, "Override minutes must be at least 10")
					.max(240, "Override minutes cannot exceed 240"),
			)
			.default({}),
		preferredPace: z.enum(["relaxed", "standard", "intensive"]),
		preparationGoal: z.enum([
			"balanced",
			"weak_areas",
			"fundamentals",
			"problem_solving",
			"interview_performance",
			"upcoming_interview",
		]),
		upcomingInterviewDate: calendarDateField.nullable().optional(),
	})
	.strict()
	.superRefine((data, ctx) => {
		const studySet = new Set(data.preferredStudyDays);
		for (const rawKey of Object.keys(data.dailyMinuteOverrides)) {
			if (!/^[1-7]$/.test(rawKey)) {
				ctx.addIssue({
					code: "custom",
					path: ["dailyMinuteOverrides", rawKey],
					message:
						"Override weekday key must be an ISO weekday between 1 and 7",
				});
				continue;
			}
			const dayNumber = Number(rawKey);
			if (!studySet.has(dayNumber)) {
				ctx.addIssue({
					code: "custom",
					path: ["dailyMinuteOverrides", rawKey],
					message:
						"Daily minute overrides can only be set for selected preferredStudyDays",
				});
			}
		}

		if (
			typeof data.upcomingInterviewDate === "string" &&
			data.upcomingInterviewDate.length > 0
		) {
			const todayDhaka = getDhakaDateString(new Date());
			if (data.upcomingInterviewDate < todayDhaka) {
				ctx.addIssue({
					code: "custom",
					path: ["upcomingInterviewDate"],
					message: `upcomingInterviewDate cannot be earlier than today (${todayDhaka} Asia/Dhaka)`,
				});
			}
		}
	});

export const generateSprintBodySchema = z
	.object({
		weekStartDate: calendarDateField.optional(),
		weekNumber: z.number().int().min(1).max(104).optional(),
		preferredStudyDays: preferredStudyDaysField.optional(),
		dailyMinutes: z
			.number()
			.int("dailyMinutes must be a whole number")
			.min(10, "dailyMinutes must be at least 10 minutes")
			.max(240, "dailyMinutes cannot exceed 240 minutes")
			.optional(),
		dailyMinuteOverrides: z
			.record(
				z.string(),
				z
					.number()
					.int("Override minutes must be a whole number")
					.min(10, "Override minutes must be at least 10")
					.max(240, "Override minutes cannot exceed 240"),
			)
			.optional(),
		preferredPace: z.enum(["relaxed", "standard", "intensive"]).optional(),
		preparationGoal: z
			.enum([
				"balanced",
				"weak_areas",
				"fundamentals",
				"problem_solving",
				"interview_performance",
				"upcoming_interview",
			])
			.optional(),
		upcomingInterviewDate: calendarDateField.nullable().optional(),
		regenerate: z.boolean().default(false),
		idempotencyKey: z
			.string()
			.trim()
			.min(4, "idempotencyKey must be at least 4 characters")
			.max(160, "idempotencyKey cannot exceed 160 characters")
			.optional(),
	})
	.strict()
	.superRefine((data, ctx) => {
		if (data.weekStartDate !== undefined && data.weekNumber !== undefined) {
			ctx.addIssue({
				code: "custom",
				path: ["weekStartDate"],
				message: "Provide either weekStartDate or weekNumber, not both",
			});
		}

		if (data.dailyMinuteOverrides) {
			const studySet = data.preferredStudyDays
				? new Set(data.preferredStudyDays)
				: null;
			for (const rawKey of Object.keys(data.dailyMinuteOverrides)) {
				if (!/^[1-7]$/.test(rawKey)) {
					ctx.addIssue({
						code: "custom",
						path: ["dailyMinuteOverrides", rawKey],
						message:
							"Override weekday key must be an ISO weekday between 1 and 7",
					});
					continue;
				}
				if (studySet && !studySet.has(Number(rawKey))) {
					ctx.addIssue({
						code: "custom",
						path: ["dailyMinuteOverrides", rawKey],
						message:
							"Daily minute overrides can only be set for selected preferredStudyDays",
					});
				}
			}
		}

		if (
			typeof data.upcomingInterviewDate === "string" &&
			data.upcomingInterviewDate.length > 0
		) {
			const todayDhaka = getDhakaDateString(new Date());
			if (data.upcomingInterviewDate < todayDhaka) {
				ctx.addIssue({
					code: "custom",
					path: ["upcomingInterviewDate"],
					message: `upcomingInterviewDate cannot be earlier than today (${todayDhaka} Asia/Dhaka)`,
				});
			}
		}
	});

export const getSprintDaysQuerySchema = z
	.object({
		startDate: calendarDateField.optional(),
		endDate: calendarDateField.optional(),
		weekStartDate: calendarDateField.optional(),
		weekNumber: z.coerce.number().int().min(1).max(104).optional(),
	})
	.strict()
	.superRefine((data, ctx) => {
		const hasRange = data.startDate !== undefined || data.endDate !== undefined;
		const hasWeekStart = data.weekStartDate !== undefined;
		const hasWeekNumber = data.weekNumber !== undefined;

		const modesSelected =
			(hasRange ? 1 : 0) + (hasWeekStart ? 1 : 0) + (hasWeekNumber ? 1 : 0);

		if (modesSelected > 1) {
			ctx.addIssue({
				code: "custom",
				path: ["startDate"],
				message:
					"Specify only one lookup mode: (startDate & endDate), weekStartDate, or weekNumber",
			});
			return;
		}

		if (hasRange) {
			if (!data.startDate || !data.endDate) {
				ctx.addIssue({
					code: "custom",
					path: [data.startDate ? "endDate" : "startDate"],
					message:
						"Both startDate and endDate are required when querying a date range",
				});
				return;
			}
			const spanDays = diffCalendarDays(data.startDate, data.endDate);
			if (spanDays < 0) {
				ctx.addIssue({
					code: "custom",
					path: ["endDate"],
					message: "endDate must be on or after startDate",
				});
				return;
			}
			if (spanDays > 90) {
				ctx.addIssue({
					code: "custom",
					path: ["endDate"],
					message: "Date range cannot exceed 90 calendar days",
				});
			}
		}
	});

export const updateSprintScheduleBodySchema = z
	.object({
		weeklyStudyDays: z.number().int().min(1).max(7).optional(),
		preferredStudyDays: preferredStudyDaysField.optional(),
		dailyMinutes: z
			.number()
			.int("dailyMinutes must be a whole number")
			.min(10, "dailyMinutes must be at least 10 minutes")
			.max(240, "dailyMinutes cannot exceed 240 minutes")
			.optional(),
		dailyMinuteOverrides: z
			.record(
				z.string(),
				z
					.number()
					.int("Override minutes must be a whole number")
					.min(10, "Override minutes must be at least 10")
					.max(240, "Override minutes cannot exceed 240"),
			)
			.optional(),
		preferredPace: z.enum(["relaxed", "standard", "intensive"]).optional(),
		preparationGoal: z
			.enum([
				"balanced",
				"weak_areas",
				"fundamentals",
				"problem_solving",
				"interview_performance",
				"upcoming_interview",
			])
			.optional(),
		upcomingInterviewDate: calendarDateField.nullable().optional(),
		goals: z
			.string()
			.trim()
			.min(2, "Goals must be at least 2 characters long")
			.max(1000, "Goals must be at most 1000 characters long")
			.nullable()
			.optional(),
		applyToCurrentWeek: z.boolean().default(true),
		applyToNextWeek: z.boolean().default(false),
	})
	.strict()
	.superRefine((data, ctx) => {
		if (!data.applyToCurrentWeek && !data.applyToNextWeek) {
			ctx.addIssue({
				code: "custom",
				path: ["applyToCurrentWeek"],
				message:
					"Select at least one scope: applyToCurrentWeek or applyToNextWeek must be true",
			});
		}

		if (
			data.weeklyStudyDays === undefined &&
			data.preferredPace === undefined &&
			data.preferredStudyDays === undefined &&
			data.dailyMinutes === undefined &&
			data.dailyMinuteOverrides === undefined &&
			data.preparationGoal === undefined &&
			data.upcomingInterviewDate === undefined &&
			data.goals === undefined
		) {
			ctx.addIssue({
				code: "custom",
				path: ["preferredStudyDays"],
				message: "Provide at least one schedule field to update",
			});
		}

		if (
			data.weeklyStudyDays !== undefined &&
			data.preferredStudyDays !== undefined &&
			data.preferredStudyDays.length !== data.weeklyStudyDays
		) {
			ctx.addIssue({
				code: "custom",
				path: ["preferredStudyDays"],
				message:
					"preferredStudyDays length must match weeklyStudyDays when both are supplied",
			});
		}

		if (data.dailyMinuteOverrides) {
			const studySet = data.preferredStudyDays
				? new Set(data.preferredStudyDays)
				: null;
			for (const rawKey of Object.keys(data.dailyMinuteOverrides)) {
				if (!/^[1-7]$/.test(rawKey)) {
					ctx.addIssue({
						code: "custom",
						path: ["dailyMinuteOverrides", rawKey],
						message:
							"Override weekday key must be an ISO weekday between 1 and 7",
					});
					continue;
				}
				if (studySet && !studySet.has(Number(rawKey))) {
					ctx.addIssue({
						code: "custom",
						path: ["dailyMinuteOverrides", rawKey],
						message:
							"Daily minute overrides can only be set for selected preferredStudyDays",
					});
				}
			}
		}

		if (
			typeof data.upcomingInterviewDate === "string" &&
			data.upcomingInterviewDate.length > 0
		) {
			const todayDhaka = getDhakaDateString(new Date());
			if (data.upcomingInterviewDate < todayDhaka) {
				ctx.addIssue({
					code: "custom",
					path: ["upcomingInterviewDate"],
					message: `upcomingInterviewDate cannot be earlier than today (${todayDhaka} Asia/Dhaka)`,
				});
			}
		}
	});

export const logPreparationActivityBodySchema = z
	.object({
		calendarDate: calendarDateField.optional(),
		focusedMinutesDelta: z.number().int().min(0).max(240).default(0),
		completedTaskId: z
			.string()
			.trim()
			.min(1, "Task ID cannot be empty")
			.max(120)
			.optional(),
		completedTaskType: z
			.enum([
				"quest_mission",
				"independent_challenge",
				"chapter_checkpoint",
				"daily_quest",
				"targeted_review",
				"peer_interview",
				"peer_interviewer",
				"mentor_interview",
				"diagnostic_review",
			])
			.optional(),
		completedTaskReferenceId: z.uuid("Invalid referenceId").optional(),
		completedTaskTitle: z.string().trim().min(2).max(200).optional(),
		summary: z.string().trim().min(2).max(500).optional(),
	})
	.strict()
	.superRefine((data, ctx) => {
		if (
			data.focusedMinutesDelta === 0 &&
			!data.completedTaskId &&
			!data.completedTaskType
		) {
			ctx.addIssue({
				code: "custom",
				path: ["focusedMinutesDelta"],
				message:
					"Provide focusedMinutesDelta > 0, completedTaskId, or completedTaskType",
			});
		}
	});

export const declareSelfPauseBodySchema = z
	.object({
		dayType: z.enum(["rest", "exam_pause", "holiday_pause"]).optional(),
		reasonType: z.enum(["examination", "holiday"]).optional(),
		startDate: calendarDateField,
		endDate: calendarDateField.optional(),
		note: z.string().trim().min(2).max(500).optional(),
	})
	.strict()
	.superRefine((data, ctx) => {
		if (!data.dayType && !data.reasonType) {
			ctx.addIssue({
				code: "custom",
				path: ["dayType"],
				message: "Provide either dayType or reasonType",
			});
			return;
		}
		const resolvedEnd = data.endDate ?? data.startDate;
		const span = diffCalendarDays(data.startDate, resolvedEnd);
		if (span < 0) {
			ctx.addIssue({
				code: "custom",
				path: ["endDate"],
				message: "endDate must be on or after startDate",
			});
			return;
		}
		if (span > 30) {
			ctx.addIssue({
				code: "custom",
				path: ["endDate"],
				message:
					"Self-declared pause request span cannot exceed 30 days. Submit an extended pause request for longer periods.",
			});
		}
	});

export const requestExtendedPauseBodySchema = z
	.object({
		startDate: calendarDateField,
		endDate: calendarDateField,
		pauseCategory: z
			.enum([
				"medical",
				"exam",
				"holiday",
				"family_emergency",
				"travel",
				"other",
			])
			.default("other"),
		reason: z
			.string()
			.trim()
			.min(10, "Please provide a clear reason (at least 10 characters)")
			.max(1000, "Reason must be at most 1000 characters")
			.optional(),
		explanation: z
			.string()
			.trim()
			.min(10, "Please provide a clear explanation (at least 10 characters)")
			.max(1000, "Explanation must be at most 1000 characters")
			.optional(),
	})
	.strict()
	.superRefine((data, ctx) => {
		if (!data.reason && !data.explanation) {
			ctx.addIssue({
				code: "custom",
				path: ["reason"],
				message:
					"Provide a clear reason or explanation (at least 10 characters)",
			});
			return;
		}
		const span = diffCalendarDays(data.startDate, data.endDate);
		if (span < 0) {
			ctx.addIssue({
				code: "custom",
				path: ["endDate"],
				message: "endDate must be on or after startDate",
			});
			return;
		}
		if (span > 60) {
			ctx.addIssue({
				code: "custom",
				path: ["endDate"],
				message:
					"A single extended pause request cannot exceed 61 calendar days",
			});
		}
	});

export const listEnrollmentExtendedPausesQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		status: z.enum(reviewRequestStatusEnum.enumValues).optional(),
	})
	.strict();

export const listAdminExtendedPausesQuerySchema = z
	.object({
		page: z.coerce.number().int().min(1).default(1),
		limit: z.coerce.number().int().min(1).max(100).default(20),
		status: z.enum(reviewRequestStatusEnum.enumValues).optional(),
		enrollmentId: z.uuid("Invalid enrollment ID").optional(),
		userId: z.uuid("Invalid user ID").optional(),
	})
	.strict();

export const reviewExtendedPauseBodySchema = z
	.object({
		decision: z.enum(["approved", "rejected"]),
		resolutionNote: z
			.string()
			.trim()
			.min(3, "Resolution note must be at least 3 characters long")
			.max(1000, "Resolution note must be at most 1000 characters long"),
	})
	.strict();

export const adminRolloverBodySchema = z
	.object({
		targetMondayDate: calendarDateField.optional(),
		enrollmentId: z.uuid("Invalid enrollment ID").optional(),
	})
	.strict();

export type EnrollmentIdParams = z.infer<typeof enrollmentIdParamsSchema>;
export type WeekNumberParams = z.infer<typeof weekNumberParamsSchema>;
export type PauseDateParams = z.infer<typeof pauseDateParamsSchema>;
export type ResumePauseParams = z.infer<typeof resumePauseParamsSchema>;
export type ResumePauseBody = z.infer<typeof resumePauseBodySchema>;
export type ReviewRequestIdParams = z.infer<typeof reviewRequestIdParamsSchema>;
export type GenerationIdParams = z.infer<typeof generationIdParamsSchema>;
export type SprintPreferencesBody = z.infer<typeof sprintPreferencesBodySchema>;
export type GenerateSprintBody = z.infer<typeof generateSprintBodySchema>;
export type GetSprintDaysQuery = z.infer<typeof getSprintDaysQuerySchema>;
export type UpdateSprintScheduleBody = z.infer<
	typeof updateSprintScheduleBodySchema
>;
export type LogPreparationActivityBody = z.infer<
	typeof logPreparationActivityBodySchema
>;
export type DeclareSelfPauseBody = z.infer<typeof declareSelfPauseBodySchema>;
export type RequestExtendedPauseBody = z.infer<
	typeof requestExtendedPauseBodySchema
>;
export type ListEnrollmentExtendedPausesQuery = z.infer<
	typeof listEnrollmentExtendedPausesQuerySchema
>;
export type ListAdminExtendedPausesQuery = z.infer<
	typeof listAdminExtendedPausesQuerySchema
>;
export type ReviewExtendedPauseBody = z.infer<
	typeof reviewExtendedPauseBodySchema
>;
export type AdminRolloverBody = z.infer<typeof adminRolloverBodySchema>;
