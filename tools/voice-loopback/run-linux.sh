#!/usr/bin/env bash
# Linux 语音双实例回环实测启动器。
# 不占 sda、不碰麦克风（用合成正弦），只在本机 /tmp 与 Xvfb 里跑。
#
#   bash tools/voice-loopback/run-linux.sh            # 默认 :99 显示器
#   DISPLAY=:95 bash tools/voice-loopback/run-linux.sh
set -uo pipefail

cd "$(dirname "$0")/../.." || exit 1

ELECTRON="${ELECTRON:-/TASK/1/shared/tools/electron-44.10.2-linux-x64/electron}"
if [ ! -x "$ELECTRON" ]; then
  echo "[x] 找不到 electron：$ELECTRON（用 ELECTRON=... 指定）" >&2
  exit 1
fi

export AUROSTRAND_DISABLE_GPU=1
export ELECTRON_DISABLE_SECURITY_WARNINGS=1
LOG_DIR="reports"
mkdir -p "$LOG_DIR"
LOG="$LOG_DIR/voice-loopback-$(date +%Y%m%d-%H%M%S).log"

# 起一个自己的 Xvfb（已有 DISPLAY 就直接用，别抢别人的）
OWN_XVFB=0
if [ -z "${DISPLAY:-}" ]; then
  DISPLAY=:97
  export DISPLAY
  if ! xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; then
    Xvfb "$DISPLAY" -screen 0 1280x900x24 -nolisten tcp >/dev/null 2>&1 &
    XVFB_PID=$!
    OWN_XVFB=1
    trap 'kill "$XVFB_PID" 2>/dev/null' EXIT
    for _ in $(seq 1 40); do
      xdpyinfo -display "$DISPLAY" >/dev/null 2>&1 && break
      sleep 0.1
    done
  fi
fi

echo "[i] DISPLAY=$DISPLAY  electron=$ELECTRON  log=$LOG"
# root 下 electron 必须 --no-sandbox；窗口关闭由 app.exit 按 PID 收，不用 pkill -f
timeout 120 "$ELECTRON" --no-sandbox --disable-gpu tools/voice-loopback/main.cjs 2>&1 | tee "$LOG"
rc=${PIPESTATUS[0]}
echo "[i] rc=$rc  日志：$LOG"
exit "$rc"
