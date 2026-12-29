import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	accountIdFromToken,
	formatPercent,
	parseQuotas,
	resetBecameFull,
	FIVE_HOUR_SECONDS,
	WEEK_SECONDS,
} from "./quota.ts";

const require = createRequire("/usr/lib/node_modules/@earendil-works/pi-coding-agent/package.json");
const { createJiti } = require("jiti");
const factory = (await createJiti(import.meta.url).import("./index.ts")).default;

const resetAt = Math.floor(Date.now() / 1000) + 3600;
const bucket = (used, seconds = FIVE_HOUR_SECONDS) => ({ used_percent: used, limit_window_seconds: seconds, reset_at: resetAt });
const dualPayload = (shortUsed = 30, weeklyUsed = 20) => ({
	rate_limit: { primary_window: bucket(shortUsed), secondary_window: bucket(weeklyUsed, WEEK_SECONDS) },
});
const weeklyOnlyPayload = (weeklyUsed = 10) => ({
	rate_limit: { primary_window: bucket(weeklyUsed, WEEK_SECONDS), secondary_window: null },
});
const token = `header.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "test-account" } })).toString("base64url")}.signature`;
const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 1000) {
	const start = Date.now();
	while (!predicate()) {
		if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout");
		await wait(5);
	}
}

function setup(t, options = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pi-codex-quota-notify-"));
	const configPath = join(dir, "config.json");
	const config = {
		endpoint: "https://example.invalid/private.send",
		includePrompt: false,
		timeoutMs: 1000,
		...options.config,
	};
	writeFileSync(configPath, JSON.stringify(config));
	const previousConfigPath = process.env.AGENT_WX_NOTIFY_CONFIG;
	process.env.AGENT_WX_NOTIFY_CONFIG = configPath;

	let payload = options.payload ?? dualPayload(40, 20);
	const calls = [];
	let usageStatus = 200;
	let notifyStatus = 200;
	const originalFetch = globalThis.fetch;
	globalThis.fetch = options.fetchImpl || (async (input, init) => {
		const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
		calls.push({ url, init });
		if (url.hostname === "chatgpt.com") {
			if (usageStatus !== 200) return new Response("", { status: usageStatus });
			return Response.json(payload);
		}
		if (url.hostname === "example.invalid") {
			return new Response("ok", { status: notifyStatus });
		}
		throw new Error(`unexpected fetch ${url.hostname}`);
	});

	const handlers = new Map();
	const commands = new Map();
	const notices = [];
	const ctx = {
		hasUI: true,
		cwd: "/tmp/project",
		model: { id: "other-model", provider: "other" },
		modelRegistry: {
			getProviderAuth: options.authImpl || (async () => ({ auth: { apiKey: token } })),
		},
		ui: { notify: (text, level) => notices.push({ text, level }) },
	};
	factory({
		on(name, handler) {
			handlers.set(name, [...(handlers.get(name) ?? []), handler]);
		},
		registerCommand(name, command) { commands.set(name, command); },
	});
	const emit = async (name, event = {}) => {
		for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
	};
	const command = (args = "") => commands.get("codex-quota-notify").handler(args, ctx);

	t.after(() => {
		globalThis.fetch = originalFetch;
		if (previousConfigPath === undefined) delete process.env.AGENT_WX_NOTIFY_CONFIG;
		else process.env.AGENT_WX_NOTIFY_CONFIG = previousConfigPath;
		rmSync(dir, { recursive: true, force: true });
	});

	return {
		ctx, calls, notices, emit, command,
		usageCalls: () => calls.filter((c) => c.url.hostname === "chatgpt.com"),
		notifyCalls: () => calls.filter((c) => c.url.hostname === "example.invalid"),
		setPayload(value) { payload = value; },
		setUsageStatus(value) { usageStatus = value; },
		setNotifyStatus(value) { notifyStatus = value; },
	};
}

test("parses 5h and weekly quotas by window duration and clamps percentages", () => {
	const quotas = parseQuotas(dualPayload(25, 150));
	assert.equal(quotas.fiveHour.remaining, 75);
	assert.equal(quotas.weekly.remaining, 0);
	assert.equal(quotas.fiveHour.resetAt, resetAt * 1000);
	const swapped = parseQuotas({
		rate_limit: { primary_window: bucket(10, WEEK_SECONDS), secondary_window: bucket(40, FIVE_HOUR_SECONDS) },
	});
	assert.equal(swapped.fiveHour.remaining, 60);
	assert.equal(swapped.weekly.remaining, 90);
	assert.equal(parseQuotas(weeklyOnlyPayload(5)).fiveHour, undefined);
	assert.equal(parseQuotas(weeklyOnlyPayload(5)).weekly.remaining, 95);
});

test("detects only transitions from non-full to full", () => {
	const quota = (remaining) => ({ remaining });
	assert.equal(resetBecameFull(undefined, quota(100)), false);
	assert.equal(resetBecameFull(quota(70), quota(100)), true);
	assert.equal(resetBecameFull(quota(0), quota(100)), true);
	assert.equal(resetBecameFull(quota(100), quota(100)), false);
	assert.equal(resetBecameFull(quota(70), quota(99)), false);
	assert.equal(resetBecameFull(quota(70), undefined), false);
});

test("decodes account id claim and formats percentages", () => {
	assert.equal(accountIdFromToken(token), "test-account");
	assert.equal(accountIdFromToken("bad"), undefined);
	assert.equal(formatPercent(99.56), "99.6");
	assert.equal(formatPercent(100), "100");
});

test("notifies once when 5h quota returns to 100%", async (t) => {
	const h = setup(t, { payload: dualPayload(40, 20) });
	await h.command("check");
	assert.equal(h.notifyCalls().length, 0);

	h.setPayload(dualPayload(0, 20));
	await h.command("check");
	assert.equal(h.notifyCalls().length, 1);
	const notifyUrl = h.notifyCalls()[0].url;
	assert.equal(notifyUrl.searchParams.get("text"), "[Pi] Codex 5h 额度已重置为 100%");
	assert.match(notifyUrl.searchParams.get("desp"), /周额度剩余：80%/);
	assert.equal(h.notifyCalls()[0].init.redirect, "error");

	// Remaining at 100 does not re-notify.
	await h.command("check");
	assert.equal(h.notifyCalls().length, 1);

	// A later consumption and reset notifies again.
	h.setPayload(dualPayload(100, 20));
	await h.command("check");
	h.setPayload(dualPayload(0, 20));
	await h.command("check");
	assert.equal(h.notifyCalls().length, 2);
});

test("does not notify on startup when 5h quota is already 100%", async (t) => {
	const h = setup(t, { payload: dualPayload(0, 20) });
	await h.command("check");
	await h.command("check");
	assert.equal(h.notifyCalls().length, 0);
});

test("weekly-only plans never trigger a 5h notification", async (t) => {
	const h = setup(t, { payload: weeklyOnlyPayload(15) });
	await h.command("check");
	h.setPayload(weeklyOnlyPayload(0));
	await h.command("check");
	assert.equal(h.notifyCalls().length, 0);
	assert.ok(h.notices.some((n) => n.text.includes("周剩余 100%")));
});

test("keeps previous observation through API failures and still detects reset", async (t) => {
	const h = setup(t, { payload: dualPayload(60, 10) });
	await h.command("check");
	h.setUsageStatus(503);
	await h.command("check");
	assert.ok(h.notices.some((n) => n.text.includes("额度接口 HTTP 503")));
	h.setUsageStatus(200);
	h.setPayload(dualPayload(0, 10));
	await h.command("check");
	assert.equal(h.notifyCalls().length, 1);
});

test("uses auth headers for account id and respects disabled wechat config", async (t) => {
	const h = setup(t, {
		payload: dualPayload(50, 10),
		config: { enabled: false },
		authImpl: async () => ({
			auth: { apiKey: "opaque-token", headers: { "ChatGPT-Account-Id": "header-account" } },
		}),
	});
	await h.command("check");
	assert.equal(h.usageCalls()[0].init.headers["ChatGPT-Account-Id"], "header-account");
	h.setPayload(dualPayload(0, 10));
	await h.command("check");
	assert.equal(h.notifyCalls().length, 0);
});

test("warns without leaking endpoint when notification fails", async (t) => {
	const h = setup(t, { payload: dualPayload(50, 10) });
	h.setNotifyStatus(500);
	await h.command("check");
	h.setPayload(dualPayload(0, 10));
	await h.command("check");
	assert.equal(h.notifyCalls().length, 1);
	assert.ok(h.notices.some((n) => n.level === "warning" && n.text.includes("通知服务 HTTP 500")));
	assert.ok(h.notices.every((n) => !n.text.includes("example.invalid")));
});

test("session_start starts polling and session_shutdown stops it", async (t) => {
	const h = setup(t, { payload: dualPayload(40, 20) });
	await h.emit("session_start");
	await waitFor(() => h.usageCalls().length === 1);
	await waitFor(() => h.ctx);
	await h.emit("session_shutdown");
	const count = h.usageCalls().length;
	await wait(30);
	assert.equal(h.usageCalls().length, count);
});

test("check command triggers immediate fetch even when monitoring is off", async (t) => {
	const h = setup(t, { payload: dualPayload(40, 20) });
	await h.command("off");
	await h.command("check");
	assert.equal(h.usageCalls().length, 1);
	assert.ok(h.notices.some((n) => n.text.includes("已关闭") && n.text.includes("5h 剩余 60%")));
});
