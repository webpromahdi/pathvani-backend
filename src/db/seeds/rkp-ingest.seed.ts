import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { ingestRoleKnowledgePackMarkdown } from "../../modules/career-track/rkp-ingestion.service.js";
import { closeDb } from "../index.js";

function readArg(flag: string): string | undefined {
	const idx = process.argv.indexOf(flag);
	if (idx < 0) {
		return undefined;
	}
	return process.argv[idx + 1];
}

async function run(): Promise<void> {
	const fileArg = readArg("--file");
	if (!fileArg) {
		throw new Error(
			'Missing required argument "--file <path-to-rkp-markdown.md>".',
		);
	}

	const category = readArg("--category") ?? "Software Quality Assurance";
	const icon = readArg("--icon") ?? "shield-check";
	const level = readArg("--level") ?? "Entry level";
	const slugOverride = readArg("--slug");

	const absolutePath = resolve(fileArg);
	const rawMarkdown = await readFile(absolutePath, "utf8");

	console.log(`[RKP Ingest] Parsing & ingesting: ${absolutePath}`);
	const result = await ingestRoleKnowledgePackMarkdown(rawMarkdown, {
		category,
		icon,
		level,
		slugOverride,
		packStatus: "approved",
		activatePack: true,
	});

	console.log("[RKP Ingest] Completed successfully:");
	console.log(JSON.stringify(result, null, 2));
}

run()
	.catch((error) => {
		console.error(
			"[RKP Ingest] Failed:",
			error instanceof Error ? error.message : error,
		);
		process.exitCode = 1;
	})
	.finally(async () => {
		await closeDb();
	});
