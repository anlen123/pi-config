import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { DEFAULTS, loadConfig, notificationUrl, notify, renderTemplate } from "../notify.mjs";
import wxNotify, { registerPi } from "../index.js";
import { handleStop } from "../qoder-hook.mjs";

const fakeEndpoint = "https://example.invalid/private-token.send";
async function configFile(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), "wx-notify-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  await writeFile(path, JSON.stringify({ endpoint: fakeEndpoint, ...overrides }));
  return path;
}
async function localServer(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}/token.send`;
}
async function runHook(path, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../qoder-hook.mjs", import.meta.url))], {
      env: { ...process.env, AGENT_WX_NOTIFY_CONFIG: path },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("hook hung")); }, 5000);
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    child.on("error", reject);
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  });
}

test("中文、自定义模板和 GET 参数准确编码；不传完整路径", () => {
  const config = { ...DEFAULTS, endpoint: `${fakeEndpoint}?text=old&desp=old&extra=1`, title: "{agent} 黄金&大涨", description: "{project} + 100元\n{time}" };
  const url = notificationUrl(config, "pi", "/private/my project", new Date("2026-01-01T00:00:00Z"));
  assert.equal(url.searchParams.get("text"), "Pi 黄金&大涨");
  assert.match(url.searchParams.get("desp"), /^my project \+ 100元\n/);
  assert.equal(url.searchParams.getAll("text").length, 1);
  assert.equal(url.searchParams.get("extra"), "1");
  assert.ok(!url.href.includes("private/my"));
  assert.equal(renderTemplate("{project} {unknown}", { project: "{agent}" }), "{agent} {unknown}");
});

test("限制通知长度且不破坏 emoji", () => {
  const url = notificationUrl({ ...DEFAULTS, endpoint: fakeEndpoint, title: "😀".repeat(100), description: "中".repeat(800) }, "qoder", "/tmp");
  assert.equal(Array.from(url.searchParams.get("text")).length, 80);
  assert.equal(Array.from(url.searchParams.get("desp")).length, 600);
});

test("公共默认值、独立配置和配置热更新", async (t) => {
  const path = await configFile(t, { agents: { pi: { title: "Pi 完成啦" }, qoder: { enabled: false } } });
  assert.equal((await loadConfig("pi", path)).title, "Pi 完成啦");
  assert.equal((await loadConfig("pi", path)).timeoutMs, 5000);
  assert.equal((await notify("qoder", "/tmp", { configPath: path })).status, "skipped");
  await writeFile(path, JSON.stringify({ enabled: false, agents: { pi: { enabled: true } } }));
  assert.equal((await notify("pi", "/tmp", { configPath: path })).status, "skipped");
});

test("错误配置不发请求且不泄露令牌", async (t) => {
  for (const overrides of [
    { timeoutMs: 0 }, { timeoutMs: 10001 }, { timeoutMs: "5000" },
    { endpoint: "http://example.com/private-token" }, { endpoint: "file:///private-token" },
    { endpoint: "https://user:private-token@example.com" }, { title: 1 }, { enabled: "false" },
    { agents: [] }, { agents: { pi: true } }, { description: null },
  ]) {
    const path = await configFile(t, overrides);
    const result = await notify("pi", "/tmp", { configPath: path, fetchImpl: () => assert.fail("must not fetch") });
    assert.equal(result.status, "error");
    assert.ok(!result.reason.includes("private-token"));
  }
  const path = await configFile(t);
  await writeFile(path, "{broken");
  assert.equal((await notify("pi", "/tmp", { configPath: path })).status, "error");
  assert.equal((await notify("pi", "/tmp", { configPath: `${path}.missing` })).status, "error");
});

test("真实本地 HTTP 集成：GET、中文编码和隐私", async (t) => {
  const requests = [];
  const endpoint = await localServer(t, (req, res) => {
    requests.push({ method: req.method, url: new URL(req.url, "http://localhost") });
    res.end("ok");
  });
  const path = await configFile(t, { endpoint });
  const result = await notify("pi", "/secret/测试项目", { configPath: path });
  assert.equal(result.status, "sent");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "GET");
  assert.equal(requests[0].url.searchParams.get("text"), "[Pi][已完成] 当前会话");
  assert.match(requests[0].url.searchParams.get("desp"), /项目：测试项目/);
  assert.ok(!requests[0].url.href.includes("secret"));
});

test("HTTP 失败、网络错误和重定向均不重试、不泄密", async (t) => {
  const path = await configFile(t);
  let attempts = 0;
  const result = await notify("pi", "", { configPath: path, fetchImpl: async (_url, options) => {
    attempts++;
    assert.equal(options.redirect, "error");
    throw new Error(fakeEndpoint);
  } });
  assert.equal(attempts, 1);
  assert.equal(result.status, "error");
  assert.ok(!result.reason.includes(fakeEndpoint));
  const failed = await notify("pi", "", { configPath: path, fetchImpl: async () => new Response("error", { status: 503 }) });
  assert.match(failed.reason, /503/);
  let hits = 0;
  const endpoint = await localServer(t, (_req, res) => { hits++; res.writeHead(302, { Location: "/leak" }); res.end(); });
  const localPath = await configFile(t, { endpoint });
  assert.equal((await notify("pi", "", { configPath: localPath })).status, "error");
  assert.equal(hits, 1);
});

test("慢服务器到期中断请求", async (t) => {
  const endpoint = await localServer(t, () => {});
  const path = await configFile(t, { endpoint, timeoutMs: 100 });
  const started = Date.now();
  assert.match((await notify("pi", "", { configPath: path })).reason, /超时/);
  assert.ok(Date.now() - started < 2000);
});

test("Pi 完成使用 agent_settled，中断不通知；手动测试需显式触发", async () => {
  const events = new Map(), commands = new Map(), sent = [], messages = [];
  const pi = { on: (name, handler) => events.set(name, handler), registerCommand: (name, command) => commands.set(name, command) };
  const ctx = { cwd: "/tmp/project", hasUI: true, ui: { notify: (...args) => messages.push(args) } };
  registerPi(pi, async (...args) => { sent.push(args); return { status: "sent" }; });
  assert.ok(events.has("agent_settled"));
  assert.ok(!events.has("agent_end"));
  await events.get("agent_settled")({ aborted: true }, ctx);
  assert.equal(sent.length, 0);
  await events.get("agent_settled")({ aborted: false }, ctx);
  assert.deepEqual(sent, [["pi", ctx.cwd, { context: { event: "completed", prompt: "" } }]]);
  await commands.get("wx-notify").handler("", ctx);
  assert.equal(sent.length, 1);
  await commands.get("wx-notify").handler("test", ctx);
  assert.equal(sent.length, 2);
  assert.equal(messages.at(-1)[0], "通知请求已发送");
  const defaults = [];
  wxNotify({ on: (name) => defaults.push(name), registerCommand: () => {} });
  assert.ok(defaults.includes("agent_settled"));
  assert.ok(defaults.includes("ui_prompt_start"));
});

test("Pi 网络失败仅提示，不抛错；无 UI 时静默", async () => {
  let handler, warnings = 0;
  registerPi({ on: (_name, fn) => { handler = fn; }, registerCommand: () => {} }, async () => ({ status: "error", reason: "通知请求超时" }));
  const ctx = { cwd: "/tmp", hasUI: true, ui: { notify: () => { warnings++; } } };
  await handler({ aborted: false }, ctx);
  assert.equal(warnings, 1);
  await handler({ aborted: false }, { ...ctx, hasUI: false });
  assert.equal(warnings, 1);
});

test("Qoder 忽略子代理和 Stop 重入，不读取回复内容", async () => {
  const sent = [];
  const send = async (...args) => { sent.push(args); return { status: "sent" }; };
  for (const input of [null, {}, { hook_event_name: "SubagentStop" }, { hook_event_name: "Stop", stop_hook_active: true }]) {
    assert.equal((await handleStop(input, send)).status, "skipped");
  }
  const input = { hook_event_name: "Stop", cwd: "/tmp/project", get last_assistant_message() { assert.fail("private text must not be read"); } };
  await handleStop(input, send);
  assert.deepEqual(sent, [["qoder", input.cwd]]);
});

test("Qoder 可执行 Hook 集成：发送 GET，stdout 为空，失败仍退出 0", async (t) => {
  const requests = [];
  const endpoint = await localServer(t, (req, res) => { requests.push(req.url); res.end("ok"); });
  const path = await configFile(t, { endpoint });
  assert.deepEqual(await runHook(path, { hook_event_name: "Stop", cwd: "/private/demo", last_assistant_message: "TOP_SECRET" }), { code: 0, stdout: "", stderr: "" });
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0], endpoint).searchParams.get("text"), "[Qoder][已完成] 当前会话");
  assert.ok(!requests[0].includes("TOP_SECRET"));
  await runHook(path, { hook_event_name: "Stop", stop_hook_active: true });
  await runHook(path, { hook_event_name: "SubagentStop" });
  assert.equal(requests.length, 1);
  const invalid = await runHook(path, "{invalid");
  assert.equal(invalid.code, 0);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /通知输入无效/);
  const missing = await runHook(`${path}.missing`, { hook_event_name: "Stop" });
  assert.equal(missing.code, 0);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /配置缺失/);
});
