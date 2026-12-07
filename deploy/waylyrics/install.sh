#!/usr/bin/env bash
# waylyrics（v0.4.6）用户级编译安装，供 ayaka-music-pipe 桌面歌词推送（passive 模式）。
# 前置依赖（需 sudo，一次性）：
#   sudo apt install libgtk-4-dev libdbus-1-dev libmimalloc-dev gettext
# cargo 网络受限时可按官方文档换 rsproxy 源：~/.cargo/config.toml
set -euo pipefail

VERSION=v0.4.6
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SRC_DIR="${XDG_CACHE_HOME:-$HOME/.cache}/ayaka-build/waylyrics"
PREFIX="$HOME/.local"
USER_THEME_DIR="$PREFIX/share/waylyrics/_themes"

if [ ! -d "$SRC_DIR/.git" ]; then
  mkdir -p "$(dirname "$SRC_DIR")"
  git clone --depth 1 --branch "$VERSION" https://github.com/waylyrics/waylyrics.git "$SRC_DIR"
fi
cd "$SRC_DIR"
git fetch -q --depth 1 origin "refs/tags/$VERSION" && git checkout -q FETCH_HEAD

# Ubuntu 22.04 自带 GTK 4.6：v0.4.x 要求的 GTK 4.10 不可用，
# 降级 gtk4-rs 到 0.8.2（GTK 4.6 兼容）并适配少量 API 差异（见 patch 头注释）。
PATCH_FILE="$SCRIPT_DIR/patches/gtk4-rs-0.8.2.patch"
if git apply --check "$PATCH_FILE" 2>/dev/null; then
  git apply "$PATCH_FILE"
elif git apply -R --check "$PATCH_FILE" 2>/dev/null; then
  echo "patch 已应用，跳过"
else
  echo "patch 无法应用（源码与 v0.4.6 有出入？）" >&2
  exit 1
fi

export WAYLYRICS_THEME_PRESETS_DIR="$PREFIX/share/waylyrics/themes"
cargo build --release --locked

install -Dm755 target/release/waylyrics "$PREFIX/bin/waylyrics"

# 主题：用户主题目录优先加载（src/utils/mod.rs），无需运行期环境变量
mkdir -p "$USER_THEME_DIR"
cp -r themes/* "$USER_THEME_DIR/"

# gschema（用户级 schemas 目录，glib 自动识别）
install -Dm644 metainfo/io.github.waylyrics.Waylyrics.gschema.xml \
  "$PREFIX/share/glib-2.0/schemas/io.github.waylyrics.Waylyrics.gschema.xml"
glib-compile-schemas "$PREFIX/share/glib-2.0/schemas/"

# 图标 + desktop 文件
cp -r res/icons/* "$PREFIX/share/icons/"
install -Dm644 metainfo/io.github.waylyrics.Waylyrics.desktop "$PREFIX/share/applications/"

# 首次运行配置必须在启动服务之前生成：否则 Waylyrics 会按默认 auto-connect
# 连接 MPRIS 并自己搜词，和被动推送打架。
CONF="$HOME/.config/waylyrics/config.toml"
if [ ! -f "$CONF" ]; then
  mkdir -p "$(dirname "$CONF")"
  cat > "$CONF" <<'TOML'
# ayaka-music-pipe 桌面歌词被动模式：不自动连接播放器、不主动搜词，
# 歌词由 ayaka 服务端经进程内 D-Bus（SetAboveLabel/SetBelowLabel）推送。
auto-connect = false
skip-auto-search = true
cache-lyrics = false
show-default-text-on-idle = false
show-lyric-on-pause = true
theme = "default-dark"
lyric-search-source = []
TOML
fi

# 用户级 systemd：随桌面会话启动；服务名与 ayaka-music 的 --user 单元区分。
SYSTEMD_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
install -Dm644 "$SCRIPT_DIR/ayaka-waylyrics.service" \
  "$SYSTEMD_DIR/ayaka-waylyrics.service"
systemctl --user daemon-reload
systemctl --user enable ayaka-waylyrics.service >/dev/null
if pgrep -x waylyrics >/dev/null 2>&1; then
  echo "检测到 waylyrics 已在运行：保留当前进程，重启后由 systemd 接管"
else
  systemctl --user restart ayaka-waylyrics.service || true
fi

echo "waylyrics 安装完成：$PREFIX/bin/waylyrics"
echo "启动：waylyrics（托盘/窗口可开关置顶与穿透；Ctrl+D 边框）"
