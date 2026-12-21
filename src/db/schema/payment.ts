import { sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { timestamps } from "../columns.js";
import { users } from "./auth.js";
import { enrollments } from "./enrollment.js";
import { recruiterCompanies } from "./recruitment.js";

export const paymentTypeEnum = pgEnum("payment_type", [
	"pass_purchase",
	"pass_refund",
	"mentor_payout",
	"recruiter_fee",
]);

export const paymentProviderEnum = pgEnum("payment_provider", [
	"bkash",
	"nagad",
	"card",
	"manual_sandbox",
	"sslcommerz",
]);

export const paymentStatusEnum = pgEnum("payment_status", [
	"pending",
	"completed",
	"failed",
	"refunded",
]);

export const payments = pgTable(
	"payments",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		userId: uuid("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "restrict" }),
		enrollmentId: uuid("enrollment_id").references(() => enrollments.id, {
			onDelete: "set null",
		}),
		recruiterCompanyId: uuid("recruiter_company_id").references(
			() => recruiterCompanies.id,
			{ onDelete: "set null" },
		),
		paymentType: paymentTypeEnum("payment_type").notNull(),
		provider: paymentProviderEnum("provider").notNull(),
		providerRef: varchar("provider_ref", { length: 160 }).notNull(),
		// Stored in integer poisha (1 BDT = 100 poisha) to avoid floating-point drift.
		amountPoisha: integer("amount_poisha").notNull(),
		currency: varchar("currency", { length: 8 }).default("BDT").notNull(),
		status: paymentStatusEnum("status").default("pending").notNull(),
		metadata: jsonb("metadata")
			.$type<Record<string, unknown>>()
			.default(sql`'{}'::jsonb`)
			.notNull(),
		settledAt: timestamp("settled_at", { withTimezone: true }),
		...timestamps,
	},
	(table) => [
		check("payments_amount_positive", sql`${table.amountPoisha} > 0`),
		uniqueIndex("payments_provider_ref_unique").on(table.providerRef),
		index("payments_user_type_idx").on(table.userId, table.paymentType),
		index("payments_status_idx").on(table.status),
		index("payments_enrollment_type_status_idx").on(
			table.enrollmentId,
			table.paymentType,
			table.status,
			table.createdAt,
		),
	],
);

export type Payment = typeof payments.$inferSelect;
export type NewPayment = typeof payments.$inferInsert;
