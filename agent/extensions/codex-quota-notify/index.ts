import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfig } from "../wx-notify/notify.mjs";
import {
	accountIdFromToken,
	formatPercent,
	parseQuotas,
	resetBecameFull,
	USAGE_URL,
	type Quota,
	type Quotas,
} from "./quota.ts";

const PROVIDER = "openai-codex";
const POLL_MS = 60_000;
const TIMEOUT_MS = 12_000;

interface WechatResult {
	status: "sent" | "skipped" | "error";
	reason?: string;
}

const clip = (value: string, length: number) => Array.from(value).slice(0, length).join("");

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

function formatTime(ms: number | undefined): string {
	return ms === undefined ? "未知" : new Date(ms).toLocaleString("zh-CN", { hour12: false });
}

async function sendResetNotification(quotas: Quotas): Promise<WechatResult> {
	let loaded: Record<string, unknown>;
	try {
		loaded = await loadConfig("pi") as Record<string, unknown>;
	} catch {
		return { status: "error", reason: "通知配置缺失或无效，请检查本地 config.json" };
	}
	if (loaded.enabled === false) return { status: "skipped" };
	const endpoint = loaded.endpoint;
	if (typeof endpoint !== "string") return { status: "error", reason: "通知配置缺失或无效，请检查本地 config.json" };
	const timeoutMs = typeof loaded.timeoutMs === "number" ? loaded.timeoutMs : 5000;

	const title = "[Pi] Codex 5h 额度已重置为 100%";
	const weekly = quotas.weekly ? `${formatPercent(quotas.weekly.remaining)}%` : "未知";
	const desp = [
		"Pi 登录的 OpenAI (Codex) 5 小时额度已重新变为 100%。",
		`周额度剩余：${weekly}`,
		`5h 重置时间：${formatTime(quotas.fiveHour?.resetAt)}`,
		`时间：${new Date().toLocaleString("zh-CN", { hour12: false })}`,
	].join("\n");

	const url = new URL(endpoint);
	url.searchParams.set("text", clip(title, 80));
	url.searchParams.set("desp", clip(desp, 600));

	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), timeoutMs);
	timeout.unref?.();
	let response: Response | undefined;
	try {
		response = await fetch(url, { method: "GET", redirect: "error", signal: controller.signal });
		if (!response.ok) return { status: "error", reason: `通知服务 HTTP ${response.status}` };
		return { status: "sent" };
	} catch {
		return { status: "error", reason: controller.signal.aborted ? "通知请求超时" : "通知请求失败，请检查网络或服务" };
	} finally {
		clearTimeout(timeout);
		try { await response?.body?.cancel(); } catch { /* Notification-only. */ }
	}
}

export default function codexQuotaNotify(pi: ExtensionAPI) {
	let context: ExtensionContext | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let controller: AbortController | undefined;
	let pending: Promise<void> | undefined;
	let revision = 0;
	let enabled = true;
	let lastFiveHour: Quota | undefined;
	let lastWeekly: Quota | undefined;
	let lastUpdatedAt: number | undefined;
	let problem: string | undefined;

	async function refresh(manual = false): Promise<void> {
		const ctx = context;
		if (!ctx) return;
		if (!manual && !enabled) return;
		if (pending) {
			await pending;
			if (!manual) return;
		}
		const currentRevision = revision;
		const abort = new AbortController();
		controller = abort;
		const timeout = setTimeout(() => abort.abort(), TIMEOUT_MS);
		timeout.unref?.();

		const request = (async () => {
			try {
				// Pi serializes OAuth refresh; do not read or write auth.json ourselves.
				const resolved = await abortable(ctx.modelRegistry.getProviderAuth(PROVIDER), abort.signal);
				if (abort.signal.aborted || revision !== currentRevision) return;
				const access = resolved?.auth?.apiKey;
				if (!access) throw new Error("未找到 openai-codex 登录凭据");
				const authHeaders = Object.entries(resolved?.auth?.headers ?? {});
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
				if (abort.signal.aborted || revision !== currentRevision) return;

				const previousFiveHour = lastFiveHour;
				if (quotas.fiveHour) lastFiveHour = quotas.fiveHour;
				if (quotas.weekly) lastWeekly = quotas.weekly;
				lastUpdatedAt = Date.now();
				problem = undefined;

				if (resetBecameFull(previousFiveHour, quotas.fiveHour)) {
					const result = await sendResetNotification(quotas);
					if (result.status === "error" && ctx.hasUI) {
						ctx.ui.notify(`微信通知：${result.reason}`, "warning");
					}
				}
			} catch (error) {
				if (revision !== currentRevision) return;
				// Never surface arbitrary network errors that might contain credentials.
				if (abort.signal.aborted) problem = "额度查询超时";
				else if (error instanceof Error && /^(未找到|无法识别|额度接口 HTTP|接口未返回)/.test(error.message)) problem = error.message;
				else problem = "额度查询失败（网络或接口异常）";
			} finally {
				clearTimeout(timeout);
				if (revision === currentRevision) controller = undefined;
			}
		})();
		pending = request;
		try {
			await request;
		} finally {
			if (pending === request) pending = undefined;
		}
	}

	function activate(ctx: ExtensionContext) {
		context = ctx;
		if (!timer) {
			timer = setInterval(() => { void refresh(); }, POLL_MS);
			timer.unref?.();
		}
		void refresh();
	}

	function deactivate() {
		if (timer) clearInterval(timer);
		timer = undefined;
		revision++;
		controller?.abort();
		controller = undefined;
		pending = undefined;
		context = undefined;
	}

	function summary(): string {
		const five = lastFiveHour ? `${formatPercent(lastFiveHour.remaining)}%（重置 ${formatTime(lastFiveHour.resetAt)}）` : "--";
		const week = lastWeekly ? `${formatPercent(lastWeekly.remaining)}%（重置 ${formatTime(lastWeekly.resetAt)}）` : "--";
		const updated = lastUpdatedAt === undefined ? "尚未获取" : formatTime(lastUpdatedAt);
		const state = enabled ? "监控中" : "已关闭";
		return `Codex 额度（${state}）：5h 剩余 ${five}；周剩余 ${week}；上次更新 ${updated}${problem ? `；${problem}` : ""}`;
	}

	pi.on("session_start", (_event, ctx) => activate(ctx));
	pi.on("session_shutdown", () => deactivate());

	pi.registerCommand("codex-quota-notify", {
		description: "Codex 5h/周额度监控：每分钟查询，5h 恢复 100% 时发微信；check 立即查询，test 测试通知，on/off 开关",
		handler: async (args, ctx) => {
			const action = args.trim().toLowerCase() || "status";
			if (action === "on") {
				enabled = true;
			} else if (action === "off") {
				enabled = false;
			} else if (action === "check") {
				context = context ?? ctx;
				await refresh(true);
			} else if (action === "test") {
				const result = await sendResetNotification({ fiveHour: lastFiveHour, weekly: lastWeekly });
				if (ctx.hasUI) {
					const message = result.status === "sent" ? "测试通知请求已发送" : result.status === "skipped" ? "通知已关闭" : result.reason ?? "通知发送失败";
					ctx.ui.notify(message, result.status === "error" ? "warning" : "info");
				}
				return;
			} else if (action !== "status") {
				if (ctx.hasUI) ctx.ui.notify("用法：/codex-quota-notify [status|check|test|on|off]", "warning");
				return;
			}
			if (ctx.hasUI) ctx.ui.notify(summary(), problem ? "warning" : "info");
		},
	});
}
