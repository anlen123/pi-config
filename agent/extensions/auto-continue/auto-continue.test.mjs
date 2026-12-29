import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire("/usr/lib/node_modules/@earendil-works/pi-coding-agent/package.json");
const { createJiti } = require("jiti");
const factory = (await createJiti(import.meta.url).import("./index.ts")).default;

function setup() {
  const handlers = new Map();
  const commands = new Map();
  const sent = [];
  const notices = [];
  const ctx = {
    hasUI: true,
    isIdle: () => true,
    hasPendingMessages: () => false,
    ui: { notify: (...args) => notices.push(args) },
  };
  const emit = async (name, event = {}) => {
    for (const handler of handlers.get(name) ?? []) await handler(event, ctx);
  };
  factory({
    on(name, handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
    registerCommand(name, command) { commands.set(name, command); },
    sendUserMessage(text, options) { sent.push({ text, options }); },
  });
  const fail = async (errorMessage = "TypeError: terminated", aborted = false) => {
    await emit("agent_start");
    await emit("message_end", { message: { role: "assistant", stopReason: "error", errorMessage } });
    await emit("agent_settled", { aborted });
  };
  return { ctx, sent, notices, emit, fail, command: (args) => commands.get("auto-continue").handler(args, ctx) };
}

test("sends exactly three continuation prompts and does not reset on extension input", async () => {
  const h = setup();
  for (let i = 0; i < 5; i++) {
    await h.fail();
    await h.emit("input", { source: "extension", text: "继续中断的任务" });
  }
  assert.equal(h.sent.length, 3);
  assert.ok(h.sent.every((m) => m.text === "继续中断的任务" && m.options.deliverAs === "followUp"));
  assert.ok(h.notices.some(([text]) => text.includes("上限")));
});

test("recognizes transient provider errors", async () => {
  for (const error of ["stream disconnected", "fetch failed", "ECONNRESET", "socket hang up", "request timed out", "502 Bad Gateway", "429 rate limit", "unexpected EOF", "网络连接中断"]) {
    const h = setup();
    await h.fail(error);
    assert.equal(h.sent.length, 1, error);
  }
});

test("ignores permanent and unrecognized errors", async () => {
  for (const error of ["401 Unauthorized", "stream error: insufficient_quota", "context length exceeded", "403 stream failed", "unknown failure", ""]) {
    const h = setup();
    await h.fail(error);
    assert.equal(h.sent.length, 0, error);
  }
});

test("never resumes explicit cancellation", async () => {
  const h = setup();
  await h.fail("stream terminated", true);
  await h.emit("message_end", { message: { role: "assistant", stopReason: "aborted", errorMessage: "connection closed" } });
  await h.emit("agent_settled", { aborted: false });
  assert.equal(h.sent.length, 0);
});

test("waits for built-in recovery; success and normal response text do not trigger retries", async () => {
  const h = setup();
  await h.emit("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: "terminated" } });
  await h.emit("agent_end");
  assert.equal(h.sent.length, 0);
  await h.emit("agent_start");
  await h.emit("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "stream terminated" }] } });
  await h.emit("agent_settled", { aborted: false });
  assert.equal(h.sent.length, 0);
});

test("normal intermediate progress does not replenish budget", async () => {
  const h = setup();
  for (let i = 0; i < 4; i++) {
    await h.emit("agent_start");
    await h.emit("message_end", { message: { role: "assistant", stopReason: "toolUse" } });
    await h.emit("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: "terminated" } });
    await h.emit("agent_settled", { aborted: false });
  }
  assert.equal(h.sent.length, 3);
});

test("new human or RPC input starts a fresh retry budget", async () => {
  for (const source of ["interactive", "rpc"]) {
    const h = setup();
    for (let i = 0; i < 3; i++) await h.fail();
    await h.emit("input", { source });
    await h.fail();
    assert.equal(h.sent.length, 4);
  }
});

test("does not duplicate settled notifications or compete with pending work", async () => {
  const h = setup();
  await h.fail();
  await h.emit("agent_settled", { aborted: false });
  assert.equal(h.sent.length, 1);
  h.ctx.hasPendingMessages = () => true;
  await h.fail();
  assert.equal(h.sent.length, 1);
});

test("off/on/status/reset controls work", async () => {
  const h = setup();
  await h.command("off");
  await h.fail();
  assert.equal(h.sent.length, 0);
  await h.command("on");
  for (let i = 0; i < 4; i++) await h.fail();
  assert.equal(h.sent.length, 3);
  await h.command("status");
  assert.match(h.notices.at(-1)[0], /3\/3/);
  await h.command("reset");
  await h.fail();
  assert.equal(h.sent.length, 4);
});

test("session navigation and replacement discard stale failures", async () => {
  for (const name of ["session_tree", "session_shutdown", "session_start"]) {
    const h = setup();
    await h.emit("message_end", { message: { role: "assistant", stopReason: "error", errorMessage: "terminated" } });
    await h.emit(name);
    await h.emit("agent_settled", { aborted: false });
    assert.equal(h.sent.length, 0);
  }
});

test("headless mode retries without UI calls", async () => {
  const h = setup();
  h.ctx.hasUI = false;
  h.ctx.ui.notify = () => { throw new Error("UI not available"); };
  await h.fail();
  assert.equal(h.sent.length, 1);
});
