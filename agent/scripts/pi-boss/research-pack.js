// 并行派活包：一次把 N 路只读任务（调研/翻译/评审）发给 agy 或 qoder，汇总返回。
// 用法：
//   subagent({ workflow: "/root/.pi/agent/scripts/pi-boss/research-pack.js",
//              args: { jobs: [{ key: "a", task: "..." }, { key: "b", task: "..." }] } })
// args: { jobs: [{ key?, task, agent?, cwd? }], agent?（默认 agy）, cwd? }
// 注意：外部 CLI 是一次性黑盒，job.task 必须自包含（目标/约束/输出格式/验收标准）。

const jobs = Array.isArray(args.jobs) ? args.jobs : [];
if (jobs.length === 0) {
  throw new Error("args.jobs must be a non-empty array");
}
if (jobs.length > 6) {
  throw new Error("keep fanout at 6 or fewer concurrent read-only jobs");
}

const defaultAgent = args.agent || "agy";
const keys = jobs.map((job, index) => job.key || `job-${index + 1}`);

const results = await runs.all(
  jobs.map((job, index) => ({
    key: keys[index],
    agent: job.agent || defaultAgent,
    task: job.task,
    cwd: job.cwd || args.cwd,
  })),
);

return results.map((result, index) => ({
  key: keys[index],
  ok: result.ok,
  runId: result.runId,
  output: result.output,
}));
