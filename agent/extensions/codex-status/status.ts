import { Buffer } from "node:buffer";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export const FIVE_HOUR_SECONDS = 5 * 60 * 60;
export const WEEK_SECONDS = 7 * 24 * 60 * 60;
export const QUOTA_WINDOWS = ["fiveHour", "weekly"] as const;
export type QuotaWindow = typeof QUOTA_WINDOWS[number];
export type Quotas = Partial<Record<QuotaWindow, Quota>>;
export const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

export interface Quota {
	remaining: number;
	resetAt?: number;
}

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? value as JsonObject
		: undefined;
}

function finite(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A weekly-only plan can put its week in the primary slot. Match by duration, not position. */
function addWindow(quotas: Quotas, seconds: number | undefined, used: number | undefined, resetAt: number | undefined) {
	const key = seconds === FIVE_HOUR_SECONDS ? "fiveHour" : seconds === WEEK_SECONDS ? "weekly" : undefined;
	if (!key || used === undefined) return;
	quotas[key] ??= {
		remaining: Math.max(0, Math.min(100, 100 - used)),
		resetAt: resetAt !== undefined && resetAt > 0 ? resetAt * 1000 : undefined,
	};
}

export function parseQuotas(data: unknown): Quotas {
	const quotas: Quotas = {};
	const rateLimit = object(object(data)?.rate_limit);
	for (const key of ["primary_window", "secondary_window"]) {
		const window = object(rateLimit?.[key]);
		if (window) addWindow(quotas, finite(window.limit_window_seconds), finite(window.used_percent), finite(window.reset_at));
	}
	return quotas;
}

/** Avoid extra polling when a Codex HTTP response already carries quota data. */
export function parseQuotaHeaders(headers: Record<string, string>): Quotas {
	const quotas: Quotas = {};
	const normalized = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
	const number = (key: string): number | undefined => {
		const value = normalized.get(key);
		if (value === undefined || value.trim() === "") return undefined;
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : undefined;
	};
	for (const bucket of ["primary", "secondary"]) {
		const prefix = `x-codex-${bucket}`;
		const minutes = number(`${prefix}-window-minutes`);
		if (minutes !== undefined) addWindow(quotas, minutes * 60, number(`${prefix}-used-percent`), number(`${prefix}-reset-at`));
	}
	return quotas;
}

/** Decode only the account claim; credentials never get logged or persisted. */
export function accountIdFromToken(token: string): string | undefined {
	try {
		const [, encodedPayload] = token.split(".");
		if (!encodedPayload) return undefined;
		const payload = object(JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")));
		const accountId = object(payload?.["https://api.openai.com/auth"])?.chatgpt_account_id;
		return typeof accountId === "string" && accountId.length > 0 ? accountId : undefined;
	} catch {
		return undefined;
	}
}

/** Same full-session accounting as Pi, including branches and compaction usage. */
export function countSessionTokens(entries: readonly SessionEntry[]): number {
	let total = 0;
	for (const entry of entries) {
		let usage;
		if (entry.type === "usage") {
			usage = entry.usage;
		} else if (entry.type === "message" && (entry.message.role === "assistant" || entry.message.role === "toolResult")) {
			usage = entry.message.usage;
		} else if (entry.type === "compaction" || entry.type === "branch_summary") {
			usage = entry.usage;
		}
		if (!usage) continue;
		// Reasoning is already in output; cacheWrite1h is already in cacheWrite.
		for (const value of [usage.input, usage.output, usage.cacheRead, usage.cacheWrite]) {
			if (typeof value === "number" && Number.isFinite(value) && value > 0) total += value;
		}
	}
	return total;
}

/** Absolute percentage-point consumption, not a percentage of the starting balance. */
export function quotaConsumed(before: Quota | undefined, after: Quota | undefined, observedAt = Date.now()): number | undefined {
	if (!before || !after) return undefined;
	if (before.resetAt !== undefined && before.resetAt <= observedAt) return undefined;
	if (after.resetAt !== undefined && after.resetAt <= observedAt) return undefined;
	if (before.resetAt !== undefined && after.resetAt !== undefined && before.resetAt !== after.resetAt) return undefined;
	const consumed = before.remaining - after.remaining;
	// A refill/reset cannot be attributed to this dialogue; do not report negative consumption.
	return Number.isFinite(consumed) && consumed >= 0 ? consumed : undefined;
}

export function formatTokens(tokens: number): string {
	if (tokens >= 1_000_000_000) return `${Number((tokens / 1_000_000_000).toFixed(2))}B`;
	if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(2))}M`;
	if (tokens >= 1_000) return `${Number((tokens / 1_000).toFixed(1))}k`;
	return String(Math.round(tokens));
}

export function formatPercent(percent: number): string {
	return Number(percent.toFixed(1)).toString();
}
