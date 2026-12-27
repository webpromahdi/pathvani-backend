import { getEnvConfig } from "../../config/index.js";
import { LiveKitVideoAdapter } from "./livekit.adapter.js";
import { SandboxVideoAdapter } from "./sandbox-video.adapter.js";
import type { VideoProviderPort } from "./video-provider.types.js";

export {
	buildLiveKitVideoGrant,
	LiveKitVideoAdapter,
} from "./livekit.adapter.js";
export { SandboxVideoAdapter } from "./sandbox-video.adapter.js";
export type * from "./video-provider.types.js";

let activeVideoProvider: VideoProviderPort | null = null;

export function getVideoProvider(): VideoProviderPort {
	if (activeVideoProvider) {
		return activeVideoProvider;
	}

	const config = getEnvConfig();
	if (
		config.VIDEO_PROVIDER === "livekit" &&
		config.LIVEKIT_URL &&
		config.LIVEKIT_API_KEY &&
		config.LIVEKIT_API_SECRET
	) {
		activeVideoProvider = new LiveKitVideoAdapter({
			url: config.LIVEKIT_URL,
			apiKey: config.LIVEKIT_API_KEY,
			apiSecret: config.LIVEKIT_API_SECRET,
			defaultTtlSeconds: config.LIVEKIT_TOKEN_TTL_SECONDS,
		});
		return activeVideoProvider;
	}

	activeVideoProvider = new SandboxVideoAdapter(config.JWT_ACCESS_SECRET);
	return activeVideoProvider;
}

export function setVideoProviderForTest(
	provider: VideoProviderPort | null,
): void {
	if (process.env.NODE_ENV !== "test") {
		throw new Error(
			"setVideoProviderForTest may only be called in NODE_ENV=test",
		);
	}
	activeVideoProvider = provider;
}
