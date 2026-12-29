import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { spawn } from "node:child_process";

for (const [agent, label] of [["qoder", "Qoder"], ["workbuddy", "WorkBuddy"]]) {
  test(`${label} 跨进程完整流程：提问 → 选择 → 授权 → 完成`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "wx-lifecycle-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const requests = [];
    const server = createServer((req, res) => { requests.push(new URL(req.url, "http://localhost")); res.end("ok"); });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    const path = join(dir, "config.json");
    await writeFile(path, JSON.stringify({ endpoint: `http://127.0.0.1:${server.address().port}/test.send`, includePrompt: true }));
    async function fire(event, extra = {}) {
      const input = { hook_event_name: event, session_id: "session-A", cwd: "D:/项目/测试", ...extra };
      const result = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [fileURLToPath(new URL(`../${agent}-hook.mjs`, import.meta.url))], {
          env: { ...process.env, AGENT_WX_NOTIFY_CONFIG: path }, stdio: ["pipe", "pipe", "pipe"],
        });
        let stdout = "", stderr = "";
        const timer = setTimeout(() => { child.kill(); reject(new Error("hook hung")); }, 10000);
        child.stdout.on("data", data => { stdout += data; });
        child.stderr.on("data", data => { stderr += data; });
        child.on("error", error => { clearTimeout(timer); reject(error); });
        child.on("close", code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
        child.stdin.end(JSON.stringify(input));
      });
      assert.deepEqual(result, { code: 0, stdout: "", stderr: "" });
    }
    await fire("UserPromptSubmit", { prompt: "帮我优化代码" });
    assert.equal(requests.length, 0);
    await fire("PreToolUse", { tool_name: "AskUserQuestion", tool_use_id: "a" });
    await fire("Notification", { notification_type: "agent_needs_input" });
    assert.equal(requests.length, 1);
    await fire("PostToolUse", { tool_name: "AskUserQuestion", tool_use_id: "a" });
    await fire("Notification", { notification_type: "permission_prompt" });
    await fire("Stop", { last_assistant_message: "ASSISTANT_SECRET" });
    assert.deepEqual(requests.map(url => url.searchParams.get("text")), [
      `[${label}][待选择] 帮我优化代码`, `[${label}][待授权] 帮我优化代码`, `[${label}][已完成] 帮我优化代码`,
    ]);
    await fire("UserPromptSubmit", { prompt: "新一轮提问" });
    await fire("Stop");
    assert.equal(requests.at(-1).searchParams.get("text"), `[${label}][已完成] 新一轮提问`);
    assert.ok(requests.every(url => !url.href.includes("ASSISTANT_SECRET")));
  });
}
