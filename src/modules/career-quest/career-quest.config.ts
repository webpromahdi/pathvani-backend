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
): Promise<{
	id: string | null;
	version: number;
	payload: ConfigurationPayloadMap[K];
}> {
	try {
		const row = await getActiveConfiguration(configType, careerTrackId);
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
): Promise<CareerQuestConfigBundle> {
	const [
		careerQuestRules,
		xpCaps,
		aiLimits,
		scoringWeights,
		unlockThresholds,
		freshnessRules,
	] = await Promise.all([
		safeLoadConfig("career_quest_rules", careerTrackId),
		safeLoadConfig("xp_caps", careerTrackId),
		safeLoadConfig("ai_limits", careerTrackId),
		safeLoadConfig("scoring_weights", careerTrackId),
		safeLoadConfig("unlock_thresholds", careerTrackId),
		safeLoadConfig("freshness_rules", careerTrackId),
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
