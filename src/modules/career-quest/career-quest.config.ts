import { getDb } from "../../db/index.js";
import type { DbOrTx } from "../audit-log/audit-log.service.js";
import { getActiveConfiguration } from "../configuration/configuration.service.js";
import {
	type ConfigurationPayloadMap,
	DEFAULT_CONFIGURATION_PAYLOADS,
} from "../configuration/configuration.validation.js";

export interface CareerQuestConfigBundle {
	careerQuestRules: {
		id: string | null;
		version: number;
		payload: ConfigurationPayloadMap["career_quest_rules"];
	};
	xpCaps: {
		id: string | null;
		version: number;
		payload: ConfigurationPayloadMap["xp_caps"];
	};
	aiLimits: {
		id: string | null;
		version: number;
		payload: ConfigurationPayloadMap["ai_limits"];
	};
	scoringWeights: {
		id: string | null;
		version: number;
		payload: ConfigurationPayloadMap["scoring_weights"];
	};
	unlockThresholds: {
		id: string | null;
		version: number;
		payload: ConfigurationPayloadMap["unlock_thresholds"];
	};
	freshnessRules: {
		id: string | null;
		version: number;
		payload: ConfigurationPayloadMap["freshness_rules"];
	};
}

async function safeLoadConfig<K extends keyof ConfigurationPayloadMap>(
	configType: K,
	careerTrackId?: string | null,
	dbOrTx?: DbOrTx,
): Promise<{
	id: string | null;
	version: number;
	payload: ConfigurationPayloadMap[K];
}> {
	try {
		const row = await getActiveConfiguration(configType, careerTrackId, dbOrTx);
		return {
			id: row.id,
			version: row.version,
			payload: row.payload,
		};
	} catch {
		return {
			id: null,
			version: 0,
			payload: DEFAULT_CONFIGURATION_PAYLOADS[configType],
		};
	}
}

export async function loadCareerQuestConfigBundle(
	careerTrackId?: string | null,
	dbOrTx?: DbOrTx,
): Promise<CareerQuestConfigBundle> {
	if (dbOrTx && dbOrTx !== getDb()) {
		const careerQuestRules = await safeLoadConfig(
			"career_quest_rules",
			careerTrackId,
			dbOrTx,
		);
		const xpCaps = await safeLoadConfig("xp_caps", careerTrackId, dbOrTx);
		const aiLimits = await safeLoadConfig("ai_limits", careerTrackId, dbOrTx);
		const scoringWeights = await safeLoadConfig(
			"scoring_weights",
			careerTrackId,
			dbOrTx,
		);
		const unlockThresholds = await safeLoadConfig(
			"unlock_thresholds",
			careerTrackId,
			dbOrTx,
		);
		const freshnessRules = await safeLoadConfig(
			"freshness_rules",
			careerTrackId,
			dbOrTx,
		);
		return {
			careerQuestRules,
			xpCaps,
			aiLimits,
			scoringWeights,
			unlockThresholds,
			freshnessRules,
		};
	}

	const [
		careerQuestRules,
		xpCaps,
		aiLimits,
		scoringWeights,
		unlockThresholds,
		freshnessRules,
	] = await Promise.all([
		safeLoadConfig("career_quest_rules", careerTrackId, dbOrTx),
		safeLoadConfig("xp_caps", careerTrackId, dbOrTx),
		safeLoadConfig("ai_limits", careerTrackId, dbOrTx),
		safeLoadConfig("scoring_weights", careerTrackId, dbOrTx),
		safeLoadConfig("unlock_thresholds", careerTrackId, dbOrTx),
		safeLoadConfig("freshness_rules", careerTrackId, dbOrTx),
	]);

	return {
		careerQuestRules,
		xpCaps,
		aiLimits,
		scoringWeights,
		unlockThresholds,
		freshnessRules,
	};
}
