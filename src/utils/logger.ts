export type LogLevel = "info" | "warn" | "error";

export type LogMeta = Record<string, unknown>;

function emitLog(level: LogLevel, message: string, meta?: LogMeta): void {
	const line = JSON.stringify({
		timestamp: new Date().toISOString(),
		level,
		message,
		...(meta ?? {}),
	});
	if (level === "error") {
		console.error(line);
	} else if (level === "warn") {
		console.warn(line);
	} else {
		console.log(line);
	}
}

export const logger = {
	info(message: string, meta?: LogMeta): void {
		emitLog("info", message, meta);
	},
	warn(message: string, meta?: LogMeta): void {
		emitLog("warn", message, meta);
	},
	error(message: string, meta?: LogMeta): void {
		emitLog("error", message, meta);
	},
};
