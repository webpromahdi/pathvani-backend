import { and, eq, isNull } from "drizzle-orm";
import { closeDb, getDb } from "../index.js";
import { careerTracks, skillNodes } from "../schema/career-track.js";
import {
	type QuestMissionContentJson,
	questMissionContentJsonSchema,
	questMissions,
} from "../schema/quest-mission.js";

interface DiagnosticTrackSeedDef {
	trackSlug: string;
	title: string;
	contentVersion: string;
	content: QuestMissionContentJson;
}

const DIAGNOSTIC_SEEDS: readonly DiagnosticTrackSeedDef[] = [
	{
		trackSlug: "frontend-developer",
		title: "Frontend Developer — Initial Skills Diagnostic",
		contentVersion: "1.0.0",
		content: {
			missionBrief:
				"Complete this baseline diagnostic assessment covering HTML/CSS, JavaScript, React, Next.js, TypeScript, REST APIs, and Git. Your answers seed your initial Skill Map and generate an AI Skill-Gap Report.",
			challenges: [
				{
					id: "diag:html-and-css",
					challengeType: "conceptual",
					prompt:
						"Why should interactive navigation and form controls use semantic HTML elements (<button>, <nav>, <label>) instead of clickable <div> elements, and how does CSS Flexbox differ from CSS Grid for responsive layouts?",
					referenceAnswer:
						"Semantic elements provide built-in keyboard navigation, focus handling, and screen-reader roles without fragile manual ARIA/key handlers. Flexbox is one-dimensional (row or column alignment), whereas CSS Grid is two-dimensional (simultaneous rows and columns).",
					requiredConcepts: [
						"semantic HTML accessibility",
						"keyboard navigation",
						"Flexbox one-dimensional",
						"CSS Grid two-dimensional",
					],
					commonMisconceptions: [
						"Thinking semantic tags only affect styling",
						"Using div with onClick as equivalent to button",
					],
					followUpQuestions: [],
					maxPoints: 15,
				},
				{
					id: "diag:javascript",
					challengeType: "reasoning",
					prompt:
						"Explain how JavaScript closures work and describe the execution order between the call stack, microtask queue (Promises), and macrotask queue (setTimeout) in the event loop.",
					referenceAnswer:
						"A closure retains access to variables from its lexical outer scope even after the outer function has returned. In the event loop, synchronous call stack code runs first, then all queued microtasks (such as Promise.then callbacks) drain completely before the next macrotask (such as setTimeout) runs.",
					requiredConcepts: [
						"lexical scope",
						"closure retention",
						"microtask queue before macrotask",
						"call stack",
					],
					commonMisconceptions: [
						"Assuming setTimeout(..., 0) runs before resolved Promises",
					],
					followUpQuestions: [],
					maxPoints: 20,
				},
				{
					id: "diag:react",
					challengeType: "debugging",
					prompt:
						"A React component fetches user details inside useEffect(() => { fetchUser(userId).then(setUser); }, []). Identify two bugs in this implementation and explain how to fix them.",
					referenceAnswer:
						"First, userId is missing from the dependency array, causing stale data when userId changes. Second, there is no cleanup/cancellation (e.g., AbortController or ignore flag), which can cause race conditions or state updates from out-of-order responses when userId changes quickly or the component unmounts.",
					requiredConcepts: [
						"missing dependency userId",
						"stale closure or outdated fetch",
						"cleanup function or AbortController",
						"race condition prevention",
					],
					commonMisconceptions: [
						"Suppressing exhaustive-deps instead of adding userId",
					],
					followUpQuestions: [],
					maxPoints: 20,
				},
				{
					id: "diag:nextjs",
					challengeType: "comparison",
					prompt:
						"In Next.js App Router, when should you keep a component as a Server Component versus marking it with 'use client', and what are the trade-offs?",
					referenceAnswer:
						"Server Components stay on the server, shrink client JavaScript bundle size, and can directly access backend data/secrets. Client Components ('use client') are needed for browser APIs, React state, effects, and interactive event handlers, at the cost of shipping component JS for hydration.",
					requiredConcepts: [
						"Server Components reduce client bundle",
						"Client Components for state and event handlers",
						"hydration trade-off",
					],
					commonMisconceptions: [
						"Marking the entire application root with 'use client'",
					],
					followUpQuestions: [],
					maxPoints: 12,
				},
				{
					id: "diag:typescript",
					challengeType: "mcq",
					prompt:
						"Which TypeScript pattern is safest for modeling an async UI state that can be idle, loading, loaded with data, or failed with an error message?",
					options: [
						"A) Single interface with all optional fields and type assertions (as)",
						"B) Discriminated union keyed by a literal status field (e.g. 'idle' | 'loading' | 'success' | 'error')",
						"C) Record<string, any> for flexible runtime mutation",
						"D) Separate unrelated boolean flags without narrowing",
					],
					referenceAnswer:
						"B) A discriminated union keyed by a literal status field eliminates impossible state combinations at compile time and enables exhaustive type narrowing without unsafe casts.",
					requiredConcepts: [
						"discriminated union",
						"type narrowing",
						"avoid impossible states",
					],
					commonMisconceptions: [
						"Using optional booleans that allow loading and error simultaneously",
					],
					followUpQuestions: [],
					maxPoints: 12,
				},
				{
					id: "diag:rest-apis-and-http",
					challengeType: "scenario_based",
					prompt:
						"A browser SPA at https://app.example.com sends a credentialed POST request with JSON to https://api.example.com and fails with a CORS error. Explain why the browser triggers a preflight request and what server headers are required.",
					referenceAnswer:
						"A cross-origin JSON POST triggers an OPTIONS preflight under the browser same-origin policy. The API must respond with Access-Control-Allow-Origin set to the explicit origin (not '*' when credentials are included), Access-Control-Allow-Credentials: true, and allowed methods/headers including Content-Type.",
					requiredConcepts: [
						"OPTIONS preflight",
						"explicit Access-Control-Allow-Origin",
						"Access-Control-Allow-Credentials",
						"cannot use wildcard with credentials",
					],
					commonMisconceptions: [
						"Setting Access-Control-Allow-Origin: * alongside credentials: include",
					],
					followUpQuestions: [],
					maxPoints: 11,
				},
				{
					id: "diag:git-and-github",
					challengeType: "comparison",
					prompt:
						"Explain the practical difference between git merge and git rebase when updating a feature branch with the latest main branch, and when you should avoid rebasing.",
					referenceAnswer:
						"git merge preserves full branch history by creating a merge commit, while git rebase replays your feature commits on top of the latest main for a linear history. Avoid rebasing commits already pushed to a shared branch because rewriting commit hashes forces history divergence for collaborators.",
					requiredConcepts: [
						"merge preserves history with merge commit",
						"rebase rewrites commits linearly",
						"never rebase shared public branches",
					],
					commonMisconceptions: [
						"Force-pushing rebased commits onto shared main branches",
					],
					followUpQuestions: [],
					maxPoints: 10,
				},
			],
			scoringGuideRef: "rkp:frontend-developer:v1.0.0",
			technicalVersion: "2026.1",
		},
	},
	{
		trackSlug: "backend-developer",
		title: "Backend Developer — Initial Skills Diagnostic",
		contentVersion: "1.0.0",
		content: {
			missionBrief:
				"Complete this baseline diagnostic assessment covering Node.js/TypeScript, REST APIs & Express, PostgreSQL/SQL, Authentication & Security, Caching & System Design, and Git/Testing. Your answers seed your initial Skill Map and generate an AI Skill-Gap Report.",
			challenges: [
				{
					id: "diag:nodejs-and-typescript",
					challengeType: "conceptual",
					prompt:
						"How does Node.js handle thousands of concurrent I/O requests on a single JavaScript thread, and what happens if a route handler executes a heavy synchronous CPU loop?",
					referenceAnswer:
						"Node.js offloads asynchronous network and file I/O to the OS kernel and libuv thread pool, resuming callbacks via the event loop when operations complete. A synchronous CPU-bound loop blocks the event loop, starving all other incoming requests and timers until the loop finishes.",
					requiredConcepts: [
						"non-blocking I/O",
						"event loop and libuv",
						"CPU-bound task blocks main thread",
					],
					commonMisconceptions: [
						"Thinking Node.js spawns a new JS thread per HTTP request",
					],
					followUpQuestions: [],
					maxPoints: 18,
				},
				{
					id: "diag:rest-apis-and-express",
					challengeType: "mcq",
					prompt:
						"Which combination of HTTP status codes best matches: (1) missing/invalid JWT, (2) valid JWT but accessing another learner's private enrollment, and (3) invalid request body schema?",
					options: [
						"A) 400, 404, 500",
						"B) 401 Unauthorized, 403 Forbidden, 422 Unprocessable Entity (or 400 Bad Request)",
						"C) 403 Forbidden, 401 Unauthorized, 409 Conflict",
						"D) 200 OK with error text in body for all three",
					],
					referenceAnswer:
						"B) 401 indicates missing or invalid authentication, 403 indicates authenticated identity lacking authorization/ownership, and 422 (or 400) indicates request validation failure.",
					requiredConcepts: [
						"401 unauthenticated",
						"403 forbidden ownership/RBAC",
						"422 or 400 validation error",
					],
					commonMisconceptions: [
						"Swapping 401 and 403 or returning 200 for errors",
					],
					followUpQuestions: [],
					maxPoints: 17,
				},
				{
					id: "diag:postgresql-and-sql",
					challengeType: "scenario_based",
					prompt:
						"An enrollments table has millions of rows and frequently filters by (user_id, career_track_id) and orders ledger rows by (enrollment_id, created_at DESC). Explain how a composite B-Tree index helps, why column order matters, and why ACID transactions matter for multi-step score updates.",
					referenceAnswer:
						"A composite B-Tree index supports leftmost-prefix lookups and avoids full table scans; putting the equality column (enrollment_id) before the range/sort column (created_at) enables efficient index scans. ACID transactions ensure multi-step writes (such as ledger insert + cache update + audit log) succeed atomically or roll back together without partial corruption.",
					requiredConcepts: [
						"composite B-Tree index",
						"leftmost prefix column order",
						"ACID atomicity and consistency",
					],
					commonMisconceptions: [
						"Assuming composite index order does not affect query plans",
					],
					followUpQuestions: [],
					maxPoints: 22,
				},
				{
					id: "diag:auth-and-security",
					challengeType: "debugging",
					prompt:
						"A backend endpoint updates a user's profile using req.body.userId and req.body.role without checking req.user, and builds a SQL query by concatenating req.query.email into a raw string. Identify the vulnerabilities and how to fix them.",
					referenceAnswer:
						"Trusting client-supplied userId and role causes IDOR (broken object-level authorization) and privilege escalation — always derive identity and role from the verified JWT session. Raw string concatenation causes SQL injection — always use parameterized queries or ORM query builders like Drizzle.",
					requiredConcepts: [
						"IDOR / broken access control",
						"privilege escalation from client role",
						"SQL injection via concatenation",
						"parameterized queries and session-derived identity",
					],
					commonMisconceptions: [
						"Relying on frontend UI hiding to enforce authorization",
					],
					followUpQuestions: [],
					maxPoints: 18,
				},
				{
					id: "diag:caching-and-system-design",
					challengeType: "comparison",
					prompt:
						"Explain the cache-aside pattern with Redis, how TTL and explicit invalidation prevent stale reads, and why scheduled background jobs should be designed to be idempotent.",
					referenceAnswer:
						"In cache-aside, reads check Redis first and populate it on a cache miss from PostgreSQL; writes update PostgreSQL and invalidate/delete the cached key while TTL bounds worst-case staleness. Idempotent background jobs ensure retries or duplicate triggers do not create duplicate ledger entries, charges, or notifications.",
					requiredConcepts: [
						"cache-aside read miss populate",
						"TTL and write invalidation",
						"idempotency prevents duplicate side effects",
					],
					commonMisconceptions: [
						"Caching mutable data without TTL or invalidation",
					],
					followUpQuestions: [],
					maxPoints: 15,
				},
				{
					id: "diag:git-and-testing",
					challengeType: "reasoning",
					prompt:
						"Why should database schema changes use versioned migrations rather than ad-hoc manual edits in production, and what should an end-to-end API verification test assert beyond HTTP 200?",
					referenceAnswer:
						"Versioned migrations make schema evolution reproducible, reviewable, and consistent across dev, staging, and production environments. E2E API tests should verify authentication/RBAC denials (401/403), validation errors (422), idempotency/conflict handling (409), persistence in DB, and absence of sensitive data leaks.",
					requiredConcepts: [
						"reproducible versioned migrations",
						"test negative auth and validation paths",
						"verify database state and response contracts",
					],
					commonMisconceptions: ["Only testing happy-path HTTP 200 responses"],
					followUpQuestions: [],
					maxPoints: 10,
				},
			],
			scoringGuideRef: "rkp:backend-developer:v1.0.0",
			technicalVersion: "2026.1",
		},
	},
];

export async function runDiagnosticMissionsSeed(): Promise<void> {
	const db = getDb();

	for (const def of DIAGNOSTIC_SEEDS) {
		const trackRows = await db
			.select({
				id: careerTracks.id,
				activePackId: careerTracks.activePackId,
				slug: careerTracks.slug,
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

		// Verify all diag:<slug> challenges align with root skill nodes on the track
		const rootSkills = await db
			.select({ id: skillNodes.id, slug: skillNodes.slug })
			.from(skillNodes)
			.where(
				and(
					eq(skillNodes.careerTrackId, track.id),
					eq(skillNodes.nodeType, "skill"),
					isNull(skillNodes.parentId),
				),
			);
		const rootSlugs = new Set(rootSkills.map((s) => s.slug));
		for (const challenge of def.content.challenges) {
			const slug = challenge.id.replace(/^diag:/, "");
			if (!rootSlugs.has(slug)) {
				throw new Error(
					`Diagnostic challenge "${challenge.id}" does not match any root skill slug on "${def.trackSlug}".`,
				);
			}
		}

		const validatedContent = questMissionContentJsonSchema.parse(def.content);

		const existing = await db
			.select({ id: questMissions.id })
			.from(questMissions)
			.where(
				and(
					eq(questMissions.careerTrackId, track.id),
					eq(questMissions.missionType, "diagnostic"),
					eq(questMissions.reviewStatus, "approved"),
				),
			)
			.limit(1);

		if (existing[0]) {
			console.log(
				`[Seed] Approved diagnostic mission already exists for "${def.trackSlug}" (${existing[0].id}).`,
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
				content: validatedContent,
			})
			.returning({ id: questMissions.id });

		const created = inserted[0];
		if (!created) {
			throw new Error(
				`Failed to seed diagnostic mission for "${def.trackSlug}".`,
			);
		}

		console.log(
			`[Seed] Created approved diagnostic mission for "${def.trackSlug}" (${created.id}).`,
		);
	}
}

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
