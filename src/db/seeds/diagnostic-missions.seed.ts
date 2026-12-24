import path from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, isNull, ne } from "drizzle-orm";
import { closeDb, getDb } from "../index.js";
import {
	type CareerTrackAssessmentAreaJson,
	careerTrackMetadataJsonSchema,
	careerTracks,
	skillNodes,
} from "../schema/career-track.js";
import {
	type QuestChallengeJson,
	type QuestMissionContentJson,
	questMissionContentJsonSchema,
	questMissions,
} from "../schema/quest-mission.js";

const DEFAULT_WRITTEN_RESPONSE_SPEC = {
	type: "text" as const,
	placeholder: "Write your answer here...",
	minWords: 20,
	maxLength: 2000,
};

const DEFAULT_INSTRUCTIONS = [
	"Work on your own, without AI or outside help.",
	"Your answers save automatically. You can exit and resume.",
	"Review your answers before you submit.",
];

export interface DiagnosticChallengeSeedDef
	extends Omit<QuestChallengeJson, "skillNodeId" | "followUpQuestions"> {
	skillSlug: string;
	areaId: string;
	topic: string;
	format: NonNullable<QuestChallengeJson["format"]>;
	followUpQuestions?: string[];
}

export interface DiagnosticTrackSeedV2Def {
	trackSlug: string;
	title: string;
	contentVersion: string;
	missionBrief: string;
	estimatedMinutes: number;
	timeLimitMinutes: number | null;
	scoringGuideRef: string;
	technicalVersion: string;
	challenges: readonly DiagnosticChallengeSeedDef[];
}

export const DIAGNOSTIC_V2_SEEDS: readonly DiagnosticTrackSeedV2Def[] = [
	{
		trackSlug: "backend-developer",
		title: "Backend Developer Skill Test",
		contentVersion: "2.0.0",
		missionBrief:
			"A baseline written assessment covering core Backend Developer fundamentals across Node.js & TypeScript, REST APIs & Express, PostgreSQL & SQL, Authentication & Security, Caching & System Design, and Git & Testing.",
		estimatedMinutes: 25,
		timeLimitMinutes: null,
		scoringGuideRef: "rkp:backend-developer:v1.0.0",
		technicalVersion: "2026.2",
		challenges: [
			{
				id: "be-q1",
				skillSlug: "nodejs-and-typescript",
				areaId: "nodejs-and-typescript",
				topic: "Input validation & strict TypeScript boundaries",
				challengeType: "conceptual",
				format: "short_explanation",
				prompt:
					"Why should a backend API validate request input at the route boundary using a runtime schema validator (such as Zod) even when the codebase is written in strict TypeScript? Give a brief concrete example.",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"TypeScript types are erased at compile time and cannot protect against malformed, missing, or unexpected runtime payloads from external HTTP clients. Runtime schema validation parses and narrows unknown input at the API boundary before business logic or database queries run, preventing runtime crashes, unexpected nulls, and mass-assignment vulnerabilities (for example, rejecting a client-supplied role field or non-UUID id with HTTP 422).",
				requiredConcepts: [
					"TypeScript types erased at runtime",
					"untrusted external HTTP input",
					"runtime schema parsing at boundary",
					"prevents malformed data or mass assignment",
				],
				commonMisconceptions: [
					"Assuming TypeScript type assertions (as Input) validate incoming JSON at runtime",
				],
				maxPoints: 11,
			},
			{
				id: "be-q2",
				skillSlug: "rest-apis-and-express",
				areaId: "rest-apis-and-express",
				topic: "HTTP status semantics & error envelopes",
				challengeType: "comparison",
				format: "conceptual_comparison",
				prompt:
					"Compare when a REST API should return HTTP 401 Unauthorized, 403 Forbidden, 409 Conflict, and 422 Unprocessable Entity, and explain why returning a stable machine-readable error code alongside a human message matters.",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"401 means the caller is unauthenticated (missing, expired, or invalid credentials/JWT). 403 means the caller is authenticated but lacks permission or fails an eligibility/ownership check. 409 signals a state conflict such as duplicate creation or locked resource mutation. 422 signals syntactically valid input that fails schema or domain validation rules. Stable UPPER_SNAKE_CASE error codes let frontend clients branch reliably without breaking when human-readable messages change.",
				requiredConcepts: [
					"401 unauthenticated",
					"403 authenticated but forbidden",
					"409 resource state conflict",
					"422 validation error",
					"stable machine-readable error codes",
				],
				commonMisconceptions: [
					"Swapping 401 and 403 or returning 200 OK with error text in the body",
				],
				maxPoints: 11,
			},
			{
				id: "be-q3",
				skillSlug: "nodejs-and-typescript",
				areaId: "nodejs-and-typescript",
				topic: "Node.js event loop & blocking work",
				challengeType: "reasoning",
				format: "technical_reasoning",
				prompt:
					"How does Node.js handle many concurrent HTTP/database requests on a single JavaScript thread, and what happens to API latency if one route runs a synchronous CPU-heavy loop? How would you handle CPU-intensive work safely?",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"Node.js delegates asynchronous network and disk I/O to the OS kernel and libuv thread pool, resuming callbacks via the event loop once I/O completes. A synchronous CPU-heavy loop blocks the single JS thread, starving all concurrent requests, health checks, and timers until it finishes. CPU-intensive work should be offloaded to worker threads, a background job queue/worker process, or an external service.",
				requiredConcepts: [
					"non-blocking async I/O via event loop and libuv",
					"synchronous CPU work blocks all concurrent requests",
					"offload to worker threads or background job queue",
				],
				commonMisconceptions: [
					"Believing Node.js spawns a new JavaScript thread per HTTP request",
				],
				maxPoints: 11,
			},
			{
				id: "be-q4",
				skillSlug: "postgresql-and-sql",
				areaId: "postgresql-and-sql",
				topic: "Composite B-Tree indexes & query plans",
				challengeType: "reasoning",
				format: "technical_reasoning",
				prompt:
					"A high-volume score_ledger table frequently executes queries filtering by enrollment_id = $1 and sorting by created_at DESC. Explain why a composite B-Tree index on (enrollment_id, created_at) outperforms (created_at, enrollment_id) for this query.",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"B-Tree indexes follow the leftmost-prefix rule. Placing the equality predicate column (enrollment_id) first narrows the index immediately to one enrollment's contiguous range, which is already ordered by created_at so PostgreSQL can scan backwards without an extra sort. Putting created_at first cannot narrow by enrollment_id efficiently and forces scanning many unrelated rows.",
				requiredConcepts: [
					"leftmost-prefix rule",
					"equality column before range or sort column",
					"avoids full scan and extra sort",
				],
				commonMisconceptions: [
					"Assuming column order in a composite B-Tree index does not affect query plans",
				],
				maxPoints: 12,
			},
			{
				id: "be-q5",
				skillSlug: "auth-and-security",
				areaId: "auth-and-security",
				topic: "Broken access control & SQL injection",
				challengeType: "code_analysis",
				format: "code_analysis",
				prompt:
					"Review the Express route handler below. Identify all security vulnerabilities present and explain the concrete fixes required.",
				code: {
					language: "typescript",
					content: `app.patch("/api/v1/profile", async (req, res) => {
  const { userId, role, email } = req.body;
  const sql = \`UPDATE users SET role = '\${role}' WHERE id = '\${userId}' AND email = '\${email}'\`;
  await pool.query(sql);
  res.json({ success: true });
});`,
				},
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"1) Missing authentication and authorization middleware: anyone can call the route. 2) Broken object-level authorization (IDOR) and privilege escalation: trusting client-supplied userId and role lets an attacker modify another user's account or grant themselves admin privileges; identity and role must come strictly from the verified session (req.user) and role must never be self-editable. 3) SQL injection: interpolating req.body values into raw SQL allows arbitrary query manipulation; use parameterized queries ($1, $2) or an ORM query builder like Drizzle alongside input schema validation.",
				requiredConcepts: [
					"missing authentication middleware",
					"IDOR from trusting client userId",
					"privilege escalation from client role",
					"SQL injection via string interpolation",
					"parameterized queries or ORM builder",
				],
				commonMisconceptions: [
					"Assuming frontend hiding or simple string escaping fixes SQL injection and IDOR",
				],
				maxPoints: 12,
			},
			{
				id: "be-q6",
				skillSlug: "rest-apis-and-express",
				areaId: "rest-apis-and-express",
				topic: "Layered architecture & centralized error handling",
				challengeType: "scenario_based",
				format: "role_scenario",
				scenario:
					"A team's Express codebase currently puts database queries, permission checks, and custom try/catch error JSON formatting directly inside route handlers, causing inconsistent error shapes and leaked stack traces.",
				prompt:
					"How would you refactor this into clean backend layers (routes, middleware, controllers, services) and centralized error handling?",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"Separate responsibilities so routes wire auth/RBAC, rate limits, and Zod request validation middleware; controllers only read validated HTTP inputs and format success envelopes; services own business rules, ownership checks, transactions, and Drizzle queries while throwing typed domain errors (e.g., AppError with statusCode and stable code). One central Express error middleware maps typed errors to the standard error envelope and catches unexpected errors safely without leaking stack traces or internal SQL details.",
				requiredConcepts: [
					"route validation and auth middleware boundary",
					"thin HTTP-only controllers",
					"business logic and DB access in services",
					"typed domain errors caught by central error middleware",
					"never leak stack traces or internal DB errors",
				],
				commonMisconceptions: [
					"Returning raw caught error.message or stack directly from controllers",
				],
				maxPoints: 11,
			},
			{
				id: "be-q7",
				skillSlug: "postgresql-and-sql",
				areaId: "postgresql-and-sql",
				topic: "ACID transactions & concurrency locking",
				challengeType: "scenario_based",
				format: "role_scenario",
				scenario:
					"When a learner submits a diagnostic assessment, the backend must lock the attempt as submitted, append multiple rows to an append-only score_ledger, and update cached readiness scores on the enrollment—while protecting against duplicate double-click submissions.",
				prompt:
					"Explain how you would use PostgreSQL transactions, conditional updates or row locks, and unique constraints to guarantee atomicity and prevent duplicate ledger entries.",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"Wrap the state transition and ledger writes in a single ACID transaction so either all steps commit or all roll back on failure. Use an atomic conditional update (WHERE id = $1 AND status = 'in_progress') or SELECT ... FOR UPDATE row lock so only one concurrent request transitions the attempt; a second concurrent request sees zero updated rows and receives 409 Conflict instead of writing duplicate ledger entries. Back it up with database unique constraints on one-per-attempt report records.",
				requiredConcepts: [
					"single ACID transaction for multi-step writes",
					"atomic conditional update or row lock (FOR UPDATE)",
					"handles double-click race safely with 409 or idempotency",
					"database unique constraints as final invariant",
				],
				commonMisconceptions: [
					"Relying only on an application-level SELECT check before INSERT/UPDATE without locking or constraints",
				],
				maxPoints: 11,
			},
			{
				id: "be-q8",
				skillSlug: "caching-and-system-design",
				areaId: "caching-and-system-design",
				topic: "Redis cache-aside & idempotent jobs",
				challengeType: "comparison",
				format: "conceptual_comparison",
				prompt:
					"Explain how the Redis cache-aside pattern handles cache misses, writes, and TTL expiration, and explain why background jobs (such as expired CV cleanup) must be idempotent.",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"In cache-aside, reads check Redis first; on a miss, the service reads PostgreSQL, stores the result in Redis with a bounded TTL, and returns it. On writes, the service updates PostgreSQL and deletes/invalidates the Redis key so stale data is not served indefinitely while TTL acts as a safety bound. Idempotent background jobs produce the same final state if retried or triggered twice (for example, safely handling already-deleted storage assets without failing or corrupting records).",
				requiredConcepts: [
					"cache-aside read miss loads from DB and populates cache",
					"write invalidation plus bounded TTL",
					"idempotency ensures safe retries without duplicate side effects",
				],
				commonMisconceptions: [
					"Caching mutable data indefinitely without TTL or invalidation",
				],
				maxPoints: 11,
			},
			{
				id: "be-q9",
				skillSlug: "git-and-testing",
				areaId: "git-and-testing",
				topic: "Versioned migrations & API verification",
				challengeType: "conceptual",
				format: "short_explanation",
				prompt:
					"Why should schema changes always go through versioned database migrations instead of manual production edits, and what negative cases should backend API tests verify beyond happy-path HTTP 200 responses?",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"Versioned migrations keep schema history reproducible, code-reviewed, and consistent across local, staging, and production databases while avoiding accidental drift or destructive changes. Beyond 200 OK happy paths, API tests should verify unauthenticated denials (401), cross-user IDOR/RBAC denials (403), invalid input rejections (422), duplicate/conflict states (409), database persistence, and ensuring secrets or private fields never leak.",
				requiredConcepts: [
					"reproducible reviewed versioned migrations",
					"prevents environment schema drift",
					"test 401/403 authorization and IDOR paths",
					"test 422 validation and 409 conflict edge cases",
				],
				commonMisconceptions: [
					"Testing only successful 200 responses or editing production tables manually",
				],
				maxPoints: 10,
			},
		],
	},
	{
		trackSlug: "frontend-developer",
		title: "Frontend Developer Skill Test",
		contentVersion: "2.0.0",
		missionBrief:
			"A baseline written assessment covering core Frontend Developer fundamentals across HTML & CSS, JavaScript, React, Next.js, TypeScript, and REST APIs & HTTP.",
		estimatedMinutes: 25,
		timeLimitMinutes: null,
		scoringGuideRef: "rkp:frontend-developer:v1.0.0",
		technicalVersion: "2026.2",
		challenges: [
			{
				id: "fe-q1",
				skillSlug: "html-and-css",
				areaId: "html-and-css",
				topic: "Semantic HTML & accessibility",
				challengeType: "conceptual",
				format: "short_explanation",
				prompt:
					"Why should interactive controls and form inputs use semantic HTML elements (<button>, <nav>, <label>) instead of clickable <div> elements? Explain the impact on keyboard users and assistive technologies.",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"Native semantic elements provide built-in focusability, keyboard activation (Enter/Space on buttons), explicit accessibility roles/states for screen readers, and proper label-to-input association without brittle manual ARIA and keydown handlers. Clickable divs exclude keyboard-only and screen-reader users unless extensively re-implemented.",
				requiredConcepts: [
					"built-in keyboard navigation and focus",
					"screen-reader semantic roles",
					"label association for forms",
					"avoid clickable div anti-pattern",
				],
				commonMisconceptions: [
					"Thinking semantic HTML only impacts visual styling or SEO",
				],
				maxPoints: 11,
			},
			{
				id: "fe-q2",
				skillSlug: "html-and-css",
				areaId: "html-and-css",
				topic: "CSS Flexbox vs CSS Grid",
				challengeType: "comparison",
				format: "conceptual_comparison",
				prompt:
					"Compare CSS Flexbox and CSS Grid for responsive layouts. When should you choose one over the other, and how can they complement each other on the same page?",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"Flexbox is one-dimensional—ideal for aligning and distributing items along a single axis (row or column), such as navbars, button groups, or card headers. CSS Grid is two-dimensional—ideal for page shells and multi-column/row card grids (such as a 3x2 skill grid) where alignment across both rows and columns matters. They complement each other well: use Grid for the outer two-dimensional layout and Flexbox inside individual cells or toolbars.",
				requiredConcepts: [
					"Flexbox is one-dimensional",
					"CSS Grid is two-dimensional",
					"concrete UI use cases for each",
					"combining Grid for page structure and Flexbox inside items",
				],
				commonMisconceptions: [
					"Treating Grid as a total replacement for Flexbox or vice versa",
				],
				maxPoints: 11,
			},
			{
				id: "fe-q3",
				skillSlug: "javascript",
				areaId: "javascript",
				topic: "Closures & JavaScript event loop",
				challengeType: "reasoning",
				format: "technical_reasoning",
				prompt:
					"Explain how a JavaScript closure works, and trace why a resolved Promise.then callback executes before setTimeout(fn, 0) in the browser event loop.",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"A closure is a function bundled with references to its lexical outer scope, retaining access to outer variables even after the outer function has returned. In the event loop, synchronous call stack execution finishes first, then the entire microtask queue (where Promise.then callbacks are scheduled) drains before the browser dequeues the next macrotask/task (such as setTimeout(..., 0)).",
				requiredConcepts: [
					"lexical scope retention after outer function returns",
					"synchronous call stack runs first",
					"microtask queue (Promises) drains before macrotask queue (setTimeout)",
				],
				commonMisconceptions: [
					"Assuming setTimeout(..., 0) runs immediately or before Promise microtasks",
				],
				maxPoints: 11,
			},
			{
				id: "fe-q4",
				skillSlug: "react",
				areaId: "react",
				topic: "useEffect dependencies & race conditions",
				challengeType: "code_analysis",
				format: "code_analysis",
				prompt:
					"Inspect the React component snippet below. Identify two bugs in how data fetching is implemented inside useEffect and explain how to fix them cleanly.",
				code: {
					language: "tsx",
					content: `function UserProfile({ userId }: { userId: string }) {
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    fetch(\`/api/v1/users/\${userId}\`)
      .then((res) => res.json())
      .then(setUser);
  }, []);

  return <div>{user?.fullName}</div>;
}`,
				},
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"1) Missing userId in the dependency array: when userId changes, the effect does not re-run and displays stale data. 2) No cleanup/cancellation (e.g., AbortController or an ignore boolean flag): if userId changes rapidly or the component unmounts, an older slower response can resolve last and overwrite newer state (race condition). Also handle HTTP error statuses (!res.ok) and loading/error states.",
				requiredConcepts: [
					"missing userId dependency causes stale data",
					"cleanup with AbortController or ignore flag",
					"prevents out-of-order response race conditions",
				],
				commonMisconceptions: [
					"Disabling eslint exhaustive-deps instead of fixing dependencies and cancellation",
				],
				maxPoints: 12,
			},
			{
				id: "fe-q5",
				skillSlug: "react",
				areaId: "react",
				topic: "State ownership & avoiding redundant effects",
				challengeType: "scenario_based",
				format: "role_scenario",
				scenario:
					"A search screen stores `tracks`, `searchQuery`, and `filteredTracks` in three separate useState hooks and uses a useEffect to copy filtered results into `filteredTracks` whenever `searchQuery` changes.",
				prompt:
					"Explain why storing derived state via useEffect causes extra renders and sync bugs, and describe the cleaner React pattern.",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"Mirroring derived data in state with useEffect triggers an unnecessary extra render pass after commit and risks temporary UI inconsistency between `searchQuery` and `filteredTracks`. Instead, keep minimal source-of-truth state (`tracks` and `searchQuery`) and compute `filteredTracks` directly during render (optionally wrapping expensive filtering in `useMemo` if needed).",
				requiredConcepts: [
					"single source of truth minimal state",
					"compute derived values during render",
					"avoids redundant double render and stale state sync bugs",
				],
				commonMisconceptions: [
					"Using useEffect as a general watcher to synchronize one piece of state with another",
				],
				maxPoints: 11,
			},
			{
				id: "fe-q6",
				skillSlug: "nextjs",
				areaId: "nextjs",
				topic: "Server Components vs Client Components",
				challengeType: "comparison",
				format: "conceptual_comparison",
				prompt:
					"In Next.js App Router, compare Server Components and Client Components ('use client'). When should a component be marked 'use client', and what happens if you mark a top-level layout with 'use client'?",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"Server Components render on the server, do not ship their component JavaScript to the browser bundle, and can directly access backend/server resources. Client Components ('use client') are required for React hooks (useState, useEffect), event handlers, and browser APIs, at the cost of client JS hydration. Marking a top-level layout as 'use client' pulls its imported subtree into the client boundary, increasing bundle size unnecessarily; keep 'use client' pushed down to interactive leaf components.",
				requiredConcepts: [
					"Server Components keep JS off client bundle",
					"Client Components needed for hooks, events, and browser APIs",
					"push 'use client' boundary down to interactive leaves",
				],
				commonMisconceptions: [
					"Wrapping the entire application root in 'use client' for convenience",
				],
				maxPoints: 11,
			},
			{
				id: "fe-q7",
				skillSlug: "typescript",
				areaId: "typescript",
				topic: "Discriminated unions & strict type narrowing",
				challengeType: "reasoning",
				format: "technical_reasoning",
				prompt:
					"Why is a TypeScript discriminated union (e.g., status: 'idle' | 'loading' | 'success' | 'error') safer for modeling async UI state than a single interface with optional fields like `{ isLoading?: boolean; data?: Report; error?: string }`?",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"A bag of optional booleans and fields allows impossible combinations (like `isLoading: true` and `error: '...'` and `data` all set simultaneously) and forces repetitive null checks or unsafe type assertions. A discriminated union keyed on a literal `status` field makes illegal states unrepresentable at compile time and allows exhaustive narrowing in switch/if checks so `data` is guaranteed present only when `status === 'success'`.",
				requiredConcepts: [
					"prevents impossible state combinations at compile time",
					"exhaustive narrowing on literal discriminant",
					"avoids unsafe type assertions (as)",
				],
				commonMisconceptions: [
					"Using `as` casts or optional flags everywhere instead of narrowing unions",
				],
				maxPoints: 12,
			},
			{
				id: "fe-q8",
				skillSlug: "rest-apis-and-http",
				areaId: "rest-apis-and-http",
				topic: "CORS preflight & credentialed browser requests",
				challengeType: "scenario_based",
				format: "role_scenario",
				scenario:
					"Your frontend at https://app.pathvani.com sends a `fetch` POST request with `Content-Type: application/json` and `credentials: 'include'` (HttpOnly session cookie) to https://api.pathvani.com, and the browser blocks it with a CORS error.",
				prompt:
					"Explain why the browser sends an OPTIONS preflight request and exactly what CORS response headers the API must return for this credentialed request to succeed.",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"Because `application/json` is not a CORS-safelisted simple content type and the request crosses origins, the browser sends an OPTIONS preflight request under the same-origin policy. Because `credentials: 'include'` is used, the server MUST return `Access-Control-Allow-Origin` set to the exact origin (`https://app.pathvani.com` — never `*`), `Access-Control-Allow-Credentials: true`, and include `POST` and `Content-Type` in `Access-Control-Allow-Methods` / `Access-Control-Allow-Headers`.",
				requiredConcepts: [
					"OPTIONS preflight triggered by cross-origin JSON POST",
					"explicit Access-Control-Allow-Origin (no wildcard * with credentials)",
					"Access-Control-Allow-Credentials: true",
					"allow Content-Type header and POST method",
				],
				commonMisconceptions: [
					"Setting Access-Control-Allow-Origin: * alongside credentials: include",
				],
				maxPoints: 11,
			},
			{
				id: "fe-q9",
				skillSlug: "javascript",
				areaId: "javascript",
				topic: "Parallel async error handling",
				challengeType: "code_analysis",
				format: "code_analysis",
				prompt:
					"A dashboard fetches three independent widgets in parallel using `Promise.all([fetchJourney(), fetchTrack(), fetchNotifications()])`. If `fetchNotifications()` rejects, what happens to the other two widgets, and how would you change the code so non-critical failures degrade gracefully?",
				responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
				referenceAnswer:
					"`Promise.all` fails fast—as soon as any single promise rejects, the entire `Promise.all` rejects and the resolved results of `fetchJourney()` and `fetchTrack()` are discarded. Using `Promise.allSettled` (or catching errors per optional request with a fallback) allows the dashboard to render the critical widgets that succeeded while showing an inline fallback/empty state for the failed non-critical widget.",
				requiredConcepts: [
					"Promise.all fails fast on first rejection",
					"Promise.allSettled inspects fulfilled and rejected results independently",
					"graceful degradation for non-critical failures",
				],
				commonMisconceptions: [
					"Assuming Promise.all returns partial results when one promise rejects",
				],
				maxPoints: 10,
			},
		],
	},
];

export async function runDiagnosticMissionsSeed(): Promise<void> {
	const db = getDb();

	for (const def of DIAGNOSTIC_V2_SEEDS) {
		const trackRows = await db
			.select({
				id: careerTracks.id,
				activePackId: careerTracks.activePackId,
				slug: careerTracks.slug,
				metadata: careerTracks.metadata,
			})
			.from(careerTracks)
			.where(eq(careerTracks.slug, def.trackSlug))
			.limit(1);

		const track = trackRows[0];
		if (!track) {
			console.warn(
				`[Seed] Career Track "${def.trackSlug}" not found. Run career-tracks.seed.ts first.`,
			);
			continue;
		}
		if (!track.activePackId) {
			console.warn(
				`[Seed] Career Track "${def.trackSlug}" has no active Role Knowledge Pack. Skipping diagnostic mission.`,
			);
			continue;
		}

		const rootSkills = await db
			.select({
				id: skillNodes.id,
				slug: skillNodes.slug,
				name: skillNodes.name,
				description: skillNodes.description,
				icon: skillNodes.icon,
				assessmentAreaKey: skillNodes.assessmentAreaKey,
			})
			.from(skillNodes)
			.where(
				and(
					eq(skillNodes.careerTrackId, track.id),
					eq(skillNodes.nodeType, "skill"),
					isNull(skillNodes.parentId),
				),
			);

		const rootSkillBySlug = new Map(
			rootSkills.map((skill) => [skill.slug, skill]),
		);

		const hasAllLegacySlugs = def.challenges.every((c) =>
			rootSkillBySlug.has(c.skillSlug),
		);
		if (!hasAllLegacySlugs) {
			console.log(
				`[Seed] Skipping legacy slug seed for "${def.trackSlug}" (track uses RKP skill slugs); will generate from active RKP skills.`,
			);
			continue;
		}

		const resolvedChallenges: QuestChallengeJson[] = def.challenges.map(
			(challengeDef) => {
				const rootSkill = rootSkillBySlug.get(challengeDef.skillSlug);
				if (!rootSkill) {
					throw new Error(
						`Diagnostic challenge "${challengeDef.id}" references unknown root skill slug "${challengeDef.skillSlug}" on "${def.trackSlug}".`,
					);
				}

				const { skillSlug: _skillSlug, ...rest } = challengeDef;
				return {
					...rest,
					skillNodeId: rootSkill.id,
					followUpQuestions: challengeDef.followUpQuestions ?? [],
				};
			},
		);

		const parsedTrackMeta = careerTrackMetadataJsonSchema.parse(
			track.metadata ?? {},
		);
		const assessmentAreas: CareerTrackAssessmentAreaJson[] =
			parsedTrackMeta.assessmentAreas &&
			parsedTrackMeta.assessmentAreas.length > 0
				? parsedTrackMeta.assessmentAreas.map((area) => ({
						...area,
						skillNodeId:
							area.skillNodeId ?? rootSkillBySlug.get(area.id)?.id ?? undefined,
					}))
				: rootSkills.slice(0, 6).map((skill) => ({
						id: skill.assessmentAreaKey ?? skill.slug,
						skillNodeId: skill.id,
						title: skill.name,
						description: skill.description ?? `Core concepts in ${skill.name}.`,
						icon: skill.icon ?? "code",
					}));

		const questionFormats = Array.from(
			new Set(
				resolvedChallenges
					.map((c) => c.format)
					.filter((fmt): fmt is NonNullable<QuestChallengeJson["format"]> =>
						Boolean(fmt),
					),
			),
		);

		const content: QuestMissionContentJson =
			questMissionContentJsonSchema.parse({
				missionBrief: def.missionBrief,
				estimatedMinutes: def.estimatedMinutes,
				timeLimitMinutes: def.timeLimitMinutes,
				instructions: [...DEFAULT_INSTRUCTIONS],
				questionFormats,
				assessmentAreas,
				challenges: resolvedChallenges,
				scoringGuideRef: def.scoringGuideRef,
				technicalVersion: def.technicalVersion,
			});

		// Safely archive legacy v1.0.0 diagnostic missions without deleting rows (preserves FK integrity)
		const archivedLegacy = await db
			.update(questMissions)
			.set({ reviewStatus: "archived" })
			.where(
				and(
					eq(questMissions.careerTrackId, track.id),
					eq(questMissions.missionType, "diagnostic"),
					eq(questMissions.contentVersion, "1.0.0"),
					ne(questMissions.reviewStatus, "archived"),
				),
			)
			.returning({ id: questMissions.id });

		if (archivedLegacy.length > 0) {
			console.log(
				`[Seed] Archived ${archivedLegacy.length} legacy v1.0.0 diagnostic mission(s) for "${def.trackSlug}".`,
			);
		}

		// Idempotent check for v2.0.0 diagnostic mission on active pack
		const existingV2 = await db
			.select({ id: questMissions.id })
			.from(questMissions)
			.where(
				and(
					eq(questMissions.careerTrackId, track.id),
					eq(questMissions.packId, track.activePackId),
					eq(questMissions.missionType, "diagnostic"),
					eq(questMissions.contentVersion, def.contentVersion),
				),
			)
			.limit(1);

		if (existingV2[0]) {
			console.log(
				`[Seed] Diagnostic mission v${def.contentVersion} already exists for "${def.trackSlug}" (${existingV2[0].id}).`,
			);
			continue;
		}

		const inserted = await db
			.insert(questMissions)
			.values({
				careerTrackId: track.id,
				packId: track.activePackId,
				skillNodeId: null,
				batchId: null,
				missionType: "diagnostic",
				difficulty: "intermediate",
				title: def.title,
				questDate: null,
				contentVersion: def.contentVersion,
				reviewStatus: "approved",
				maxPoints: "100.00",
				maxXp: 0,
				content,
			})
			.returning({ id: questMissions.id });

		const created = inserted[0];
		if (!created) {
			throw new Error(
				`Failed to seed v${def.contentVersion} diagnostic mission for "${def.trackSlug}".`,
			);
		}

		console.log(
			`[Seed] Created approved v${def.contentVersion} diagnostic mission for "${def.trackSlug}" (${created.id}).`,
		);
	}

	await seedRkpTrackDiagnostics();
}

async function seedRkpTrackDiagnostics(): Promise<void> {
	const db = getDb();
	const activeTracks = await db
		.select({
			id: careerTracks.id,
			slug: careerTracks.slug,
			name: careerTracks.name,
			activePackId: careerTracks.activePackId,
			metadata: careerTracks.metadata,
		})
		.from(careerTracks)
		.where(eq(careerTracks.isActive, true));

	for (const track of activeTracks) {
		if (!track.activePackId) {
			continue;
		}

		const existing = await db
			.select({ id: questMissions.id })
			.from(questMissions)
			.where(
				and(
					eq(questMissions.careerTrackId, track.id),
					eq(questMissions.packId, track.activePackId),
					eq(questMissions.missionType, "diagnostic"),
					eq(questMissions.reviewStatus, "approved"),
				),
			)
			.limit(1);

		if (existing[0]) {
			continue;
		}

		const rootSkills = await db
			.select({
				id: skillNodes.id,
				slug: skillNodes.slug,
				name: skillNodes.name,
				description: skillNodes.description,
				icon: skillNodes.icon,
				assessmentAreaKey: skillNodes.assessmentAreaKey,
				sortOrder: skillNodes.sortOrder,
			})
			.from(skillNodes)
			.where(
				and(
					eq(skillNodes.careerTrackId, track.id),
					eq(skillNodes.nodeType, "skill"),
					isNull(skillNodes.parentId),
				),
			);

		if (rootSkills.length === 0) {
			console.warn(
				`[Seed] Skipping "${track.slug}": no root skill nodes found.`,
			);
			continue;
		}

		const sortedSkills = [...rootSkills].sort(
			(a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
		);
		const rootSkillByKey = new Map<string, (typeof sortedSkills)[number]>();
		for (const s of sortedSkills) {
			rootSkillByKey.set(s.slug.toLowerCase(), s);
			if (s.assessmentAreaKey) {
				rootSkillByKey.set(s.assessmentAreaKey.toLowerCase(), s);
			}
		}

		const parsedTrackMeta = careerTrackMetadataJsonSchema.parse(
			track.metadata ?? {},
		);
		const assessmentAreas: CareerTrackAssessmentAreaJson[] =
			parsedTrackMeta.assessmentAreas &&
			parsedTrackMeta.assessmentAreas.length > 0
				? parsedTrackMeta.assessmentAreas.map((area) => ({
						...area,
						skillNodeId:
							area.skillNodeId ??
							rootSkillByKey.get(area.id.toLowerCase())?.id ??
							undefined,
					}))
				: sortedSkills.slice(0, 6).map((skill) => ({
						id: skill.assessmentAreaKey ?? skill.slug,
						skillNodeId: skill.id,
						title: skill.name,
						description: skill.description ?? `Core concepts in ${skill.name}.`,
						icon: skill.icon ?? "code",
					}));

		const configuredAreaBySkillId = new Map<string, string>();
		const configuredAreaByKey = new Map<string, string>();
		for (const area of assessmentAreas) {
			configuredAreaByKey.set(area.id.toLowerCase(), area.id);
			if (area.skillNodeId && !configuredAreaBySkillId.has(area.skillNodeId)) {
				configuredAreaBySkillId.set(area.skillNodeId, area.id);
			}
		}

		// Select skills covered by the track's configured assessment areas so every
		// seeded diagnostic question maps cleanly to a valid root skill and area.
		const areaMappedSkills = sortedSkills.filter(
			(skill) =>
				configuredAreaBySkillId.has(skill.id) ||
				configuredAreaByKey.has(
					(skill.assessmentAreaKey ?? skill.slug).toLowerCase(),
				),
		);
		const candidateSkills =
			areaMappedSkills.length > 0 ? areaMappedSkills : sortedSkills;
		const targetCount = Math.min(8, Math.max(candidateSkills.length, 1));
		const selectedSkills: (typeof candidateSkills)[number][] = [];
		for (let idx = 0; idx < targetCount; idx += 1) {
			const skill = candidateSkills[idx % candidateSkills.length];
			if (skill) {
				selectedSkills.push(skill);
			}
		}
		const pointWeights = [10, 12, 13, 13, 13, 13, 13, 13];
		const challenges: QuestChallengeJson[] = selectedSkills.map(
			(skill, idx) => {
				const rawAreaKey = (
					skill.assessmentAreaKey ?? skill.slug
				).toLowerCase();
				const areaId =
					configuredAreaBySkillId.get(skill.id) ??
					configuredAreaByKey.get(rawAreaKey) ??
					assessmentAreas[idx % assessmentAreas.length]?.id ??
					skill.assessmentAreaKey ??
					skill.slug;
				const qNum = idx + 1;
				const maxPoints =
					idx < pointWeights.length ? (pointWeights[idx] ?? 12) : 12;
				const focus =
					skill.description?.trim() ||
					`core principles, trade-offs, and practical application of ${skill.name}`;

				if (idx === 0) {
					const correctOption = `Verify scope, definitions, and edge cases in ${skill.name} before finalizing outputs`;
					return {
						id: `${track.slug}-q${qNum}`,
						skillNodeId: skill.id,
						areaId,
						topic: skill.name,
						challengeType: "mcq",
						format: "multiple_choice",
						prompt: `As a junior ${track.name} working on ${skill.name}, which practice best ensures reliable, reviewable results?`,
						options: [
							correctOption,
							"Skip validation checks when initial sample outputs look plausible",
							"Hardcode assumptions without documenting scope or edge cases",
							"Rely solely on ad-hoc manual inspection after delivery",
						],
						responseSpec: { type: "single_choice" },
						referenceAnswer: correctOption,
						requiredConcepts: [
							`verification and scope clarity in ${skill.name}`,
							"reproducible and reviewable outputs",
						],
						commonMisconceptions: [
							"Skipping validation when sample outputs look plausible",
						],
						followUpQuestions: [],
						maxPoints,
					};
				}

				if (idx % 3 === 1) {
					return {
						id: `${track.slug}-q${qNum}`,
						skillNodeId: skill.id,
						areaId,
						topic: skill.name,
						challengeType: "conceptual",
						format: "short_explanation",
						prompt: `Explain the core purpose of ${skill.name} for a ${track.name} (${focus}), and describe one common mistake that undermines quality.`,
						responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
						referenceAnswer: `In ${track.name} work, ${skill.name} focuses on ${focus}. A common mistake is skipping explicit checks or documentation, which leads to silent errors, inconsistent results, and rework during review.`,
						requiredConcepts: [
							skill.name,
							"practical purpose in role workflow",
							"common failure mode or pitfall",
						],
						commonMisconceptions: [
							`Treating ${skill.name} as isolated syntax rather than end-to-end reliability`,
						],
						followUpQuestions: [],
						maxPoints,
					};
				}

				if (idx % 3 === 2) {
					return {
						id: `${track.slug}-q${qNum}`,
						skillNodeId: skill.id,
						areaId,
						topic: skill.name,
						challengeType: "comparison",
						format: "conceptual_comparison",
						prompt: `When applying ${skill.name} in a ${track.name} project, how do you balance speed of delivery with accuracy and maintainability? Give a concrete example.`,
						responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
						referenceAnswer: `Effective ${track.name} practitioners establish a minimal baseline check first, validate assumptions on representative data or cases, and document trade-offs clearly so the solution remains accurate and maintainable as requirements evolve.`,
						requiredConcepts: [
							"trade-off between speed and correctness",
							"validation on representative cases",
							"maintainability and clear documentation",
						],
						commonMisconceptions: [
							"Optimizing prematurely or skipping baseline validation",
						],
						followUpQuestions: [],
						maxPoints,
					};
				}

				return {
					id: `${track.slug}-q${qNum}`,
					skillNodeId: skill.id,
					areaId,
					topic: skill.name,
					challengeType: "scenario_based",
					format: "role_scenario",
					prompt: `Scenario: You are assigned a ${track.name} task involving ${skill.name} (${focus}), and stakeholders report unexpected discrepancies in the initial output. Walk through how you would diagnose the root cause and verify the fix.`,
					responseSpec: DEFAULT_WRITTEN_RESPONSE_SPEC,
					referenceAnswer: `Reproduce the discrepancy on a controlled input, isolate each stage of the ${skill.name} workflow, inspect boundary/null/edge cases, apply a targeted fix, and add a repeatable verification check before sign-off.`,
					requiredConcepts: [
						"reproduce and isolate the discrepancy",
						"inspect edge cases and assumptions",
						"verify fix with repeatable checks",
					],
					commonMisconceptions: [
						"Patching symptoms without verifying the root cause",
					],
					followUpQuestions: [],
					maxPoints,
				};
			},
		);

		const questionFormats = Array.from(
			new Set(
				challenges
					.map((c) => c.format)
					.filter((fmt): fmt is NonNullable<QuestChallengeJson["format"]> =>
						Boolean(fmt),
					),
			),
		);

		const topSkillNames = selectedSkills
			.slice(0, 5)
			.map((s) => s.name)
			.join(", ");

		const content: QuestMissionContentJson =
			questMissionContentJsonSchema.parse({
				missionBrief: `A baseline written assessment covering core ${track.name} fundamentals across ${topSkillNames}.`,
				estimatedMinutes: 25,
				timeLimitMinutes: null,
				instructions: [...DEFAULT_INSTRUCTIONS],
				questionFormats,
				assessmentAreas,
				challenges,
				scoringGuideRef: `rkp:${track.slug}:v1.0.0`,
				technicalVersion: "2026.2",
			});

		const inserted = await db
			.insert(questMissions)
			.values({
				careerTrackId: track.id,
				packId: track.activePackId,
				skillNodeId: null,
				batchId: null,
				missionType: "diagnostic",
				difficulty: "intermediate",
				title: `${track.name} Skill Test`,
				questDate: null,
				contentVersion: "2.0.0",
				reviewStatus: "approved",
				maxPoints: "100.00",
				maxXp: 0,
				content,
			})
			.returning({ id: questMissions.id });

		const created = inserted[0];
		if (!created) {
			throw new Error(
				`Failed to seed RKP diagnostic mission for "${track.slug}".`,
			);
		}
		console.log(
			`[Seed] Created approved v2.0.0 RKP diagnostic mission for "${track.slug}" (${created.id}).`,
		);
	}
}

const isDirectExecution =
	process.argv[1] !== undefined &&
	path.resolve(process.argv[1]) ===
		path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
	runDiagnosticMissionsSeed()
		.then(() => {
			console.log("[Seed] Diagnostic missions seed completed.");
		})
		.catch((error) => {
			console.error(
				"[Seed] Diagnostic missions seed failed:",
				error instanceof Error ? error.message : error,
			);
			process.exitCode = 1;
		})
		.finally(async () => {
			await closeDb();
		});
}
