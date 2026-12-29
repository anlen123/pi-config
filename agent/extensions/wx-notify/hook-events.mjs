import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { configPath, loadConfig, notify, promptPreview } from "./notify.mjs";

const STATE_TTL = 7 * 24 * 60 * 60 * 1000;
export const QUESTION_MATCHER = "AskUserQuestion|ask_user_question|AskFollowupQuestion|ask_followup_question|ask-followup-question|pick_location";
export const NOTIFICATION_MATCHER = "permission_prompt|elicitation_dialog|agent_needs_input|elicitation_response|elicitation_complete";

export function isQuestionTool(name) {
  const normalized = typeof name === "string" ? name.split(".").at(-1).split("__").at(-1).replace(/[-_]/g, "").toLowerCase() : "";
  return ["askuserquestion", "askfollowupquestion", "picklocation"].includes(normalized);
}

function classify(input) {
  switch (input?.hook_event_name) {
    case "UserPromptSubmit": return { action: "input" };
    case "Stop": return input.stop_hook_active ? null : { action: "completed" };
    case "PreToolUse": return isQuestionTool(input.tool_name) ? { action: "waiting", reason: "choice" } : null;
    case "PostToolUse": return isQuestionTool(input.tool_name) ? { action: "clear" } : null;
    case "Notification":
      if (input.notification_type === "permission_prompt") return { action: "waiting", reason: "permission" };
      if (["elicitation_dialog", "agent_needs_input"].includes(input.notification_type)) return { action: "waiting", reason: "choice" };
      if (["elicitation_response", "elicitation_complete"].includes(input.notification_type)) return { action: "clear" };
      return null;
    default: return null;
  }
}

// Serialize the short state transaction only, NOT the network request. Concurrent
// PreToolUse + Notification subprocesses must not both claim the same wait span.
async function transact(agent, sessionId, path, now, update) {
  if (typeof sessionId !== "string" || !sessionId) return update({});
  const dir = join(dirname(path), "state");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const key = createHash("sha256").update(`${agent}\0${sessionId}`).digest("hex");
  const file = join(dir, `${key}.json`), lock = `${file}.lock`;
  let handle;
  for (let attempt = 0; attempt < 50; attempt++) {
    try { handle = await open(lock, "wx", 0o600); break; }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      try { if (Date.now() - (await stat(lock)).mtimeMs > 30000) await unlink(lock); } catch { /* Raced another process. */ }
      await sleep(20);
    }
  }
  if (!handle) throw new Error("state busy");
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    let state = {};
    try {
      const saved = JSON.parse(await readFile(file, "utf8"));
      if (saved && typeof saved === "object" && now - saved.updatedAt < STATE_TTL && saved.updatedAt <= now) state = saved;
    } catch { /* Missing/corrupt cache: use a generic title, never read transcripts. */ }
    const result = update(state);
    state.updatedAt = now;
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    await rename(temporary, file);
    return result;
  } finally {
    await unlink(temporary).catch(() => {});
    await handle.close();
    await unlink(lock).catch(() => {});
  }
}

export async function handleEvent(input, agent, options = {}) {
  const event = classify(input);
  if (!event) return { status: "skipped" };
  const path = options.configPath ?? configPath();
  let config;
  try { config = await loadConfig(agent, path); }
  catch { return { status: "error", reason: "通知配置缺失或无效，请检查本地 config.json" }; }
  if (!config.enabled || (event.action === "waiting" && !config.notifyOnWaiting)) return { status: "skipped" };
  const now = options.now ?? Date.now();
  let context;
  try {
    context = await transact(agent, input.session_id, path, now, (state) => {
      if (!config.includePrompt) delete state.prompt;
      if (event.action === "input") {
        state.prompt = config.includePrompt ? promptPreview(input.prompt) : "";
        delete state.waiting;
        return null;
      }
      if (event.action === "clear") { delete state.waiting; return null; }
      if (event.action === "waiting") {
        const id = typeof input.tool_use_id === "string" ? input.tool_use_id : "";
        const previous = state.waiting;
        const differentTool = previous?.id && id && previous.id !== id;
        if (previous && !differentTool && ((id && previous.id === id) || now - previous.at < 3000)) return null;
        state.waiting = { at: now, id };
      } else {
        delete state.waiting;
      }
      return { event: event.action, reason: event.reason, prompt: config.includePrompt ? promptPreview(state.prompt) : "" };
    });
  } catch { return { status: "error", reason: "通知会话缓存暂时不可用" }; }
  if (!context) return { status: "skipped" };
  const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd();
  return (options.send ?? notify)(agent, cwd, { configPath: path, context });
}
