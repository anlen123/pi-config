---
name: wincopy
description: 用户要求把文本、代码、文件内容或命令输出复制到 Windows 剪贴板（剪切板、clipboard）时使用。适用于 WSL。
---

# 复制到 Windows 剪贴板

只复制用户指定的内容。复制代码时去掉 Markdown 围栏和说明，除非用户明确要求保留。目标不明确时先确认。

使用本技能目录下的 `scripts/wincopy`，调用时将路径解析为绝对路径。

- 复制 UTF-8 文件内容用 `scripts/wincopy -- "文件路径"`。
- 复制生成的文本用带单引号的 here-document 传入标准输入，选择正文中没有的结束标记，防止 Shell 展开。若需避免末尾换行，用 `printf '%s' "$text" | scripts/wincopy`。
- 复制命令输出时先确认命令成功，避免把失败时的部分输出写入剪贴板。

脚本会读回校验。仅在退出码为 0 时报告复制成功，无需复述正文。
