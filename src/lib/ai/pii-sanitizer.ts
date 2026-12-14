const EMAIL_REGEX = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
// Matches international & local phone formats (e.g. +8801712345678, 01712-345678, (555) 123-4567)
const PHONE_REGEX =
	/(?<!\d)(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)\d{3,4}[\s.-]?\d{3,4}(?!\d)/g;
const BEARER_OR_JWT_REGEX =
	/\b(?:Bearer\s+[A-Za-z0-9._-]{16,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/g;
const API_KEY_REGEX =
	/\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|lsv2_[A-Za-z0-9_-]{16,})\b/g;
const SENSITIVE_KEY_PATTERN =
	/(password|secret|token|cookie|authorization|apikey|api_key|otp|hash|email|phone)/i;

/**
 * Redacts personal contact info and credentials before optional third-party tracing
 * or diagnostic logging (Doc §12.7).
 */
export function redactPiiFromText(input: string): string {
	return input
		.replace(BEARER_OR_JWT_REGEX, "[REDACTED_SECRET]")
		.replace(API_KEY_REGEX, "[REDACTED_SECRET]")
		.replace(EMAIL_REGEX, "[REDACTED_EMAIL]")
		.replace(PHONE_REGEX, "[REDACTED_PHONE]");
}

/**
 * Recursively scrubs sensitive fields and inline PII patterns from metadata/trace objects.
 */
export function sanitizeForTrace(value: unknown, depth = 0): unknown {
	if (depth > 5) {
		return "[TRUNCATED]";
	}
	if (typeof value === "string") {
		return redactPiiFromText(value);
	}
	if (Array.isArray(value)) {
		return value.map((item) => sanitizeForTrace(item, depth + 1));
	}
	if (value !== null && typeof value === "object") {
		const output: Record<string, unknown> = {};
		for (const [key, entry] of Object.entries(
			value as Record<string, unknown>,
		)) {
			if (SENSITIVE_KEY_PATTERN.test(key)) {
				output[key] = "[REDACTED]";
				continue;
			}
			output[key] = sanitizeForTrace(entry, depth + 1);
		}
		return output;
	}
	return value;
}

/**
 * Normalizes and trims extracted CV text so redundant whitespace, repeated separators,
 * and oversized boilerplate do not waste input tokens.
 */
export function compactCvText(rawText: string, maxChars = 12_000): string {
	const cleaned = rawText
		.replace(/\r\n?/g, "\n")
		.replace(/[ \t]{2,}/g, " ")
		.replace(/[-_=*]{5,}/g, "---")
		.replace(/\n{3,}/g, "\n\n")
		.trim();

	if (cleaned.length <= maxChars) {
		return cleaned;
	}

	const headChars = Math.floor(maxChars * 0.75);
	const tailChars = Math.max(0, maxChars - headChars - 32);
	return `${cleaned.slice(0, headChars).trimEnd()}\n\n...[TRUNCATED_FOR_TOKEN_BUDGET]...\n\n${cleaned.slice(cleaned.length - tailChars).trimStart()}`;
}
