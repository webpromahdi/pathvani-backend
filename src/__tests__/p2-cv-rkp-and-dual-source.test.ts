import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	assertPackMutableForIngestion,
	computePackContentDigest,
} from "../modules/career-track/rkp-ingestion.service.js";
import { resolvePinnedSkillWeightAndMustHave } from "../modules/diagnose/diagnose-analysis.service.js";
import { resolveSupersededCvPublicId } from "../modules/diagnose/diagnose.service.js";
import { buildUserProfileSyncPatch } from "../modules/enrollment/enrollment.service.js";
import { AppError } from "../utils/app-error.js";

test("F-17: resolveSupersededCvPublicId returns locked previous publicId only when replaced", () => {
	assert.equal(
		resolveSupersededCvPublicId("pathvani/cvs/old_1", "pathvani/cvs/new_2"),
		"pathvani/cvs/old_1",
	);
	assert.equal(
		resolveSupersededCvPublicId("pathvani/cvs/same_1", "pathvani/cvs/same_1"),
		null,
	);
	assert.equal(resolveSupersededCvPublicId(null, "pathvani/cvs/new_2"), null);
	assert.equal(
		resolveSupersededCvPublicId(undefined, "pathvani/cvs/new_2"),
		null,
	);
});

test("F-18: assertPackMutableForIngestion rejects mutated approved packs with 409 PACK_IMMUTABLE and allows identical re-seeds", () => {
	const baseContent = {
		scoringGuide: { notes: "v1 guide", rubrics: [] },
		skillWeights: { "s-1": 50, "s-2": 50 },
		mustHaveSkillIds: ["s-1"],
		provenance: [],
	};
	const baseDigest = computePackContentDigest(baseContent);

	// Same content digest on approved pack -> allowed idempotent no-op
	assert.doesNotThrow(() =>
		assertPackMutableForIngestion(
			{ id: "p-1", version: "1.0.0", status: "approved", ...baseContent },
			baseDigest,
		),
	);

	// Different content digest on approved pack -> 409 PACK_IMMUTABLE
	const changedDigest = computePackContentDigest({
		...baseContent,
		skillWeights: { "s-1": 80, "s-2": 20 },
	});
	assert.throws(
		() =>
			assertPackMutableForIngestion(
				{ id: "p-1", version: "1.0.0", status: "approved", ...baseContent },
				changedDigest,
			),
		(err: unknown) =>
			err instanceof AppError &&
			err.statusCode === 409 &&
			err.code === "PACK_IMMUTABLE",
	);

	// Draft pack can be updated freely
	assert.doesNotThrow(() =>
		assertPackMutableForIngestion(
			{ id: "p-2", version: "2.0.0", status: "draft", ...baseContent },
			changedDigest,
		),
	);
});

test("F-03: resolvePinnedSkillWeightAndMustHave prefers pinned RKP values over mutable skill_nodes", () => {
	const skill = {
		id: "s-1",
		weight: "99.00",
		isMustHave: false,
	};
	const pinnedPack = {
		skillWeights: { "s-1": 25 },
		mustHaveSkillIds: ["s-1"],
	};
	assert.deepEqual(resolvePinnedSkillWeightAndMustHave(skill, pinnedPack), {
		weight: 25,
		isMustHave: true,
	});

	// Fallback when pack omits skill weights / must-have list
	assert.deepEqual(
		resolvePinnedSkillWeightAndMustHave(skill, {
			skillWeights: {},
			mustHaveSkillIds: [],
		}),
		{
			weight: 99,
			isMustHave: false,
		},
	);
});

test("F-03: buildUserProfileSyncPatch does not overwrite existing global profile fields for multi-track learners", () => {
	const existingGlobal = {
		institution: "BUET",
		educationLevel: "bachelor",
		existingSkills: ["Node.js", "PostgreSQL"],
	};
	const incomingFromTrackB = {
		institution: "Different University",
		educationLevel: "master",
		fieldOfStudy: "Data Science",
		technicalSkills: ["Python", "Pandas"],
		weeklyStudyDays: 5,
		preferredPace: "standard" as const,
		selfReportedSkills: [],
	};

	// When learner has multiple enrollments, preserve existing global fields and only fill empty ones
	const patch = buildUserProfileSyncPatch({
		existingUserProfile: existingGlobal,
		incomingProfile: incomingFromTrackB,
		clearedFields: new Set(),
		hasMultipleEnrollments: true,
	});
	assert.equal(patch.institution, "BUET");
	assert.equal(patch.educationLevel, "bachelor");
	assert.equal(patch.fieldOfStudy, "Data Science");
	assert.deepEqual(patch.existingSkills, ["Node.js", "PostgreSQL"]);

	// Single-enrollment learners still update their profile seamlessly
	const singlePatch = buildUserProfileSyncPatch({
		existingUserProfile: existingGlobal,
		incomingProfile: incomingFromTrackB,
		clearedFields: new Set(),
		hasMultipleEnrollments: false,
	});
	assert.equal(singlePatch.institution, "Different University");
	assert.equal(singlePatch.fieldOfStudy, "Data Science");
});
