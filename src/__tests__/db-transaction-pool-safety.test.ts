import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DbOrTx } from "../modules/audit-log/audit-log.service.js";
import { loadCareerQuestConfigBundle } from "../modules/career-quest/career-quest.config.js";
import { getActiveConfiguration } from "../modules/configuration/configuration.service.js";
import {
	type ConfigType,
	DEFAULT_CONFIGURATION_PAYLOADS,
} from "../modules/configuration/configuration.validation.js";
import { loadScoringConfigBundle } from "../modules/scoring/scoring.types.js";

function createSingleClientTxTracker(expectedOrder: readonly ConfigType[]) {
	let activeQueries = 0;
	let maxConcurrentQueries = 0;
	let totalQueries = 0;

	const fakeTx = {
		select() {
			return {
				from() {
					return {
						async where() {
							activeQueries += 1;
							const queryIdx = totalQueries;
							totalQueries += 1;
							if (activeQueries > maxConcurrentQueries) {
								maxConcurrentQueries = activeQueries;
							}
							await new Promise((resolve) => setTimeout(resolve, 10));
							activeQueries -= 1;

							const configType = expectedOrder[queryIdx] ?? "scoring_weights";
							const now = new Date("2026-12-27T00:00:00.000Z");
							return [
								{
									id: `00000000-0000-4000-8000-00000000000${queryIdx + 1}`,
									configType,
									careerTrackId: null,
									version: 1,
									isActive: true,
									payload: DEFAULT_CONFIGURATION_PAYLOADS[configType],
									createdBy: null,
									effectiveFrom: now,
									createdAt: now,
									updatedAt: now,
								},
							];
						},
					};
				},
			};
		},
	} as unknown as DbOrTx;

	return {
		fakeTx,
		getStats: () => ({ totalQueries, maxConcurrentQueries }),
	};
}

test("F-28: getActiveConfiguration uses passed transaction client instead of global getDb() pool", async () => {
	const tracker = createSingleClientTxTracker(["scoring_weights"]);
	const cfg = await getActiveConfiguration(
		"scoring_weights",
		null,
		tracker.fakeTx,
	);

	assert.equal(cfg.configType, "scoring_weights");
	assert.equal(cfg.version, 1);
	assert.equal(tracker.getStats().totalQueries, 1);
});

test("F-28: loadScoringConfigBundle runs queries sequentially on passed tx (never touching global pool)", async () => {
	const tracker = createSingleClientTxTracker([
		"scoring_weights",
		"unlock_thresholds",
		"freshness_rules",
		"practice_credits",
	]);
	const bundle = await loadScoringConfigBundle(
		"c1000000-0000-4000-8000-000000000001",
		tracker.fakeTx,
	);

	assert.equal(bundle.scoringWeightsConfig.configType, "scoring_weights");
	assert.equal(bundle.unlockThresholdsConfig.configType, "unlock_thresholds");
	assert.equal(bundle.freshnessRulesConfig.configType, "freshness_rules");
	assert.equal(bundle.practiceCreditsConfig.configType, "practice_credits");
	assert.equal(tracker.getStats().totalQueries, 4);
	assert.equal(
		tracker.getStats().maxConcurrentQueries,
		1,
		"Transaction queries must run sequentially on a single PoolClient",
	);
});

test("F-28: loadCareerQuestConfigBundle runs queries sequentially on passed tx (never touching global pool)", async () => {
	const tracker = createSingleClientTxTracker([
		"career_quest_rules",
		"xp_caps",
		"ai_limits",
		"scoring_weights",
		"unlock_thresholds",
		"freshness_rules",
	]);
	const bundle = await loadCareerQuestConfigBundle(
		"c1000000-0000-4000-8000-000000000001",
		tracker.fakeTx,
	);

	assert.equal(bundle.careerQuestRules.version, 1);
	assert.equal(bundle.xpCaps.version, 1);
	assert.equal(tracker.getStats().totalQueries, 6);
	assert.equal(tracker.getStats().maxConcurrentQueries, 1);
});
