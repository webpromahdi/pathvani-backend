import type { DiagnosticCvExtractedDetailsJson } from "../../db/schema/diagnose.js";

export type SkillDomain =
	| "frontend"
	| "backend"
	| "ml_ai"
	| "data"
	| "devops"
	| "qa"
	| "mobile"
	| "design"
	| "database"
	| "security"
	| "programming_language"
	| "swe_foundation"
	| "business"
	| "engineering_other";

export interface GroundedSkillMatch {
	skill: string;
	areaHints: readonly string[];
	aliases: readonly string[];
	domains: readonly SkillDomain[];
	transferableToAllTech?: boolean;
	transferableDomains?: readonly SkillDomain[];
}

interface TechSkillPattern {
	label: string;
	pattern: RegExp;
	areaHints: readonly string[];
	aliases: readonly string[];
	domains: readonly SkillDomain[];
	transferableToAllTech?: boolean;
	transferableDomains?: readonly SkillDomain[];
}

export const TECH_SKILL_LEXICON: readonly TechSkillPattern[] = [
	// Frontend & Web
	{
		label: "JavaScript",
		pattern: /\bjavascript\b|\becmascript\b|\bes6\b/i,
		areaHints: ["javascript", "web"],
		aliases: ["javascript", "js", "ecmascript", "es6"],
		domains: ["frontend", "backend", "programming_language"],
		transferableToAllTech: true,
	},
	{
		label: "TypeScript",
		pattern: /\btypescript\b/i,
		areaHints: ["typescript", "javascript"],
		aliases: ["typescript", "ts"],
		domains: ["frontend", "backend", "programming_language"],
		transferableToAllTech: true,
	},
	{
		label: "React.js",
		pattern: /\breact(?:\.js|js)?\b(?!\s+native)/i,
		areaHints: ["react", "frontend"],
		aliases: ["react", "react.js", "reactjs"],
		domains: ["frontend"],
		transferableDomains: ["frontend", "mobile"],
	},
	{
		label: "Next.js",
		pattern: /\bnext(?:\.js|js)\b/i,
		areaHints: ["nextjs", "next", "react", "frontend"],
		aliases: ["next.js", "nextjs"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "Tailwind CSS",
		pattern: /\btailwind(?:\s*css)?\b/i,
		areaHints: ["html", "css", "frontend", "web"],
		aliases: ["tailwind", "tailwind css", "tailwindcss"],
		domains: ["frontend"],
		transferableDomains: ["frontend", "design"],
	},
	{
		label: "HTML & CSS",
		pattern:
			/\bhtml5?\b[\s/,&-]{1,8}\bcss3?\b|\bcss3?\b[\s/,&-]{1,8}\bhtml5?\b/i,
		areaHints: ["html", "css", "web"],
		aliases: ["html", "css", "html & css", "html and css", "html5", "css3"],
		domains: ["frontend"],
		transferableDomains: ["frontend", "qa", "design"],
	},
	{
		label: "HTML",
		pattern: /\bhtml5?\b/i,
		areaHints: ["html", "web"],
		aliases: ["html", "html5", "html & css", "html and css"],
		domains: ["frontend"],
		transferableDomains: ["frontend", "qa", "design"],
	},
	{
		label: "CSS",
		pattern: /(?<!tailwind\s)\bcss3?\b/i,
		areaHints: ["css", "html", "web"],
		aliases: ["css", "css3", "html & css", "html and css"],
		domains: ["frontend"],
		transferableDomains: ["frontend", "design"],
	},
	{
		label: "Vue.js",
		pattern: /\bvue(?:\.js|js)?\b/i,
		areaHints: ["frontend"],
		aliases: ["vue", "vue.js", "vuejs"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "Angular",
		pattern: /\bangular\b/i,
		areaHints: ["frontend"],
		aliases: ["angular"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "Svelte",
		pattern: /\bsvelte(?:kit)?\b/i,
		areaHints: ["frontend"],
		aliases: ["svelte", "sveltekit"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "Redux",
		pattern: /\bredux\b/i,
		areaHints: ["react", "frontend", "state"],
		aliases: ["redux", "redux toolkit"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "Sass / SCSS",
		pattern: /\b(?:sass|scss)\b/i,
		areaHints: ["css", "frontend"],
		aliases: ["sass", "scss"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "Bootstrap",
		pattern: /\bbootstrap\b/i,
		areaHints: ["css", "frontend"],
		aliases: ["bootstrap"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "shadcn/ui",
		pattern: /\bshadcn(?:\/ui|\s+ui)?\b/i,
		areaHints: ["react", "frontend", "ui"],
		aliases: ["shadcn", "shadcn/ui", "shadcn ui"],
		domains: ["frontend", "design"],
		transferableDomains: ["frontend", "design"],
	},
	{
		label: "Framer Motion",
		pattern: /\bframer\s*motion\b/i,
		areaHints: ["react", "frontend", "animation"],
		aliases: ["framer motion", "framer-motion"],
		domains: ["frontend"],
		transferableDomains: ["frontend", "design"],
	},
	{
		label: "TanStack Query",
		pattern: /\btanstack\s*query\b|\breact\s*query\b/i,
		areaHints: ["react", "frontend", "state"],
		aliases: ["tanstack query", "react query"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "TanStack Form",
		pattern: /\btanstack\s*form\b/i,
		areaHints: ["react", "frontend", "forms"],
		aliases: ["tanstack form"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "Context API",
		pattern: /\bcontext\s+api\b/i,
		areaHints: ["react", "frontend", "state"],
		aliases: ["context api", "react context"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "Zustand",
		pattern: /\bzustand\b/i,
		areaHints: ["react", "frontend", "state"],
		aliases: ["zustand"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "Vite",
		pattern: /\bvite(?:js)?\b/i,
		areaHints: ["frontend", "tooling"],
		aliases: ["vite", "vitejs"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "React Router",
		pattern: /\breact\s+router\b/i,
		areaHints: ["react", "frontend"],
		aliases: ["react router"],
		domains: ["frontend"],
		transferableDomains: ["frontend"],
	},
	{
		label: "Chart.js",
		pattern: /\bchart\.?js\b/i,
		areaHints: ["frontend", "visualization", "data"],
		aliases: ["chart.js", "chartjs"],
		domains: ["frontend", "data"],
		transferableDomains: ["frontend", "data"],
	},
	// Backend & Languages
	{
		label: "Node.js",
		pattern: /\bnode(?:\.js|js)\b/i,
		areaHints: ["node", "backend", "server"],
		aliases: ["node", "node.js", "nodejs"],
		domains: ["backend"],
		transferableDomains: ["frontend", "backend", "qa", "devops"],
	},
	{
		label: "Express.js",
		pattern:
			/\bexpress(?:\.js|js)\b|\bexpress\s+(?:framework|router|server|api)\b/i,
		areaHints: ["api", "backend", "node"],
		aliases: ["express", "express.js", "expressjs"],
		domains: ["backend"],
		transferableDomains: ["backend", "frontend"],
	},
	{
		label: "NestJS",
		pattern: /\bnest(?:\.js|js)\b/i,
		areaHints: ["backend", "api", "node"],
		aliases: ["nestjs", "nest.js"],
		domains: ["backend"],
		transferableDomains: ["backend"],
	},
	{
		label: "Python",
		pattern: /\bpython\b/i,
		areaHints: ["python", "machine learning", "data", "backend"],
		aliases: ["python", "python3"],
		domains: ["ml_ai", "data", "backend", "programming_language"],
		transferableToAllTech: true,
	},
	{
		label: "Django",
		pattern: /\bdjango\b/i,
		areaHints: ["backend", "python", "api"],
		aliases: ["django"],
		domains: ["backend"],
		transferableDomains: ["backend", "ml_ai"],
	},
	{
		label: "FastAPI",
		pattern: /\bfastapi\b/i,
		areaHints: ["api", "backend", "python"],
		aliases: ["fastapi"],
		domains: ["backend", "ml_ai"],
		transferableDomains: ["backend", "ml_ai", "data"],
	},
	{
		label: "Flask",
		pattern: /\bflask\b/i,
		areaHints: ["backend", "python", "api"],
		aliases: ["flask"],
		domains: ["backend", "ml_ai"],
		transferableDomains: ["backend", "ml_ai"],
	},
	{
		label: "Java",
		pattern: /\bjava\b(?!script)/i,
		areaHints: ["backend", "server"],
		aliases: ["java"],
		domains: ["backend", "programming_language"],
		transferableToAllTech: true,
	},
	{
		label: "Spring Boot",
		pattern: /\bspring\s*boot\b/i,
		areaHints: ["backend", "api"],
		aliases: ["spring boot", "spring"],
		domains: ["backend"],
		transferableDomains: ["backend"],
	},
	{
		label: "C++",
		pattern: /(?:^|[\s,/(;|])c\+\+(?=$|[\s,/);|.])/i,
		areaHints: ["systems", "embedded", "algorithms"],
		aliases: ["c++", "cpp"],
		domains: ["programming_language"],
		transferableToAllTech: true,
	},
	{
		label: "C#",
		pattern: /(?:^|[\s,/(;|])c#(?=$|[\s,/);|.])/i,
		areaHints: ["backend", "dotnet"],
		aliases: ["c#", "csharp"],
		domains: ["backend", "programming_language"],
		transferableToAllTech: true,
	},
	{
		label: ".NET",
		pattern: /(?:^|[\s,/(;|])(?:\.net|asp\.net)(?=$|[\s,/);|.])/i,
		areaHints: ["backend"],
		aliases: [".net", "asp.net", "dotnet"],
		domains: ["backend"],
		transferableDomains: ["backend"],
	},
	{
		label: "Go",
		pattern: /\bgolang\b/i,
		areaHints: ["backend", "server"],
		aliases: ["go", "golang"],
		domains: ["backend", "devops", "programming_language"],
		transferableToAllTech: true,
	},
	{
		label: "Rust",
		pattern: /\brust\b/i,
		areaHints: ["systems", "backend"],
		aliases: ["rust"],
		domains: ["backend", "programming_language"],
		transferableToAllTech: true,
	},
	{
		label: "PHP",
		pattern: /\bphp\b/i,
		areaHints: ["backend"],
		aliases: ["php"],
		domains: ["backend", "programming_language"],
		transferableDomains: ["backend", "frontend"],
	},
	{
		label: "Laravel",
		pattern: /\blaravel\b/i,
		areaHints: ["backend", "api"],
		aliases: ["laravel"],
		domains: ["backend"],
		transferableDomains: ["backend"],
	},
	{
		label: "REST APIs",
		pattern: /\brest(?:ful)?\s*apis?\b|\bhttp\s+apis?\b/i,
		areaHints: ["api", "rest", "http"],
		aliases: ["rest", "rest api", "rest apis", "restful api", "http"],
		domains: ["backend", "frontend", "swe_foundation"],
		transferableToAllTech: true,
	},
	{
		label: "GraphQL",
		pattern: /\bgraphql\b/i,
		areaHints: ["api"],
		aliases: ["graphql"],
		domains: ["backend", "frontend"],
		transferableDomains: ["backend", "frontend", "qa"],
	},
	// Databases & Storage
	{
		label: "PostgreSQL",
		pattern: /\bpostgres(?:ql)?\b/i,
		areaHints: ["database", "sql", "data"],
		aliases: ["postgresql", "postgres", "sql"],
		domains: ["database", "backend", "data"],
		transferableDomains: ["backend", "data", "ml_ai", "qa", "devops"],
	},
	{
		label: "MySQL",
		pattern: /\bmysql\b/i,
		areaHints: ["database", "sql", "data"],
		aliases: ["mysql", "sql"],
		domains: ["database", "backend", "data"],
		transferableDomains: ["backend", "data", "ml_ai", "qa"],
	},
	{
		label: "SQL",
		pattern: /\bsql\b/i,
		areaHints: ["database", "sql", "data"],
		aliases: ["sql", "databases", "relational databases"],
		domains: ["database", "data", "backend"],
		transferableToAllTech: true,
	},
	{
		label: "MongoDB",
		pattern: /\bmongodb\b/i,
		areaHints: ["database", "data"],
		aliases: ["mongodb", "nosql"],
		domains: ["database", "backend"],
		transferableDomains: ["backend", "data", "ml_ai"],
	},
	{
		label: "Redis",
		pattern: /\bredis\b/i,
		areaHints: ["caching", "database", "data"],
		aliases: ["redis", "caching"],
		domains: ["database", "backend", "devops"],
		transferableDomains: ["backend", "devops", "ml_ai"],
	},
	{
		label: "Prisma",
		pattern: /\bprisma\b/i,
		areaHints: ["database", "orm"],
		aliases: ["prisma"],
		domains: ["database", "backend"],
		transferableDomains: ["backend"],
	},
	{
		label: "Drizzle ORM",
		pattern: /\bdrizzle(?:\s*orm)?\b/i,
		areaHints: ["database", "orm"],
		aliases: ["drizzle", "drizzle orm"],
		domains: ["database", "backend"],
		transferableDomains: ["backend"],
	},
	{
		label: "Firebase",
		pattern: /\bfirebase\b/i,
		areaHints: ["database", "backend", "mobile"],
		aliases: ["firebase"],
		domains: ["backend", "mobile"],
		transferableDomains: ["frontend", "backend", "mobile"],
	},
	{
		label: "Supabase",
		pattern: /\bsupabase\b/i,
		areaHints: ["database", "backend"],
		aliases: ["supabase"],
		domains: ["database", "backend"],
		transferableDomains: ["frontend", "backend"],
	},
	{
		label: "SQLite",
		pattern: /\bsqlite3?\b/i,
		areaHints: ["database", "sql"],
		aliases: ["sqlite", "sqlite3"],
		domains: ["database", "backend"],
		transferableDomains: ["backend", "data", "mobile"],
	},
	{
		label: "Mongoose",
		pattern: /\bmongoose\b/i,
		areaHints: ["database", "mongodb", "orm"],
		aliases: ["mongoose"],
		domains: ["database", "backend"],
		transferableDomains: ["backend"],
	},
	{
		label: "Stripe",
		pattern: /\bstripe\b/i,
		areaHints: ["backend", "payments", "api"],
		aliases: ["stripe", "stripe payments"],
		domains: ["backend", "frontend"],
		transferableDomains: ["backend", "frontend"],
	},
	{
		label: "WebSockets",
		pattern: /\bwebsockets?\b|\bsocket\.io\b/i,
		areaHints: ["backend", "frontend", "realtime"],
		aliases: ["websockets", "websocket", "socket.io"],
		domains: ["backend", "frontend"],
		transferableDomains: ["backend", "frontend"],
	},
	// ML / AI / Data
	{
		label: "Machine Learning",
		pattern: /\bmachine\s+learning\b/i,
		areaHints: ["machine learning", "modeling", "prediction"],
		aliases: [
			"machine learning",
			"ml",
			"supervised learning",
			"unsupervised learning",
		],
		domains: ["ml_ai"],
		transferableDomains: ["ml_ai", "data"],
	},
	{
		label: "Deep Learning",
		pattern: /\bdeep\s+learning\b|\bneural\s+networks?\b/i,
		areaHints: ["deep learning", "neural", "machine learning"],
		aliases: ["deep learning", "neural networks"],
		domains: ["ml_ai"],
		transferableDomains: ["ml_ai", "data"],
	},
	{
		label: "PyTorch",
		pattern: /\bpytorch\b/i,
		areaHints: ["deep learning", "machine learning", "python"],
		aliases: ["pytorch"],
		domains: ["ml_ai"],
		transferableDomains: ["ml_ai", "data"],
	},
	{
		label: "TensorFlow",
		pattern: /\btensorflow\b/i,
		areaHints: ["deep learning", "machine learning", "python"],
		aliases: ["tensorflow"],
		domains: ["ml_ai"],
		transferableDomains: ["ml_ai", "data"],
	},
	{
		label: "Keras",
		pattern: /\bkeras\b/i,
		areaHints: ["deep learning", "machine learning"],
		aliases: ["keras"],
		domains: ["ml_ai"],
		transferableDomains: ["ml_ai", "data"],
	},
	{
		label: "Scikit-learn",
		pattern: /\bscikit-?learn\b|\bsklearn\b/i,
		areaHints: ["machine learning", "modeling", "python"],
		aliases: ["scikit-learn", "sklearn"],
		domains: ["ml_ai", "data"],
		transferableDomains: ["ml_ai", "data"],
	},
	{
		label: "Pandas",
		pattern: /\bpandas\b/i,
		areaHints: ["data", "preprocessing", "python"],
		aliases: ["pandas"],
		domains: ["ml_ai", "data"],
		transferableDomains: ["ml_ai", "data", "backend"],
	},
	{
		label: "NumPy",
		pattern: /\bnumpy\b/i,
		areaHints: ["data", "python", "math"],
		aliases: ["numpy"],
		domains: ["ml_ai", "data"],
		transferableDomains: ["ml_ai", "data"],
	},
	{
		label: "Statistics",
		pattern:
			/\bstatistics\b|\bstatistical\s+(?:analysis|modeling)\b|\bprobability\s+and\s+statistics\b/i,
		areaHints: ["statistics", "math", "data", "machine learning"],
		aliases: ["statistics", "probability", "statistical analysis"],
		domains: ["ml_ai", "data"],
		transferableDomains: ["ml_ai", "data"],
	},
	{
		label: "Linear Algebra",
		pattern: /\blinear\s+algebra\b/i,
		areaHints: ["math", "machine learning"],
		aliases: ["linear algebra"],
		domains: ["ml_ai", "data"],
		transferableDomains: ["ml_ai", "data"],
	},
	{
		label: "Data Analysis",
		pattern: /\bdata\s+analysis\b|\bexploratory\s+data\s+analysis\b|\beda\b/i,
		areaHints: ["data", "analytics", "preprocessing"],
		aliases: ["data analysis", "eda", "data analytics"],
		domains: ["data", "ml_ai"],
		transferableDomains: ["data", "ml_ai"],
	},
	{
		label: "Matplotlib",
		pattern: /\bmatplotlib\b|\bseaborn\b/i,
		areaHints: ["visualization", "data", "python"],
		aliases: ["matplotlib", "seaborn"],
		domains: ["data", "ml_ai"],
		transferableDomains: ["data", "ml_ai"],
	},
	{
		label: "OpenCV",
		pattern: /\bopencv\b|\bcomputer\s+vision\b/i,
		areaHints: ["vision", "machine learning"],
		aliases: ["opencv", "computer vision"],
		domains: ["ml_ai"],
		transferableDomains: ["ml_ai"],
	},
	{
		label: "NLP",
		pattern: /\bnatural\s+language\s+processing\b|\bnlp\b/i,
		areaHints: ["nlp", "machine learning"],
		aliases: ["nlp", "natural language processing"],
		domains: ["ml_ai"],
		transferableDomains: ["ml_ai"],
	},
	{
		label: "LangChain",
		pattern: /\blangchain\b/i,
		areaHints: ["ai", "llm", "machine learning"],
		aliases: ["langchain"],
		domains: ["ml_ai"],
		transferableDomains: ["ml_ai", "backend"],
	},
	{
		label: "Hugging Face",
		pattern: /\bhugging\s*face\b|\btransformers\b/i,
		areaHints: ["nlp", "llm", "machine learning"],
		aliases: ["hugging face", "transformers"],
		domains: ["ml_ai"],
		transferableDomains: ["ml_ai"],
	},
	{
		label: "MLOps",
		pattern: /\bmlops\b|\bmlflow\b/i,
		areaHints: ["mlops", "deployment", "machine learning"],
		aliases: ["mlops", "mlflow"],
		domains: ["ml_ai", "devops"],
		transferableDomains: ["ml_ai", "devops", "backend"],
	},
	{
		label: "Power BI",
		pattern: /\bpower\s*bi\b/i,
		areaHints: ["visualization", "analytics", "data"],
		aliases: ["power bi"],
		domains: ["data"],
		transferableDomains: ["data", "ml_ai"],
	},
	{
		label: "Tableau",
		pattern: /\btableau\b/i,
		areaHints: ["visualization", "analytics", "data"],
		aliases: ["tableau"],
		domains: ["data"],
		transferableDomains: ["data", "ml_ai"],
	},
	{
		label: "Apache Spark",
		pattern: /\b(?:apache\s+)?spark\b|\bpyspark\b/i,
		areaHints: ["data", "pipeline"],
		aliases: ["apache spark", "spark", "pyspark"],
		domains: ["data", "ml_ai"],
		transferableDomains: ["data", "ml_ai", "backend"],
	},
	// DevOps / Cloud / Infrastructure
	{
		label: "Docker",
		pattern: /\bdocker\b/i,
		areaHints: ["deployment", "docker", "devops", "operations"],
		aliases: ["docker", "containers"],
		domains: ["devops", "backend", "swe_foundation"],
		transferableToAllTech: true,
	},
	{
		label: "Kubernetes",
		pattern: /\bkubernetes\b|\bk8s\b/i,
		areaHints: ["deployment", "devops", "operations"],
		aliases: ["kubernetes", "k8s"],
		domains: ["devops"],
		transferableDomains: ["devops", "backend", "ml_ai"],
	},
	{
		label: "AWS",
		pattern: /\baws\b|\bamazon\s+web\s+services\b/i,
		areaHints: ["cloud", "deployment", "devops"],
		aliases: ["aws", "amazon web services", "cloud"],
		domains: ["devops"],
		transferableDomains: ["devops", "backend", "ml_ai", "data"],
	},
	{
		label: "Google Cloud",
		pattern: /\bgoogle\s+cloud\b|\bgcp\b/i,
		areaHints: ["cloud", "deployment", "devops"],
		aliases: ["google cloud", "gcp", "cloud"],
		domains: ["devops"],
		transferableDomains: ["devops", "backend", "ml_ai", "data"],
	},
	{
		label: "Azure",
		pattern: /\bazure\b/i,
		areaHints: ["cloud", "deployment", "devops"],
		aliases: ["azure", "cloud"],
		domains: ["devops"],
		transferableDomains: ["devops", "backend", "ml_ai", "data"],
	},
	{
		label: "CI/CD",
		pattern: /\bci\/cd\b|\bgithub\s+actions\b|\bjenkins\b/i,
		areaHints: ["deployment", "devops", "ci"],
		aliases: ["ci/cd", "github actions", "jenkins"],
		domains: ["devops", "qa", "swe_foundation"],
		transferableToAllTech: true,
	},
	{
		label: "Terraform",
		pattern: /\bterraform\b/i,
		areaHints: ["infrastructure", "devops", "cloud"],
		aliases: ["terraform"],
		domains: ["devops"],
		transferableDomains: ["devops", "backend"],
	},
	{
		label: "Linux",
		pattern: /\blinux\b|\bubuntu\b/i,
		areaHints: ["linux", "operations", "systems"],
		aliases: ["linux", "ubuntu", "unix"],
		domains: ["devops", "backend", "swe_foundation"],
		transferableToAllTech: true,
	},
	{
		label: "Git",
		pattern: /\bgit(?:hub|lab)?\b/i,
		areaHints: ["version control", "tooling", "git"],
		aliases: ["git", "github", "gitlab", "git & github", "version control"],
		domains: ["swe_foundation"],
		transferableToAllTech: true,
	},
	{
		label: "Vercel",
		pattern: /\bvercel\b/i,
		areaHints: ["deployment", "frontend", "devops"],
		aliases: ["vercel"],
		domains: ["devops", "frontend"],
		transferableDomains: ["frontend", "backend", "devops"],
	},
	// Testing, Security & Mobile
	{
		label: "Jest",
		pattern: /\bjest\b/i,
		areaHints: ["testing", "quality"],
		aliases: ["jest", "unit testing"],
		domains: ["qa", "frontend", "backend"],
		transferableDomains: ["frontend", "backend", "qa"],
	},
	{
		label: "Vitest",
		pattern: /\bvitest\b/i,
		areaHints: ["testing", "quality"],
		aliases: ["vitest"],
		domains: ["qa", "frontend", "backend"],
		transferableDomains: ["frontend", "backend", "qa"],
	},
	{
		label: "Playwright",
		pattern: /\bplaywright\b/i,
		areaHints: ["testing", "automation", "qa"],
		aliases: ["playwright", "e2e testing"],
		domains: ["qa", "frontend"],
		transferableDomains: ["qa", "frontend", "backend"],
	},
	{
		label: "Cypress",
		pattern: /\bcypress\b/i,
		areaHints: ["testing", "automation", "qa"],
		aliases: ["cypress"],
		domains: ["qa", "frontend"],
		transferableDomains: ["qa", "frontend"],
	},
	{
		label: "Selenium",
		pattern: /\bselenium\b/i,
		areaHints: ["testing", "automation", "qa"],
		aliases: ["selenium"],
		domains: ["qa"],
		transferableDomains: ["qa", "frontend"],
	},
	{
		label: "Pytest",
		pattern: /\bpytest\b/i,
		areaHints: ["testing", "python", "qa"],
		aliases: ["pytest"],
		domains: ["qa", "backend", "ml_ai"],
		transferableDomains: ["qa", "backend", "ml_ai", "data"],
	},
	{
		label: "Postman",
		pattern: /\bpostman\b/i,
		areaHints: ["api", "testing", "qa"],
		aliases: ["postman", "api testing"],
		domains: ["qa", "backend"],
		transferableDomains: ["qa", "backend", "frontend"],
	},
	{
		label: "Manual Testing",
		pattern:
			/\bmanual\s+testing\b|\btest\s+cases?\b|\bbug\s+tracking\b|\bjira\b/i,
		areaHints: ["testing", "qa", "quality"],
		aliases: ["manual testing", "qa testing", "test cases"],
		domains: ["qa"],
		transferableDomains: ["qa", "frontend", "backend"],
	},
	{
		label: "JWT & OAuth",
		pattern: /\bjwt\b|\boauth(?:\s*2(?:\.0)?)?\b/i,
		areaHints: ["auth", "security"],
		aliases: ["jwt", "oauth", "authentication", "authorization"],
		domains: ["security", "backend"],
		transferableDomains: ["backend", "frontend", "security"],
	},
	{
		label: "React Native",
		pattern: /\breact\s+native\b/i,
		areaHints: ["mobile"],
		aliases: ["react native"],
		domains: ["mobile"],
		transferableDomains: ["mobile", "frontend"],
	},
	{
		label: "Flutter",
		pattern: /\bflutter\b/i,
		areaHints: ["mobile"],
		aliases: ["flutter"],
		domains: ["mobile"],
		transferableDomains: ["mobile"],
	},
	{
		label: "Kotlin",
		pattern: /\bkotlin\b/i,
		areaHints: ["mobile", "android"],
		aliases: ["kotlin"],
		domains: ["mobile", "programming_language"],
		transferableToAllTech: true,
	},
	{
		label: "Swift",
		pattern: /\bswift\b/i,
		areaHints: ["mobile", "ios"],
		aliases: ["swift"],
		domains: ["mobile", "programming_language"],
		transferableToAllTech: true,
	},
	{
		label: "Figma",
		pattern: /\bfigma\b/i,
		areaHints: ["design", "ui", "ux"],
		aliases: ["figma"],
		domains: ["design"],
		transferableDomains: ["design", "frontend"],
	},
	{
		label: "UI/UX Design",
		pattern: /\bui\s*\/\s*ux\b|\buser\s+experience\b|\bwireframing\b/i,
		areaHints: ["design", "ui", "ux"],
		aliases: ["ui/ux", "ux design", "ui design"],
		domains: ["design"],
		transferableDomains: ["design", "frontend"],
	},
	// Non-tech / Business / Other Engineering (ensures unrelated CVs still surface genuine skills)
	{
		label: "Microsoft Excel",
		pattern: /\b(?:ms\s+|microsoft\s+)?excel\b|\bpivot\s+tables?\b/i,
		areaHints: ["data", "analytics", "business"],
		aliases: ["excel", "microsoft excel", "spreadsheets"],
		domains: ["business", "data"],
		transferableDomains: ["data", "ml_ai"],
	},
	{
		label: "Accounting",
		pattern:
			/\baccounting\b|\bfinancial\s+reporting\b|\bbookkeeping\b|\btally\b|\bquickbooks\b/i,
		areaHints: ["business", "finance"],
		aliases: ["accounting", "bookkeeping", "quickbooks", "tally"],
		domains: ["business"],
		transferableDomains: [],
	},
	{
		label: "Digital Marketing",
		pattern:
			/\bdigital\s+marketing\b|\bseo\b|\bgoogle\s+ads\b|\bsocial\s+media\s+marketing\b/i,
		areaHints: ["marketing", "business"],
		aliases: ["digital marketing", "seo", "google ads"],
		domains: ["business"],
		transferableDomains: [],
	},
	{
		label: "Project Management",
		pattern: /\bproject\s+management\b|\bscrum\b|\bagile\b/i,
		areaHints: ["management", "agile"],
		aliases: ["project management", "agile", "scrum"],
		domains: ["business", "swe_foundation"],
		transferableToAllTech: true,
	},
	{
		label: "AutoCAD",
		pattern: /\bautocad\b|\bsolidworks\b|\betabs\b/i,
		areaHints: ["engineering"],
		aliases: ["autocad", "solidworks"],
		domains: ["engineering_other"],
		transferableDomains: [],
	},
	{
		label: "Adobe Photoshop",
		pattern: /\bphotoshop\b|\billustrator\b/i,
		areaHints: ["design"],
		aliases: ["photoshop", "illustrator"],
		domains: ["design"],
		transferableDomains: ["design"],
	},
	{
		label: "MATLAB",
		pattern: /\bmatlab\b/i,
		areaHints: ["math", "engineering", "data"],
		aliases: ["matlab"],
		domains: ["engineering_other", "data"],
		transferableDomains: ["ml_ai", "data"],
	},
];

const MAX_EXTRACTED_SKILLS = 30;
const MAX_SECTION_ITEMS = 6;
const MAX_ITEM_LENGTH = 200;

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
			/^(?:technical\s+skills?|skills?|core\s+competencies|technologies|tech\s+stack|tools?\s*(?:&|and)\s*technologies|key\s+skills?)[:\s]*$/i,
	},
	{
		kind: "education",
		label: "Education",
		pattern:
			/^(?:education|academic\s+background|academic\s+qualifications?|qualifications?|degrees?)[:\s]*$/i,
	},
	{
		kind: "experience",
		label: "Experience",
		pattern:
			/^(?:work\s+experience|professional\s+experience|relevant\s+experience|experience|employment(?:\s+history)?|work\s+history|career\s+history|internships?)[:\s]*$/i,
	},
	{
		kind: "projects",
		label: "Projects",
		pattern:
			/^(?:projects?|key\s+projects?|personal\s+projects?|academic\s+projects?|selected\s+projects?|notable\s+projects?|portfolio\s+projects?)[:\s]*$/i,
	},
	{
		kind: "certifications",
		label: "Certifications",
		pattern:
			/^(?:certifications?|certificates?|licenses?\s*(?:&|and)\s*certifications?|courses?\s*(?:&|and)\s*certifications?|awards?\s*(?:&|and)\s*certifications?|training\s*(?:&|and)\s*certifications?)[:\s]*$/i,
	},
	{
		kind: "other",
		label: "Other",
		pattern:
			/^(?:summary|professional\s+summary|profile|objective|career\s+objective|about\s+me|languages?|interests?|hobbies|references?|publications?|volunteer(?:ing)?|activities|achievements?|extra-?curricular(?:\s+activities)?)[:\s]*$/i,
	},
];

const DEGREE_LINE_PATTERN =
	/\b(?:b\.?\s?sc\.?|m\.?\s?sc\.?|b\.?\s?tech|m\.?\s?tech|b\.e\.?|b\.a\.?|b\.?\s?b\.?\s?a\.?|m\.?\s?b\.?\s?a\.?|bachelor(?:'s)?|master(?:'s)?|ph\.?\s?d\.?|diploma\s+in|computer\s+science|software\s+engineering|university|institute\s+of\s+technology)\b/i;

const DEGREE_START_PATTERN =
	/^(?:b\.?\s?sc\.?|m\.?\s?sc\.?|b\.?\s?tech|m\.?\s?tech|b\.e\.?|b\.a\.?|b\.?\s?b\.?\s?a\.?|m\.?\s?b\.?\s?a\.?|bachelor(?:'s)?|master(?:'s)?|ph\.?\s?d\.?|diploma\b|h\.?s\.?c\.?\b|s\.?s\.?c\.?\b|higher\s+secondary|secondary\s+school)/i;

const INSTITUTION_LINE_PATTERN =
	/\b(?:university|college|institute|school|academy|polytechnic)\b/i;

const PROJECT_LINK_LABELS_SUFFIX =
	/\s+(?:live\s+(?:link|demo|site|url)|demo|client|server|frontend|backend|github|repo|repository|source(?:\s+code)?|code)(?:\s*\|\s*(?:live\s+(?:link|demo|site|url)|demo|client|server|frontend|backend|github|repo|repository|source(?:\s+code)?|code))*\s*$/i;

const CV_SIGNAL_PATTERN =
	/\b(?:resume|curriculum\s+vitae|education|experience|employment|skills?|projects?|certifications?|university|bachelor|master|b\.?\s?sc|m\.?\s?sc|bba|mba|intern(?:ship)?|developer|engineer|manager|analyst|accountant|designer|teacher|officer|consultant|specialist|coordinator|cgpa|gpa|linkedin|github|\[REDACTED_EMAIL\]|\[REDACTED_PHONE\])\b/gi;

const NON_CV_DOCUMENT_PATTERNS: ReadonlyArray<{
	kind: string;
	pattern: RegExp;
}> = [
	{
		kind: "invoice",
		pattern:
			/\b(?:tax\s+invoice|invoice\s*(?:no|number|#)|bill\s+to|subtotal|total\s+due|amount\s+due|amount\s+paid|payment\s+receipt|receipt\s*(?:no|number|#)|order\s+summary|unit\s+price|qty|vat|billing\s+address|shipping\s+address)\b/gi,
	},
	{
		kind: "bank_statement",
		pattern:
			/\b(?:bank\s+statement|account\s+statement|opening\s+balance|closing\s+balance|statement\s+period|transaction\s+date|account\s+number|routing\s+number)\b/gi,
	},
	{
		kind: "legal_or_policy",
		pattern:
			/\b(?:terms\s+and\s+conditions|privacy\s+policy|hereinafter|whereas\s+the\s+party|governing\s+law|indemnification|limitation\s+of\s+liability)\b/gi,
	},
	{
		kind: "exam_or_syllabus",
		pattern:
			/\b(?:midterm\s+exam|final\s+exam|answer\s+all\s+questions|total\s+marks|submission\s+deadline|course\s+syllabus|lecture\s+\d+|assignment\s+\d+\s+instructions)\b/gi,
	},
	{
		kind: "recipe_or_ticket",
		pattern:
			/\b(?:preheat\s+oven|tablespoons?|teaspoons?|boarding\s+pass|flight\s+number|departure\s+gate|seat\s+number|passenger\s+name\s+record)\b/gi,
	},
];

const FRESH_GRADUATE_PATTERNS: readonly RegExp[] = [
	/\bfresh\s+graduate\b/i,
	/\brecent\s+graduate\b/i,
	/\bundergraduate\b/i,
	/\bfinal[- ]year\s+student\b/i,
	/\bstudent\b/i,
	/\bexpected\s+graduation\b/i,
	/\bgraduating\b/i,
	/\bcgpa\b|\bgpa\b/i,
	/\bseeking\s+(?:an?\s+)?(?:entry[- ]level|internship|junior)\b/i,
];

const PROFESSIONAL_EXPERIENCE_ROLE_PATTERN =
	/\b(?:senior|lead|staff|principal|mid[- ]level|software\s+engineer|frontend\s+developer|backend\s+developer|full[- ]?stack\s+developer|machine\s+learning\s+engineer|data\s+scientist|qa\s+engineer|devops\s+engineer|accountant|marketing\s+manager|project\s+manager|product\s+manager|civil\s+engineer|business\s+analyst|sales\s+executive|hr\s+manager)\b/i;

const INTERNSHIP_ONLY_PATTERN = /\bintern(?:ship)?\b|\btrainee\b/i;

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

export function findLexiconSkillByLabel(
	skillLabel: string,
): TechSkillPattern | null {
	const lower = skillLabel.trim().toLowerCase();
	if (!lower) return null;
	for (const entry of TECH_SKILL_LEXICON) {
		if (
			entry.label.toLowerCase() === lower ||
			entry.aliases.some((alias) => alias === lower)
		) {
			return entry;
		}
	}
	return null;
}

/**
 * Extracts strictly text-grounded technical & domain skills from redacted CV plain text.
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
			aliases: entry.aliases,
			domains: entry.domains,
			transferableToAllTech: entry.transferableToAllTech,
			transferableDomains: entry.transferableDomains,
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
				aliases: [titleLower, area.areaId.toLowerCase()],
				domains: ["swe_foundation"],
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

	const educationLines: string[] = [];
	const experience: string[] = [];
	const projectLines: string[] = [];
	const certifications: string[] = [];
	const detectedSectionSet = new Set<string>();

	const pushUnique = (target: string[], rawLine: string) => {
		if (target.length >= MAX_SECTION_ITEMS) return;
		const cleaned = cleanLine(rawLine);
		if (cleaned.length < 6) return;
		// Skip pure date lines or pure URL lines
		if (/^(?:https?:\/\/|www\.)\S+$/i.test(cleaned)) return;
		if (
			/^(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+)?\d{4}\s*[-–—]\s*(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+)?(?:\d{4}|present|current)$/i.test(
				cleaned,
			)
		) {
			return;
		}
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
		// Never let project/experience sub-fields (e.g. "Technologies: Next.js | ...")
		// break out of an active Projects or Experience section.
		const inlineColonMatch = /^([A-Za-z][A-Za-z\s&/]{2,32}):\s+(.+)$/.exec(
			rawLine,
		);
		if (inlineColonMatch?.[1] && inlineColonMatch[2]) {
			const inlineHeader = detectSectionHeader(inlineColonMatch[1]);
			const isSubFieldInsideItemSection =
				inlineHeader?.kind === "skills" &&
				(currentSection === "projects" || currentSection === "experience");
			if (inlineHeader && !isSubFieldInsideItemSection) {
				currentSection = inlineHeader.kind;
				if (inlineHeader.kind !== "other") {
					detectedSectionSet.add(inlineHeader.label);
				}
				const remainder = inlineColonMatch[2];
				if (inlineHeader.kind === "education") educationLines.push(remainder);
				else if (inlineHeader.kind === "experience")
					pushUnique(experience, remainder);
				else if (inlineHeader.kind === "projects") projectLines.push(remainder);
				else if (inlineHeader.kind === "certifications")
					pushUnique(certifications, remainder);
				continue;
			}
		}

		if (currentSection === "education") {
			educationLines.push(rawLine);
		} else if (currentSection === "experience") {
			pushUnique(experience, rawLine);
		} else if (currentSection === "projects") {
			projectLines.push(rawLine);
		} else if (currentSection === "certifications") {
			pushUnique(certifications, rawLine);
		}
	}

	// Group multi-line Education entries (e.g., Degree line followed by University/Location line)
	const education: string[] = [];
	for (let i = 0; i < educationLines.length; i += 1) {
		const current = cleanLine(educationLines[i] ?? "");
		if (!current || current.length < 4) continue;
		const nextRaw = educationLines[i + 1];
		const next = nextRaw ? cleanLine(nextRaw) : "";
		if (
			next &&
			DEGREE_START_PATTERN.test(current) &&
			!INSTITUTION_LINE_PATTERN.test(current) &&
			!DEGREE_START_PATTERN.test(next) &&
			(INSTITUTION_LINE_PATTERN.test(next) || next.length <= 120)
		) {
			pushUnique(education, `${current} — ${next}`);
			i += 1;
		} else {
			pushUnique(education, current);
		}
	}

	// Group structured multi-line Projects (numbered headers + Description / Technologies / Key Features)
	// so every distinct project is preserved instead of filling all slots with bullets from Project #1.
	const projects: string[] = [];
	const hasStructuredProjectBlocks =
		projectLines.some((line) => /^\d+[.)]\s+\S/.test(line)) ||
		projectLines.some((line) =>
			/^(?:description|technologies|tech\s+stack|key\s+features|features)[:\s]/i.test(
				line,
			),
		);

	if (hasStructuredProjectBlocks) {
		interface ProjectBlock {
			title: string;
			descriptionParts: string[];
			collectingDescription: boolean;
		}
		const blocks: ProjectBlock[] = [];
		let currentBlock: ProjectBlock | null = null;
		let sawSubSection = false;

		const isBulletLine = (line: string) => /^[\s]*[•●▪▫◦\-–—*·]\s+/.test(line);
		const isSubLabel = (line: string) =>
			/^(?:description|summary|overview|technologies|tech\s+stack|stack|tools|key\s+features|features|highlights|role|links?)\s*:/i.test(
				line,
			);

		for (const rawLine of projectLines) {
			const trimmed = rawLine.trim();
			if (!trimmed) continue;

			const numberedMatch = /^\d+[.)]\s+(.+)$/.exec(trimmed);
			if (numberedMatch?.[1]) {
				const cleanedTitle = cleanLine(
					numberedMatch[1].replace(PROJECT_LINK_LABELS_SUFFIX, ""),
				);
				if (cleanedTitle.length >= 3) {
					currentBlock = {
						title: cleanedTitle,
						descriptionParts: [],
						collectingDescription: false,
					};
					blocks.push(currentBlock);
					sawSubSection = false;
				}
				continue;
			}

			const descMatch = /^(?:description|summary|overview)\s*:\s*(.*)$/i.exec(
				trimmed,
			);
			if (descMatch && currentBlock) {
				sawSubSection = true;
				currentBlock.collectingDescription = true;
				const remainder = cleanLine(descMatch[1] ?? "");
				if (remainder) currentBlock.descriptionParts.push(remainder);
				continue;
			}

			if (isSubLabel(trimmed) || isBulletLine(trimmed)) {
				sawSubSection = true;
				if (currentBlock) {
					currentBlock.collectingDescription = false;
				}
				continue;
			}

			if (currentBlock?.collectingDescription) {
				const cleaned = cleanLine(trimmed);
				if (cleaned) currentBlock.descriptionParts.push(cleaned);
				continue;
			}

			// Start of an unnumbered project header (first project or after previous project's sub-sections)
			if (!currentBlock || sawSubSection) {
				const cleanedTitle = cleanLine(
					trimmed.replace(PROJECT_LINK_LABELS_SUFFIX, ""),
				);
				if (
					cleanedTitle.length >= 4 &&
					!/^[A-Za-z0-9.#+/,\s|]+$/.test(trimmed) === false
				) {
					// If it looks like a wrapped continuation of Technologies/bullets, skip it
					const looksLikeContinuation =
						sawSubSection &&
						(/^[a-z]/.test(trimmed) ||
							(trimmed.includes("|") &&
								!PROJECT_LINK_LABELS_SUFFIX.test(trimmed) &&
								!trimmed.includes(" - ")));
					if (!looksLikeContinuation) {
						currentBlock = {
							title: cleanedTitle,
							descriptionParts: [],
							collectingDescription: false,
						};
						blocks.push(currentBlock);
						sawSubSection = false;
					}
				}
			}
		}

		for (const block of blocks) {
			const desc = block.descriptionParts.join(" ").trim();
			const entry = desc ? `${block.title} — ${desc}` : block.title;
			pushUnique(projects, entry);
		}
	}

	// Fallback to flat single-line project entries when projects are not structured multi-line blocks
	if (projects.length === 0) {
		for (const rawLine of projectLines) {
			if (/^(?:key\s+features|features)\s*:?\s*$/i.test(rawLine.trim())) {
				continue;
			}
			pushUnique(projects, rawLine.replace(PROJECT_LINK_LABELS_SUFFIX, ""));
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

export interface GroundedDocumentClassification {
	documentStatus: "processed" | "insufficient_info" | "incorrect_document";
	reason: string | null;
}

/**
 * Classifies extracted text into a valid CV (`processed`), sparse CV (`insufficient_info`),
 * or non-CV document (`incorrect_document`).
 * CRITICAL: Never treats a valid CV from a different/non-tech career as `incorrect_document`.
 */
export function classifyCvDocument(
	cvText: string | null | undefined,
	details: DiagnosticCvExtractedDetailsJson,
): GroundedDocumentClassification {
	const text = cvText?.trim() ?? "";
	if (!text) {
		return {
			documentStatus: "insufficient_info",
			reason: "No readable text found.",
		};
	}

	const words = text
		.replace(/\[REDACTED_(?:EMAIL|PHONE|SECRET)\]/g, " ")
		.split(/\s+/)
		.filter((w) => /[a-zA-Z0-9]/.test(w));

	const cvSignalMatches = new Set(
		Array.from(text.matchAll(CV_SIGNAL_PATTERN), (m) => m[0].toLowerCase()),
	);
	const structuralSectionsCount = details.detectedSections.filter(
		(s) => s !== "Skills",
	).length;
	const detailItemCount =
		details.education.length +
		details.experience.length +
		details.projects.length +
		details.certifications.length;

	let nonCvHits = 0;
	let matchedNonCvKind: string | null = null;
	for (const entry of NON_CV_DOCUMENT_PATTERNS) {
		const hits = new Set(
			Array.from(text.matchAll(entry.pattern), (m) => m[0].toLowerCase()),
		).size;
		if (hits > nonCvHits) {
			nonCvHits = hits;
			matchedNonCvKind = entry.kind;
		}
	}

	const hasStrongCvStructure =
		structuralSectionsCount >= 2 ||
		(structuralSectionsCount >= 1 &&
			(detailItemCount >= 1 || details.skills.length >= 2)) ||
		(cvSignalMatches.size >= 4 && detailItemCount >= 1);

	// Strong non-CV markers without CV structure -> incorrect document
	if (nonCvHits >= 2 && !hasStrongCvStructure) {
		return {
			documentStatus: "incorrect_document",
			reason: `Document resembles a ${matchedNonCvKind?.replace("_", " ") ?? "non-CV file"} rather than a CV.`,
		};
	}

	// Detect raw JSON/HTML/code dumps with no CV sections
	const trimmedStart = text.slice(0, 40).trim();
	const looksLikeCodeOrDataDump =
		!hasStrongCvStructure &&
		detailItemCount === 0 &&
		structuralSectionsCount === 0 &&
		(/^[{[]/.test(trimmedStart) ||
			/^<!doctype|^<html/i.test(trimmedStart) ||
			/\b(?:function\s+\w+\s*\(|const\s+\w+\s*=\s*|import\s+\{[^}]+\}\s+from)\b/.test(
				text,
			));
	if (looksLikeCodeOrDataDump) {
		return {
			documentStatus: "incorrect_document",
			reason:
				"Document appears to be source code or raw data rather than a CV.",
		};
	}

	// Sufficient CV content
	if (
		details.skills.length > 0 ||
		detailItemCount > 0 ||
		(cvSignalMatches.size >= 2 && words.length >= 25)
	) {
		return {
			documentStatus: "processed",
			reason: null,
		};
	}

	// Long prose with zero CV signals, zero sections, zero skills, zero details
	if (
		words.length >= 45 &&
		cvSignalMatches.size === 0 &&
		detailItemCount === 0
	) {
		return {
			documentStatus: "incorrect_document",
			reason:
				"Document does not contain recognizable CV sections or background information.",
		};
	}

	// Sparse / very short file without enough information
	return {
		documentStatus: "insufficient_info",
		reason: "Very limited CV details were found.",
	};
}

interface BackgroundProfileRule {
	label: string;
	titlePatterns: readonly RegExp[];
	domainWeights: Partial<Record<SkillDomain, number>>;
	textPatterns?: readonly RegExp[];
	isNonTech?: boolean;
}

const BACKGROUND_PROFILE_RULES: readonly BackgroundProfileRule[] = [
	{
		label: "Frontend Development",
		titlePatterns: [
			/\bfront[- ]?end\s+(?:developer|engineer)\b/i,
			/\breact(?:\.js)?\s+developer\b/i,
			/\bnext\.js\s+developer\b/i,
			/\bui\s+developer\b/i,
			/\bweb\s+developer\b/i,
		],
		domainWeights: { frontend: 3 },
	},
	{
		label: "Backend Development",
		titlePatterns: [
			/\bback[- ]?end\s+(?:developer|engineer)\b/i,
			/\bnode(?:\.js)?\s+developer\b/i,
			/\bapi\s+developer\b/i,
			/\bserver[- ]?side\s+(?:developer|engineer)\b/i,
			/\bjava\s+(?:backend\s+)?developer\b/i,
			/\bpython\s+backend\s+developer\b/i,
		],
		domainWeights: { backend: 3, database: 1.5 },
	},
	{
		label: "Full-Stack Development",
		titlePatterns: [
			/\bfull[- ]?stack\s+(?:developer|engineer)\b/i,
			/\bmern\s+stack\b/i,
			/\bmean\s+stack\b/i,
		],
		domainWeights: { frontend: 2, backend: 2 },
	},
	{
		label: "Machine Learning & AI",
		titlePatterns: [
			/\bmachine\s+learning\s+(?:engineer|researcher|specialist)\b/i,
			/\bml\s+engineer\b/i,
			/\bai\s+engineer\b/i,
			/\bdeep\s+learning\s+engineer\b/i,
			/\bdata\s+scientist\b/i,
		],
		domainWeights: { ml_ai: 3.5 },
	},
	{
		label: "Data Analysis & BI",
		titlePatterns: [
			/\bdata\s+analyst\b/i,
			/\bbusiness\s+(?:intelligence|data)\s+analyst\b/i,
			/\bbi\s+analyst\b/i,
			/\bdata\s+engineer\b/i,
		],
		domainWeights: { data: 3, database: 1 },
	},
	{
		label: "Software Quality Assurance",
		titlePatterns: [
			/\bqa\s+(?:engineer|analyst|tester|lead)\b/i,
			/\bsqa\s+engineer\b/i,
			/\bquality\s+assurance\b/i,
			/\btest\s+automation\s+engineer\b/i,
			/\bsdet\b/i,
		],
		domainWeights: { qa: 3.5 },
	},
	{
		label: "DevOps & Cloud Engineering",
		titlePatterns: [
			/\bdevops\s+engineer\b/i,
			/\bcloud\s+engineer\b/i,
			/\bsite\s+reliability\s+engineer\b/i,
			/\bsre\b/i,
			/\binfrastructure\s+engineer\b/i,
		],
		domainWeights: { devops: 3.5 },
	},
	{
		label: "Mobile App Development",
		titlePatterns: [
			/\bmobile\s+(?:app\s+)?(?:developer|engineer)\b/i,
			/\bandroid\s+developer\b/i,
			/\bios\s+developer\b/i,
			/\bflutter\s+developer\b/i,
			/\breact\s+native\s+developer\b/i,
		],
		domainWeights: { mobile: 3.5 },
	},
	{
		label: "UI/UX Design",
		titlePatterns: [
			/\bui\s*\/?\s*ux\s+designer\b/i,
			/\bproduct\s+designer\b/i,
			/\bux\s+researcher\b/i,
			/\bgraphic\s+designer\b/i,
		],
		domainWeights: { design: 3.5 },
	},
	{
		label: "Cybersecurity",
		titlePatterns: [
			/\bcyber\s*security\b/i,
			/\bsecurity\s+(?:engineer|analyst)\b/i,
			/\bpenetration\s+tester\b/i,
		],
		domainWeights: { security: 3.5 },
	},
	{
		label: "Software Engineering",
		titlePatterns: [
			/\bsoftware\s+(?:engineer|developer)\b/i,
			/\bcomputer\s+science\b/i,
		],
		domainWeights: { programming_language: 1.5, swe_foundation: 1.5 },
	},
	// Non-tech career backgrounds (valid CVs!)
	{
		label: "Accounting & Finance",
		titlePatterns: [
			/\baccountant\b/i,
			/\bfinancial\s+analyst\b/i,
			/\bauditor\b/i,
			/\baccounts\s+(?:officer|executive|manager)\b/i,
			/\bfinance\s+(?:officer|manager|executive)\b/i,
		],
		domainWeights: {},
		textPatterns: [
			/\baccounting\b/i,
			/\bbookkeeping\b/i,
			/\bbalance\s+sheet\b/i,
			/\btaxation\b/i,
			/\bquickbooks\b/i,
			/\btally\b/i,
			/\bbba\b|\bmba\b/i,
		],
		isNonTech: true,
	},
	{
		label: "Marketing & Communications",
		titlePatterns: [
			/\bmarketing\s+(?:manager|executive|specialist|coordinator|officer)\b/i,
			/\bdigital\s+marketer\b/i,
			/\bseo\s+specialist\b/i,
			/\bbrand\s+manager\b/i,
			/\bcontent\s+(?:writer|strategist)\b/i,
		],
		domainWeights: {},
		textPatterns: [
			/\bdigital\s+marketing\b/i,
			/\bsocial\s+media\s+campaigns?\b/i,
			/\bgoogle\s+ads\b/i,
			/\bbrand\s+strategy\b/i,
		],
		isNonTech: true,
	},
	{
		label: "Sales & Business Development",
		titlePatterns: [
			/\bsales\s+(?:executive|manager|representative|officer)\b/i,
			/\bbusiness\s+development\b/i,
			/\baccount\s+executive\b/i,
		],
		domainWeights: {},
		textPatterns: [
			/\bcold\s+calling\b/i,
			/\bclient\s+acquisition\b/i,
			/\bsales\s+targets?\b/i,
		],
		isNonTech: true,
	},
	{
		label: "Human Resources",
		titlePatterns: [
			/\bhuman\s+resources\b/i,
			/\bhr\s+(?:manager|executive|officer|specialist)\b/i,
			/\btalent\s+acquisition\b/i,
			/\brecruiter\b/i,
		],
		domainWeights: {},
		textPatterns: [
			/\bpayroll\b/i,
			/\bemployee\s+onboarding\b/i,
			/\brecruitment\b/i,
		],
		isNonTech: true,
	},
	{
		label: "Civil Engineering",
		titlePatterns: [/\bcivil\s+engineer\b/i, /\bstructural\s+engineer\b/i],
		domainWeights: {},
		textPatterns: [
			/\bautocad\b/i,
			/\betabs\b/i,
			/\bconstruction\s+management\b/i,
		],
		isNonTech: true,
	},
	{
		label: "Electrical & Electronics Engineering",
		titlePatterns: [
			/\belectrical\s+(?:&|and)?\s*(?:electronics\s+)?engineer\b/i,
			/\beee\b/i,
		],
		domainWeights: {},
		textPatterns: [/\bcircuit\s+design\b/i, /\bpcb\s+design\b/i, /\bmatlab\b/i],
		isNonTech: true,
	},
	{
		label: "Mechanical Engineering",
		titlePatterns: [/\bmechanical\s+engineer\b/i],
		domainWeights: {},
		textPatterns: [/\bsolidworks\b/i, /\bthermodynamics\b/i, /\bcad\b/i],
		isNonTech: true,
	},
	{
		label: "Education & Teaching",
		titlePatterns: [
			/\bteacher\b/i,
			/\blecturer\b/i,
			/\binstructor\b/i,
			/\btutor\b/i,
		],
		domainWeights: {},
		textPatterns: [
			/\bcurriculum\s+planning\b/i,
			/\bclassroom\b/i,
			/\bstudent\s+mentoring\b/i,
		],
		isNonTech: true,
	},
	{
		label: "Business & Management",
		titlePatterns: [
			/\boperations\s+(?:manager|executive|officer)\b/i,
			/\bproject\s+coordinator\b/i,
			/\badministrative\s+officer\b/i,
			/\bmanagement\s+trainee\b/i,
		],
		domainWeights: { business: 2 },
		textPatterns: [
			/\bbusiness\s+administration\b/i,
			/\boperations\s+management\b/i,
		],
		isNonTech: true,
	},
];

export interface DetectedBackgroundInfo {
	professionalBackground: string | null;
	isFreshGraduate: boolean;
	isNonTechBackground: boolean;
}

/**
 * Identifies the learner's professional background and fresh-graduate signals
 * strictly from grounded CV text and extracted details.
 */
export function detectProfessionalBackground(params: {
	cvText?: string | null;
	skillMatches: readonly GroundedSkillMatch[];
	details: DiagnosticCvExtractedDetailsJson;
}): DetectedBackgroundInfo {
	const text = params.cvText?.trim() ?? "";
	const { skillMatches, details } = params;

	const headerWindow = text.split(/\r?\n/).slice(0, 14).join("\n");

	// Detect fresh graduate / student status
	const hasExplicitFreshGradSignal = FRESH_GRADUATE_PATTERNS.some((pattern) =>
		pattern.test(text),
	);
	const hasOnlyInternshipExperience =
		details.experience.length > 0 &&
		details.experience.every((line) => INTERNSHIP_ONLY_PATTERN.test(line));
	const hasSubstantialFullTimeRole =
		details.experience.length > 0 &&
		!hasOnlyInternshipExperience &&
		(details.experience.some((line) =>
			PROFESSIONAL_EXPERIENCE_ROLE_PATTERN.test(line),
		) ||
			/\b(?:[2-9]\+?\s+years?\s+(?:of\s+)?experience)\b/i.test(text));

	const isFreshGraduate =
		!hasSubstantialFullTimeRole &&
		((hasExplicitFreshGradSignal &&
			(details.education.length > 0 || details.experience.length === 0)) ||
			(details.education.length > 0 &&
				details.experience.length === 0 &&
				details.projects.length > 0));

	// Count domain hits across extracted skills
	const domainCounts = new Map<SkillDomain, number>();
	for (const match of skillMatches) {
		for (const domain of match.domains) {
			domainCounts.set(domain, (domainCounts.get(domain) ?? 0) + 1);
		}
	}

	// Score candidate professional backgrounds
	let bestRule: BackgroundProfileRule | null = null;
	let bestScore = 0;

	const frontendCount = domainCounts.get("frontend") ?? 0;
	const backendCount = domainCounts.get("backend") ?? 0;

	for (const rule of BACKGROUND_PROFILE_RULES) {
		let score = 0;

		for (const pattern of rule.titlePatterns) {
			if (pattern.test(headerWindow)) {
				score += 8;
			} else if (pattern.test(text)) {
				score += 4.5;
			}
		}

		if (rule.textPatterns) {
			for (const pattern of rule.textPatterns) {
				if (pattern.test(text)) {
					score += 2.5;
				}
			}
		}

		for (const [domain, weight] of Object.entries(rule.domainWeights) as [
			SkillDomain,
			number,
		][]) {
			const count = domainCounts.get(domain) ?? 0;
			if (count > 0) {
				score += Math.min(count, 4) * weight;
			}
		}

		// Boost Full-Stack when both strong frontend and backend skills are present
		if (
			rule.label === "Full-Stack Development" &&
			frontendCount >= 2 &&
			backendCount >= 2
		) {
			score += 5;
		}

		// Avoid picking generic "Software Engineering" if a specific specialization scored close
		if (rule.label === "Software Engineering") {
			score *= 0.65;
		}

		if (score > bestScore) {
			bestScore = score;
			bestRule = rule;
		}
	}

	if (bestRule && bestScore >= 4) {
		// If fresh graduate with only general CS degree & no strong specialized role, label clearly
		if (
			isFreshGraduate &&
			bestRule.label === "Software Engineering" &&
			/\bcomputer\s+science\b/i.test(text)
		) {
			return {
				professionalBackground: /\bstudent\b|\bpursuing\b|\bexpected\b/i.test(
					text,
				)
					? "Computer Science Student"
					: "Computer Science Graduate",
				isFreshGraduate: true,
				isNonTechBackground: false,
			};
		}

		return {
			professionalBackground: bestRule.label,
			isFreshGraduate,
			isNonTechBackground: Boolean(bestRule.isNonTech),
		};
	}

	// Education-derived fallback for fresh graduates or academic CVs
	if (details.education.length > 0) {
		const eduText = details.education.join(" ");
		if (/\bcomputer\s+science\b|\bcse\b/i.test(eduText)) {
			return {
				professionalBackground: /\bstudent\b|\bpursuing\b|\bexpected\b/i.test(
					text,
				)
					? "Computer Science Student"
					: "Computer Science Graduate",
				isFreshGraduate: true,
				isNonTechBackground: false,
			};
		}
		if (/\bsoftware\s+engineering\b/i.test(eduText)) {
			return {
				professionalBackground: "Software Engineering Graduate",
				isFreshGraduate: true,
				isNonTechBackground: false,
			};
		}
		if (
			/\bbba\b|\bmba\b|\bbusiness\b|\beconomics\b|\bfinance\b/i.test(eduText)
		) {
			return {
				professionalBackground: "Business & Finance",
				isFreshGraduate,
				isNonTechBackground: true,
			};
		}
		return {
			professionalBackground: isFreshGraduate
				? "Recent Graduate"
				: "Academic & General Background",
			isFreshGraduate,
			isNonTechBackground: skillMatches.length === 0,
		};
	}

	return {
		professionalBackground: null,
		isFreshGraduate,
		isNonTechBackground: false,
	};
}
