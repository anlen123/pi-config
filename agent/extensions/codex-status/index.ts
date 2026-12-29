import { FooterComponent, type ExtensionAPI, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
	accountIdFromToken,
	countSessionTokens,
	formatPercent,
	formatTokens,
	parseQuotaHeaders,
	parseQuotas,
	QUOTA_WINDOWS,
	quotaConsumed,
	USAGE_URL,
	type Quota,
	type Quotas,
	type QuotaWindow,
} from "./status.ts";

import { readFileSync, watchFile, unwatchFile } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PROVIDER = "openai-codex";
const ratioTag = (name?: string) => name?.match(/\[\d+(?:\.\d+)?×\]$/u)?.[0];
const POLL_MS = 60_000;
const TIMEOUT_MS = 12_000;
const REPAINT_KEY = "codex-status-refresh";

type Samples = Partial<Record<QuotaWindow, Quota & { updatedAt: number; stale?: boolean }>>;
type Layout = "full" | "compact" | "brief";

interface DialogueBaseline {
	tokens: number;
	quotas: Quotas;
}

interface DialogueSummary {
	tokens: number;
	percent: Partial<Record<QuotaWindow, number>>;
}

/** Auth resolution is not cancellable through ModelRegistry, so bound our wait too. */
function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(new Error("额度查询超时"));
		signal.addEventListener("abort", onAbort, { once: true });
		if (signal.aborted) onAbort();
		operation.then(
			(value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
			(error) => { signal.removeEventListener("abort", onAbort); reject(error); },
		);
	});
}

/** Append to the existing model line without replacing Pi's footer or other statuses. */
export default function codexStatus(pi: ExtensionAPI) {
	let context: ExtensionContext | undefined;
	let samples: Samples = {};
	let lastAttempt = 0;
	let problem: string | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let controller: AbortController | undefined;
	let pending: Promise<void> | undefined;
	let revision = 0;
	let ratio: string | undefined;
	let stopWatching: (() => void) | undefined;
	let restoreFooter: (() => void) | undefined;
	let tokenCache: { sessionId: string; leafId: string | null; tokens: number } | undefined;
	let activeDialogue: DialogueBaseline | undefined;
	let lastDialogue: DialogueSummary | undefined;

	function repaint() {
		// Removing our (never displayed) status key also requests a TUI render.
		context?.ui.setStatus(REPAINT_KEY, undefined);
	}

	function tokens(ctx: ExtensionContext) {
		const manager = ctx.sessionManager;
		const sessionId = manager.getSessionId();
		const leafId = manager.getLeafId();
		if (!tokenCache || tokenCache.sessionId !== sessionId || tokenCache.leafId !== leafId) {
			tokenCache = { sessionId, leafId, tokens: countSessionTokens(manager.getEntries()) };
		}
		return tokenCache.tokens;
	}

	function updateSamples(quotas: Quotas, pollStart?: Samples) {
		for (const key of QUOTA_WINDOWS) {
			const current = samples[key];
			// A header may have updated just one window while the poll was in flight.
			if (pollStart && current !== pollStart[key]) continue;
			const quota = quotas[key];
			if (quota) samples[key] = { ...quota, updatedAt: Date.now() };
			else if (pollStart && current) samples[key] = { ...current, stale: true };
		}
	}

	function freshQuota(key: QuotaWindow) {
		const sample = samples[key];
		return sample && !sample.stale && Date.now() - sample.updatedAt <= POLL_MS * 3 ? sample : undefined;
	}

	function quotaText(key: QuotaWindow, layout: Layout = "full", theme?: Theme) {
		const label = key === "fiveHour" ? "5h" : "周";
		const sample = samples[key];
		const expired = sample?.resetAt !== undefined && Date.now() >= sample.resetAt;
		const fresh = freshQuota(key);
		let value = "--";
		let color: "dim" | "error" | "warning" | "success" = "dim";
		if (sample && !expired) {
			value = `${formatPercent(sample.remaining)}%${fresh ? "" : "~"}`;
			if (fresh) color = sample.remaining <= 10 ? "error" : sample.remaining <= 25 ? "warning" : "success";
		}
		if (sample && lastDialogue && layout !== "brief") {
			const delta = lastDialogue.percent[key];
			value += `（${delta === undefined ? "--" : `${formatPercent(delta)}%`}）`;
		}
		const text = `${label}${layout === "full" ? "剩余 " : " "}${value}`;
		return theme ? theme.fg(color, text) : text;
	}

	function suffixText(theme: Theme, total: string, layout: Layout) {
		const quotas = QUOTA_WINDOWS.map((key) => quotaText(key, layout, theme));
		const delta = lastDialogue && layout !== "brief" ? `（${formatTokens(lastDialogue.tokens)}）` : "";
		const count = theme.fg("dim", `${layout === "full" ? "Token" : "T"} ${total}${delta}`);
		return ` · ${quotas.join(" · ")} · ${count}`;
	}

	function decorateFooter() {
		if (restoreFooter) return;
		const original = FooterComponent.prototype.render;
		const decorated = function (this: FooterComponent, width: number): string[] {
			const lines = [...original.call(this, width)];
			const ctx = context;
			if (!ctx?.model || lines.length < 2 || width < 1) return lines;
			if (ctx.model.provider !== PROVIDER) {
				if (!ratio || !["8w8", "8w8-welfare"].includes(ctx.model.provider)) return lines;
				const suffix = ctx.ui.theme.fg("accent", ratio);
				const room = width - visibleWidth(suffix) - 1;
				const reduced = room > 0 ? original.call(this, room)[1] : "";
				if (reduced.includes(ctx.model.id)) {
					lines[1] = reduced + " " + suffix;
				} else {
					const model = room > 0 ? truncateToWidth(ctx.model.id, room, "…") + " " : "";
					const right = truncateToWidth(model + suffix, width, "");
					const leftRoom = width - visibleWidth(right);
					const left = leftRoom > 2 ? truncateToWidth(lines[1].split(/ {2,}/)[0], leftRoom - 2, "…") : "";
					lines[1] = left + " ".repeat(Math.max(0, leftRoom - visibleWidth(left))) + right;
				}
				return lines;
			}

			const total = formatTokens(tokens(ctx));
			const theme = ctx.ui.theme;
			const suffixRoom = width - visibleWidth(ctx.model.id) - 2;
			let suffix = suffixText(theme, total, "full");
			if (visibleWidth(suffix) > suffixRoom) suffix = suffixText(theme, total, "compact");
			if (lastDialogue && visibleWidth(suffix) > suffixRoom) suffix = suffixText(theme, total, "brief");

			const available = Math.max(0, width - visibleWidth(suffix));
			const reduced = available > 0 ? original.call(this, available)[1] : "";
			if (reduced.includes(ctx.model.id)) {
				lines[1] = truncateToWidth(reduced + suffix, width, "");
			} else {
				// Pi normally prioritizes left-hand stats on narrow terminals. Here keep
				// the model and requested counters visible, trimming the left stats first.
				const label = ctx.model.id + (ctx.model.reasoning ? ` • ${ctx.thinkingLevel ?? "off"}` : "");
				const right = theme.fg("dim", label) + suffix;
				const room = width - visibleWidth(right) - 2;
				if (room > 0) {
					const left = truncateToWidth(lines[1].split(/ {2,}/)[0], room, "…");
					lines[1] = left + " ".repeat(width - visibleWidth(left) - visibleWidth(right)) + right;
				} else {
					const model = truncateToWidth(theme.fg("dim", ctx.model.id), available, "…");
					lines[1] = truncateToWidth(model + suffix, width, "");
				}
			}
			return lines;
		};
		FooterComponent.prototype.render = decorated;
		restoreFooter = () => {
			// Do not overwrite a subsequent decorator installed by another extension.
			if (FooterComponent.prototype.render === decorated) FooterComponent.prototype.render = original;
			restoreFooter = undefined;
		};
	}

	async function refresh(force = false): Promise<void> {
		const ctx = context;
		const model = ctx?.model;
		if (!ctx?.hasUI || model?.provider !== PROVIDER) return;
		if (pending) {
			const queuedRevision = revision;
			await pending;
			// A dialogue endpoint needs a sample requested after the boundary,
			// not a poll that was already running while tokens were being spent.
			if (force && revision === queuedRevision) return refresh(true);
			return;
		}
		if (!force && Date.now() - lastAttempt < POLL_MS) return;
		lastAttempt = Date.now();
		const currentRevision = revision;
		const pollStart = { ...samples };
		const abort = new AbortController();
		controller = abort;
		const timeout = setTimeout(() => abort.abort(), TIMEOUT_MS);
		timeout.unref?.();

		const request = (async () => {
			try {
				if (!ctx.modelRegistry.isUsingOAuth(model)) throw new Error("需要 Codex OAuth 登录");
				// Pi serializes OAuth refresh; do not read/write auth.json ourselves.
				const resolved = await abortable(ctx.modelRegistry.getProviderAuth(PROVIDER), abort.signal);
				if (abort.signal.aborted || revision !== currentRevision) return;
				const access = resolved?.auth.apiKey;
				if (!access) throw new Error("未获取到 Codex 登录凭据");
				const authHeaders = Object.entries(resolved?.auth.headers ?? {});
				const account = authHeaders.find(([key]) => key.toLowerCase() === "chatgpt-account-id")?.[1]
					?? accountIdFromToken(access);
				if (!account) throw new Error("无法识别 Codex 账号");
				const response = await fetch(USAGE_URL, {
					headers: { Authorization: `Bearer ${access}`, "ChatGPT-Account-Id": account, Accept: "application/json" },
					signal: abort.signal,
					redirect: "error",
				});
				if (!response.ok) {
					await response.body?.cancel();
					throw new Error(`额度接口 HTTP ${response.status}`);
				}
				const quotas = parseQuotas(await response.json());
				if (!quotas.fiveHour && !quotas.weekly) throw new Error("接口未返回 5 小时或周额度");
				if (revision !== currentRevision) return;
				updateSamples(quotas, pollStart);
				problem = undefined;
			} catch (error) {
				if (revision !== currentRevision) return;
				updateSamples({}, pollStart);
				// Never surface arbitrary network errors that might contain credentials.
				if (abort.signal.aborted) problem = "额度查询超时";
				else if (error instanceof Error && /^(需要|未获取到|无法识别|额度接口 HTTP|接口未返回)/.test(error.message)) problem = error.message;
				else problem = "额度查询失败（网络或接口异常）";
			} finally {
				clearTimeout(timeout);
				if (revision === currentRevision) {
					controller = undefined;
					repaint();
				}
			}
		})();
		pending = request;
		try {
			await request;
		} finally {
			if (pending === request) pending = undefined;
		}
	}

	async function startDialogue(ctx: ExtensionContext) {
		if (!context || ctx.model?.provider !== PROVIDER || activeDialogue) return;
		const baseline: DialogueBaseline = { tokens: tokens(ctx), quotas: {} };
		activeDialogue = baseline;
		const startedRevision = revision;
		// These start events are awaited by Pi: sample quota before the first
		// model request. Repeated agent_start events from retries keep this baseline.
		await refresh(true);
		if (revision !== startedRevision || activeDialogue !== baseline) return;
		for (const key of QUOTA_WINDOWS) baseline.quotas[key] = freshQuota(key);
	}

	function finishDialogue(ctx: ExtensionContext) {
		const baseline = activeDialogue;
		if (!context || ctx.model?.provider !== PROVIDER || !baseline) return;
		activeDialogue = undefined;
		tokenCache = undefined;
		const summary: DialogueSummary = { tokens: Math.max(0, tokens(ctx) - baseline.tokens), percent: {} };
		lastDialogue = summary;
		const finishedRevision = revision;
		repaint();
		// Display Token immediately; quota is updated in the background so Pi
		// becomes idle without waiting on another network request.
		void refresh(true).then(() => {
			if (revision !== finishedRevision || lastDialogue !== summary) return;
			for (const key of QUOTA_WINDOWS) summary.percent[key] = quotaConsumed(baseline.quotas[key], freshQuota(key));
			repaint();
		});
	}

	function deactivate() {
		stopWatching?.();
		stopWatching = undefined;
		ratio = undefined;
		revision++;
		if (timer) clearInterval(timer);
		timer = undefined;
		controller?.abort();
		controller = undefined;
		pending = undefined;
		restoreFooter?.();
		context = undefined;
		samples = {};
		lastAttempt = 0;
		problem = undefined;
		tokenCache = undefined;
		activeDialogue = undefined;
		lastDialogue = undefined;
	}

	function activate(ctx: ExtensionContext) {
		if (context && ctx.hasUI && ctx.model?.provider === PROVIDER && ctx.sessionManager.getSessionId() === context.sessionManager.getSessionId()) {
			// Switching models within Codex must not lose the dialogue baseline
			// or the most recently completed dialogue's counters.
			context = ctx;
			tokenCache = undefined;
			repaint();
			void refresh();
			return;
		}
		deactivate();
		if (!ctx.hasUI || !ctx.model) return;
		const { provider, id, name } = ctx.model;
		if (provider === "8w8" || provider === "8w8-welfare") {
			context = ctx;
			ratio = ratioTag(name);
			const file = join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "models.json");
			const update = () => {
				if (context !== ctx) return;
				try {
					const models = JSON.parse(readFileSync(file, "utf8")).providers[provider]?.models;
					const tag = ratioTag(models?.find((m: { id: string }) => m.id === id)?.name);
					if (tag && tag !== ratio) { ratio = tag; repaint(); }
				} catch { /* Keep the last valid tag while the file is unavailable. */ }
			};
			decorateFooter();
			watchFile(file, { interval: 2000, persistent: false }, update);
			stopWatching = () => unwatchFile(file, update);
			update();
			repaint();
			return;
		}
		if (provider !== PROVIDER) return;
		context = ctx;
		decorateFooter();
		repaint();
		void refresh(true);
		timer = setInterval(() => { repaint(); void refresh(); }, POLL_MS);
		timer.unref?.();
	}

	pi.on("session_start", (_event, ctx) => activate(ctx));
	pi.on("model_select", (_event, ctx) => activate(ctx));
	pi.on("before_agent_start", (_event, ctx) => startDialogue(ctx));
	pi.on("agent_start", (_event, ctx) => startDialogue(ctx));
	pi.on("message_end", () => { tokenCache = undefined; repaint(); });
	pi.on("session_compact", () => { tokenCache = undefined; repaint(); });
	// agent_end is only a low-level boundary: retries/continuations can follow.
	pi.on("agent_settled", (_event, ctx) => finishDialogue(ctx));
	pi.on("session_shutdown", () => deactivate());
	pi.on("after_provider_response", (event, ctx) => {
		if (!context || ctx.model?.provider !== PROVIDER) return;
		const quotas = parseQuotaHeaders(event.headers);
		if (!quotas.fiveHour && !quotas.weekly) return;
		updateSamples(quotas);
		problem = undefined;
		repaint();
	});

	pi.registerCommand("codex-status", {
		description: "刷新 Codex 5 小时及周额度，查看本会话 Token 消耗",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) return;
			if (ctx.model?.provider !== PROVIDER) {
				ctx.ui.notify("请先切换到 openai-codex 模型。", "info");
				return;
			}
			await refresh(true);
			const count = tokens(ctx);
			const delta = lastDialogue ? `；最近完成对话 Token ${lastDialogue.tokens.toLocaleString("en-US")}` : "";
			const quotas = QUOTA_WINDOWS.map((key) => quotaText(key)).join("；");
			ctx.ui.notify(`${quotas}；本会话 Token ${count.toLocaleString("en-US")}（输入 + 输出 + 缓存）${delta}${problem ? `；${problem}` : ""}`, problem ? "warning" : "info");
		},
	});
}
