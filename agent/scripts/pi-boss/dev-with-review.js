// 「老板」开发流水线：qoder 实现并自测 → 内置 reviewer 独立复核 → 汇总给父会话。
// 用法：
//   subagent({ workflow: "/root/.pi/agent/scripts/pi-boss/dev-with-review.js",
//              args: { task: "...", cwd: "/repo", testCmd: "pytest -q" } })
// args: { task(必填), cwd(独立 worktree，必填), testCmd? }
// 说明：qoder-writer 是外部 CLI（黑盒一次性，不能追问），所以 task 必须自包含；
//       复核用内置 reviewer（原生 Pi 子代理），它能看到真实工作目录，不受 qoder 影响。

const task = args.task;
if (!task) {
  throw new Error("args.task is required");
}
const cwd = args.cwd;
if (!cwd || !cwd.startsWith("/")) throw new Error("请指定干净独立 worktree 的绝对路径 cwd");
const testCmd = args.testCmd;

const selftest = testCmd
  ? `写完后必须实际运行：${testCmd}，并把真实输出贴出来。`
  : "写完后自己运行一条能覆盖主要路径的命令，并贴出真实输出。";

const dev = await runs.run("dev", {
  agent: "qoder-writer",
  cwd,
  task: [task, selftest, "命令被权限拒绝就如实说明，不要伪造输出。"].join("\n"),
});

if (!dev.ok) throw new Error(`实现失败，停止复核，请检查工作区 ${cwd} 及运行 ${dev.runId}`);

const review = await runs.run("review", {
  agent: "reviewer",
  cwd,
  task: [
    "复核刚刚完成的实现，只做只读复核，不要改代码。",
    `任务要求：${task}`,
    "重点：正确性、边界条件、错误处理、是否偏离任务要求、有无多余改动。",
    "静态复核即可（read/grep）；需要跑命令验证的检查项列成清单，由父会话执行，不要因为自己没有 shell 权限就当作阻碍。",
    "只报告有实质影响的问题，给出 文件:行号 与最小修复建议。",
  ].join("\n"),
});

return {
  dev: dev.output,
  review: review.output,
  devOk: dev.ok,
  reviewOk: review.ok,
  devRunId: dev.runId,
  reviewRunId: review.runId,
};
