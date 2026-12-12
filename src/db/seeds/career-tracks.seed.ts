import { and, eq, isNull } from "drizzle-orm";
import { closeDb, getDb } from "../index.js";
import { users } from "../schema/auth.js";
import {
	careerTracks,
	type PackProvenanceJson,
	roleKnowledgePacks,
	type ScoringGuideJson,
	skillNodes,
} from "../schema/career-track.js";

interface SeedConceptDef {
	slug: string;
	name: string;
	description: string;
}

interface SeedTopicDef {
	slug: string;
	name: string;
	description: string;
	isCheckpointRequired: boolean;
	concepts: SeedConceptDef[];
}

interface SeedSkillDef {
	slug: string;
	name: string;
	description: string;
	weight: number;
	isMustHave: boolean;
	topics: SeedTopicDef[];
}

interface SeedTrackDef {
	slug: string;
	name: string;
	category: string;
	description: string;
	packVersion: string;
	ragIndexRef: string;
	scoringGuide: ScoringGuideJson;
	provenance: PackProvenanceJson;
	skills: SeedSkillDef[];
}

const STANDARD_SCORING_LEVELS: ScoringGuideJson["levels"] = [
	{
		level: 1,
		label: "Insufficient",
		normalizedScore: 0,
		description:
			"Major conceptual errors, missing fundamental understanding, or unable to explain core principles.",
	},
	{
		level: 2,
		label: "Developing",
		normalizedScore: 33.33,
		description:
			"Partial recall of terminology with noticeable gaps in reasoning, edge cases, or practical application.",
	},
	{
		level: 3,
		label: "Proficient",
		normalizedScore: 66.67,
		description:
			"Accurate explanation of core concepts and sound practical reasoning with minor omissions.",
	},
	{
		level: 4,
		label: "Advanced",
		normalizedScore: 100,
		description:
			"Clear, thorough, accurate technical reasoning covering trade-offs, edge cases, and production-ready judgment.",
	},
];

const SEED_TRACKS: readonly SeedTrackDef[] = [
	{
		slug: "frontend-developer",
		name: "Frontend Developer",
		category: "Software Engineering",
		description:
			"Prepare for modern Frontend Developer interviews covering HTML, CSS, JavaScript, React, Next.js, TypeScript, REST APIs, and Git.",
		packVersion: "1.0.0",
		ragIndexRef: "rkp:frontend-developer:v1.0.0",
		scoringGuide: {
			levels: STANDARD_SCORING_LEVELS,
			criteria: [
				{
					key: "technical_accuracy",
					name: "Technical Accuracy",
					weight: 0.35,
					observableBehaviors: [
						"Accurately describes browser, JavaScript, and React behavior",
						"Identifies common bugs such as stale closures or missing dependencies",
					],
				},
				{
					key: "conceptual_understanding",
					name: "Conceptual Understanding",
					weight: 0.25,
					observableBehaviors: [
						"Explains why a pattern or hook is used rather than reciting syntax",
						"Differentiates related concepts such as props vs state or SSR vs CSR",
					],
				},
				{
					key: "practical_reasoning",
					name: "Practical Reasoning & Problem Solving",
					weight: 0.25,
					observableBehaviors: [
						"Selects appropriate rendering, state, and layout strategies for realistic UI requirements",
						"Considers accessibility, performance, and error states",
					],
				},
				{
					key: "communication_clarity",
					name: "Communication Clarity",
					weight: 0.15,
					observableBehaviors: [
						"Structures explanations logically and responds clearly to follow-up questions",
					],
				},
			],
			feedbackRequirements: [
				"Identify one concrete technical strength",
				"Identify one actionable improvement point",
				"Reference missed must-have concepts clearly",
			],
		},
		provenance: [
			{
				sourceUrl: "https://developer.mozilla.org/en-US/docs/Web",
				publisher: "MDN Web Docs",
				sourceType: "official_documentation",
				verificationStatus: "verified",
				lastReviewedAt: "2026-01-15T00:00:00.000Z",
			},
			{
				sourceUrl: "https://react.dev/learn",
				publisher: "React Documentation",
				sourceType: "official_documentation",
				verificationStatus: "verified",
				lastReviewedAt: "2026-01-15T00:00:00.000Z",
			},
			{
				sourceUrl: "https://nextjs.org/docs",
				publisher: "Next.js Documentation",
				sourceType: "official_documentation",
				verificationStatus: "verified",
				lastReviewedAt: "2026-01-15T00:00:00.000Z",
			},
			{
				sourceUrl: "https://www.typescriptlang.org/docs/handbook/intro.html",
				publisher: "TypeScript Handbook",
				sourceType: "official_documentation",
				verificationStatus: "verified",
				lastReviewedAt: "2026-01-15T00:00:00.000Z",
			},
		],
		skills: [
			{
				slug: "html-and-css",
				name: "HTML and CSS",
				description:
					"Semantic markup, web accessibility, box model, responsive layouts, and modern CSS.",
				weight: 15,
				isMustHave: true,
				topics: [
					{
						slug: "semantic-html-and-accessibility",
						name: "Semantic HTML and Accessibility",
						description:
							"Document structure, landmark elements, forms, ARIA fundamentals, and keyboard navigation.",
						isCheckpointRequired: true,
						concepts: [
							{
								slug: "semantic-elements",
								name: "Semantic HTML Elements",
								description:
									"Choosing header, nav, main, article, section, and button meaningfully over generic divs.",
							},
							{
								slug: "accessibility-basics",
								name: "Web Accessibility (a11y) Fundamentals",
								description:
									"Accessible labels, focus management, semantic roles, and contrast requirements.",
							},
						],
					},
					{
						slug: "modern-css-layout",
						name: "Modern CSS Layout",
						description:
							"Box model, specificity, Flexbox, CSS Grid, and responsive design.",
						isCheckpointRequired: false,
						concepts: [
							{
								slug: "box-model-and-specificity",
								name: "Box Model and CSS Specificity",
								description:
									"Understanding content, padding, border, margin, cascade order, and selector specificity.",
							},
							{
								slug: "flexbox-and-grid",
								name: "Flexbox and CSS Grid",
								description:
									"Building one-dimensional and two-dimensional responsive layouts cleanly.",
							},
						],
					},
				],
			},
			{
				slug: "javascript",
				name: "JavaScript",
				description:
					"Core JavaScript mechanics, scope, closures, prototypes, and asynchronous programming.",
				weight: 25,
				isMustHave: true,
				topics: [
					{
						slug: "core-fundamentals-and-closures",
						name: "Core Fundamentals and Closures",
						description:
							"Variables, data types, execution context, lexical scope, hoisting, and closures.",
						isCheckpointRequired: true,
						concepts: [
							{
								slug: "variables-and-data-types",
								name: "Variables and Data Types",
								description:
									"Primitives vs references, var/let/const scoping, and type coercion pitfalls.",
							},
							{
								slug: "functions-and-closures",
								name: "Functions and Closures",
								description:
									"Lexical environments, closure retention, and practical use cases such as encapsulation.",
							},
						],
					},
					{
						slug: "asynchronous-javascript",
						name: "Asynchronous Programming and Promises",
						description:
							"Event loop, microtask vs macrotask queues, Promises, and async/await error handling.",
						isCheckpointRequired: true,
						concepts: [
							{
								slug: "event-loop",
								name: "Call Stack and Event Loop",
								description:
									"How JavaScript schedules microtasks, timers, and rendering frames.",
							},
							{
								slug: "promises-and-async-await",
								name: "Promises and async/await",
								description:
									"Promise chaining, Promise.all vs Promise.allSettled, and structured error handling.",
							},
						],
					},
				],
			},
			{
				slug: "react",
				name: "React",
				description:
					"Component architecture, state management, Hooks, rendering lifecycle, and UI performance.",
				weight: 25,
				isMustHave: true,
				topics: [
					{
						slug: "components-props-and-state",
						name: "Components, Props and State",
						description:
							"Unidirectional data flow, immutable state updates, controlled inputs, and list keys.",
						isCheckpointRequired: true,
						concepts: [
							{
								slug: "props-vs-state",
								name: "Props vs State",
								description:
									"Distinguishing parent-owned read-only inputs from component-managed reactive state.",
							},
							{
								slug: "lifting-state-and-keys",
								name: "Lifting State and Reconciliation Keys",
								description:
									"Sharing state cleanly across sibling components and using stable keys for lists.",
							},
						],
					},
					{
						slug: "react-hooks-and-rendering",
						name: "React Hooks and Rendering Performance",
						description:
							"useEffect lifecycle, dependency arrays, cleanup, refs, and avoiding unnecessary re-renders.",
						isCheckpointRequired: true,
						concepts: [
							{
								slug: "use-effect-and-cleanup",
								name: "useEffect Dependencies and Cleanup",
								description:
									"Synchronizing with external systems, dependency accuracy, and preventing stale effects.",
							},
							{
								slug: "rendering-and-memoization",
								name: "Rendering Behavior and Memoization",
								description:
									"When components re-render and when useMemo, useCallback, or React.memo actually help.",
							},
						],
					},
				],
			},
			{
				slug: "nextjs",
				name: "Next.js",
				description:
					"App Router, Server and Client Components, and modern rendering strategies.",
				weight: 10,
				isMustHave: false,
				topics: [
					{
						slug: "routing-and-rendering",
						name: "Routing and Rendering Strategies",
						description:
							"File-based routing, layouts, Server vs Client Components, SSR, SSG, and caching.",
						isCheckpointRequired: false,
						concepts: [
							{
								slug: "server-and-client-components",
								name: "Server and Client Components",
								description:
									"Choosing where code executes, serialization boundaries, and bundle size impact.",
							},
							{
								slug: "rendering-strategies",
								name: "SSR, SSG, and Dynamic Rendering",
								description:
									"Selecting static vs server-side rendering based on data freshness and SEO needs.",
							},
						],
					},
				],
			},
			{
				slug: "typescript",
				name: "TypeScript",
				description:
					"Type safety, narrowing, interfaces vs type aliases, generics, and utility types.",
				weight: 10,
				isMustHave: true,
				topics: [
					{
						slug: "type-system-fundamentals",
						name: "Type System and Generics",
						description:
							"Writing strict, maintainable types for UI components and API contracts.",
						isCheckpointRequired: false,
						concepts: [
							{
								slug: "type-narrowing-and-unions",
								name: "Discriminated Unions and Type Narrowing",
								description:
									"Modeling UI states safely and narrowing unknown values without unsafe casts.",
							},
							{
								slug: "generics-and-utility-types",
								name: "Generics and Utility Types",
								description:
									"Creating reusable typed helpers using generics, Partial, Pick, Omit, and Record.",
							},
						],
					},
				],
			},
			{
				slug: "rest-apis-and-http",
				name: "REST APIs and HTTP",
				description:
					"HTTP semantics, status codes, CORS, authentication headers, and client-side data fetching.",
				weight: 10,
				isMustHave: false,
				topics: [
					{
						slug: "http-and-data-fetching",
						name: "HTTP Semantics and Client Fetching",
						description:
							"Methods, status codes, cookies vs bearer tokens, CORS, and handling loading/error states.",
						isCheckpointRequired: false,
						concepts: [
							{
								slug: "http-methods-and-status-codes",
								name: "HTTP Methods and Status Codes",
								description:
									"Idempotency of GET/PUT/DELETE and interpreting 2xx, 4xx, and 5xx responses.",
							},
							{
								slug: "cors-and-browser-security",
								name: "CORS and Browser Security Basics",
								description:
									"Same-origin policy, preflight requests, credentialed fetches, and XSS prevention.",
							},
						],
					},
				],
			},
			{
				slug: "git-and-github",
				name: "Git and GitHub",
				description:
					"Everyday collaborative version control, branching, conflict resolution, and code reviews.",
				weight: 5,
				isMustHave: false,
				topics: [
					{
						slug: "version-control-workflow",
						name: "Branching and Collaboration Workflow",
						description:
							"Feature branches, pull requests, merge vs rebase, and resolving merge conflicts.",
						isCheckpointRequired: false,
						concepts: [
							{
								slug: "branching-and-merging",
								name: "Branching, Merging, and Rebasing",
								description:
									"Managing clean commit history and resolving conflicts safely on shared repositories.",
							},
						],
					},
				],
			},
		],
	},
	{
		slug: "backend-developer",
		name: "Backend Developer",
		category: "Software Engineering",
		description:
			"Prepare for Backend Developer interviews covering Node.js, TypeScript, REST APIs, PostgreSQL, authentication, security, caching, and system design.",
		packVersion: "1.0.0",
		ragIndexRef: "rkp:backend-developer:v1.0.0",
		scoringGuide: {
			levels: STANDARD_SCORING_LEVELS,
			criteria: [
				{
					key: "technical_accuracy",
					name: "Technical Accuracy",
					weight: 0.35,
					observableBehaviors: [
						"Accurately explains HTTP, SQL, indexing, transactions, and Node.js concurrency",
						"Identifies security vulnerabilities such as SQL injection or broken access control",
					],
				},
				{
					key: "conceptual_understanding",
					name: "Conceptual Understanding",
					weight: 0.25,
					observableBehaviors: [
						"Explains trade-offs between normalization, indexing, caching, and consistency",
						"Understands stateless vs stateful authentication and session revocation",
					],
				},
				{
					key: "practical_reasoning",
					name: "Practical Reasoning & System Design",
					weight: 0.25,
					observableBehaviors: [
						"Designs clean REST contracts, error handling, and database schemas for realistic workloads",
						"Reasons clearly about bottlenecks, failure modes, and idempotency",
					],
				},
				{
					key: "communication_clarity",
					name: "Communication Clarity",
					weight: 0.15,
					observableBehaviors: [
						"Presents backend architecture decisions concisely and justifies trade-offs clearly",
					],
				},
			],
			feedbackRequirements: [
				"Identify one concrete technical strength",
				"Identify one actionable improvement point",
				"Highlight any critical security or data-integrity gap",
			],
		},
		provenance: [
			{
				sourceUrl: "https://nodejs.org/docs/latest/api/",
				publisher: "Node.js Documentation",
				sourceType: "official_documentation",
				verificationStatus: "verified",
				lastReviewedAt: "2026-01-15T00:00:00.000Z",
			},
			{
				sourceUrl: "https://www.postgresql.org/docs/current/",
				publisher: "PostgreSQL Documentation",
				sourceType: "official_documentation",
				verificationStatus: "verified",
				lastReviewedAt: "2026-01-15T00:00:00.000Z",
			},
			{
				sourceUrl: "https://expressjs.com/en/guide/routing.html",
				publisher: "Express.js Documentation",
				sourceType: "official_documentation",
				verificationStatus: "verified",
				lastReviewedAt: "2026-01-15T00:00:00.000Z",
			},
			{
				sourceUrl: "https://cheatsheetseries.owasp.org/",
				publisher: "OWASP Cheat Sheet Series",
				sourceType: "security_standard",
				verificationStatus: "verified",
				lastReviewedAt: "2026-01-15T00:00:00.000Z",
			},
		],
		skills: [
			{
				slug: "nodejs-and-typescript",
				name: "Node.js and TypeScript",
				description:
					"Event-driven non-blocking I/O, streams, error propagation, and strict TypeScript backend design.",
				weight: 20,
				isMustHave: true,
				topics: [
					{
						slug: "nodejs-runtime-and-event-loop",
						name: "Node.js Runtime and Event Loop",
						description:
							"Single-threaded event loop, libuv thread pool, non-blocking I/O, and CPU-bound pitfalls.",
						isCheckpointRequired: true,
						concepts: [
							{
								slug: "non-blocking-io",
								name: "Non-Blocking I/O and Event Loop Phases",
								description:
									"How Node.js handles concurrent network requests without blocking the main thread.",
							},
							{
								slug: "async-error-handling",
								name: "Async Error Handling and Graceful Shutdown",
								description:
									"Propagating rejected promises safely and closing DB/Redis pools cleanly on shutdown.",
							},
						],
					},
				],
			},
			{
				slug: "rest-apis-and-express",
				name: "REST APIs and Express",
				description:
					"Resource modeling, status codes, middleware pipelines, validation, and centralized error handling.",
				weight: 20,
				isMustHave: true,
				topics: [
					{
						slug: "rest-api-design-and-validation",
						name: "REST API Design and Validation",
						description:
							"Consistent resource naming, pagination, idempotency, schema validation, and error envelopes.",
						isCheckpointRequired: true,
						concepts: [
							{
								slug: "resource-modeling-and-status-codes",
								name: "Resource Modeling and HTTP Status Codes",
								description:
									"Designing predictable REST endpoints with accurate 2xx, 4xx, and 5xx semantics.",
							},
							{
								slug: "middleware-and-layering",
								name: "Middleware and Layered Architecture",
								description:
									"Separating HTTP controllers, domain services, validation boundaries, and data access.",
							},
						],
					},
				],
			},
			{
				slug: "postgresql-and-sql",
				name: "PostgreSQL and SQL",
				description:
					"Relational schema design, joins, indexing, query optimization, and ACID transactions.",
				weight: 25,
				isMustHave: true,
				topics: [
					{
						slug: "relational-modeling-and-joins",
						name: "Relational Modeling and SQL Joins",
						description:
							"Normalization, foreign keys, constraints, INNER/LEFT joins, and aggregations.",
						isCheckpointRequired: true,
						concepts: [
							{
								slug: "normalization-and-constraints",
								name: "Normalization and Integrity Constraints",
								description:
									"Using primary keys, foreign keys, unique indexes, and check constraints to enforce invariants.",
							},
							{
								slug: "sql-joins-and-aggregations",
								name: "Joins, Grouping, and Avoiding N+1 Queries",
								description:
									"Writing efficient relational queries and avoiding N+1 round-trip bottlenecks.",
							},
						],
					},
					{
						slug: "indexing-and-transactions",
						name: "Indexing and Transactions",
						description:
							"B-Tree and partial indexes, EXPLAIN plans, ACID properties, and isolation levels.",
						isCheckpointRequired: true,
						concepts: [
							{
								slug: "btree-and-composite-indexes",
								name: "B-Tree, Composite, and Partial Indexes",
								description:
									"Choosing index column order, reading EXPLAIN ANALYZE, and balancing read vs write cost.",
							},
							{
								slug: "acid-transactions-and-concurrency",
								name: "ACID Transactions and Concurrency Control",
								description:
									"Ensuring atomic multi-step updates and preventing race conditions.",
							},
						],
					},
				],
			},
			{
				slug: "auth-and-security",
				name: "Authentication and Security",
				description:
					"Password hashing, JWT & refresh token rotation, RBAC, ownership isolation, and OWASP defenses.",
				weight: 15,
				isMustHave: true,
				topics: [
					{
						slug: "authentication-and-authorization",
						name: "Authentication, RBAC and Ownership Isolation",
						description:
							"Argon2id hashing, access/refresh token lifecycles, server-side RBAC, and preventing IDOR.",
						isCheckpointRequired: true,
						concepts: [
							{
								slug: "jwt-and-refresh-rotation",
								name: "JWT and Refresh Token Rotation",
								description:
									"Short-lived access tokens, HttpOnly cookies, token family revocation, and reuse detection.",
							},
							{
								slug: "owasp-backend-defenses",
								name: "OWASP Backend Security Controls",
								description:
									"Preventing IDOR, injection, rate-limit abuse, and sensitive data leaks.",
							},
						],
					},
				],
			},
			{
				slug: "caching-and-system-design",
				name: "Caching and System Design",
				description:
					"Redis caching patterns, rate limiting, background workers, and scalable API architecture.",
				weight: 15,
				isMustHave: false,
				topics: [
					{
						slug: "redis-caching-and-scalability",
						name: "Redis Caching and Background Processing",
						description:
							"Cache-aside, TTLs, invalidation strategies, rate limiting, and scheduled background jobs.",
						isCheckpointRequired: false,
						concepts: [
							{
								slug: "cache-aside-and-invalidation",
								name: "Cache-Aside Pattern and Invalidation",
								description:
									"Deciding what to cache, setting TTLs, and avoiding stale reads on writes.",
							},
							{
								slug: "background-jobs-and-idempotency",
								name: "Background Jobs and Idempotent Workers",
								description:
									"Offloading slow or scheduled work safely so retries do not duplicate side effects.",
							},
						],
					},
				],
			},
			{
				slug: "git-and-testing",
				name: "Git and Testing",
				description:
					"Collaborative Git workflows, unit vs integration testing, and verifying API contracts.",
				weight: 5,
				isMustHave: false,
				topics: [
					{
						slug: "git-and-api-verification",
						name: "Version Control and API Testing",
						description:
							"Feature branching, migration safety, and testing endpoints end to end.",
						isCheckpointRequired: false,
						concepts: [
							{
								slug: "api-contract-testing",
								name: "API Contract and Edge-Case Testing",
								description:
									"Verifying validation failures, authorization boundaries, and idempotency.",
							},
						],
					},
				],
			},
		],
	},
];

async function findAdminId(): Promise<string | null> {
	const db = getDb();
	const rows = await db
		.select({ id: users.id })
		.from(users)
		.where(and(eq(users.role, "platform_admin"), isNull(users.deletedAt)))
		.limit(1);
	return rows[0]?.id ?? null;
}

async function ensureSkillNode(input: {
	careerTrackId: string;
	parentId: string | null;
	nodeType: "skill" | "topic" | "concept";
	slug: string;
	name: string;
	description: string;
	sortOrder: number;
	isMustHave: boolean;
	isCheckpointRequired: boolean;
	weight: number;
}): Promise<{ id: string; created: boolean }> {
	const db = getDb();
	const parentFilter = input.parentId
		? eq(skillNodes.parentId, input.parentId)
		: isNull(skillNodes.parentId);

	const existing = await db
		.select({ id: skillNodes.id })
		.from(skillNodes)
		.where(
			and(
				eq(skillNodes.careerTrackId, input.careerTrackId),
				parentFilter,
				eq(skillNodes.slug, input.slug),
			),
		)
		.limit(1);

	if (existing[0]) {
		return { id: existing[0].id, created: false };
	}

	const inserted = await db
		.insert(skillNodes)
		.values({
			careerTrackId: input.careerTrackId,
			parentId: input.parentId,
			nodeType: input.nodeType,
			slug: input.slug,
			name: input.name,
			description: input.description,
			sortOrder: input.sortOrder,
			isMustHave: input.isMustHave,
			isCheckpointRequired: input.isCheckpointRequired,
			weight: input.weight.toFixed(2),
		})
		.returning({ id: skillNodes.id });

	const created = inserted[0];
	if (!created) {
		throw new Error(`Failed to insert skill node "${input.slug}".`);
	}

	return { id: created.id, created: true };
}

async function seedSingleTrack(
	def: SeedTrackDef,
	adminId: string | null,
): Promise<string> {
	const db = getDb();

	const existingTracks = await db
		.select({ id: careerTracks.id, activePackId: careerTracks.activePackId })
		.from(careerTracks)
		.where(eq(careerTracks.slug, def.slug))
		.limit(1);

	let trackId: string;
	let currentActivePackId: string | null;

	if (existingTracks[0]) {
		trackId = existingTracks[0].id;
		currentActivePackId = existingTracks[0].activePackId;
		console.log(`[Seed] Career Track "${def.slug}" already exists.`);
	} else {
		const inserted = await db
			.insert(careerTracks)
			.values({
				slug: def.slug,
				name: def.name,
				category: def.category,
				description: def.description,
				compatibleTrackIds: [],
				isActive: true,
			})
			.returning({ id: careerTracks.id });

		const createdTrack = inserted[0];
		if (!createdTrack) {
			throw new Error(`Failed to insert Career Track "${def.slug}".`);
		}
		trackId = createdTrack.id;
		currentActivePackId = null;
		console.log(`[Seed] Created Career Track "${def.slug}".`);
	}

	const skillWeights: Record<string, number> = {};
	const mustHaveSkillIds: string[] = [];
	let nodesCreated = 0;

	for (const [skillIndex, skillDef] of def.skills.entries()) {
		const skillNode = await ensureSkillNode({
			careerTrackId: trackId,
			parentId: null,
			nodeType: "skill",
			slug: skillDef.slug,
			name: skillDef.name,
			description: skillDef.description,
			sortOrder: skillIndex + 1,
			isMustHave: skillDef.isMustHave,
			isCheckpointRequired: false,
			weight: skillDef.weight,
		});
		if (skillNode.created) {
			nodesCreated += 1;
		}
		skillWeights[skillNode.id] = skillDef.weight;
		if (skillDef.isMustHave) {
			mustHaveSkillIds.push(skillNode.id);
		}

		for (const [topicIndex, topicDef] of skillDef.topics.entries()) {
			const topicNode = await ensureSkillNode({
				careerTrackId: trackId,
				parentId: skillNode.id,
				nodeType: "topic",
				slug: topicDef.slug,
				name: topicDef.name,
				description: topicDef.description,
				sortOrder: topicIndex + 1,
				isMustHave: false,
				isCheckpointRequired: topicDef.isCheckpointRequired,
				weight: 0,
			});
			if (topicNode.created) {
				nodesCreated += 1;
			}

			for (const [conceptIndex, conceptDef] of topicDef.concepts.entries()) {
				const conceptNode = await ensureSkillNode({
					careerTrackId: trackId,
					parentId: topicNode.id,
					nodeType: "concept",
					slug: conceptDef.slug,
					name: conceptDef.name,
					description: conceptDef.description,
					sortOrder: conceptIndex + 1,
					isMustHave: false,
					isCheckpointRequired: false,
					weight: 0,
				});
				if (conceptNode.created) {
					nodesCreated += 1;
				}
			}
		}
	}

	console.log(
		`[Seed] Track "${def.slug}": ${nodesCreated} new skill nodes created.`,
	);

	const existingPack = await db
		.select({ id: roleKnowledgePacks.id })
		.from(roleKnowledgePacks)
		.where(
			and(
				eq(roleKnowledgePacks.careerTrackId, trackId),
				eq(roleKnowledgePacks.version, def.packVersion),
			),
		)
		.limit(1);

	let packId: string;
	if (existingPack[0]) {
		packId = existingPack[0].id;
		console.log(
			`[Seed] Pack "${def.slug}" v${def.packVersion} already exists.`,
		);
	} else {
		const insertedPack = await db
			.insert(roleKnowledgePacks)
			.values({
				careerTrackId: trackId,
				version: def.packVersion,
				status: "approved",
				ragIndexRef: def.ragIndexRef,
				scoringGuide: def.scoringGuide,
				skillWeights,
				mustHaveSkillIds,
				provenance: def.provenance,
				approvedBy: adminId,
				publishedAt: new Date(),
			})
			.returning({ id: roleKnowledgePacks.id });

		const createdPack = insertedPack[0];
		if (!createdPack) {
			throw new Error(
				`Failed to insert Role Knowledge Pack for "${def.slug}".`,
			);
		}
		packId = createdPack.id;
		console.log(
			`[Seed] Created approved Role Knowledge Pack "${def.slug}" v${def.packVersion}.`,
		);
	}

	if (!currentActivePackId) {
		await db
			.update(careerTracks)
			.set({ activePackId: packId })
			.where(eq(careerTracks.id, trackId));
		console.log(`[Seed] Activated pack v${def.packVersion} on "${def.slug}".`);
	}

	return trackId;
}

export async function runCareerTracksSeed(): Promise<void> {
	const adminId = await findAdminId();
	const seededIdsBySlug = new Map<string, string>();

	for (const trackDef of SEED_TRACKS) {
		const id = await seedSingleTrack(trackDef, adminId);
		seededIdsBySlug.set(trackDef.slug, id);
	}

	// Cross-link Frontend Developer and Backend Developer as compatible tracks
	const frontendId = seededIdsBySlug.get("frontend-developer");
	const backendId = seededIdsBySlug.get("backend-developer");
	if (frontendId && backendId) {
		const db = getDb();
		const [frontendRows, backendRows] = await Promise.all([
			db
				.select({ compatibleTrackIds: careerTracks.compatibleTrackIds })
				.from(careerTracks)
				.where(eq(careerTracks.id, frontendId))
				.limit(1),
			db
				.select({ compatibleTrackIds: careerTracks.compatibleTrackIds })
				.from(careerTracks)
				.where(eq(careerTracks.id, backendId))
				.limit(1),
		]);

		const frontendCompat = frontendRows[0]?.compatibleTrackIds ?? [];
		if (!frontendCompat.includes(backendId)) {
			await db
				.update(careerTracks)
				.set({ compatibleTrackIds: [...frontendCompat, backendId] })
				.where(eq(careerTracks.id, frontendId));
		}

		const backendCompat = backendRows[0]?.compatibleTrackIds ?? [];
		if (!backendCompat.includes(frontendId)) {
			await db
				.update(careerTracks)
				.set({ compatibleTrackIds: [...backendCompat, frontendId] })
				.where(eq(careerTracks.id, backendId));
		}
	}
}

runCareerTracksSeed()
	.then(() => {
		console.log("[Seed] Career Tracks seed completed.");
	})
	.catch((error) => {
		console.error(
			"[Seed] Career Tracks seed failed:",
			error instanceof Error ? error.message : error,
		);
		process.exitCode = 1;
	})
	.finally(async () => {
		await closeDb();
	});
