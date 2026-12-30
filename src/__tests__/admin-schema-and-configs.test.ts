import "./helpers/test-env.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as governanceSchema from "../db/schema/governance.js";
import { configTypeEnum } from "../db/schema/scoring.js";
import * as configValidation from "../modules/configuration/configuration.validation.js";

test("Admin Phase 1 schema: review_request_type and config_type enums include all admin governance values", () => {
	const reviewTypes = new Set<string>(
		governanceSchema.reviewRequestTypeEnum.enumValues,
	);
	assert.ok(reviewTypes.has("technical_issue"));
	assert.ok(reviewTypes.has("content_moderation"));
	assert.ok(reviewTypes.has("fraud_investigation"));

	const configTypes = new Set<string>(configTypeEnum.enumValues);
	assert.ok(configTypes.has("mentor_compensation"));
	assert.ok(configTypes.has("admin_notification_rules"));
});

test("Admin Phase 1 schema: admin_notifications table defines required columns and FK/dedupe indexes", () => {
	const tableRecord = governanceSchema as Record<string, unknown>;
	assert.ok(
		tableRecord.adminNotifications,
		"adminNotifications table must be exported from governance.ts",
	);
	const cfg = getTableConfig(
		tableRecord.adminNotifications as Parameters<typeof getTableConfig>[0],
	);
	assert.equal(cfg.name, "admin_notifications");

	const columnNames = new Set(cfg.columns.map((c) => c.name));
	for (const expected of [
		"id",
		"recipient_user_id",
		"severity",
		"category",
		"title",
		"message",
		"target_type",
		"target_id",
		"dedupe_key",
		"metadata",
		"is_read",
		"read_at",
		"read_by_user_id",
		"created_at",
		"updated_at",
	]) {
		assert.ok(columnNames.has(expected), `Missing column ${expected}`);
	}

	const indexNames = new Set(cfg.indexes.map((i) => i.config.name));
	assert.ok(indexNames.has("admin_notifications_dedupe_key_unique"));
	assert.ok(indexNames.has("admin_notifications_read_severity_created_idx"));
	assert.ok(indexNames.has("admin_notifications_recipient_read_idx"));
	assert.ok(indexNames.has("admin_notifications_target_idx"));
	assert.ok(indexNames.has("admin_notifications_read_by_idx"));
});

test("Admin Phase 1 config: mentor_compensation and admin_notification_rules schemas validate defaults and reject invalid payloads", () => {
	const defaults = configValidation.DEFAULT_CONFIGURATION_PAYLOADS;
	assert.ok(defaults.mentor_compensation);
	assert.ok(defaults.admin_notification_rules);

	const validMentorComp = configValidation.createConfigurationSchema.safeParse({
		configType: "mentor_compensation",
		payload: defaults.mentor_compensation,
	});
	assert.equal(validMentorComp.success, true);

	const invalidMentorComp =
		configValidation.createConfigurationSchema.safeParse({
			configType: "mentor_compensation",
			payload: {
				baseRatePerInterviewPoisha: -100,
				currency: "USD",
			},
		});
	assert.equal(invalidMentorComp.success, false);

	const validNotifRules = configValidation.createConfigurationSchema.safeParse({
		configType: "admin_notification_rules",
		payload: defaults.admin_notification_rules,
	});
	assert.equal(validNotifRules.success, true);
});
