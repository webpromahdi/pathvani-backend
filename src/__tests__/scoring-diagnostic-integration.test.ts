import assert from "node:assert/strict";
import { test } from "node:test";
import { mapMasteryScoreToStatus } from "../modules/scoring/mastery.service.js";

test("official status mapping covers all 5 mastery states", () => {
	assert.equal(mapMasteryScoreToStatus(0, 0), "not_assessed");
	assert.equal(mapMasteryScoreToStatus(30, 1), "needs_improvement");
	assert.equal(mapMasteryScoreToStatus(55, 1), "developing");
	assert.equal(mapMasteryScoreToStatus(75, 1), "proficient");
	assert.equal(
		mapMasteryScoreToStatus(90, 1, { hasNonDiagnosticEvidence: true }),
		"mastered",
	);
});

test("diagnostic score with no non-diagnostic evidence remains below mastered", () => {
	assert.equal(
		mapMasteryScoreToStatus(100, 1, {
			hasNonDiagnosticEvidence: false,
		}),
		"proficient",
	);
});
