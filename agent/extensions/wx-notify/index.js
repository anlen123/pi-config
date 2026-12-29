import { configPath, notify, promptPreview } from "./notify.mjs";
import { isQuestionTool } from "./hook-events.mjs";

export function registerPi(pi, send = notify) {
  const sessions = new Map();
  function stateFor(ctx) {
    const key = ctx.sessionManager?.getSessionId() ?? "current";
    if (!sessions.has(key)) {
      if (sessions.size >= 128) sessions.delete(sessions.keys().next().value);
      sessions.set(key, { prompt: "", active: false, waiting: false, uiOpen: false, questionCalls: new Set() });
    }
    return sessions.get(key);
  }
  async function dispatch(ctx, event) {
    const result = await send("pi", ctx.cwd, { context: { event, prompt: stateFor(ctx).prompt } });
    if (result.status === "error" && ctx.hasUI) ctx.ui.notify(`微信通知：${result.reason}`, "warning");
  }
  async function waiting(ctx) {
    const state = stateFor(ctx);
    if (!state.active || state.waiting) return;
    state.waiting = true; // Claim before await: tool and UI events can overlap.
    await dispatch(ctx, "waiting");
  }

  pi.on("input", (event, ctx) => {
    if (event.source !== "extension") stateFor(ctx).prompt = promptPreview(event.text);
  });
  pi.on("agent_start", (_event, ctx) => { stateFor(ctx).active = true; });
  pi.on("ui_prompt_start", async (_event, ctx) => {
    const state = stateFor(ctx);
    if (!state.active) return; // Do not notify for idle settings/theme dialogs.
    state.uiOpen = true;
    await waiting(ctx);
  });
  pi.on("ui_prompt_end", (_event, ctx) => {
    const state = stateFor(ctx);
    state.uiOpen = false;
    if (!state.questionCalls.size) state.waiting = false;
  });
  // Fallback for question tools whose host UI is not implemented via ctx.ui.*.
  pi.on("tool_execution_start", async (event, ctx) => {
    if (!isQuestionTool(event.toolName)) return;
    stateFor(ctx).questionCalls.add(event.toolCallId);
    await waiting(ctx);
  });
  pi.on("tool_execution_end", (event, ctx) => {
    const state = stateFor(ctx);
    state.questionCalls.delete(event.toolCallId);
    if (!state.uiOpen && !state.questionCalls.size) state.waiting = false;
  });
  // agent_end is too early: auto-retry, compaction and queued prompts can follow.
  pi.on("agent_settled", async (event, ctx) => {
    const state = stateFor(ctx);
    state.active = false;
    state.waiting = false;
    state.uiOpen = false;
    state.questionCalls.clear();
    if (!event.aborted) await dispatch(ctx, "completed");
  });

  pi.registerCommand("wx-notify", {
    description: "查看微信通知配置路径；/wx-notify test 手动发送测试通知",
    handler: async (args, ctx) => {
      if (args.trim() !== "test") {
        ctx.ui.notify(`配置文件：${configPath()}\n修改后下一轮自动生效。/wx-notify test 会发送真实通知。`, "info");
        return;
      }
      const result = await send("pi", ctx.cwd, { context: { event: "completed", prompt: stateFor(ctx).prompt } });
      const message = result.status === "sent" ? "通知请求已发送" : result.status === "skipped" ? "通知已关闭" : result.reason;
      ctx.ui.notify(message, result.status === "error" ? "warning" : "info");
    },
  });
}

export default function wxNotify(pi) {
  registerPi(pi);
}
