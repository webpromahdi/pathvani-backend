import type { DiagnosticCvExtractedDetailsJson } from "../../db/schema/diagnose.js";

export interface GroundedSkillMatch {
	skill: string;
	areaHints: readonly string[];
}

interface TechSkillPattern {
	label: string;
	pattern: RegExp;
	areaHints: readonly string[];
}

const TECH_SKILL_LEXICON: readonly TechSkillPattern[] = [
	// Frontend & Web
	{
		label: "JavaScript",
		pattern: /\bjavascript\b|\becmascript\b|\bes6\b/i,
		areaHints: ["javascript", "web"],
	},
	{
		label: "TypeScript",
		pattern: /\btypescript\b/i,
		areaHints: ["typescript", "javascript"],
	},
	{
		label: "React.js",
		pattern: /\breact(?:\.js|js)?\b(?!\s+native)/i,
		areaHints: ["react", "frontend"],
	},
	{
		label: "Next.js",
		pattern: /\bnext(?:\.js|js)\b/i,
		areaHints: ["nextjs", "next", "react", "frontend"],
	},
	{
		label: "Tailwind CSS",
		pattern: /\btailwind(?:\s*css)?\b/i,
		areaHints: ["html", "css", "frontend", "web"],
	},
	{
		label: "HTML & CSS",
		pattern:
			/\bhtml5?\b[\s/,&-]{1,8}\bcss3?\b|\bcss3?\b[\s/,&-]{1,8}\bhtml5?\b/i,
		areaHints: ["html", "css", "web"],
	},
	{
		label: "HTML",
		pattern: /\bhtml5?\b/i,
		areaHints: ["html", "web"],
	},
	{
		label: "CSS",
		pattern: /(?<!tailwind\s)\bcss3?\b/i,
		areaHints: ["css", "html", "web"],
	},
	{
		label: "Vue.js",
		pattern: /\bvue(?:\.js|js)?\b/i,
		areaHints: ["frontend"],
	},
	{
		label: "Angular",
		pattern: /\bangular\b/i,
		areaHints: ["frontend"],
	},
	{
		label: "Svelte",
		pattern: /\bsvelte(?:kit)?\b/i,
		areaHints: ["frontend"],
	},
	{
		label: "Redux",
		pattern: /\bredux\b/i,
		areaHints: ["react", "frontend", "state"],
	},
	{
		label: "Sass / SCSS",
		pattern: /\b(?:sass|scss)\b/i,
		areaHints: ["css", "frontend"],
	},
	// Backend & Languages
	{
		label: "Node.js",
		pattern: /\bnode(?:\.js|js)\b/i,
		areaHints: ["node", "backend", "server"],
	},
	{
		label: "Express.js",
		pattern: /\bexpress(?:\.js|js)?\b/i,
		areaHints: ["api", "backend", "node"],
	},
	{
		label: "NestJS",
		pattern: /\bnest(?:\.js|js)\b/i,
		areaHints: ["backend", "api", "node"],
	},
	{
		label: "Python",
		pattern: /\bpython\b/i,
		areaHints: ["python", "machine learning", "data", "backend"],
	},
	{
		label: "Django",
		pattern: /\bdjango\b/i,
		areaHints: ["backend", "python", "api"],
	},
	{
		label: "FastAPI",
		pattern: /\bfastapi\b/i,
		areaHints: ["api", "backend", "python"],
	},
	{
		label: "Flask",
		pattern: /\bflask\b/i,
		areaHints: ["backend", "python", "api"],
	},
	{
		label: "Java",
		pattern: /\bjava\b(?!script)/i,
		areaHints: ["backend", "server"],
	},
	{
		label: "Spring Boot",
		pattern: /\bspring\s*boot\b/i,
		areaHints: ["backend", "api"],
	},
	{
		label: "C++",
		pattern: /(?:^|[\s,/(;|])c\+\+(?=$|[\s,/);|.])/i,
		areaHints: ["systems", "embedded", "algorithms"],
	},
	{
		label: "C#",
		pattern: /(?:^|[\s,/(;|])c#(?=$|[\s,/);|.])/i,
		areaHints: ["backend", "dotnet"],
	},
	{
		label: ".NET",
		pattern: /(?:^|[\s,/(;|])(?:\.net|asp\.net)(?=$|[\s,/);|.])/i,
		areaHints: ["backend"],
	},
	{
		label: "Go",
		pattern: /\bgolang\b/i,
		areaHints: ["backend", "server"],
	},
	{
		label: "Rust",
		pattern: /\brust\b/i,
		areaHints: ["systems", "backend"],
	},
	{
		label: "PHP",
		pattern: /\bphp\b/i,
		areaHints: ["backend"],
	},
	{
		label: "Laravel",
		pattern: /\blaravel\b/i,
		areaHints: ["backend", "api"],
	},
	{
		label: "REST APIs",
		pattern: /\brest(?:ful)?\s*apis?\b/i,
		areaHints: ["api", "rest", "http"],
	},
	{
		label: "GraphQL",
		pattern: /\bgraphql\b/i,
		areaHints: ["api"],
	},
	// Databases & Storage
	{
		label: "PostgreSQL",
		pattern: /\bpostgres(?:ql)?\b/i,
		areaHints: ["database", "sql", "data"],
	},
	{
		label: "MySQL",
		pattern: /\bmysql\b/i,
		areaHints: ["database", "sql", "data"],
	},
	{
		label: "SQL",
		pattern: /\bsql\b/i,
		areaHints: ["database", "sql", "data"],
	},
	{
		label: "MongoDB",
		pattern: /\bmongodb\b/i,
		areaHints: ["database", "data"],
	},
	{
		label: "Redis",
		pattern: /\bredis\b/i,
		areaHints: ["caching", "database", "data"],
	},
	{
		label: "Prisma",
		pattern: /\bprisma\b/i,
		areaHints: ["database", "orm"],
	},
	{
		label: "Drizzle ORM",
		pattern: /\bdrizzle(?:\s*orm)?\b/i,
		areaHints: ["database", "orm"],
	},
	{
		label: "Firebase",
		pattern: /\bfirebase\b/i,
		areaHints: ["database", "backend", "mobile"],
	},
	{
		label: "Supabase",
		pattern: /\bsupabase\b/i,
		areaHints: ["database", "backend"],
	},
	// ML / AI / Data
	{
		label: "Machine Learning",
		pattern: /\bmachine\s+learning\b/i,
		areaHints: ["machine learning", "modeling", "prediction"],
	},
	{
		label: "Deep Learning",
		pattern: /\bdeep\s+learning\b/i,
		areaHints: ["deep learning", "neural", "machine learning"],
	},
	{
		label: "PyTorch",
		pattern: /\bpytorch\b/i,
		areaHints: ["deep learning", "machine learning", "python"],
	},
	{
		label: "TensorFlow",
		pattern: /\btensorflow\b/i,
		areaHints: ["deep learning", "machine learning", "python"],
	},
	{
		label: "Scikit-learn",
		pattern: /\bscikit-?learn\b|\bsklearn\b/i,
		areaHints: ["machine learning", "modeling", "python"],
	},
	{
		label: "Pandas",
		pattern: /\bpandas\b/i,
		areaHints: ["data", "preprocessing", "python"],
	},
	{
		label: "NumPy",
		pattern: /\bnumpy\b/i,
		areaHints: ["data", "python", "math"],
	},
	{
		label: "OpenCV",
		pattern: /\bopencv\b/i,
		areaHints: ["vision", "machine learning"],
	},
	{
		label: "NLP",
		pattern: /\bnatural\s+language\s+processing\b|\bnlp\b/i,
		areaHints: ["nlp", "machine learning"],
	},
	{
		label: "LangChain",
		pattern: /\blangchain\b/i,
		areaHints: ["ai", "llm", "machine learning"],
	},
	{
		label: "Power BI",
		pattern: /\bpower\s*bi\b/i,
		areaHints: ["visualization", "analytics", "data"],
	},
	{
		label: "Tableau",
		pattern: /\btableau\b/i,
		areaHints: ["visualization", "analytics", "data"],
	},
	{
		label: "Apache Spark",
		pattern: /\b(?:apache\s+)?spark\b|\bpyspark\b/i,
		areaHints: ["data", "pipeline"],
	},
	// DevOps / Cloud / Infrastructure
	{
		label: "Docker",
		pattern: /\bdocker\b/i,
		areaHints: ["deployment", "docker", "devops", "operations"],
	},
	{
		label: "Kubernetes",
		pattern: /\bkubernetes\b|\bk8s\b/i,
		areaHints: ["deployment", "devops", "operations"],
	},
	{
		label: "AWS",
		pattern: /\baws\b|\bamazon\s+web\s+services\b/i,
		areaHints: ["cloud", "deployment", "devops"],
	},
	{
		label: "Google Cloud",
		pattern: /\bgoogle\s+cloud\b|\bgcp\b/i,
		areaHints: ["cloud", "deployment", "devops"],
	},
	{
		label: "Azure",
		pattern: /\bazure\b/i,
		areaHints: ["cloud", "deployment", "devops"],
	},
	{
		label: "CI/CD",
		pattern: /\bci\/cd\b|\bgithub\s+actions\b|\bjenkins\b/i,
		areaHints: ["deployment", "devops", "ci"],
	},
	{
		label: "Terraform",
		pattern: /\bterraform\b/i,
		areaHints: ["infrastructure", "devops", "cloud"],
	},
	{
		label: "Linux",
		pattern: /\blinux\b|\bubuntu\b/i,
		areaHints: ["linux", "operations", "systems"],
	},
	{
		label: "Git",
		pattern: /\bgit(?:hub|lab)?\b/i,
		areaHints: ["version control", "tooling", "git"],
	},
	// Testing, Security & Mobile
	{
		label: "Jest",
		pattern: /\bjest\b/i,
		areaHints: ["testing", "quality"],
	},
	{
		label: "Vitest",
		pattern: /\bvitest\b/i,
		areaHints: ["testing", "quality"],
	},
	{
		label: "Playwright",
		pattern: /\bplaywright\b/i,
		areaHints: ["testing", "automation", "qa"],
	},
	{
		label: "Cypress",
		pattern: /\bcypress\b/i,
		areaHints: ["testing", "automation", "qa"],
	},
	{
		label: "Selenium",
		pattern: /\bselenium\b/i,
		areaHints: ["testing", "automation", "qa"],
	},
	{
		label: "Pytest",
		pattern: /\bpytest\b/i,
		areaHints: ["testing", "python", "qa"],
	},
	{
		label: "JWT & OAuth",
		pattern: /\bjwt\b|\boauth(?:\s*2(?:\.0)?)?\b/i,
		areaHints: ["auth", "security"],
	},
	{
		label: "React Native",
		pattern: /\breact\s+native\b/i,
		areaHints: ["mobile"],
	},
	{
		label: "Flutter",
		pattern: /\bflutter\b/i,
		areaHints: ["mobile"],
	},
	{
		label: "Kotlin",
		pattern: /\bkotlin\b/i,
		areaHints: ["mobile", "android"],
	},
	{
		label: "Swift",
		pattern: /\bswift\b/i,
		areaHints: ["mobile", "ios"],
	},
	{
		label: "Figma",
		pattern: /\bfigma\b/i,
		areaHints: ["design", "ui", "ux"],
	},
];

const MAX_EXTRACTED_SKILLS = 20;
const MAX_SECTION_ITEMS = 4;
const MAX_ITEM_LENGTH = 180;

type SectionKind =
	| "skills"
	| "education"
	| "experience"
	| "projects"
	| "certifications"
	| "other";

const SECTION_HEADER_PATTERNS: ReadonlyArray<{
	kind: SectionKind;
	label: string;
	pattern: RegExp;
}> = [
	{
		kind: "skills",
		label: "Skills",
		pattern:
			/^(?:technical\s+skills?|skills?|core\s+competencies|technologies|tech\s+stack|tools?\s*(?:&|and)\s*technologies)[:\s]*$/i,
	},
	{
		kind: "education",
		label: "Education",
		pattern:
			/^(?:education|academic\s+background|qualifications?|degrees?)[:\s]*$/i,
	},
	{
		kind: "experience",
		label: "Experience",
		pattern:
			/^(?:work\s+experience|professional\s+experience|experience|employment(?:\s+history)?|internships?)[:\s]*$/i,
	},
	{
		kind: "projects",
		label: "Projects",
		pattern:
			/^(?:projects?|key\s+projects?|personal\s+projects?|academic\s+projects?|selected\s+projects?)[:\s]*$/i,
	},
	{
		kind: "certifications",
		label: "Certifications",
		pattern:
			/^(?:certifications?|licenses?\s*(?:&|and)\s*certifications?|courses?\s*(?:&|and)\s*certifications?|awards?\s*(?:&|and)\s*certifications?)[:\s]*$/i,
	},
	{
		kind: "other",
		label: "Other",
		pattern:
			/^(?:summary|profile|objective|about\s+me|languages?|interests?|hobbies|references?|publications?|volunteer(?:ing)?|activities|achievements?)[:\s]*$/i,
	},
];

const DEGREE_LINE_PATTERN =
	/\b(?:b\.?\s?sc\.?|m\.?\s?sc\.?|b\.?\s?tech|m\.?\s?tech|b\.?\s?e\.?|b\.?\s?a\.?|bachelor(?:'s)?|master(?:'s)?|ph\.?\s?d\.?|diploma\s+in|computer\s+science|software\s+engineering|university|institute\s+of\s+technology)\b/i;

function cleanLine(raw: string): string {
	return raw
		.replace(/^[\s•●▪▫◦\-–—*·]+/, "")
		.replace(/\[REDACTED_(?:EMAIL|PHONE|SECRET)\]/g, "")
		.replace(/\s{2,}/g, " ")
		.replace(/^[,|/;:\s]+|[,|/;:\s]+$/g, "")
		.trim();
}

function truncateCleanly(text: string, maxLen: number): string {
	if (text.length <= maxLen) return text;
	const cut = text.slice(0, maxLen - 1);
	const lastSpace = cut.lastIndexOf(" ");
	const base = lastSpace > maxLen * 0.65 ? cut.slice(0, lastSpace) : cut;
	return `${base.trimEnd()}…`;
}

function detectSectionHeader(line: string): {
	kind: SectionKind;
	label: string;
} | null {
	const normalized = line.replace(/[:\-–—|_]+$/g, "").trim();
	if (!normalized || normalized.length > 48) return null;
	for (const entry of SECTION_HEADER_PATTERNS) {
		if (entry.pattern.test(normalized)) {
			return { kind: entry.kind, label: entry.label };
		}
	}
	return null;
}

/**
 * Extracts strictly text-grounded technical skills from redacted CV plain text.
 * Never fabricates skills absent from the CV.
 */
export function extractGroundedCvSkills(
	cvText: string | null | undefined,
	extraTrackAreaTitles: readonly {
		title: string;
		areaId: string;
	}[] = [],
): GroundedSkillMatch[] {
	const text = cvText?.trim();
	if (!text) return [];

	const found: GroundedSkillMatch[] = [];
	const seen = new Set<string>();

	const hasHtmlAndCss = TECH_SKILL_LEXICON.find(
		(item) => item.label === "HTML & CSS",
	)?.pattern.test(text);

	for (const entry of TECH_SKILL_LEXICON) {
		if (hasHtmlAndCss && (entry.label === "HTML" || entry.label === "CSS")) {
			continue;
		}
		if (!entry.pattern.test(text)) {
			continue;
		}
		const key = entry.label.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		found.push({
			skill: entry.label,
			areaHints: entry.areaHints,
		});
		if (found.length >= MAX_EXTRACTED_SKILLS) {
			break;
		}
	}

	const lowerText = text.toLowerCase();
	for (const area of extraTrackAreaTitles) {
		if (found.length >= MAX_EXTRACTED_SKILLS) break;
		const title = area.title.trim();
		const titleLower = title.toLowerCase();
		if (titleLower.length < 4 || seen.has(titleLower)) continue;
		if (lowerText.includes(titleLower)) {
			seen.add(titleLower);
			found.push({
				skill: title,
				areaHints: [area.areaId.toLowerCase(), titleLower],
			});
		}
	}

	return found;
}

/**
 * Extracts strictly grounded, PII-redacted structured CV details (skills,
 * education, experience, projects, certifications) from extracted CV text.
 * Never fabricates or infers items not literally present in the text.
 */
export function extractGroundedCvDetails(
	cvText: string | null | undefined,
	extraTrackAreaTitles: readonly {
		title: string;
		areaId: string;
	}[] = [],
): DiagnosticCvExtractedDetailsJson {
	const text = cvText?.trim();
	if (!text) {
		return {
			skills: [],
			education: [],
			experience: [],
			projects: [],
			certifications: [],
			detectedSections: [],
		};
	}

	const skills = extractGroundedCvSkills(text, extraTrackAreaTitles).map(
		(match) => match.skill,
	);

	const education: string[] = [];
	const experience: string[] = [];
	const projects: string[] = [];
	const certifications: string[] = [];
	const detectedSectionSet = new Set<string>();

	const pushUnique = (target: string[], rawLine: string) => {
		if (target.length >= MAX_SECTION_ITEMS) return;
		const cleaned = cleanLine(rawLine);
		if (cleaned.length < 6) return;
		// Skip pure date lines or pure URL lines
		if (/^(?:https?:\/\/|www\.)\S+$/i.test(cleaned)) return;
		if (/^(?:\d{4}\s*[-–—]\s*(?:\d{4}|present|current))$/i.test(cleaned))
			return;
		const bounded = truncateCleanly(cleaned, MAX_ITEM_LENGTH);
		const key = bounded.toLowerCase();
		if (target.some((existing) => existing.toLowerCase() === key)) return;
		target.push(bounded);
	};

	let currentSection: SectionKind | null = null;
	const lines = text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);

	for (const rawLine of lines) {
		const header = detectSectionHeader(rawLine);
		if (header) {
			currentSection = header.kind;
			if (header.kind !== "other") {
				detectedSectionSet.add(header.label);
			}
			continue;
		}

		// Handle inline section headers like "Education: B.Sc. in Computer Science..."
		const inlineColonMatch = /^([A-Za-z][A-Za-z\s&/]{2,28}):\s+(.+)$/.exec(
			rawLine,
		);
		if (inlineColonMatch?.[1] && inlineColonMatch[2]) {
			const inlineHeader = detectSectionHeader(inlineColonMatch[1]);
			if (inlineHeader) {
				currentSection = inlineHeader.kind;
				if (inlineHeader.kind !== "other") {
					detectedSectionSet.add(inlineHeader.label);
				}
				const remainder = inlineColonMatch[2];
				if (inlineHeader.kind === "education") pushUnique(education, remainder);
				else if (inlineHeader.kind === "experience")
					pushUnique(experience, remainder);
				else if (inlineHeader.kind === "projects")
					pushUnique(projects, remainder);
				else if (inlineHeader.kind === "certifications")
					pushUnique(certifications, remainder);
				continue;
			}
		}

		if (currentSection === "education") {
			pushUnique(education, rawLine);
		} else if (currentSection === "experience") {
			pushUnique(experience, rawLine);
		} else if (currentSection === "projects") {
			pushUnique(projects, rawLine);
		} else if (currentSection === "certifications") {
			pushUnique(certifications, rawLine);
		}
	}

	// Fallback: if no Education section header was detected, check lines with clear degree markers
	if (education.length === 0) {
		for (const rawLine of lines) {
			if (DEGREE_LINE_PATTERN.test(rawLine)) {
				pushUnique(education, rawLine);
			}
		}
	}

	if (skills.length > 0) {
		detectedSectionSet.add("Skills");
	}

	return {
		skills,
		education,
		experience,
		projects,
		certifications,
		detectedSections: Array.from(detectedSectionSet),
	};
}
