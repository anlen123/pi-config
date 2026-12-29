# pi-config

个人 [Pi Coding Agent](https://github.com/earendil-works/pi-coding-agent) 配置仓库：包含模型与 MCP 配置、本地自定义扩展、npm 插件清单、提示模板、子代理定义与技能。仓库内的 `agent/` 目录对应本机的 `~/.pi/agent/`。

## 插件图片示例

以下图片为当前配置中主要插件的界面效果示意（SVG，自适应宽度）。

### 状态栏插件组合

![状态栏插件组合](docs/images/status-bar.svg)

`footer-zh` 中文化统计与状态文本，`context-bar` 追加分段上下文进度条，`dialogue-timer` 显示完整对话耗时，同时保留 `pi-hermes-memory` 的记忆维护状态与 `pi-lens` 的 LSP 状态。

### footer-zh：状态栏中文化

![footer-zh 中文化前后对比](docs/images/footer-zh-compare.svg)

把 `↑48k ↓5.7k R719k CH97.6% $0.013 17.7%/256k (auto)` 转为中文标签，并翻译维护/LSP 状态行。

### context-bar：上下文进度条

![context-bar 上下文进度条](docs/images/context-bar.svg)

按 system / prompt / assistant / thinking / tools 分段着色，占用率 ≥ 80% 变琥珀色、≥ 95% 变红色。

### codex-status：Codex 额度与 Token

![codex-status 额度与 Token](docs/images/codex-status.svg)

使用 `openai-codex` 模型时显示 5 小时/周剩余额度、会话累计 Token 与最近一次完整对话的消耗增量。

### rpiv-todo：待办悬浮面板

![rpiv-todo 待办悬浮面板](docs/images/todo-overlay.svg)

模型调用 `todo` 工具后，在输入框上方显示可折叠的待办面板；支持依赖关系与 `/todos` 命令。

### prompt-snippets：提示片段

![prompt-snippets 提示片段](docs/images/prompt-snippets.svg)

按 `alt+k` 或 `/snippets` 打开开关菜单，支持预览；片段会按 prepend → 用户文本 → append 合并进消息。

### vim-mode：输入框 Vim 模式

![vim-mode 输入框 Vim 模式](docs/images/vim-mode.svg)

`/vim` 切换输入框 Vim 编辑模式，状态持久化到本地；模式框显示在输入文字左侧。

### 通知类插件

![通知类插件](docs/images/notify.svg)

`wx-notify` 推送微信消息，`win-notify` 在 WSL 下弹出 Windows Toast，`codex-quota-notify` 在 Codex 5h 额度恢复 100% 时提醒。

## 仓库结构

```text
.
├── README.md
├── docs/images/              # README 配图（SVG）
└── agent/
    ├── settings.json         # 默认模型、主题、npm 插件包列表、子代理配置
    ├── config.yml            # 运行时配置与代理说明
    ├── models.json           # 模型与 provider 配置（公开副本使用占位符）
    ├── mcp.json              # MCP 服务配置（公开副本脱敏）
    ├── AGENTS.md             # 全局规则
    ├── keybindings.json      # 快捷键
    ├── extensions/           # 本地自定义扩展
    ├── skills/               # 本地技能
    ├── prompts/              # 斜杠命令模板（/dev /polish /research /translate）
    ├── agents/               # 子代理定义（agy / qoder）
    ├── scripts/              # pi-boss 派活脚本、8w8 额度刷新脚本等
    └── subagents/            # 子代理说明
```

`.gitignore` 会忽略 `auth.json`、会话目录、机器信任信息、`bin/`、`fff/`、`missions/` 等本机私有内容。

## 已安装的 npm 插件（`settings.json` → `packages`）

| 插件包 | 作用 |
|---|---|
| `pi-web-access` | 联网搜索、网页抓取、GitHub 仓库克隆、PDF 与视频理解 |
| `@juicesharp/rpiv-ask-user-question` | 向用户发起结构化问卷/选项提问 |
| `pi-subagents` | 子代理委派与脚本化多代理工作流 |
| `@juicesharp/rpiv-todo` | `todo` 工具与可持久化悬浮待办面板（`/todos`） |
| `pi-lens` | 实时 LSP、lint、格式化、类型检查、结构化分析与诊断 |
| `context-mode` | 上下文节省：代码执行沙箱、FTS5 搜索、会话续接 |
| `@plannotator/pi-extension` | 交互式计划评审、消息批注、代码/PR 审查 |
| `@ff-labs/pi-fff` | 模糊文件与内容搜索 |
| `@narumitw/pi-btw` | `/btw` 侧问题命令 |
| `@narumitw/pi-goal` | `/goal` 单目标自主完成模式 |
| `relays`（本地路径） | Relay 长任务链工作流，来自 `@jmfederico/pi-web` |
| `pi-hermes-memory` | 持久记忆、会话搜索、密钥扫描、自动记忆整理 |

> `@narumitw/pi-tui-kit` 是 `pi-btw` / `pi-goal` 的依赖包，不作为独立插件列出。

## 本地自定义扩展（`agent/extensions/`）

| 扩展 | 说明 | 命令 / 触发 |
|---|---|---|
| `auto-continue` | 断流自动续接，每个任务最多 3 次 | `/auto-continue [status\|on\|off\|reset]` |
| `codex-quota-notify` | 每分钟查询 Codex 额度，5h 恢复 100% 时发微信通知 | `/codex-quota-notify [status\|check]` |
| `codex-status` | 显示 Codex 5h/周剩余额度、累计 Token、单次对话消耗 | `/codex-status` |
| `context-bar` | dsh-tui 风格的分段上下文进度条 | `/context-bar [on\|off]` |
| `dialogue-timer` | 显示每次完整对话耗时 `m:ss` | 自动显示 |
| `footer-zh` | 底部状态栏统计缩写与状态文本中文化 | 自动生效 |
| `prompt-snippets` | 提示片段开关、预览与合并发送 | `alt+k` / `/snippets` |
| `todo-toggle` | 切换 rpiv-todo 悬浮面板显示：100 展开 / 0 隐藏 | `/todo-toggle` |
| `vim-mode` | 输入框 Vim 编辑模式，状态持久化 | `/vim [on\|off\|status]` |
| `wx-notify` | Pi / Qoder / WorkBuddy 会话完成或等待选择时微信通知 | 配置驱动 |
| `win-notify.ts` | WSL 下通过 PowerShell 弹出 Windows Toast 通知 | `/win-notify [status\|on\|off\|test]` |
| `herdr-agent-state.ts` | herdr 终端集成的会话状态上报 | 由 herdr 环境变量触发 |
| `magpie.ts` | 注册 `magpie-systemone` 分类模型与 `magpie-images` 图像模型 provider | 自动生效 |

各扩展的详细说明见对应目录下的 `README.md`（如 [`codex-status`](agent/extensions/codex-status/README.md)、[`dialogue-timer`](agent/extensions/dialogue-timer/README.md)、[`prompt-snippets`](agent/extensions/prompt-snippets/README.md)）；`context-bar`、`vim-mode` 等目录也带有各自的说明文件。

## 本地技能（`agent/skills/`）

| 技能 | 说明 |
|---|---|
| `config-secret-check` | 检查/补齐 Maven 项目的配置中心 SDK 与 KMS 依赖，排查密文口令问题 |
| `find-skills` | 发现并安装社区 agent skills |
| `frontend-design` | 生成高质量前端界面与组件设计 |
| `jj-remote-logs` | 通过 jj/jjq 连接跳板网关查询日志（Git 子模块） |
| `skill-creator` | 创建、优化和评估技能 |
| `wincopy` | 在 WSL 中把文本复制到 Windows 剪贴板 |

此外，`pi-lens`、`pi-subagents`、`pi-hermes-memory`、`context-mode`、`relays` 等插件会自带技能，`~/.agents/skills/skill0` 也提供通用工作流索引。

## 提示模板与子代理

- `agent/prompts/`：`/dev`（实现并自测）、`/polish`（文档润色）、`/research`（联网调研）、`/translate`（翻译）。
- `agent/agents/`：`agy` / `agy-writer`、`qoder` / `qoder-writer` 外部 CLI 子代理定义。
- `agent/scripts/pi-boss/`：派活与复核脚本（`dev-with-review.js`、`research-pack.js` 等）。
- `agent/AGENTS.md`：全局沟通规则、DataLand 调用链路、子代理授权限制等。

## 使用与部署

1. 安装 Pi 及对应 npm 插件包；本仓库的插件清单在 `agent/settings.json` 的 `packages` 字段中。
2. 将 `agent/` 下需要同步的配置部署到 `~/.pi/agent/`，不要覆盖本机的登录文件（如 `auth.json`）。
3. `agent/mcp.json` 中当前仅启用 `shimo-mcp-personal`；`excalidraw` 与 `dataland-*` 均为 disabled 状态，按需开启。
4. 修改后在 Pi 中执行 `/reload`，或重启 Pi。
5. 使用自定义扩展前请确认对应目录已放在 `~/.pi/agent/extensions/`（Pi 会自动发现目录下的 `index.ts` 或带 `pi.extensions` 的 `package.json`）。

## 测试

所有带测试的扩展均可在不消耗真实模型 Token 的情况下运行：

```bash
cd agent/extensions
for d in codex-status dialogue-timer footer-zh context-bar codex-quota-notify wx-notify todo-toggle; do
  (cd "$d" && npm test)
done
node --test vim-mode/vim-mode.test.mjs
node --test auto-continue/auto-continue.test.mjs
```

当前 9 个扩展共 148 项测试全部通过。各扩展 README 中还有更详细的测试说明。

## 敏感信息

- `auth.json`、会话、机器信任信息等由 `.gitignore` 排除，不作为公开配置上传。
- API Key 与 MCP 认证头在公开副本中使用占位符，需要在本机自行配置，不能直接使用占位符连接服务。
- 当前机器的真实 `agent/mcp.json` 工作文件保留不变；提交给 Git 的公开副本使用脱敏认证头，因此本机可能显示该文件有未提交的私有覆盖。后续同步前仍需对公开副本脱敏，不能直接把真实认证头推送。
- 本次同步不改写 Git 历史；曾经公开过的凭据应轮换。仅从最新版本删除敏感值不能使旧凭据重新安全。
