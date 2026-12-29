import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { loadConfig, notificationUrl } from "../notify.mjs";
import { handleStop } from "../qoder-hook.mjs";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "workbuddy-notify-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "config.json");
}

function runHook(configPath, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../workbuddy-hook.mjs", import.meta.url))], {
      env: { ...process.env, AGENT_WX_NOTIFY_CONFIG: configPath },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error("hook hung")); }, 5000);
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.end(input);
  });
}

test("WorkBuddy 独立配置、BOM 与 Agent 名称", async (t) => {
  const path = await fixture(t);
  await writeFile(path, '\uFEFF' + JSON.stringify({
    endpoint: "https://example.invalid/token.send",
    agents: { workbuddy: { title: "{agent} 完成啦", description: "{project}", enabled: true } },
  }));
  const config = await loadConfig("workbuddy", path);
  const url = notificationUrl(config, "workbuddy", "D:/工作目录/通知测试");
  assert.equal(url.searchParams.get("text"), "WorkBuddy 完成啦");
  assert.equal(url.searchParams.get("desp"), "通知测试");
  await assert.rejects(loadConfig("unknown", path));
});

test("WorkBuddy Stop 忽略子代理、重入且不读取聊天内容", async () => {
  const sent = [];
  const send = async (...args) => { sent.push(args); return { status: "sent" }; };
  await handleStop({ hook_event_name: "SubagentStop" }, send, "workbuddy");
  await handleStop({ hook_event_name: "Stop", stop_hook_active: true }, send, "workbuddy");
  assert.equal(sent.length, 0);
  await handleStop({ hook_event_name: "Stop", cwd: "D:/demo", get transcript_path() { assert.fail("must not read transcripts"); } }, send, "workbuddy");
  assert.deepEqual(sent, [["workbuddy", "D:/demo"]]);
});

test("WorkBuddy 原生入口发送一次 GET、保留中文，关闭后不发送", async (t) => {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method, url: new URL(req.url, "http://localhost") });
    res.end("ok");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  const path = await fixture(t);
  const config = { endpoint: `http://127.0.0.1:${server.address().port}/test.send` };
  await writeFile(path, JSON.stringify(config));
  const input = '\uFEFF' + JSON.stringify({ hook_event_name: "Stop", cwd: "D:/测试项目", last_assistant_message: "TOP_SECRET" });
  assert.deepEqual(await runHook(path, input), { code: 0, stdout: "", stderr: "" });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "GET");
  assert.equal(requests[0].url.searchParams.get("text"), "[WorkBuddy][已完成] 当前会话");
  assert.match(requests[0].url.searchParams.get("desp"), /项目：测试项目/);
  assert.ok(!requests[0].url.href.includes("TOP_SECRET"));
  await writeFile(path, JSON.stringify({ ...config, agents: { workbuddy: { enabled: false } } }));
  assert.deepEqual(await runHook(path, input), { code: 0, stdout: "", stderr: "" });
  assert.equal(requests.length, 1);
  const malformed = await runHook(path, "{invalid");
  assert.equal(malformed.code, 0);
  assert.equal(malformed.stdout, "");
  assert.match(malformed.stderr, /通知输入无效/);
});
