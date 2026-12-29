export const FIVE_HOUR_SECONDS = 5 * 60 * 60;
export const WEEK_SECONDS = 7 * 24 * 60 * 60;
export const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

export interface Quota {
	remaining: number;
	resetAt?: number;
}

export interface Quotas {
	fiveHour?: Quota;
	weekly?: Quota;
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

/** Match buckets by duration, not position: a weekly-only plan uses the primary slot. */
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

export function isFull(quota: Quota | undefined): boolean {
	return quota !== undefined && quota.remaining >= 100;
}

/** A refill notification needs a prior non-full observation, so a fresh process does not alert on startup. */
export function resetBecameFull(previous: Quota | undefined, current: Quota | undefined): boolean {
	return previous !== undefined && previous.remaining < 100 && isFull(current);
}

export function formatPercent(percent: number): string {
	return Number(percent.toFixed(1)).toString();
}
