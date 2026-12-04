#!/usr/bin/env bash
# 把 subagent 的 stdin prompt 交给 agy print 模式（agy 只接受 --print=<prompt> 参数形式）。
#
# 出口代理：agy 的模型接口会按出口 IP 判断地区。本机默认代理 winhost:7892 是香港出口，
# Google 会判定 "User location is not supported"；mihomo 本地 7890 是新加坡出口，可用。
# 可用 AGY_PROXY 覆盖，例如 AGY_PROXY=http://127.0.0.1:7890。
set -euo pipefail

export HTTPS_PROXY="${AGY_PROXY:-http://127.0.0.1:7890}"
export HTTP_PROXY="$HTTPS_PROXY"
export ALL_PROXY="$HTTPS_PROXY"
export NO_PROXY="127.0.0.1,localhost"
export no_proxy="$NO_PROXY"

prompt="$(cat)"
if [ -z "${prompt//[[:space:]]/}" ]; then
  echo "agy-stdin: empty prompt" >&2
  exit 2
fi

exec agy --print="$prompt" "$@"
