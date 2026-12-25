import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "../../db/index.js";
import {
	type CareerTrack,
	roleKnowledgeChunks,
	type RoleKnowledgePack,
	type SkillNode,
} from "../../db/schema/career-track.js";
import type {
	DiagnosticCvAlignmentLevel,
	DiagnosticCvDocumentStatus,
	DiagnosticCvExtractedDetailsJson,
	DiagnosticCvOverviewJson,
	DiagnosticCvSourceFileJson,
	DiagnosticSkillMapNodeJson,
} from "../../db/schema/diagnose.js";
import type { CvAssetJson } from "../../db/schema/enrollment.js";
import { resolveAiConfig } from "../../lib/ai/ai-model.factory.js";
import { isCvAssetExpired } from "../../lib/storage/index.js";
import { aiGatewayService } from "../ai-gateway/ai-gateway.service.js";
import type { DiagnosticCvOverviewOutput } from "../ai-gateway/ai-gateway.validation.js";
import {
	classifyCvDocument,
	detectProfessionalBackground,
	extractGroundedCvDetails,
	extractGroundedCvSkills,
	findLexiconSkillByLabel,
	type GroundedSkillMatch,
	type SkillDomain,
	TECH_SKILL_LEXICON,
} from "./diagnose-cv-extractor.service.js";

const DEFAULT_SKILLS_TO_EXPLORE_NOTE =
	"We didn't find these in your CV. Only your test answers determine your skill levels.";

const MAX_SKILLS_TO_EXPLORE = 6;

const ALIGNMENT_LABELS: Record<DiagnosticCvAlignmentLevel, string> = {
	strong_alignment: "Strong alignment",
	partial_overlap: "Partial overlap",
	limited_overlap: "Limited overlap",
	unrelated_background: "Different field",
	early_stage: "Early foundation",
	unable_to_assess: "Unable to assess",
};

const PROCESSING_LABELS: Record<DiagnosticCvDocumentStatus, string> = {
	processed: "CV processed",
	insufficient_info: "Limited details found",
	incorrect_document: "Not recognized as a CV",
	parsing_failed: "Could not read CV text",
	expired: "Original file expired",
	not_uploaded: "No CV uploaded",
};

export interface CvOverviewTrackContext {
	careerTrack: Pick<
		CareerTrack,
		"id" | "name" | "slug" | "category" | "description" | "metadata"
	>;
	activePack?: Pick<
		RoleKnowledgePack,
		"id" | "version" | "mustHaveSkillIds"
	> | null;
	rootSkills: readonly Pick<
		SkillNode,
		| "id"
		| "name"
		| "slug"
		| "description"
		| "isMustHave"
		| "weight"
		| "sortOrder"
	>[];
	skillMapNodes?: readonly DiagnosticSkillMapNodeJson[];
	rkpTechStackTexts?: readonly string[];
}

export interface DeterministicCvOverviewResult {
	overview: DiagnosticCvOverviewJson;
	extractedDetails: DiagnosticCvExtractedDetailsJson;
	sourceFile: DiagnosticCvSourceFileJson | null;
}

function normalize(value: string | null | undefined): string {
	return (value ?? "")
		.toLowerCase()
		.replace(/[^a-z0-9+#.\s&/-]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function dedupePreserveOrder(items: readonly string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const raw of items) {
		const cleaned = raw.trim();
		if (!cleaned) continue;
		const key = cleaned.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(cleaned);
	}
	return result;
}

function inferTrackDomains(
	track: CvOverviewTrackContext["careerTrack"],
	rootSkills: CvOverviewTrackContext["rootSkills"],
	rkpTexts: readonly string[],
): Set<SkillDomain> {
	const combined = [
		track.slug,
		track.name,
		track.category,
		track.description,
		...(track.metadata?.technicalSkills ?? []),
		...rootSkills.map((s) => `${s.name} ${s.slug} ${s.description ?? ""}`),
		...rkpTexts,
	]
		.join(" ")
		.toLowerCase();

	const domains = new Set<SkillDomain>();
	if (
		/\bfront[- ]?end\b|\breact\b|\bnext\.?js\b|\bhtml\b|\bcss\b|\bui\s+developer\b/.test(
			combined,
		)
	) {
		domains.add("frontend");
	}
	if (
		/\bback[- ]?end\b|\bnode\.?js\b|\bexpress\b|\bdjango\b|\bspring\b|\bserver[- ]?side\b|\bapi\s+design\b/.test(
			combined,
		)
	) {
		domains.add("backend");
	}
	if (
		/\bmachine\s+learning\b|\bml\s+engineer\b|\bdeep\s+learning\b|\bpytorch\b|\btensorflow\b|\bscikit\b|\bai\s+engineer\b/.test(
			combined,
		)
	) {
		domains.add("ml_ai");
	}
	if (
		/\bdata\s+(?:analyst|science|scientist|engineer|analytics)\b|\bpandas\b|\bnumpy\b|\bstatistics\b|\btableau\b|\bpower\s*bi\b/.test(
			combined,
		)
	) {
		domains.add("data");
	}
	if (
		/\bdevops\b|\bcloud\s+engineer\b|\bkubernetes\b|\bterraform\b|\bsre\b|\binfrastructure\b/.test(
			combined,
		)
	) {
		domains.add("devops");
	}
	if (
		/\bqa\b|\bsqa\b|\bquality\s+assurance\b|\btest\s+automation\b|\bselenium\b|\bplaywright\b/.test(
			combined,
		)
	) {
		domains.add("qa");
	}
	if (
		/\bmobile\b|\bandroid\b|\bios\b|\bflutter\b|\breact\s+native\b|\bkotlin\b|\bswift\b/.test(
			combined,
		)
	) {
		domains.add("mobile");
	}
	if (/\bui\s*\/?\s*ux\b|\bproduct\s+design\b|\bfigma\b/.test(combined)) {
		domains.add("design");
	}
	if (/\bcyber\s*security\b|\bsecurity\s+engineer\b|\bowasp\b/.test(combined)) {
		domains.add("security");
	}

	// Track name / slug always has highest priority so e.g. "Machine Learning Engineer" stays ml_ai + data
	const titleSlug = `${track.slug} ${track.name}`.toLowerCase();
	if (
		/\bmachine[- ]learning\b|\bml[- ]engineer\b|\bai[- ]engineer\b/.test(
			titleSlug,
		)
	) {
		return new Set<SkillDomain>(["ml_ai", "data"]);
	}
	if (/\bfront[- ]?end\b/.test(titleSlug)) {
		return new Set<SkillDomain>(["frontend"]);
	}
	if (/\bback[- ]?end\b/.test(titleSlug)) {
		return new Set<SkillDomain>(["backend", "database", "security"]);
	}
	if (/\bqa\b|\bquality[- ]assurance\b|\btest\b/.test(titleSlug)) {
		return new Set<SkillDomain>(["qa"]);
	}
	if (/\bdevops\b|\bcloud\b|\bsre\b/.test(titleSlug)) {
		return new Set<SkillDomain>(["devops"]);
	}
	if (/\bdata[- ]analyst\b|\bdata[- ]scien/.test(titleSlug)) {
		return new Set<SkillDomain>(["data", "ml_ai"]);
	}
	if (/\bmobile\b|\bandroid\b|\bios\b|\bflutter\b/.test(titleSlug)) {
		return new Set<SkillDomain>(["mobile"]);
	}
	if (/\bfull[- ]?stack\b/.test(titleSlug)) {
		return new Set<SkillDomain>(["frontend", "backend", "database"]);
	}

	if (domains.size === 0) {
		domains.add("swe_foundation");
	}
	return domains;
}

interface TrackRequirementProfile {
	targetDomains: Set<SkillDomain>;
	relevantTerms: Set<string>;
	requiredDisplaySkills: string[];
}

function buildTrackRequirementProfile(
	ctx: CvOverviewTrackContext,
): TrackRequirementProfile {
	const rkpTexts = ctx.rkpTechStackTexts ?? [];
	const targetDomains = inferTrackDomains(
		ctx.careerTrack,
		ctx.rootSkills,
		rkpTexts,
	);

	const mustHaveSet = new Set(ctx.activePack?.mustHaveSkillIds ?? []);
	const sortedRootSkills = [...ctx.rootSkills].sort((a, b) => {
		const aMust = Number(a.isMustHave || mustHaveSet.has(a.id));
		const bMust = Number(b.isMustHave || mustHaveSet.has(b.id));
		if (bMust !== aMust) return bMust - aMust;
		const weightDiff = Number(b.weight ?? 0) - Number(a.weight ?? 0);
		if (weightDiff !== 0) return weightDiff;
		return a.sortOrder - b.sortOrder;
	});

	const rawTrackStrings = [
		...(ctx.careerTrack.metadata?.technicalSkills ?? []),
		...sortedRootSkills.map((s) => s.name),
		...(ctx.careerTrack.metadata?.assessmentAreas ?? []).map((a) => a.title),
		...(ctx.skillMapNodes ?? []).map((n) => n.title),
	];

	const rkpCorpus = [
		...rawTrackStrings,
		...sortedRootSkills.map((s) => s.description ?? ""),
		...rkpTexts,
	].join("\n");

	const relevantTerms = new Set<string>();
	for (const item of rawTrackStrings) {
		const norm = normalize(item);
		if (norm) relevantTerms.add(norm);
		for (const part of norm.split(/\s*(?:&|and|,|\/|\|)\s*/)) {
			const cleanPart = part.trim();
			if (cleanPart.length >= 2) {
				relevantTerms.add(cleanPart);
			}
		}
	}

	// Add concrete lexicon skills explicitly mentioned in the track's RKP corpus
	const rkpMentionedLexiconSkills: string[] = [];
	const seenLex = new Set<string>();
	for (const entry of TECH_SKILL_LEXICON) {
		if (!entry.pattern.test(rkpCorpus)) continue;
		// Avoid counting incidental mentions from non-target domains unless explicit in metadata/rootSkills
		const inExplicitList = rawTrackStrings.some((s) => entry.pattern.test(s));
		const matchesDomain = entry.domains.some(
			(d) => targetDomains.has(d) || d === "swe_foundation",
		);
		if (!inExplicitList && !matchesDomain) continue;
		const key = entry.label.toLowerCase();
		if (!seenLex.has(key)) {
			seenLex.add(key);
			rkpMentionedLexiconSkills.push(entry.label);
		}
		relevantTerms.add(key);
		for (const alias of entry.aliases) {
			relevantTerms.add(alias);
		}
	}

	// Build prioritized list of concise display skill names for "Skills to explore"
	const metadataSkills = (ctx.careerTrack.metadata?.technicalSkills ?? [])
		.map((s) => s.trim())
		.filter(Boolean);

	const rootSkillNames = sortedRootSkills
		.map((s) => s.name.trim())
		.filter((name) => name.length > 0 && name.length <= 48);

	const areaTitles = (ctx.careerTrack.metadata?.assessmentAreas ?? [])
		.map((a) => a.title.trim())
		.filter((name) => name.length > 0 && name.length <= 48);

	const candidates: string[] = [];
	// Prefer explicit metadata technicalSkills first, then RKP-mentioned concrete skills, then root skills
	if (metadataSkills.length >= 3) {
		candidates.push(...metadataSkills, ...rkpMentionedLexiconSkills);
	} else if (rkpMentionedLexiconSkills.length >= 3) {
		candidates.push(
			...rkpMentionedLexiconSkills,
			...metadataSkills,
			...rootSkillNames,
		);
	} else {
		candidates.push(
			...metadataSkills,
			...rootSkillNames,
			...rkpMentionedLexiconSkills,
			...areaTitles,
		);
	}

	const requiredDisplaySkills = dedupePreserveOrder(candidates);

	return {
		targetDomains,
		relevantTerms,
		requiredDisplaySkills,
	};
}

function skillMatchesTermSet(
	skillLabel: string,
	match: GroundedSkillMatch | null,
	termSet: ReadonlySet<string>,
): boolean {
	const lower = normalize(skillLabel);
	if (!lower) return false;
	if (termSet.has(lower)) return true;

	const aliases =
		match?.aliases ?? findLexiconSkillByLabel(skillLabel)?.aliases ?? [];
	for (const alias of aliases) {
		if (termSet.has(alias)) return true;
	}

	for (const term of termSet) {
		if (term.length >= 4 && lower.length >= 4) {
			if (term.includes(lower) || lower.includes(term)) {
				return true;
			}
		}
	}
	return false;
}

function isSkillTransferableToTrack(
	skillLabel: string,
	match: GroundedSkillMatch | null,
	targetDomains: ReadonlySet<SkillDomain>,
): boolean {
	const entry = match ?? findLexiconSkillByLabel(skillLabel);
	if (!entry) return false;

	if (entry.transferableToAllTech) {
		return true;
	}

	if (entry.transferableDomains && entry.transferableDomains.length > 0) {
		for (const domain of entry.transferableDomains) {
			if (targetDomains.has(domain)) {
				return true;
			}
		}
	}

	return false;
}

function categorizeCvSkills(
	skillMatches: readonly GroundedSkillMatch[],
	extraSkillLabels: readonly string[],
	profile: TrackRequirementProfile,
): {
	relevant: string[];
	transferable: string[];
	other: string[];
} {
	const relevant: string[] = [];
	const transferable: string[] = [];
	const other: string[] = [];
	const seen = new Set<string>();

	const processSkill = (label: string, match: GroundedSkillMatch | null) => {
		const cleaned = label.trim();
		if (!cleaned) return;
		const key = cleaned.toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);

		if (skillMatchesTermSet(cleaned, match, profile.relevantTerms)) {
			relevant.push(cleaned);
		} else if (
			isSkillTransferableToTrack(cleaned, match, profile.targetDomains)
		) {
			transferable.push(cleaned);
		} else {
			other.push(cleaned);
		}
	};

	for (const match of skillMatches) {
		processSkill(match.skill, match);
	}
	for (const label of extraSkillLabels) {
		processSkill(
			label,
			findLexiconSkillByLabel(label)
				? {
						skill: label,
						areaHints: findLexiconSkillByLabel(label)?.areaHints ?? [],
						aliases: findLexiconSkillByLabel(label)?.aliases ?? [],
						domains: findLexiconSkillByLabel(label)?.domains ?? [],
						transferableToAllTech:
							findLexiconSkillByLabel(label)?.transferableToAllTech,
						transferableDomains:
							findLexiconSkillByLabel(label)?.transferableDomains,
					}
				: null,
		);
	}

	return { relevant, transferable, other };
}

function computeSkillsToExplore(
	profile: TrackRequirementProfile,
	cvSkillLabels: readonly string[],
	cvText: string | null | undefined,
): string[] {
	const cvTermSet = new Set<string>();
	for (const label of cvSkillLabels) {
		const norm = normalize(label);
		if (norm) cvTermSet.add(norm);
		const lex = findLexiconSkillByLabel(label);
		if (lex) {
			for (const alias of lex.aliases) {
				cvTermSet.add(alias);
			}
		}
	}

	const lowerCvText = cvText?.toLowerCase() ?? "";
	const missing: string[] = [];

	for (const req of profile.requiredDisplaySkills) {
		const lex = findLexiconSkillByLabel(req);
		const alreadyInCv =
			skillMatchesTermSet(req, null, cvTermSet) ||
			(lex ? lex.pattern.test(lowerCvText) : false);
		if (alreadyInCv) continue;

		// Avoid duplicates where both "HTML" and "HTML & CSS" are present
		const reqLower = normalize(req);
		if (
			missing.some((existing) => {
				const exLower = normalize(existing);
				return exLower.includes(reqLower) || reqLower.includes(exLower);
			})
		) {
			continue;
		}

		missing.push(req);
		if (missing.length >= MAX_SKILLS_TO_EXPLORE) break;
	}

	return missing;
}

function buildSourceFile(
	cvAsset: CvAssetJson | null | undefined,
	existingSourceFile?: DiagnosticCvSourceFileJson | null,
): DiagnosticCvSourceFileJson | null {
	if (cvAsset) {
		return {
			fileName: cvAsset.fileName,
			uploadedAt: cvAsset.uploadedAt,
			expiresAt: cvAsset.expiresAt,
			extractionStatus: cvAsset.extractionStatus ?? null,
		};
	}
	return existingSourceFile ?? null;
}

function isSameDomainBackground(
	background: string | null,
	targetTrackName: string,
): boolean {
	if (!background) return false;
	const bg = background.toLowerCase();
	const track = targetTrackName.toLowerCase();
	if (bg.includes("frontend") && track.includes("frontend")) return true;
	if (bg.includes("backend") && track.includes("backend")) return true;
	if (
		(bg.includes("machine learning") || bg.includes("ai")) &&
		(track.includes("machine learning") ||
			track.includes("ml") ||
			track.includes("ai"))
	) {
		return true;
	}
	if (
		bg.includes("quality assurance") &&
		(track.includes("qa") || track.includes("quality"))
	) {
		return true;
	}
	if (
		bg.includes("devops") &&
		(track.includes("devops") || track.includes("cloud"))
	) {
		return true;
	}
	if (bg.includes("mobile") && track.includes("mobile")) return true;
	if (bg.includes("data") && track.includes("data")) return true;
	return false;
}

function buildDynamicExplanation(params: {
	alignmentLevel: DiagnosticCvAlignmentLevel;
	professionalBackground: string | null;
	targetTrackName: string;
	isCareerTransition: boolean;
	isFreshGraduate: boolean;
	relevantCount: number;
	transferableCount: number;
}): string {
	const {
		alignmentLevel,
		professionalBackground,
		targetTrackName,
		isCareerTransition,
		isFreshGraduate,
		relevantCount,
		transferableCount,
	} = params;

	const bgLower = professionalBackground?.toLowerCase() ?? null;

	switch (alignmentLevel) {
		case "strong_alignment":
			if (isFreshGraduate && bgLower) {
				return `Your CV shows a ${bgLower} background with skills that align well with ${targetTrackName}. Only your Skill Test answers determine your skill levels.`;
			}
			return `Your CV aligns well with ${targetTrackName} and lists several core skills for this track. Only your Skill Test answers determine your skill levels.`;

		case "partial_overlap":
			if (isFreshGraduate && bgLower) {
				return `Your CV highlights a ${bgLower} background with some skills relevant to ${targetTrackName}. Focus on building practical depth in the remaining track skills.`;
			}
			if (
				bgLower &&
				!isSameDomainBackground(professionalBackground, targetTrackName)
			) {
				return `Your CV focuses on ${bgLower} and includes some skills that carry over to ${targetTrackName}. This track will help you build the remaining core areas.`;
			}
			return `Your CV includes several skills relevant to ${targetTrackName}, alongside core areas still to explore.`;

		case "early_stage":
			if (bgLower) {
				return `Your CV highlights a ${bgLower} background with early foundations for ${targetTrackName}. You can keep this CV as you build hands-on skills through this track.`;
			}
			return `Your CV reflects an early-stage background for ${targetTrackName}. You can keep this CV as you build core skills step by step.`;

		case "limited_overlap":
			if (bgLower && isCareerTransition) {
				return `Your CV focuses on ${bgLower}. If you're switching careers, you can keep this CV.`;
			}
			if (transferableCount > 0) {
				return `Your CV has limited direct overlap with ${targetTrackName}, though you list transferable technical skills. If you're switching careers, you can keep this CV.`;
			}
			return `Your CV shows limited overlap with ${targetTrackName}. If you're switching careers, you can keep this CV.`;

		case "unrelated_background":
			if (bgLower) {
				return `Your CV focuses on ${bgLower}, which is a different field from ${targetTrackName}. If you're switching careers, you can keep this CV.`;
			}
			return `Your CV comes from a different background than ${targetTrackName}. If you're switching careers, you can keep this CV.`;

		case "unable_to_assess":
			return relevantCount === 0
				? `We didn't find enough detail in your CV to assess how it relates to ${targetTrackName}. You can upload an updated CV anytime without affecting your test results.`
				: `We could not fully assess how your CV relates to ${targetTrackName}.`;
	}
}

/**
 * Pure, deterministic CV Overview builder grounded strictly in the CV text /
 * persisted details and the selected Career Track's Role Knowledge Pack.
 * Never fabricates missing data, never emits alignment percentages, and never
 * assumes a different career background means an incorrect CV.
 */
export function buildDiagnosticCvOverviewDeterministic(params: {
	cvAsset: CvAssetJson | null;
	cvText?: string | null;
	persistedDetails?: DiagnosticCvExtractedDetailsJson | null;
	persistedSkills?: readonly string[];
	existingSourceFile?: DiagnosticCvSourceFileJson | null;
	trackContext: CvOverviewTrackContext;
	now?: Date;
}): DeterministicCvOverviewResult {
	const now = params.now ?? new Date();
	const { cvAsset, cvText, persistedDetails, persistedSkills, trackContext } =
		params;
	const targetTrackName = trackContext.careerTrack.name;
	const packId = trackContext.activePack?.id ?? null;
	const packVersion = trackContext.activePack?.version ?? null;
	const analyzedAt = now.toISOString();
	const sourceFile = buildSourceFile(cvAsset, params.existingSourceFile);
	const profile = buildTrackRequirementProfile(trackContext);

	const emptyDetails: DiagnosticCvExtractedDetailsJson = {
		skills: [],
		education: [],
		experience: [],
		projects: [],
		certifications: [],
		detectedSections: [],
	};

	const trackAreaTitles = [
		...(trackContext.careerTrack.metadata?.assessmentAreas ?? []).map((a) => ({
			title: a.title,
			areaId: a.id,
		})),
		...(trackContext.skillMapNodes ?? []).map((n) => ({
			title: n.title,
			areaId: n.areaId,
		})),
	];

	const trimmedText = cvText?.trim() ?? "";

	// Case 1: Fresh or cached CV plain text is available
	if (trimmedText.length > 0) {
		const groundedDetails = extractGroundedCvDetails(
			trimmedText,
			trackAreaTitles,
		);
		const skillMatches = extractGroundedCvSkills(trimmedText, trackAreaTitles);
		const classification = classifyCvDocument(trimmedText, groundedDetails);

		if (classification.documentStatus === "incorrect_document") {
			return {
				extractedDetails: emptyDetails,
				sourceFile,
				overview: {
					documentStatus: "incorrect_document",
					processingLabel: PROCESSING_LABELS.incorrect_document,
					alignmentLevel: "unable_to_assess",
					alignmentLabel: ALIGNMENT_LABELS.unable_to_assess,
					professionalBackground: null,
					targetTrackName,
					alignmentExplanation:
						"This file doesn't look like a CV or resume. Replace it with your CV (PDF or DOCX) to see background and skill insights—your Skill Test results won't change.",
					isCareerTransition: false,
					isFreshGraduate: false,
					skillCategories: { relevant: [], transferable: [], other: [] },
					skillsToExplore: [],
					skillsToExploreNote: null,
					totalSkillsCount: 0,
					packId,
					packVersion,
					analyzedAt,
				},
			};
		}

		if (classification.documentStatus === "insufficient_info") {
			const skillsToExplore = computeSkillsToExplore(profile, [], trimmedText);
			return {
				extractedDetails: groundedDetails,
				sourceFile,
				overview: {
					documentStatus: "insufficient_info",
					processingLabel: PROCESSING_LABELS.insufficient_info,
					alignmentLevel: "unable_to_assess",
					alignmentLabel: "Not enough details",
					professionalBackground: null,
					targetTrackName,
					alignmentExplanation:
						"Your CV has very little readable detail, so we couldn't clearly identify your background or skills. You can replace it with a fuller CV anytime without changing your test results.",
					isCareerTransition: false,
					isFreshGraduate: false,
					skillCategories: { relevant: [], transferable: [], other: [] },
					skillsToExplore,
					skillsToExploreNote:
						skillsToExplore.length > 0 ? DEFAULT_SKILLS_TO_EXPLORE_NOTE : null,
					totalSkillsCount: 0,
					packId,
					packVersion,
					analyzedAt,
				},
			};
		}

		const bgInfo = detectProfessionalBackground({
			cvText: trimmedText,
			skillMatches,
			details: groundedDetails,
		});

		const skillCategories = categorizeCvSkills(skillMatches, [], profile);
		const allFoundSkills = [
			...skillCategories.relevant,
			...skillCategories.transferable,
			...skillCategories.other,
		];
		const skillsToExplore = computeSkillsToExplore(
			profile,
			allFoundSkills,
			trimmedText,
		);

		const sameDomain = isSameDomainBackground(
			bgInfo.professionalBackground,
			targetTrackName,
		);
		const relevantCount = skillCategories.relevant.length;
		const transferableCount = skillCategories.transferable.length;
		const otherCount = skillCategories.other.length;

		let alignmentLevel: DiagnosticCvAlignmentLevel;
		let isCareerTransition = false;

		if (relevantCount >= 3 || (relevantCount >= 2 && sameDomain)) {
			alignmentLevel = "strong_alignment";
		} else if (relevantCount >= 1) {
			if (
				bgInfo.isFreshGraduate &&
				relevantCount <= 2 &&
				groundedDetails.experience.length === 0
			) {
				alignmentLevel = "early_stage";
			} else {
				alignmentLevel = "partial_overlap";
			}
		} else if (bgInfo.isFreshGraduate && !bgInfo.isNonTechBackground) {
			alignmentLevel = "early_stage";
		} else if (bgInfo.isNonTechBackground && transferableCount === 0) {
			alignmentLevel = "unrelated_background";
			isCareerTransition = true;
		} else if (transferableCount > 0 || otherCount > 0) {
			alignmentLevel =
				bgInfo.isNonTechBackground && transferableCount === 0
					? "unrelated_background"
					: "limited_overlap";
			isCareerTransition = !sameDomain;
		} else if (bgInfo.professionalBackground) {
			alignmentLevel = bgInfo.isNonTechBackground
				? "unrelated_background"
				: "limited_overlap";
			isCareerTransition = !sameDomain;
		} else {
			alignmentLevel = "unable_to_assess";
		}

		const alignmentExplanation = buildDynamicExplanation({
			alignmentLevel,
			professionalBackground: bgInfo.professionalBackground,
			targetTrackName,
			isCareerTransition,
			isFreshGraduate: bgInfo.isFreshGraduate,
			relevantCount,
			transferableCount,
		});

		return {
			extractedDetails: {
				...groundedDetails,
				skills: dedupePreserveOrder([
					...allFoundSkills,
					...groundedDetails.skills,
				]),
			},
			sourceFile,
			overview: {
				documentStatus: "processed",
				processingLabel: PROCESSING_LABELS.processed,
				alignmentLevel,
				alignmentLabel: ALIGNMENT_LABELS[alignmentLevel],
				professionalBackground: bgInfo.professionalBackground,
				targetTrackName,
				alignmentExplanation,
				isCareerTransition,
				isFreshGraduate: bgInfo.isFreshGraduate,
				skillCategories,
				skillsToExplore,
				skillsToExploreNote:
					skillsToExplore.length > 0 ? DEFAULT_SKILLS_TO_EXPLORE_NOTE : null,
				totalSkillsCount: allFoundSkills.length,
				packId,
				packVersion,
				analyzedAt,
			},
		};
	}

	// Case 2: No live text available, but persisted details or skills exist (e.g. expired file or legacy report)
	const mergedPersistedSkills = dedupePreserveOrder([
		...(persistedSkills ?? []),
		...(persistedDetails?.skills ?? []),
	]);
	const hasPersistedStructure =
		mergedPersistedSkills.length > 0 ||
		Boolean(persistedDetails?.education.length) ||
		Boolean(persistedDetails?.experience.length) ||
		Boolean(persistedDetails?.projects.length) ||
		Boolean(persistedDetails?.certifications.length);

	if (hasPersistedStructure) {
		const safeDetails: DiagnosticCvExtractedDetailsJson = {
			skills: mergedPersistedSkills,
			education: persistedDetails?.education ?? [],
			experience: persistedDetails?.experience ?? [],
			projects: persistedDetails?.projects ?? [],
			certifications: persistedDetails?.certifications ?? [],
			detectedSections: persistedDetails?.detectedSections ?? [],
		};

		const syntheticText = [
			...safeDetails.experience,
			...safeDetails.education,
			...safeDetails.projects,
			...safeDetails.certifications,
		].join("\n");

		const skillMatches: GroundedSkillMatch[] = mergedPersistedSkills.map(
			(skill) => {
				const lex = findLexiconSkillByLabel(skill);
				return {
					skill,
					areaHints: lex?.areaHints ?? [],
					aliases: lex?.aliases ?? [skill.toLowerCase()],
					domains: lex?.domains ?? [],
					transferableToAllTech: lex?.transferableToAllTech,
					transferableDomains: lex?.transferableDomains,
				};
			},
		);

		const bgInfo = detectProfessionalBackground({
			cvText: syntheticText,
			skillMatches,
			details: safeDetails,
		});
		const skillCategories = categorizeCvSkills(skillMatches, [], profile);
		const allFoundSkills = [
			...skillCategories.relevant,
			...skillCategories.transferable,
			...skillCategories.other,
		];
		const skillsToExplore = computeSkillsToExplore(
			profile,
			allFoundSkills,
			syntheticText,
		);

		const sameDomain = isSameDomainBackground(
			bgInfo.professionalBackground,
			targetTrackName,
		);
		const relevantCount = skillCategories.relevant.length;
		const transferableCount = skillCategories.transferable.length;

		let alignmentLevel: DiagnosticCvAlignmentLevel;
		let isCareerTransition = false;

		if (relevantCount >= 3 || (relevantCount >= 2 && sameDomain)) {
			alignmentLevel = "strong_alignment";
		} else if (relevantCount >= 1) {
			alignmentLevel =
				bgInfo.isFreshGraduate && safeDetails.experience.length === 0
					? "early_stage"
					: "partial_overlap";
		} else if (bgInfo.isFreshGraduate && !bgInfo.isNonTechBackground) {
			alignmentLevel = "early_stage";
		} else if (bgInfo.isNonTechBackground && transferableCount === 0) {
			alignmentLevel = "unrelated_background";
			isCareerTransition = true;
		} else if (allFoundSkills.length > 0 || bgInfo.professionalBackground) {
			alignmentLevel = "limited_overlap";
			isCareerTransition = !sameDomain;
		} else {
			alignmentLevel = "unable_to_assess";
		}

		return {
			extractedDetails: safeDetails,
			sourceFile,
			overview: {
				documentStatus: "processed",
				processingLabel: PROCESSING_LABELS.processed,
				alignmentLevel,
				alignmentLabel: ALIGNMENT_LABELS[alignmentLevel],
				professionalBackground: bgInfo.professionalBackground,
				targetTrackName,
				alignmentExplanation: buildDynamicExplanation({
					alignmentLevel,
					professionalBackground: bgInfo.professionalBackground,
					targetTrackName,
					isCareerTransition,
					isFreshGraduate: bgInfo.isFreshGraduate,
					relevantCount,
					transferableCount,
				}),
				isCareerTransition,
				isFreshGraduate: bgInfo.isFreshGraduate,
				skillCategories,
				skillsToExplore,
				skillsToExploreNote:
					skillsToExplore.length > 0 ? DEFAULT_SKILLS_TO_EXPLORE_NOTE : null,
				totalSkillsCount: allFoundSkills.length,
				packId,
				packVersion,
				analyzedAt,
			},
		};
	}

	// Case 3: Parsing failure (CV uploaded, extractionStatus === "unavailable")
	if (cvAsset?.extractionStatus === "unavailable") {
		return {
			extractedDetails: emptyDetails,
			sourceFile,
			overview: {
				documentStatus: "parsing_failed",
				processingLabel: PROCESSING_LABELS.parsing_failed,
				alignmentLevel: "unable_to_assess",
				alignmentLabel: ALIGNMENT_LABELS.unable_to_assess,
				professionalBackground: null,
				targetTrackName,
				alignmentExplanation:
					"We couldn't extract readable text from this file (for example, if it's a scanned image or protected PDF). Replace it with a text-based PDF or DOCX—your Skill Test results won't change.",
				isCareerTransition: false,
				isFreshGraduate: false,
				skillCategories: { relevant: [], transferable: [], other: [] },
				skillsToExplore: [],
				skillsToExploreNote: null,
				totalSkillsCount: 0,
				packId,
				packVersion,
				analyzedAt,
			},
		};
	}

	// Case 4: Expired file without persisted insights
	const fileIsExpired = cvAsset
		? isCvAssetExpired(cvAsset, now)
		: Boolean(
				sourceFile?.expiresAt &&
					Date.parse(sourceFile.expiresAt) <= now.getTime(),
			);
	if ((cvAsset || sourceFile) && fileIsExpired) {
		return {
			extractedDetails: emptyDetails,
			sourceFile,
			overview: {
				documentStatus: "expired",
				processingLabel: PROCESSING_LABELS.expired,
				alignmentLevel: "unable_to_assess",
				alignmentLabel: ALIGNMENT_LABELS.unable_to_assess,
				professionalBackground: null,
				targetTrackName,
				alignmentExplanation:
					"The original CV file expired before extracted details were saved. Upload a fresh PDF or DOCX anytime to view your CV overview—your Skill Test results won't change.",
				isCareerTransition: false,
				isFreshGraduate: false,
				skillCategories: { relevant: [], transferable: [], other: [] },
				skillsToExplore: [],
				skillsToExploreNote: null,
				totalSkillsCount: 0,
				packId,
				packVersion,
				analyzedAt,
			},
		};
	}

	// Case 5: No CV attached
	if (!cvAsset && !sourceFile) {
		return {
			extractedDetails: emptyDetails,
			sourceFile: null,
			overview: {
				documentStatus: "not_uploaded",
				processingLabel: PROCESSING_LABELS.not_uploaded,
				alignmentLevel: "unable_to_assess",
				alignmentLabel: ALIGNMENT_LABELS.unable_to_assess,
				professionalBackground: null,
				targetTrackName,
				alignmentExplanation: `No CV is attached to this enrollment. Upload a PDF or DOCX CV anytime to see how your background relates to ${targetTrackName}—your Skill Test results won't change.`,
				isCareerTransition: false,
				isFreshGraduate: false,
				skillCategories: { relevant: [], transferable: [], other: [] },
				skillsToExplore: [],
				skillsToExploreNote: null,
				totalSkillsCount: 0,
				packId,
				packVersion,
				analyzedAt,
			},
		};
	}

	// Case 6: CV metadata exists, non-expired, but text wasn't cached/extracted
	return {
		extractedDetails: emptyDetails,
		sourceFile,
		overview: {
			documentStatus: "insufficient_info",
			processingLabel: PROCESSING_LABELS.insufficient_info,
			alignmentLevel: "unable_to_assess",
			alignmentLabel: "Not enough details",
			professionalBackground: null,
			targetTrackName,
			alignmentExplanation:
				"Detailed CV text wasn't available to analyze. Replace your CV with a text-based PDF or DOCX to refresh your overview—your Skill Test results won't change.",
			isCareerTransition: false,
			isFreshGraduate: false,
			skillCategories: { relevant: [], transferable: [], other: [] },
			skillsToExplore: [],
			skillsToExploreNote: null,
			totalSkillsCount: 0,
			packId,
			packVersion,
			analyzedAt,
		},
	};
}

function isTextGroundedInCv(candidate: string, cvTextLower: string): boolean {
	const cleaned = candidate.trim().toLowerCase();
	if (!cleaned) return false;
	if (cvTextLower.includes(cleaned)) return true;

	const lex = findLexiconSkillByLabel(candidate);
	if (lex?.pattern.test(cvTextLower)) {
		return true;
	}

	const tokens = cleaned.split(/[^a-z0-9+#]+/).filter((t) => t.length >= 3);
	if (tokens.length === 0) return false;
	const matchedTokens = tokens.filter((t) => cvTextLower.includes(t));
	return matchedTokens.length >= Math.ceil(tokens.length * 0.6);
}

function containsProhibitedNumericScore(text: string): boolean {
	return (
		/\b\d{1,3}\s*%/.test(text) || /\b\d+\s*(?:out of|\/)\s*\d+\b/i.test(text)
	);
}

/**
 * Merges a live AI `diagnostic_cv_overview` output with deterministic grounded facts,
 * enforcing strict anti-hallucination, anti-percentage, and career-transition safety guardrails.
 */
export function mergeAiCvOverviewWithGuardrails(params: {
	aiOutput: DiagnosticCvOverviewOutput;
	deterministic: DeterministicCvOverviewResult;
	cvText: string;
	trackContext: CvOverviewTrackContext;
}): DeterministicCvOverviewResult {
	const { aiOutput, deterministic, cvText, trackContext } = params;
	const cvTextLower = cvText.toLowerCase();
	const profile = buildTrackRequirementProfile(trackContext);

	// Guardrail 1: Never allow AI to downgrade a clearly structured CV (e.g. non-tech career) to incorrect_document
	const detDetails = deterministic.extractedDetails;
	const hasClearCvStructure =
		detDetails.detectedSections.filter((s) => s !== "Skills").length >= 2 ||
		detDetails.education.length + detDetails.experience.length >= 2;
	const documentStatus: DiagnosticCvDocumentStatus =
		aiOutput.documentStatus === "incorrect_document" && hasClearCvStructure
			? "processed"
			: aiOutput.documentStatus;

	if (documentStatus === "incorrect_document") {
		return {
			sourceFile: deterministic.sourceFile,
			extractedDetails: {
				skills: [],
				education: [],
				experience: [],
				projects: [],
				certifications: [],
				detectedSections: [],
			},
			overview: {
				...deterministic.overview,
				documentStatus: "incorrect_document",
				processingLabel: PROCESSING_LABELS.incorrect_document,
				alignmentLevel: "unable_to_assess",
				alignmentLabel: ALIGNMENT_LABELS.unable_to_assess,
				professionalBackground: null,
				alignmentExplanation:
					!containsProhibitedNumericScore(aiOutput.alignmentExplanation) &&
					aiOutput.alignmentExplanation.trim().length >= 20
						? aiOutput.alignmentExplanation.trim()
						: "This file doesn't look like a CV or resume. Replace it with your CV (PDF or DOCX) to see background and skill insights—your Skill Test results won't change.",
				isCareerTransition: false,
				isFreshGraduate: false,
				skillCategories: { relevant: [], transferable: [], other: [] },
				skillsToExplore: [],
				skillsToExploreNote: null,
				totalSkillsCount: 0,
			},
		};
	}

	// Guardrail 2: Only keep skills literally grounded in the CV text and mutually exclusive across categories
	const seen = new Set<string>();
	const filterGroundedSkills = (list: readonly string[]): string[] => {
		const out: string[] = [];
		for (const raw of list) {
			const cleaned = raw.trim();
			if (!cleaned) continue;
			const key = cleaned.toLowerCase();
			if (seen.has(key)) continue;
			if (!isTextGroundedInCv(cleaned, cvTextLower)) continue;
			seen.add(key);
			out.push(cleaned);
		}
		return out;
	};

	const relevant = filterGroundedSkills(aiOutput.relevantSkills);
	const transferable = filterGroundedSkills(aiOutput.transferableSkills);
	const other = filterGroundedSkills(aiOutput.otherSkills);

	// Preserve any deterministically grounded CV skills that live AI omitted so rich
	// technical CVs never lose verified skills during AI summarization.
	const appendMissingDeterministicSkills = (
		target: string[],
		source: readonly string[],
		maxCount: number,
	) => {
		for (const skill of source) {
			if (target.length >= maxCount) break;
			const key = skill.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			target.push(skill);
		}
	};

	const aiTotalSkills = relevant.length + transferable.length + other.length;
	let skillCategories: {
		relevant: string[];
		transferable: string[];
		other: string[];
	};
	if (aiTotalSkills > 0) {
		appendMissingDeterministicSkills(
			relevant,
			deterministic.overview.skillCategories.relevant,
			25,
		);
		appendMissingDeterministicSkills(
			transferable,
			deterministic.overview.skillCategories.transferable,
			25,
		);
		appendMissingDeterministicSkills(
			other,
			deterministic.overview.skillCategories.other,
			25,
		);
		skillCategories = { relevant, transferable, other };
	} else {
		skillCategories = deterministic.overview.skillCategories;
	}
	const allFoundSkills = [
		...skillCategories.relevant,
		...skillCategories.transferable,
		...skillCategories.other,
	];

	// Guardrail 3: Skills to explore must not already appear in the CV
	const aiExploreFiltered = dedupePreserveOrder(aiOutput.skillsToExplore)
		.filter((skill) => {
			const lex = findLexiconSkillByLabel(skill);
			if (lex?.pattern.test(cvTextLower)) return false;
			if (allFoundSkills.some((s) => s.toLowerCase() === skill.toLowerCase())) {
				return false;
			}
			return true;
		})
		.slice(0, MAX_SKILLS_TO_EXPLORE);

	const skillsToExplore =
		aiExploreFiltered.length > 0
			? aiExploreFiltered
			: computeSkillsToExplore(profile, allFoundSkills, cvText);

	// Guardrail 4: Explanation must never contain arbitrary alignment percentages or scores
	const safeExplanation =
		aiOutput.alignmentExplanation.trim().length >= 16 &&
		!containsProhibitedNumericScore(aiOutput.alignmentExplanation)
			? aiOutput.alignmentExplanation.trim()
			: deterministic.overview.alignmentExplanation;

	// Guardrail 5: Grounded extracted sections (prefer AI cleaned entries if grounded,
	// while preserving any distinct deterministic grounded entries AI omitted)
	const entryAlreadyCovered = (
		existing: readonly string[],
		candidate: string,
	): boolean => {
		const tokenize = (value: string) =>
			value
				.toLowerCase()
				.split(/[^a-z0-9]+/)
				.filter((t) => t.length >= 4);
		const candTokens = tokenize(candidate);
		if (candTokens.length === 0) return true;
		const candLower = candidate.toLowerCase();
		return existing.some((item) => {
			const itemLower = item.toLowerCase();
			if (itemLower.includes(candLower) || candLower.includes(itemLower)) {
				return true;
			}
			const itemTokens = tokenize(item);
			if (itemTokens.length === 0) return false;
			const smaller =
				candTokens.length <= itemTokens.length ? candTokens : itemTokens;
			const largerText =
				candTokens.length <= itemTokens.length ? itemLower : candLower;
			const hits = smaller.filter((t) => largerText.includes(t)).length;
			return hits >= Math.max(1, Math.ceil(smaller.length * 0.5));
		});
	};

	const filterGroundedEntries = (
		aiList: readonly string[],
		fallback: readonly string[],
	): string[] => {
		const grounded = dedupePreserveOrder(aiList)
			.filter((entry) => isTextGroundedInCv(entry, cvTextLower))
			.slice(0, 6);
		if (grounded.length === 0) {
			return [...fallback];
		}
		for (const detEntry of fallback) {
			if (grounded.length >= 6) break;
			if (!entryAlreadyCovered(grounded, detEntry)) {
				grounded.push(detEntry);
			}
		}
		return grounded;
	};

	const education = filterGroundedEntries(
		aiOutput.education,
		detDetails.education,
	);
	const experience = filterGroundedEntries(
		aiOutput.experience,
		detDetails.experience,
	);
	const projects = filterGroundedEntries(
		aiOutput.projects,
		detDetails.projects,
	);
	const certifications = filterGroundedEntries(
		aiOutput.certifications,
		detDetails.certifications,
	);

	const detectedSections = dedupePreserveOrder([
		...(allFoundSkills.length > 0 ? ["Skills"] : []),
		...(education.length > 0 ? ["Education"] : []),
		...(experience.length > 0 ? ["Experience"] : []),
		...(projects.length > 0 ? ["Projects"] : []),
		...(certifications.length > 0 ? ["Certifications"] : []),
	]);

	const alignmentLevel: DiagnosticCvAlignmentLevel =
		documentStatus === "insufficient_info"
			? "unable_to_assess"
			: aiOutput.alignmentLevel;

	return {
		sourceFile: deterministic.sourceFile,
		extractedDetails: {
			skills: allFoundSkills,
			education,
			experience,
			projects,
			certifications,
			detectedSections,
		},
		overview: {
			...deterministic.overview,
			documentStatus,
			processingLabel: PROCESSING_LABELS[documentStatus],
			alignmentLevel,
			alignmentLabel:
				documentStatus === "insufficient_info"
					? "Not enough details"
					: ALIGNMENT_LABELS[alignmentLevel],
			professionalBackground:
				aiOutput.professionalBackground?.trim() ||
				deterministic.overview.professionalBackground,
			alignmentExplanation: safeExplanation,
			isCareerTransition:
				aiOutput.isCareerTransition ||
				deterministic.overview.isCareerTransition,
			isFreshGraduate:
				aiOutput.isFreshGraduate || deterministic.overview.isFreshGraduate,
			skillCategories,
			skillsToExplore,
			skillsToExploreNote:
				skillsToExplore.length > 0 ? DEFAULT_SKILLS_TO_EXPLORE_NOTE : null,
			totalSkillsCount: allFoundSkills.length,
		},
	};
}

/**
 * Loads concise Role Knowledge Pack tech_stack / role_overview chunks for a pack
 * so CV alignment and Skills to Explore reflect the active RKP accurately.
 */
export async function loadTrackRkpTextsForCvOverview(
	packId: string | null | undefined,
): Promise<string[]> {
	if (!packId) return [];
	try {
		const rows = await getDb()
			.select({
				title: roleKnowledgeChunks.title,
				content: roleKnowledgeChunks.content,
			})
			.from(roleKnowledgeChunks)
			.where(
				and(
					eq(roleKnowledgeChunks.packId, packId),
					inArray(roleKnowledgeChunks.sectionType, [
						"tech_stack",
						"role_overview",
						"responsibilities",
						"skill_policy",
					]),
				),
			)
			.orderBy(asc(roleKnowledgeChunks.sortOrder))
			.limit(8);
		return rows.map((row) => `${row.title}\n${row.content}`);
	} catch {
		return [];
	}
}

/**
 * Full CV Overview analyzer: loads RKP context, computes deterministic grounded facts,
 * optionally refines via the `diagnostic_cv_overview` AI Gateway workflow when live AI
 * is enabled, and enforces server-side grounding guardrails with automatic fallback.
 */
export async function analyzeDiagnosticCvOverview(params: {
	actorUserId: string;
	enrollmentId: string;
	cvAsset: CvAssetJson | null;
	cvText?: string | null;
	persistedDetails?: DiagnosticCvExtractedDetailsJson | null;
	persistedSkills?: readonly string[];
	existingSourceFile?: DiagnosticCvSourceFileJson | null;
	trackContext: CvOverviewTrackContext;
	useLiveAi?: boolean;
}): Promise<DeterministicCvOverviewResult> {
	const rkpTechStackTexts =
		params.trackContext.rkpTechStackTexts ??
		(await loadTrackRkpTextsForCvOverview(params.trackContext.activePack?.id));

	const enrichedTrackContext: CvOverviewTrackContext = {
		...params.trackContext,
		rkpTechStackTexts,
	};

	const deterministic = buildDiagnosticCvOverviewDeterministic({
		cvAsset: params.cvAsset,
		cvText: params.cvText,
		persistedDetails: params.persistedDetails,
		persistedSkills: params.persistedSkills,
		existingSourceFile: params.existingSourceFile,
		trackContext: enrichedTrackContext,
	});

	const trimmedText = params.cvText?.trim() ?? "";
	const shouldTryLiveAi =
		(params.useLiveAi ?? true) &&
		trimmedText.length > 0 &&
		deterministic.overview.documentStatus !== "parsing_failed" &&
		deterministic.overview.documentStatus !== "expired" &&
		deterministic.overview.documentStatus !== "not_uploaded";

	if (!shouldTryLiveAi) {
		return deterministic;
	}

	let isSandbox = true;
	try {
		isSandbox = resolveAiConfig().isSandbox;
	} catch {
		isSandbox = true;
	}
	if (isSandbox) {
		return deterministic;
	}

	try {
		const aiResult = await aiGatewayService.executeWorkflow({
			workflow: "diagnostic_cv_overview",
			actorUserId: params.actorUserId,
			careerTrackId: enrichedTrackContext.careerTrack.id,
			enrollmentId: params.enrollmentId,
			input: {
				cvText: trimmedText,
				careerTrackTitle: enrichedTrackContext.careerTrack.name,
				careerTrackDescription:
					enrichedTrackContext.careerTrack.metadata?.shortDescription ??
					enrichedTrackContext.careerTrack.description,
				trackTechnicalSkills:
					enrichedTrackContext.careerTrack.metadata?.technicalSkills ?? [],
				trackSkillNames: enrichedTrackContext.rootSkills.map((s) => s.name),
				groundedSkills: deterministic.extractedDetails.skills,
				groundedSectionsSummary:
					deterministic.extractedDetails.detectedSections.join(", ") ||
					undefined,
			},
			ragOptions: {
				sectionTypes: [
					"role_overview",
					"responsibilities",
					"tech_stack",
					"skill_policy",
					"concept_record",
				],
				maxSkillNodes: 16,
				maxMissions: 0,
				maxChunks: 5,
				maxContextTokens: 900,
				excludeAnswerKeys: true,
			},
			bypassCache: true,
		});

		return mergeAiCvOverviewWithGuardrails({
			aiOutput: aiResult.data,
			deterministic,
			cvText: trimmedText,
			trackContext: enrichedTrackContext,
		});
	} catch (error) {
		console.warn(
			"[Diagnose] Live AI CV overview refinement fell back to deterministic RKP analysis:",
			error instanceof Error ? error.message : "Unknown error",
		);
		return deterministic;
	}
}
