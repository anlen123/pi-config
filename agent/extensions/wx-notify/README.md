# Pi / Qoder / WorkBuddy 微信通知

无需 npm 依赖，Node.js >= 20。通过 GET 的 `text` / `desp` 参数发送通知，自动编码中文。

## 通知示例

- `[Pi][待选择] 帮我检查这段代码`
- `[Qoder][已完成] 帮我检查这段代码`
- `[WorkBuddy][待授权] 整理这个目录`

会话标识使用**本轮用户提交的问题**，不是 Agent 最后的回复。只有明确设置 `includePrompt: true` 才会发送提问片段。不会发送选项、工具参数、完整聊天记录或自动选择/授权。

## 安装位置与生效

### Linux / WSL

- Pi：`~/.pi/agent/extensions/wx-notify/index.js`
- Qoder：`~/.qoder/settings.json` 注册同目录 `qoder-hook.mjs`
- 私人配置：`~/.config/agent-wx-notify/config.json`（权限 600）

Pi 执行 `/reload`；Qoder 重新启动。

### Windows（不依赖 WSL）

- 程序：`%USERPROFILE%\.local\share\agent-wx-notify`
- 私人配置：`%USERPROFILE%\.config\agent-wx-notify\config.json`
- Qoder：`%USERPROFILE%\.qoder\settings.json`
- WorkBuddy AI 5.9.4：`%USERPROFILE%\.workbuddy-ai\settings.json`

此 WorkBuddy AI 的 `product.json` 指定 `customUserDataDir: .workbuddy-ai`，不是通用版本的 `.workbuddy` 或 CodeBuddy CLI 的 `.codebuddy`。

完全退出应用（包括托盘）后重启。若有外部 Hook 审核，请在应用的 Hooks 面板批准。本机使用已验证存在的 `C:/PROGRA~1/nodejs/node.exe`，兼容 cmd、PowerShell 和 Git Bash；迁移时必须重新确认 Node 路径。

**升级后请再提交一条用户消息**，才能捕获提问。升级前已运行的会话、Pi `/reload` 前的提问、缺少 session_id 的 Hook 都不会读取历史聊天补全，而是显示“当前会话”。

Windows 与 WSL 的配置独立，互不同步。当前安装已分别配置两个环境。Windows 私人配置及缓存继承仅当前用户与 SYSTEM 可访问的 ACL。

## 修改标题、正文和开关

私人配置示例（真实推送地址不可提交 Git）：

```json
{
  "enabled": true,
  "endpoint": "https://wx.xtuis.cn/你的令牌.send",
  "title": "[{agent}][{status}] {prompt}",
  "description": "状态：{status}\n本轮提问：{prompt}\n项目：{project}\n时间：{time}",
  "includePrompt": true,
  "notifyOnWaiting": true,
  "timeoutMs": 5000,
  "agents": {
    "pi": { "enabled": true },
    "qoder": { "enabled": true },
    "workbuddy": { "enabled": true }
  }
}
```

占位符：

| 变量 | 内容 |
| --- | --- |
| `{agent}` | Pi / Qoder / WorkBuddy |
| `{status}` | 已完成 / 待选择 / 待授权 |
| `{prompt}` | 本轮用户提问前 120 个 Unicode 字符，换行折叠为空格；不可用时为“当前会话” |
| `{project}` | 工作目录最后一级名称，不含完整路径 |
| `{time}` | 运行环境本地时间 |

- `includePrompt: false`：不发送提问片段（代码默认值为 false；本机按用户选择设置为 true）。
- `notifyOnWaiting: false`：仅保留完成通知。
- `enabled: false`：关闭所有通知；`agents.qoder.enabled: false` 等可单独关闭。
- 各 Agent 可覆盖标题、正文、开关和超时。
- 每次发送重新读取配置，修改上述字段无需重启。
- 标题整体最多 80 个 Unicode 字符，正文最多 600 个；超长截断，所以标题显示的提问可能少于 120 字。
- 超时 100–10000 毫秒，默认 5 秒；Hook 外层超时 15 秒。不自动重试，不跟随 HTTP 重定向。等待事件的 Hook 也可能占用最多这一请求超时时间。
- `AGENT_WX_NOTIFY_CONFIG` 可以指定另一份配置。

## 事件与去重

### Pi

- `input` 记录用户输入，忽略扩展自动注入的 input。
- `agent_start` / `agent_settled` 跟踪运行状态；只在整轮 settled 时通知完成，跳过手动中断。
- `ui_prompt_start` 覆盖运行中的 select / confirm / input / editor / custom 等阻塞交互。
- 提问工具的 `tool_execution_start` 作为不经过扩展 UI 的备用入口。
- 工具与 UI 同一个等待阶段只提醒一次；用户答完后下一次选择可以再次提醒。空闲时的主题/设置弹窗不通知。

### Qoder / WorkBuddy

保留原有 Hook，只追加以下事件，均调用对应的 `qoder-hook.mjs` / `workbuddy-hook.mjs`：

| 事件 | matcher | 动作 |
| --- | --- | --- |
| UserPromptSubmit | 无 | 保存本轮提问片段，不请求网络 |
| PreToolUse | AskUserQuestion、ask_user_question、AskFollowupQuestion、ask_followup_question、ask-followup-question、pick_location | 等待选择提醒 |
| PostToolUse | 同上 | 清除本次选择的去重状态，不请求网络 |
| Notification | permission_prompt、elicitation_dialog、agent_needs_input | 等待授权/选择提醒 |
| Notification | elicitation_response、elicitation_complete | 清除去重状态 |
| Stop | 无 | 完成提醒；stop_hook_active 为 true 时跳过 |

matcher 中多个值以 `|` 连接作为正则。没有注册自动批准的 PermissionRequest Hook，不输出任何权限决定、选项答案或对话上下文。普通工具执行、idle_prompt、auth_success、SubagentStop、StopFailure 不触发通知。

同一会话内工具与 Notification 的短时间重复事件合并（3 秒）；不同 tool_use_id 的新提问不会被时间窗误吞。答完或提交下一轮提问后重新允许提醒。缓存更新使用跨进程锁，网络请求不占锁。

## 隐私和缓存

`includePrompt: true` 意味着用户问题的截断片段会发给第三方推送服务。提问可能包含敏感信息，请自行确认；不希望发送时关闭该开关。仅从用户输入事件捕获，不读取 transcript、最后回复或工具参数。

Pi 只在内存里保存片段。Qoder / WorkBuddy 的每次 Hook 是独立进程，因此在**私人配置文件同目录的 `state/`** 保存最多 120 字的片段与去重时间，文件名为 Agent + session_id 的哈希，跨会话/跨 Agent 隔离。7 天后的缓存不再使用，下一次该会话事件覆盖旧缓存；不活跃会话的文件可手动删除。关闭 includePrompt 后，该会话下一次事件也会清除缓存中的提问字段。删除整个 `state/` 可清除全部缓存，不影响配置。

私有推送地址只存于私人配置，日志不输出地址、令牌或提问内容。

## 失败处理与边界

通知失败仅显示脱敏警告 / stderr，Qoder 与 WorkBuddy 始终退出 0，stdout 为空，不阻止用户输入、工具执行或对话停止。不会自动重试，避免超时后重复送达。

“已完成”表示本轮运行结束，不保证任务成功。HTTP 2xx 也不等于微信最终送达。另一个 Stop Hook 若要求 Agent 继续，本插件无法预知其最终决定。

普通聊天文字里的问句不等于结构化选择事件；需要应用实际发出对应 Hook / UI 事件才能通知。

## 测试和卸载

- Pi `/wx-notify` 查看配置；`/wx-notify test` 会发送真实测试通知。
- 程序目录运行 `npm test`（或 `node --test`）。自动测试只用 mock 和本地 HTTP 服务，不请求真实推送地址。
- Windows 在 `%USERPROFILE%\.local\share\agent-wx-notify` 运行测试。
- 卸载前先删各设置文件中仅调用本插件脚本的 Hook 组，再删程序目录；不要删除其他插件的 Hook。私人配置和缓存可自行删除。
- 配置修改前均在原目录保存 `*.bak-*` 备份。

## 接口依据

- Pi：安装包 `docs/extensions.md` 的 input、agent_settled、ui_prompt_start/end、tool_execution_start/end。
- Qoder IDE：https://docs.qoder.com/extensions/hooks
- Qoder CLI：https://docs.qoder.com/cli/hooks
- WorkBuddy：https://cloud.tencent.com/document/product/1831/137030；另核对本机 product.json、codebuddy-lite-wb.mjs 的用户提问和通知事件。
