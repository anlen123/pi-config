# Codex 5h 额度恢复微信通知

全局位置：`~/.pi/agent/extensions/codex-quota-notify/`。在 Pi 中执行 `/reload` 启用，或重启 Pi。

每分钟通过 Pi 已登录的 `openai-codex` OAuth 凭据查询 ChatGPT `backend-api/wham/usage`，读取账号级 5 小时与周剩余额度。

- 当 **5 小时剩余额度从低于 100% 重新变为 100%** 时，调用 `wx-notify` 的微信推送配置发送通知（标题 `[Pi] Codex 5h 额度已重置为 100%`，正文含周额度剩余与重置时间）。
- 首次启动即已 100% 不通知；持续为 100% 只通知一次；再次消耗后重新恢复到 100% 会再次通知。
- 按窗口时长识别 5 小时（18000 秒）与周（604800 秒）窗口，主次顺序不限；仅周额度的套餐不会触发 5h 通知。
- 查询失败时保留上一次有效额度，下一周期继续查询；不会输出或保存凭据，也不跟随 HTTP 重定向。
- 不依赖当前选中的模型是否为 `openai-codex`，只要 Pi 中已登录该 provider 即可轮询。
- 微信发送复用 `~/.config/agent-wx-notify/config.json`：遵循全局 `enabled`、`agents.pi.enabled`、`endpoint`、`timeoutMs`，不自动重试。发送失败只显示脱敏警告，不输出推送地址或令牌。
- 状态仅保存在当前 Pi 进程内存中，`/reload` 或重启后会从下一次观测重新开始；刚重启时若额度已是 100% 不会补发之前的恢复通知。

## 命令

- `/codex-quota-notify` 或 `status`：查看当前观测到的 5h/周额度、上次更新时间、查询错误与开关状态。
- `/codex-quota-notify check`：立即查询一次（关闭监控时也可手动查询）。
- `/codex-quota-notify test`：发送一条当前额度的测试微信通知。
- `/codex-quota-notify on|off`：开启/关闭每分钟轮询（仅当前进程有效）。

## 测试

```bash
cd ~/.pi/agent/extensions/codex-quota-notify
npm test
```

测试使用模拟登录、模拟网络与临时配置，不请求真实接口、不发送真实微信消息。

卸载：移走 `~/.pi/agent/extensions/codex-quota-notify/`，执行 `/reload`。
