#!/usr/bin/env bash
# 用户级安装：systemd --user + 桌面入口 + 图标 + ayaka-music CLI。
# 不需要 sudo，不写 /usr；config/ 与 data/ 始终留在仓库目录。
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$SCRIPT_DIR/../.." && pwd)
SERVICE="ayaka-music.service"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
BIN_DIR="${HOME}/.local/bin"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ICON_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/scalable/apps"
UNIT_PATH="$UNIT_DIR/$SERVICE"
DESKTOP_PATH="$APP_DIR/ayaka-music.desktop"
ICON_PATH="$ICON_DIR/ayaka-music.svg"
CLI_PATH="$BIN_DIR/ayaka-music"

usage() {
  cat <<'EOF'
用法: bash deploy/desktop/install.sh [--uninstall]

安装到用户目录（无需 sudo）：
  ~/.config/systemd/user/ayaka-music.service
  ~/.local/bin/ayaka-music
  ~/.local/share/applications/ayaka-music.desktop
  ~/.local/share/icons/hicolor/scalable/apps/ayaka-music.svg

卸载会停止/禁用服务并删除以上文件，保留仓库内 config/ 与 data/。
EOF
}

uninstall() {
  systemctl --user disable --now "$SERVICE" >/dev/null 2>&1 || true
  rm -f "$UNIT_PATH" "$DESKTOP_PATH" "$ICON_PATH" "$CLI_PATH"
  systemctl --user daemon-reload >/dev/null 2>&1 || true
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
  fi
  if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor" >/dev/null 2>&1 || true
  fi
  echo "已卸载用户级集成；config/ 与 data/ 未删除。"
}

render() {
  sed -e "s|@ROOT@|$ROOT|g" \
      -e "s|@NODE@|$NODE_BIN|g" \
      -e "s|@NODE_DIR@|$NODE_DIR|g" \
      -e "s|@CLI@|$CLI_PATH|g" \
      "$1"
}

if [[ "${1:-}" == "--uninstall" ]]; then
  uninstall
  exit 0
fi
if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

if ! command -v systemctl >/dev/null 2>&1; then
  echo "需要 systemd（systemctl --user）" >&2
  exit 1
fi
if ! systemctl --user show-environment >/dev/null 2>&1; then
  echo "systemd --user 未运行；请在登录的桌面会话中执行本脚本" >&2
  exit 1
fi

NODE_BIN=$(command -v node || true)
if [[ -z "$NODE_BIN" ]]; then
  echo "未找到 node（需要 Node >= 22）" >&2
  exit 1
fi
NODE_DIR=$(dirname "$NODE_BIN")
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [[ "$NODE_MAJOR" -lt 22 ]]; then
  echo "Node 版本过低: $(node -v)，需要 >= 22" >&2
  exit 1
fi

if [[ ! -f "$ROOT/server/dist/index.js" || ! -f "$ROOT/web/dist/index.html" ]]; then
  echo "缺少构建产物。请先在仓库根执行: pnpm build" >&2
  exit 1
fi
if [[ ! -f "$ROOT/config/ayaka.yaml" ]]; then
  echo "提示: config/ayaka.yaml 不存在，首次启动服务时会自动生成空配置"
fi

mkdir -p "$UNIT_DIR" "$BIN_DIR" "$APP_DIR" "$ICON_DIR"
chmod +x "$ROOT/deploy/desktop/ayaka-music"

render "$ROOT/deploy/desktop/ayaka-music.service" > "$UNIT_PATH"
render "$ROOT/deploy/desktop/ayaka-music.desktop" > "$DESKTOP_PATH"
install -m 644 "$ROOT/deploy/desktop/ayaka-music.svg" "$ICON_PATH"
ln -sfn "$ROOT/deploy/desktop/ayaka-music" "$CLI_PATH"

systemctl --user daemon-reload
systemctl --user enable "$SERVICE" >/dev/null
systemctl --user restart "$SERVICE"

for _ in $(seq 1 20); do
  systemctl --user is-active --quiet "$SERVICE" && break
  sleep 0.25
done

if ! systemctl --user is-active --quiet "$SERVICE"; then
  echo "服务启动失败；最近日志：" >&2
  journalctl --user -u "$SERVICE" -n 30 --no-pager >&2 || true
  exit 1
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor" >/dev/null 2>&1 || true
fi

echo "已安装 $SERVICE"
echo "  CLI:     $CLI_PATH"
echo "  Unit:    $UNIT_PATH"
echo "  Desktop: $DESKTOP_PATH"
echo "  Config:  $ROOT/config/ayaka.yaml"
echo "  Data:    $ROOT/data/"
echo
echo "下一步: ayaka-music open"
echo "诊断:   ayaka-music doctor"
