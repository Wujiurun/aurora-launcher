#!/usr/bin/env bash
# 桌面「Aurostrand日志」入口：把最近的启动器日志打到终端，等回车再关窗
set -uo pipefail
LOG="${1:-$HOME/.local/share/aurostrand/data/data/logs/launcher.log}"
if [ ! -f "$LOG" ]; then
  echo "还没有日志文件：$LOG"
  echo "（启动器跑过一次之后才会有）"
else
  echo "== $LOG =="
  tail -n 200 "$LOG"
fi
echo
read -r -p "回车关闭窗口…" _
