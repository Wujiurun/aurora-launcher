#!/usr/bin/env bash
# Aurostrand · Linux 启动入口（桌面快捷方式指向这里，不直接指 Electron 二进制）
#
# 做三件事：
#   1) 找到打包产物（release/linux-unpacked，跑 npm run dist:linux:dir 就会生成）
#   2) chrome-sandbox 没有 setuid 时自动加 --no-sandbox，免得非 root 用户直接起不来
#   3) 无 GPU / 远程桌面场景可用 AUROSTRAND_DISABLE_GPU=1 切软件渲染
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP="${AUROSTRAND_APP:-$ROOT/release/linux-unpacked/aurostrand}"

if [ ! -x "$APP" ]; then
  echo "找不到打包产物：$APP" >&2
  echo "先在 $ROOT 里跑：npm run dist:linux:dir" >&2
  exit 2
fi

ARGS=()
SANDBOX="$ROOT/release/linux-unpacked/chrome-sandbox"
if [ -f "$SANDBOX" ] && [ ! -u "$SANDBOX" ]; then
  # 没 setuid 位：非 root 用户会被 Chromium 拒绝启动，退化成 --no-sandbox
  ARGS+=(--no-sandbox)
fi

exec "$APP" "${ARGS[@]}" "$@"
