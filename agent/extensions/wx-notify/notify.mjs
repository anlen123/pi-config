import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export const AGENTS = Object.freeze({ pi: "Pi", qoder: "Qoder", workbuddy: "WorkBuddy" });

export const DEFAULTS = Object.freeze({
  enabled: true,
  title: "[{agent}][{status}] {prompt}",
  description: "状态：{status}\n本轮提问：{prompt}\n项目：{project}\n时间：{time}",
  includePrompt: false,
  notifyOnWaiting: true,
  timeoutMs: 5000,
});

export function configPath() {
  return process.env.AGENT_WX_NOTIFY_CONFIG || join(homedir(), ".config", "agent-wx-notify", "config.json");
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const clip = (value, length) => Array.from(value).slice(0, length).join("");

// Only a bounded excerpt of explicitly submitted user text is retained, never a transcript.
export function promptPreview(value) {
  return typeof value === "string" ? clip(value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/gu, " ").trim(), 120) : "";
}

export function renderTemplate(template, values) {
  return template.replace(/\{(agent|project|time|status|prompt)\}/g, (_, key) => values[key]);
}

export async function loadConfig(agent, path = configPath()) {
  // Windows editors / PowerShell may save UTF-8 with a BOM.
  const raw = JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
  if (!isObject(raw) || !Object.hasOwn(AGENTS, agent)) throw new Error("config");
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") throw new Error("config");
  if (raw.agents !== undefined && !isObject(raw.agents)) throw new Error("config");
  const override = raw.agents?.[agent] ?? {};
  if (!isObject(override)) throw new Error("config");
  if (override.enabled !== undefined && typeof override.enabled !== "boolean") throw new Error("config");
  if (raw.enabled === false || override.enabled === false) return { enabled: false };

  const config = { ...DEFAULTS, ...raw, ...override };
  if (typeof config.includePrompt !== "boolean" || typeof config.notifyOnWaiting !== "boolean") throw new Error("config");
  if (typeof config.title !== "string" || !config.title.trim() || typeof config.description !== "string") {
    throw new Error("config");
  }
  if (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 100 || config.timeoutMs > 10000) {
    throw new Error("config");
  }
  if (typeof config.endpoint !== "string") throw new Error("config");
  const url = new URL(config.endpoint);
  // HTTP is only allowed for loopback integration tests; real endpoints must use HTTPS.
  const localHttp = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !localHttp) || url.username || url.password || url.hash) {
    throw new Error("config");
  }
  return config;
}

export function notificationUrl(config, agent, cwd, now = new Date(), context = {}) {
  const values = {
    agent: AGENTS[agent],
    project: basename(cwd || "") || "未命名项目",
    time: now.toLocaleString("zh-CN", { hour12: false }),
    status: context.event === "waiting" ? (context.reason === "permission" ? "待授权" : "待选择") : "已完成",
    prompt: (config.includePrompt && promptPreview(context.prompt)) || "当前会话",
  };
  const url = new URL(config.endpoint);
  url.searchParams.set("text", clip(renderTemplate(config.title, values), 80));
  url.searchParams.set("desp", clip(renderTemplate(config.description, values), 600));
  return url;
}

// Return only sanitized errors: fetch errors can contain the private push URL/token.
// Never retry automatically (a timed-out GET may already have delivered the notification).
export async function notify(agent, cwd, options = {}) {
  let config;
  try {
    config = await loadConfig(agent, options.configPath);
  } catch {
    return { status: "error", reason: "通知配置缺失或无效，请检查本地 config.json" };
  }
  if (!config.enabled || (options.context?.event === "waiting" && !config.notifyOnWaiting)) return { status: "skipped" };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeoutMs);
  let response;
  try {
    response = await (options.fetchImpl ?? fetch)(notificationUrl(config, agent, cwd, new Date(), options.context), {
      method: "GET",
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) return { status: "error", reason: `通知服务 HTTP ${response.status}` };
    // HTTP success does not guarantee that WeChat has delivered the notification.
    return { status: "sent" };
  } catch {
    return { status: "error", reason: controller.signal.aborted ? "通知请求超时" : "通知请求失败，请检查网络或服务" };
  } finally {
    clearTimeout(timeout);
    // Do not retain/read response bodies, which may echo private information.
    try { await response?.body?.cancel(); } catch { /* Notification-only. */ }
  }
}
