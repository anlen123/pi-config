import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MAX_RETRIES = 3;
const CONTINUE_PROMPT = "继续中断的任务";

// Only inspect provider error metadata, never the model's normal response text.
// Do not retry permanent errors even when the gateway wraps them as a stream error.
const PERMANENT_ERROR = /\b(?:400|401|402|403|404|413|422)\b|unauthori[sz]ed|forbidden|invalid.?api.?key|authentication|insufficient.?quota|insufficient.?balance|credit.?balance|context.?length|context.?window|too many tokens|maximum context|content.?policy|余额不足|认证失败|上下文.{0,8}(?:超|满)/i;
const TRANSIENT_ERROR = /stream|terminated|premature|unexpected.?end|\beof\b|socket|connection|connect\s|network|fetch failed|failed to fetch|timeout|timed.?out|econnreset|econnrefused|etimedout|epipe|enotfound|eai_again|und_err|\b(?:408|429|500|502|503|504|520|521|522|524)\b|overload|rate.?limit|server.?error|service unavailable|internal.?error|断流|连接.{0,8}(?:断|关|重置)|网络|超时/i;

export default function autoContinue(pi: ExtensionAPI) {
  let enabled = true;
  let retries = 0;
  let latest: { stopReason: string; errorMessage?: string } | undefined;

  const reset = () => {
    retries = 0;
    latest = undefined;
  };

  pi.on("session_start", reset);
  pi.on("session_shutdown", reset);
  pi.on("session_tree", reset);

  pi.on("input", (event) => {
    // Our own injected prompts must not replenish the retry budget.
    if (event.source !== "extension") reset();
  });

  pi.on("agent_start", () => {
    latest = undefined;
  });

  pi.on("message_end", (event) => {
    if (event.message.role === "assistant") {
      latest = {
        stopReason: event.message.stopReason,
        errorMessage: event.message.errorMessage,
      };
    }
  });

  // agent_end is too early: Pi may still be doing its own retry or recovery.
  // Messages submitted here are deferred by Pi until all settled handlers finish.
  pi.on("agent_settled", (event, ctx) => {
    const message = latest;
    latest = undefined; // Consume once; duplicate notifications cannot resend it.
    if (!enabled || event.aborted || !ctx.isIdle() || ctx.hasPendingMessages()) return;
    if (message?.stopReason !== "error") return; // Includes manual aborts and normal stops.
    const error = message.errorMessage ?? "";
    if (PERMANENT_ERROR.test(error) || !TRANSIENT_ERROR.test(error)) return;

    if (retries >= MAX_RETRIES) {
      if (ctx.hasUI) ctx.ui.notify("断流自动续接已达到 3 次上限，请检查中转站或手动继续。", "warning");
      return;
    }

    retries += 1;
    if (ctx.hasUI) ctx.ui.notify(`检测到断流或临时网络错误，自动续接 ${retries}/${MAX_RETRIES}：${CONTINUE_PROMPT}`, "warning");
    pi.sendUserMessage(CONTINUE_PROMPT, { deliverAs: "followUp" });
  });

  pi.registerCommand("auto-continue", {
    description: "断流自动续接：on / off / status / reset（每个用户任务最多 3 次）",
    handler: async (args, ctx) => {
      const action = args.trim().toLowerCase() || "status";
      if (action === "on") enabled = true;
      else if (action === "off") enabled = false;
      else if (action === "reset") reset();
      else if (action !== "status") {
        if (ctx.hasUI) ctx.ui.notify("用法：/auto-continue [on|off|status|reset]", "warning");
        return;
      }
      if (ctx.hasUI) ctx.ui.notify(`断流自动续接：${enabled ? "开启" : "关闭"}；已使用 ${retries}/${MAX_RETRIES} 次。`, "info");
    },
  });
}
