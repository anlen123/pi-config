#!/usr/bin/env bash
# qoder 只读子代理的启动包装器。
#
# 原因：qodercli 在 --permission-mode default 下只允许读取工作区（cwd）内的路径。
# 读 cwd 之外（例如 ~/oppo/_repos、~/.pi/agent）会触发授权询问，而 print（非交互）
# 模式下询问等于拒绝，任务必然失败。这里用 --add-dir 把 $HOME 加入工作区，
# 让只读分析覆盖 home 下的仓库；写操作仍被 default 权限模式拦住。
#
# 自定义额外目录：QODER_ADD_DIRS="/a:/b"（冒号分隔）；设为空字符串可关闭。
set -euo pipefail

extra="${QODER_ADD_DIRS-$HOME}"
add_args=()
if [ -n "$extra" ]; then
  IFS=':' read -r -a dirs <<<"$extra"
  for d in "${dirs[@]}"; do
    [ -n "$d" ] && add_args+=(--add-dir "$d")
  done
fi

exec qoder "${add_args[@]}" "$@"
