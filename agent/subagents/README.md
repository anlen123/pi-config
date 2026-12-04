# Pi 分工流水线（老板模式）

主会话（Pi）当老板：派活、系统设计、代码审计、测试验收。
外部 CLI 干苦力：agy 做文档类活，qoder 做代码类活。

## 路由表

| 任务 | 派给谁 | 备注 |
|---|---|---|
| 联网调研、查官方文档/版本状态 | `agy` | 能联网，会给出实际访问的 URL；40 秒级 |
| 翻译（不落盘） | `agy` | 输出译文本身 |
| 润色建议（不落盘） | `agy` | 只给改法 |
| 润色/改写落盘、译文写文件、批量文案 | `agy-writer` | 直接改文件（agy-yolo） |
| 严谨挑错、要零误报的评审、方案论证 | `qoder` | 2-4 分钟/轮，挂后台 |
| 写代码/脚本 + 自测 | `qoder-writer` | 5-10 分钟/任务，能跑命令 |
| 需要 MCP(dataland)、pi-lens、技能 | 主会话自己做 | 外部 CLI 拿不到这些工具 |
| 需要多轮澄清/边聊边改 | 主会话自己做 | 外部 CLI 不能追问、不能 resume |

## 红线

1. **外部 CLI 是一次性黑盒**：`steer/resume/supervisor/structuredOutput` 全部不可用。派活前 brief 必须写全：目标 / 约束（只读？改哪些文件？）/ 输出格式 / 验收标准。
2. **验收不外包**：子代理说"已测试通过"只算自称通过，主会话必须独立复跑关键命令后再算数。
3. **一 worktree 一 writer**：`qoder-writer` 是 auto 权限、没有沙箱，能执行命令。改生产代码建议 `worktree: true` 隔离，主会话 review 后再合并。
4. **长文给路径不给正文**：agy 的 prompt 走 argv（超长 E2BIG），qoder 每轮启动开销大。翻译/润色一律传文件路径让它自己读；agy 可读任意路径，qoder 只读 cwd + `$HOME`（`QODER_ADD_DIRS` 可加）。
5. **成本与配额**：qoder 按 credits 计费；agy 走 5h/周配额（`agy usage` 查）。agy 依赖 mihomo `127.0.0.1:7890`（新加坡出口），报 `User location is not supported` 时先查节点，不是 agent 配置坏了。

## 可复用 workflow 模板

```js
// 开发流水线：qoder 实现自测 → 内置 reviewer 独立复核
subagent({
  workflow: "/root/.pi/agent/scripts/pi-boss/dev-with-review.js",
  args: { task: "实现 xxx", cwd: "/root/oppo/_repos/xxx", testCmd: "pytest -q" },
})

// 并行派活包：一次给 agy/qoder 派 N 路只读任务（≤6）
subagent({
  workflow: "/root/.pi/agent/scripts/pi-boss/research-pack.js",
  args: {
    agent: "agy",
    jobs: [
      { key: "doc", task: "查 X 的官方推荐做法，给 URL" },
      { key: "trans", task: "把 /path/a.md 翻成英文，只输出译文" },
    ],
  },
})
```

## 闸门（`~/.pi/agent/settings.json` → `subagents`）

- `maxActiveAsyncRunsPerSession: 4` —— 同时最多 4 路后台，避免一次挂一堆 qoder
- `maxSubagentSpawnsPerSession: 80` —— 整会话派活次数上限，成本兜底
- `globalConcurrencyLimit: 6` —— 单个 workflow 内并发子任务上限

## 相关文件

- Agent 定义：`~/.pi/agent/agents/{agy,agy-writer,qoder,qoder-writer}.md`
- 启动包装器：`~/.pi/agent/scripts/pi-boss/bin/agy-stdin.sh`（stdin→`--print=`，强制 mihomo 出口）、`~/.pi/agent/scripts/pi-boss/bin/qoder-stdin.sh`（`--add-dir $HOME`）；`~/.pi/agent/bin/` 下有同名软链（该目录被 gitignore）
- Workflow 模板：`~/.pi/agent/scripts/pi-boss/`
