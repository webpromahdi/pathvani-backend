import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateMentorPayoutBreakdown } from "../modules/admin/admin-payments.service.js";
import { DEFAULT_CONFIGURATION_PAYLOADS } from "../modules/configuration/configuration.validation.js";
import {
	bulkCreateAvailabilitySlotsBodySchema,
	createSingleAvailabilitySlotBodySchema,
	updateMentorProfileBodySchema,
} from "../modules/mentor/mentor.validation.js";
import {
	generateSlotCandidatesInDhaka,
	validateSlotCandidates,
} from "../modules/mentor/mentor-availability.service.js";
import {
	buildMonthlyEarningsSeries,
	classifyInterviewReleaseStage,
	type MentorInterviewEarningItem,
} from "../modules/mentor/mentor-earnings.service.js";

test("Availability unit: generateSlotCandidatesInDhaka generates 10-minute slots across Monday–Sunday in Asia/Dhaka", () => {
	// 2027-01-06 is Wednesday; Monday of that week is 2027-01-04
	const candidates = generateSlotCandidatesInDhaka({
		weekStartDate: "2027-01-06",
		daysOfWeek: [1, 3, 7], // Monday, Wednesday, Sunday
		startTimeDhaka: "19:00",
		endTimeDhaka: "19:40",
		slotDurationMinutes: 10,
		intervalMinutes: 15,
	});

	// 19:00-19:10, 19:15-19:25, 19:30-19:40 => 3 slots per day * 3 days = 9 slots
	assert.equal(candidates.length, 9);
	assert.equal(candidates[0]?.weekStartDate, "2027-01-04");
	assert.equal(candidates[0]?.dateDhaka, "2027-01-04");
	assert.equal(
		candidates[0]?.slotStartAt.toISOString(),
		"2027-01-04T13:00:00.000Z",
	);
	assert.equal(
		candidates[0]?.slotEndAt.toISOString(),
		"2027-01-04T13:10:00.000Z",
	);
	assert.equal(candidates[8]?.dateDhaka, "2027-01-10");
});

test("Availability unit: validateSlotCandidates prevents overlaps, past times, and weekly capacity overflow", () => {
	const now = new Date("2027-01-04T13:05:00.000Z"); // 19:05 Dhaka on Monday
	const candidates = generateSlotCandidatesInDhaka({
		weekStartDate: "2027-01-04",
		daysOfWeek: [1],
		startTimeDhaka: "19:00",
		endTimeDhaka: "20:00",
		slotDurationMinutes: 10,
		intervalMinutes: 15,
	});
	// 19:00 (past), 19:15 (overlaps existing), 19:30 (valid #1), 19:45 (exceeds capacity=2 because 1 existing + 1 new = 2)
	const existingActiveSlots = [
		{
			slotStartAt: new Date("2027-01-04T13:15:00.000Z"),
			slotEndAt: new Date("2027-01-04T13:25:00.000Z"),
			weekStartDate: "2027-01-04",
		},
	];

	const res = validateSlotCandidates({
		candidates,
		existingActiveSlots,
		weeklyCapacity: 2,
		now,
	});

	assert.equal(res.validCount, 1);
	assert.equal(res.conflictCount, 3);
	assert.equal(res.validated[0]?.conflictReason, "past_time");
	assert.equal(res.validated[1]?.conflictReason, "overlaps_existing_slot");
	assert.equal(res.validated[2]?.isValid, true);
	assert.equal(res.validated[3]?.conflictReason, "exceeds_weekly_capacity");
});

test("Earnings unit: classifyInterviewReleaseStage enforces stagedReleaseHoldDays and payout states", () => {
	const asOfDate = new Date("2027-01-15T06:00:00.000Z");

	// Completed 3 days ago -> still in 7-day hold window
	const inHold = classifyInterviewReleaseStage({
		completedAt: new Date("2027-01-12T06:00:00.000Z"),
		stagedReleaseHoldDays: 7,
		payoutStatus: null,
		asOfDate,
	});
	assert.equal(inHold.releaseStage, "in_hold_period");

	// Completed 8 days ago -> ready for release
	const ready = classifyInterviewReleaseStage({
		completedAt: new Date("2027-01-07T06:00:00.000Z"),
		stagedReleaseHoldDays: 7,
		payoutStatus: null,
		asOfDate,
	});
	assert.equal(ready.releaseStage, "ready_for_release");

	// Already linked to pending payout -> payout_pending
	const pending = classifyInterviewReleaseStage({
		completedAt: new Date("2027-01-07T06:00:00.000Z"),
		stagedReleaseHoldDays: 7,
		payoutStatus: "pending",
		asOfDate,
	});
	assert.equal(pending.releaseStage, "payout_pending");

	// Already linked to completed payout -> paid
	const paid = classifyInterviewReleaseStage({
		completedAt: new Date("2027-01-07T06:00:00.000Z"),
		stagedReleaseHoldDays: 7,
		payoutStatus: "completed",
		asOfDate,
	});
	assert.equal(paid.releaseStage, "paid");
});

test("Earnings unit: duplicate compensation prevention excludes already-settled interviews and applies incentives/deductions", () => {
	const config = DEFAULT_CONFIGURATION_PAYLOADS.mentor_compensation;
	const breakdown = calculateMentorPayoutBreakdown({
		config,
		settledInterviewIds: new Set(["iv-already-paid"]),
		completedInterviews: [
			{
				interviewId: "iv-already-paid",
				assessmentNoteLength: 200,
				wasDisputedAndCorrected: false,
			},
			{
				interviewId: "iv-bonus-eligible",
				assessmentNoteLength: 180,
				wasDisputedAndCorrected: false,
			},
			{
				interviewId: "iv-disputed",
				assessmentNoteLength: 200,
				wasDisputedAndCorrected: true,
			},
		],
	});

	assert.deepEqual(breakdown.eligibleInterviewIds, [
		"iv-bonus-eligible",
		"iv-disputed",
	]);
	assert.equal(breakdown.eligibleInterviewsCount, 2);
	assert.equal(breakdown.qualityBonusCount, 1);
	assert.equal(breakdown.penaltyCount, 1);
	// 25000*2 + 5000 - 10000 = 45000 poisha = 450.00 BDT
	assert.equal(breakdown.netPayablePoisha, 45000);
	assert.equal(breakdown.netPayableBdt, "450.00");
});

test("Earnings unit: buildMonthlyEarningsSeries aggregates BDT totals across Asia/Dhaka months", () => {
	const items: MentorInterviewEarningItem[] = [
		{
			interviewId: "iv-1",
			careerTrackId: "t-1",
			careerTrackName: "Backend Engineering",
			candidateName: "Amina",
			completedAt: "2027-01-10T10:00:00.000Z",
			monthDhaka: "2027-01",
			basePoisha: 25000,
			qualityBonusPoisha: 5000,
			penaltyDeductionPoisha: 0,
			netPoisha: 30000,
			netBdt: "300.00",
			wasDisputedAndCorrected: false,
			releaseStage: "paid",
			releaseEligibleDateDhaka: "2027-01-17",
			payoutPaymentId: "pay-1",
		},
	];

	const series = buildMonthlyEarningsSeries({
		months: 3,
		asOfDate: new Date("2027-01-20T06:00:00.000Z"),
		items,
		completedPayouts: [
			{ amountPoisha: 30000, settledAt: new Date("2027-01-18T06:00:00.000Z") },
		],
	});

	assert.equal(series.length, 3);
	assert.equal(series[2]?.month, "2027-01");
	assert.equal(series[2]?.netEarnedBdt, "300.00");
	assert.equal(series[2]?.paidBdt, "300.00");
});

test("Validation: mentor profile update strictly rejects privileged self-approval fields", () => {
	const valid = updateMentorProfileBodySchema.safeParse({
		headline: "Staff Backend Engineer",
		company: "Pathvani Partner",
	});
	assert.equal(valid.success, true);

	const selfApproveCalibration = updateMentorProfileBodySchema.safeParse({
		headline: "Staff Engineer",
		isCalibrated: true,
	});
	assert.equal(selfApproveCalibration.success, false);

	const selfApproveScreening = updateMentorProfileBodySchema.safeParse({
		screeningStatus: "approved",
	});
	assert.equal(selfApproveScreening.success, false);

	const selfApproveTracks = updateMentorProfileBodySchema.safeParse({
		approvedTrackIds: ["11111111-1111-4111-8111-111111111111"],
	});
	assert.equal(selfApproveTracks.success, false);

	// Slot duration locked to 10 minutes
	const badDuration = createSingleAvailabilitySlotBodySchema.safeParse({
		careerTrackId: "11111111-1111-4111-8111-111111111111",
		slotStartAt: "2027-01-10T10:00:00+06:00",
		durationMinutes: 30,
	});
	assert.equal(badDuration.success, false);

	const badBulkWindow = bulkCreateAvailabilitySlotsBodySchema.safeParse({
		careerTrackId: "11111111-1111-4111-8111-111111111111",
		weekStartDate: "2027-01-04",
		daysOfWeek: [1, 2],
		startTimeDhaka: "20:00",
		endTimeDhaka: "19:00",
	});
	assert.equal(badBulkWindow.success, false);
});
