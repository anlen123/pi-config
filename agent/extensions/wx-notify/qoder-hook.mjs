#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { notify } from "./notify.mjs";
import { handleEvent } from "./hook-events.mjs";

// Compatibility helper for callers using the original completion-only API.
export async function handleStop(input, send = notify, agent = "qoder") {
  // Only notify for the main agent; never inspect last_assistant_message/transcripts.
  if (!input || input.hook_event_name !== "Stop" || input.stop_hook_active === true) {
    return { status: "skipped" };
  }
  const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd();
  return send(agent, cwd);
}

export async function runHook(agent = "qoder") {
  // Bound malformed/stalled input. Qoder and WorkBuddy close stdin after one JSON object.
  const inputTimeout = setTimeout(() => process.exit(0), 2000);
  let result;
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) throw new Error("input too large");
      chunks.push(chunk);
    }
    clearTimeout(inputTimeout);
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8").replace(/^\uFEFF/, ""));
    result = await handleEvent(input, agent);
  } catch {
    result = { status: "error", reason: "通知输入无效或处理失败" };
  } finally {
    clearTimeout(inputTimeout);
  }
  // No stdout JSON, decision:block or exit 2: notification failures must not resume the agent.
  if (result.status === "error") process.stderr.write(`[wx-notify] ${result.reason}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runHook().catch(() => {
    process.stderr.write("[wx-notify] 通知处理失败\n");
    process.exitCode = 0;
  });
}
