# Pi 上下文进度条（dsh-tui 风格）

全局位置：`~/.pi/agent/extensions/context-bar/index.ts`。在 Pi 中执行 `/reload` 启用。

在 Pi 状态栏（footer）末尾追加一整行进度条，模仿 dsh-tui 的上下文占用条：

```text
<左侧分段蓝色填充 21.3%> <深色未占用区域 ................ 106k/500k 21.3%>
```

- **整行布局**：宽度占满终端一行。左侧按「已用 token / 上下文窗口」比例填充，右侧未占用区域使用深色底（`#2E3440`），读数在最右端右对齐。
- **分段颜色**（与 dsh-tui 默认深色主题一致）：
  - 系统提示 `#22305F`、用户输入 `#2B3D78`、助手回复 `#344A92`、思考 `#4D6BFE`、工具调用/结果 `#5A7CFF`
  - 各分段宽度按当前上下文里对应内容的字符数比例分配（与 dsh-tui 一样做最大余数取整，每个出现过的分段至少 1 列）。
- **读数格式**：`106k/500k 21.3%`（紧凑 token 格式与 dsh-tui / Pi 内置 footer 一致）。空间不足时依次退化为只显示 `21.3%`、不显示读数。
- **压力变色**：占用率 ≥ 80% 时读数变琥珀色，≥ 95% 时变红色（阈值与 dsh-tui 一致）。
- **未知 token**：刚压缩完、下一次响应前 token 未知时显示 `?/500k ?`，不显示百分比。
- **不破坏内置状态栏**：通过包装 `FooterComponent.prototype.render()` 在末尾追加一行，而不是 `setFooter()` 整体替换，因此目录、git 分支、token/费用统计、缓存命中、上下文百分比、其他插件状态以及 codex-status 的装饰都会保留。
- **开关**：`/context-bar` 切换开关，`/context-bar on` / `/context-bar off` 显式开启或关闭；默认开启。关闭、会话切换（`session_shutdown`）、`/reload` 时都会恢复原始 footer 渲染。

## 实现与兼容性

- 纯函数在 `bar.ts`，无第三方运行时依赖；扩展入口 `index.ts` 只在 TUI 模式下包装 footer。
- 使用 `ctx.getContextUsage()` 获取真实占用 token 与窗口；`ctx.getSystemPrompt()` 和 `sessionManager.buildContextEntries()` 只用于估算各内容类型的相对权重，并随 leaf 变化缓存。
- 颜色按 `ctx.ui.theme.getColorMode()` 输出 truecolor 或 256 色近似。
- 其他插件若用 `ctx.ui.setFooter()` 完全替换内置 footer，则本进度条不会出现（与 codex-status 的兼容限制相同）。

## 测试

```bash
cd ~/.pi/agent/extensions/context-bar
npm test
```

卸载：移走 `~/.pi/agent/extensions/context-bar/`，执行 `/reload`。
