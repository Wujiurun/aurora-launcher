#!/usr/bin/env bash
# 预览 / 截图：在没有 Electron 的机器上用 Chromium 渲染 DECK 界面。
#
#   tools/preview/shoot.sh                # 出全套截图到 docs/screenshots/
#   tools/preview/shoot.sh home search    # 只出指定场景
#
# 做法：把 mock-api.js 拷进 renderer 目录、生成 preview-*.html（真实文件不动），
# 起一个临时静态服务器，用 headless Chromium 截图，最后把临时文件删干净。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RENDERER="$ROOT/src/renderer"
OUT="$ROOT/docs/screenshots"
PORT="${PORT:-8931}"
SHOTS=("$@")
if [ ${#SHOTS[@]} -eq 0 ]; then SHOTS=(home search easytier panel-status panel-logs panel-app); fi

mkdir -p "$OUT"
cp "$ROOT/tools/preview/mock-api.js" "$RENDERER/preview-mock.js"

python3 - "$RENDERER" <<'PY'
import sys, pathlib
renderer = pathlib.Path(sys.argv[1])
mock = '    <script src="./preview-mock.js"></script>\n'
# 无头 Chromium 的软件渲染对长动画（雷达扫掠、数据流）会把整帧丢掉，截图时先关掉动画
NOANIM = '<style>*{animation:none !important;transition:none !important}</style>'
deck = (renderer / 'deck.html').read_text(encoding='utf-8')
(renderer / 'preview-deck.html').write_text(
    deck.replace('</head>', NOANIM + '</head>', 1).replace(
        '    <script type="module" src="./js/app.js"></script>',
        mock + '    <script type="module" src="./js/app.js"></script>',
        1,
    ),
    encoding='utf-8',
)
panel = (renderer / 'panel.html').read_text(encoding='utf-8')
(renderer / 'preview-panel.html').write_text(
    panel.replace('</head>', NOANIM + '</head>', 1).replace(
        '    <script type="module" src="./js/panel.js"></script>',
        mock + '    <script type="module" src="./js/panel.js"></script>',
        1,
    ),
    encoding='utf-8',
)
PY

if ! curl -sf "http://127.0.0.1:$PORT/preview-deck.html" -o /dev/null 2>/dev/null; then
  (cd "$RENDERER" && python3 -m http.server "$PORT" >/tmp/deck-preview-server.log 2>&1 &)
  sleep 1
fi

shoot() { # name url [size]
  local name="$1" url="$2" size="${3:-1440,900}"
  timeout 120 chromium --headless=new --disable-gpu --no-sandbox --hide-scrollbars \
    --window-size="$size" --virtual-time-budget=8000 \
    --screenshot="$OUT/$name.png" "$url" >/dev/null 2>&1 || true
  if [ -s "$OUT/$name.png" ]; then
    echo "[ok] $name.png ($(stat -c%s "$OUT/$name.png") B)"
  else
    echo "[x]  $name.png 截图失败"
  fi
}

for shot in "${SHOTS[@]}"; do
  case "$shot" in
    home) shoot deck-home "http://127.0.0.1:$PORT/preview-deck.html" ;;
    search) shoot deck-search "http://127.0.0.1:$PORT/preview-deck.html?demo=search" ;;
    settings) shoot deck-settings "http://127.0.0.1:$PORT/preview-deck.html?demo=focus" ;;
    multiplayer) shoot deck-multiplayer "http://127.0.0.1:$PORT/preview-deck.html#/multiplayer" ;;
    easytier) shoot deck-multiplayer "http://127.0.0.1:$PORT/preview-deck.html?demo=easytier" ;;
    panel-status) shoot panel-status "http://127.0.0.1:$PORT/preview-panel.html?kind=status" 520,680 ;;
    panel-logs) shoot panel-logs "http://127.0.0.1:$PORT/preview-panel.html?kind=logs" 780,560 ;;
    panel-app) shoot panel-app "http://127.0.0.1:$PORT/preview-panel.html?kind=app" 560,620 ;;
    *) echo "[?] 未知场景：$shot" ;;
  esac
done

rm -f "$RENDERER/preview-mock.js" "$RENDERER/preview-deck.html" "$RENDERER/preview-panel.html"
echo "完成。截图在 $OUT"
