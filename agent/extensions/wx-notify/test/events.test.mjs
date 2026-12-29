import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, notificationUrl, notify, promptPreview } from "../notify.mjs";
import { handleEvent, isQuestionTool } from "../hook-events.mjs";
import { registerPi } from "../index.js";

async function fixture(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), "wx-events-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  const config = { endpoint: "https://example.invalid/private.send", includePrompt: true, ...overrides };
  await writeFile(path, JSON.stringify(config));
  const sent = [];
  const send = async (...args) => { sent.push(args); return { status: "sent" }; };
  const fire = (event, input = {}, options = {}) => handleEvent(Object.defineProperties({ hook_event_name: event, session_id: "private-session-A", cwd: "/tmp/project" }, Object.getOwnPropertyDescriptors(input)), options.agent ?? "qoder", { configPath: path, now: 1700000000000, send, ...options });
  return { dir, path, config, sent, fire };
}

test("标题包含 Agent、状态、本轮提问；明确关闭内容后不上传", () => {
  const config = { ...DEFAULTS, endpoint: "https://example.invalid/test.send", includePrompt: true };
  for (const [event, reason, status] of [["completed", "", "已完成"], ["waiting", "choice", "待选择"], ["waiting", "permission", "待授权"]]) {
    const url = notificationUrl(config, "qoder", "/tmp/demo", new Date(), { event, reason, prompt: "  这个接口\n怎么优化？  " });
    assert.equal(url.searchParams.get("text"), `[Qoder][${status}] 这个接口 怎么优化？`);
  }
  const privateUrl = notificationUrl({ ...config, includePrompt: false }, "pi", "/tmp", new Date(), { prompt: "SECRET" });
  assert.ok(!privateUrl.href.includes("SECRET"));
  assert.equal(Array.from(promptPreview("😀".repeat(300))).length, 120);
});

test("UserPromptSubmit 不发消息；缓存只存提问片段、隔离会话和 Agent", async (t) => {
  const { fire, sent, dir } = await fixture(t);
  await fire("UserPromptSubmit", { prompt: "A".repeat(120) + "DO_NOT_RETAIN" });
  await fire("UserPromptSubmit", { session_id: "B", prompt: "B 的问题" });
  await fire("UserPromptSubmit", { prompt: "WorkBuddy 的问题" }, { agent: "workbuddy" });
  assert.equal(sent.length, 0);
  await fire("Stop");
  await fire("Stop", { session_id: "B" });
  await fire("Stop", {}, { agent: "workbuddy" });
  assert.deepEqual(sent.map(x => x[2].context.prompt), ["A".repeat(120), "B 的问题", "WorkBuddy 的问题"]);
  for (const name of await readdir(join(dir, "state"))) {
    assert.match(name, /^[a-f0-9]{64}\.json$/);
    const body = await readFile(join(dir, "state", name), "utf8");
    assert.ok(!body.includes("DO_NOT_RETAIN"));
    assert.ok(!body.includes("private-session-A"));
  }
});

test("提问工具和 Notification 并发去重，答完后下一次选择可再通知", async (t) => {
  const { fire, sent } = await fixture(t);
  await fire("UserPromptSubmit", { prompt: "帮我选方案" });
  await Promise.all([
    fire("PreToolUse", { tool_name: "AskUserQuestion", tool_use_id: "call-a" }),
    fire("Notification", { notification_type: "agent_needs_input" }),
  ]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][2].context.event, "waiting");
  assert.equal(sent[0][2].context.prompt, "帮我选方案");
  await fire("PostToolUse", { tool_name: "AskUserQuestion", tool_use_id: "call-a" });
  await fire("PreToolUse", { tool_name: "ask_user_question", tool_use_id: "call-b" });
  assert.equal(sent.length, 2);
  await fire("Stop");
  assert.equal(sent.length, 3);
  assert.equal(sent.at(-1)[2].context.event, "completed");
});

test("不同调用 ID 的连续提问不被时间窗误去重；重复 ID 去重", async (t) => {
  const { fire, sent } = await fixture(t);
  await fire("PreToolUse", { tool_name: "AskUserQuestion", tool_use_id: "a" });
  await fire("PreToolUse", { tool_name: "AskUserQuestion", tool_use_id: "a" });
  await fire("PreToolUse", { tool_name: "AskUserQuestion", tool_use_id: "b" });
  assert.equal(sent.length, 2);
});

test("权限/elicitation 只发提醒，不返回决策；普通工具和空闲消息跳过", async (t) => {
  const { fire, sent } = await fixture(t);
  const result = await fire("Notification", { notification_type: "permission_prompt", get message() { assert.fail("do not read permission command text"); } });
  assert.deepEqual(result, { status: "sent" });
  assert.equal(sent[0][2].context.reason, "permission");
  await fire("Notification", { notification_type: "elicitation_complete" });
  await fire("Notification", { notification_type: "elicitation_dialog" });
  assert.equal(sent.length, 2);
  for (const [event, extra] of [["PreToolUse", { tool_name: "Bash" }], ["Notification", { notification_type: "idle_prompt" }], ["Notification", { notification_type: "auth_success" }], ["Stop", { stop_hook_active: true }], ["SubagentStop", {}], ["PermissionRequest", {}]]) {
    assert.equal((await fire(event, extra)).status, "skipped");
  }
  assert.equal(sent.length, 2);
  assert.ok(isQuestionTool("mcp__server__ask_user_question"));
  assert.ok(isQuestionTool("functions.ask_user_question"));
  assert.ok(!isQuestionTool("ask_user_question_response"));
});

test("新一轮提问重置等待状态；无 session_id 不串用缓存", async (t) => {
  const { fire, sent } = await fixture(t);
  await fire("UserPromptSubmit", { prompt: "旧问题" });
  await fire("PreToolUse", { tool_name: "AskUserQuestion" });
  await fire("UserPromptSubmit", { prompt: "新问题" });
  await fire("PreToolUse", { tool_name: "AskUserQuestion" });
  await fire("Stop", { session_id: undefined });
  assert.deepEqual(sent.map(x => x[2].context.prompt), ["旧问题", "新问题", ""]);
});

test("缓存过期/损坏时使用通用标题，不读取 transcript", async (t) => {
  const { fire, sent, dir } = await fixture(t);
  await fire("UserPromptSubmit", { prompt: "旧提问" });
  await fire("Stop", { get transcript_path() { assert.fail("must not read transcripts"); } }, { now: 1700000000000 + 8 * 86400000 });
  assert.equal(sent.at(-1)[2].context.prompt, "");
  const [name] = await readdir(join(dir, "state"));
  await writeFile(join(dir, "state", name), "{corrupt");
  await fire("Stop");
  assert.equal(sent.at(-1)[2].context.prompt, "");
});

test("内容和等待提醒可独立关闭，关闭内容时不读取/保存提问", async (t) => {
  const { fire, sent, path, dir } = await fixture(t, { includePrompt: false, notifyOnWaiting: false });
  await fire("UserPromptSubmit", { get prompt() { assert.fail("must not read prompt when disabled"); } });
  await fire("PreToolUse", { tool_name: "AskUserQuestion" });
  assert.equal(sent.length, 0);
  await fire("Stop");
  assert.equal(sent[0][2].context.prompt, "");
  assert.equal((await notify("qoder", "/tmp", { configPath: path, context: { event: "waiting" }, fetchImpl: () => assert.fail("must not fetch") })).status, "skipped");
  const [name] = await readdir(join(dir, "state"));
  assert.ok(!(await readFile(join(dir, "state", name), "utf8")).includes("SECRET"));
});

test("Pi 提问工具与 UI 弹窗只提醒一次，选择结束后恢复，完成仍通知", async () => {
  const events = new Map(), sent = [];
  registerPi({ on: (name, fn) => events.set(name, fn), registerCommand: () => {} }, async (...args) => { sent.push(args); return { status: "sent" }; });
  const ctx = { cwd: "/tmp", hasUI: false, sessionManager: { getSessionId: () => "A" } };
  const fire = (name, event = {}) => events.get(name)(event, ctx);
  await fire("ui_prompt_start"); // idle menus are not agent requests
  assert.equal(sent.length, 0);
  await fire("input", { source: "interactive", text: "  本轮\n用户提问 " });
  await fire("input", { source: "extension", text: "INTERNAL_PROMPT" });
  await fire("agent_start");
  await Promise.all([fire("tool_execution_start", { toolName: "ask_user_question", toolCallId: "a" }), fire("ui_prompt_start")]);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0][2].context, { event: "waiting", prompt: "本轮 用户提问" });
  await fire("ui_prompt_end");
  await fire("tool_execution_end", { toolCallId: "a" });
  await fire("ui_prompt_start");
  assert.equal(sent.length, 2);
  await fire("ui_prompt_end");
  await fire("agent_settled", { aborted: false });
  assert.equal(sent.length, 3);
  assert.equal(sent[2][2].context.event, "completed");
});

test("Pi 会话切换不串提问，普通工具不触发等待", async () => {
  const events = new Map(), sent = [];
  registerPi({ on: (name, fn) => events.set(name, fn), registerCommand: () => {} }, async (...args) => { sent.push(args); return { status: "sent" }; });
  const ctx = (id) => ({ cwd: "/tmp", sessionManager: { getSessionId: () => id } });
  for (const id of ["A", "B"]) {
    await events.get("input")({ source: "rpc", text: id + " 提问" }, ctx(id));
    await events.get("agent_start")({}, ctx(id));
    await events.get("tool_execution_start")({ toolName: "read", toolCallId: id }, ctx(id));
  }
  assert.equal(sent.length, 0);
  await events.get("agent_settled")({ aborted: false }, ctx("A"));
  await events.get("agent_settled")({ aborted: false }, ctx("B"));
  assert.deepEqual(sent.map(x => x[2].context.prompt), ["A 提问", "B 提问"]);
});
