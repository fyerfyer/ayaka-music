# 桌面集成（用户级）

把仓库以 **systemd --user 服务 + 原生桌面入口** 的形式装到当前 Ubuntu 会话，不需要 `pnpm dev`，也不需要 sudo。

## 组成

| 文件 | 安装位置 | 作用 |
|---|---|---|
| `ayaka-music.service` | `~/.config/systemd/user/` | 登录后启动 Node 服务（mpv/搜索/下载/MPRIS） |
| `ayaka-music` | `~/.local/bin/`（软链） | 启停、打开窗口、诊断、播放控制 |
| `ayaka-music.desktop` | `~/.local/share/applications/` | GNOME 应用列表入口 |
| `ayaka-music.svg` | `~/.local/share/icons/hicolor/scalable/apps/` | 应用图标 |

`config/`（YAML / plugins / skills / taste）与 `data/`（SQLite / logs / cache / models / Chrome 独立 profile）都留在仓库内；下载目录仍是 `~/Music/ayaka`。

## 安装

```bash
pnpm install
pnpm build
bash deploy/desktop/install.sh
```

然后：

```bash
ayaka-music status
ayaka-music doctor
ayaka-music open
```

登录后服务自启；完整界面不会自动弹出，需要时点桌面图标或 `ayaka-music open`。

## 常用命令

```bash
ayaka-music open                 # 打开/聚焦 Chrome 独立窗口
ayaka-music status               # systemd 状态 + /api/health
ayaka-music logs                 # journalctl --user -u ayaka-music -f
ayaka-music doctor               # 依赖、MPRIS、Chrome、容器检查
ayaka-music rebuild              # pnpm install --frozen-lockfile && pnpm build && restart
ayaka-music dev                  # 临时停服务，跑 pnpm dev；退出后恢复
ayaka-music play|pause|toggle
ayaka-music next|prev|stop
ayaka-music volume 80
```

## MPRIS

服务启动后会注册 `org.mpris.MediaPlayer2.ayaka`。GNOME 42 的时钟菜单会出现媒体卡（封面 / 标题 / 艺人 / 上一首 / 播放暂停 / 下一首），并支持：

- 键盘媒体键；
- GNOME 锁屏控制；
- `playerctl` / `gdbus` 等 MPRIS 客户端；
- 点击媒体卡通过 `DesktopEntry=ayaka-music` 激活 `.desktop`，打开完整窗口。

没有当前曲目时 `CanPlay=false`，GNOME 会自动隐藏卡片；开始播放后出现。

封面会缓存到 `data/cache/mpris/`，以 `file://` 暴露——GNOME 42 不直接读取 HTTP 封面（实测）。

## 环境变量 / nvm

systemd 不会继承 shell 的 nvm PATH。`install.sh` 会把当前 `command -v node` 的绝对路径和目录写入 unit：

```ini
Environment=PATH=/home/<user>/.nvm/versions/node/vX/bin:%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/home/<user>/.nvm/versions/node/vX/bin/node --env-file-if-exists=.env server/dist/index.js
```

nvm 换版本后执行一次 `ayaka-music install` 重新生成 unit；`ayaka-music doctor` 会检查。

## 配置与数据路径

默认值见 `config/README.md`：

- `config/`：`ayaka.yaml`、`plugins/`、`skills/`、`taste/`
- `data/`：`ayaka.db`、`logs/`、`cache/`、`models/`、`mpv.sock`、`chrome-app/`（独立 Chrome profile）
- `~/Music/ayaka`：下载文件

所有运行时文件都在仓库内，备份/迁移直接复制仓库即可（`data/` 已 gitignore）。

## 排障

```bash
systemctl --user status ayaka-music
journalctl --user -u ayaka-music -n 200 --no-pager
curl http://127.0.0.1:8741/api/health
gdbus call --session --dest org.freedesktop.DBus \
  --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.ListNames | grep mpris
```

- **端口被占用**：`ayaka-music stop` 后再 `pnpm dev`；或直接用 `ayaka-music dev`。
- **`yt-dlp` 找不到**：unit 的 PATH 必须包含 `~/.local/bin`；重新运行 `install.sh`。
- **媒体卡不出现**：确认服务 active、`/api/health` 的 `mpris.enabled=true`、并且当前有曲目在播放/暂停（`CanPlay=true`）。
- **点击卡片没反应**：确认 `~/.local/share/applications/ayaka-music.desktop` 存在且 `desktop-file-validate` 通过。
- **Wayland**：MPRIS 媒体卡/媒体键可用；`wmctrl` 聚焦已有窗口与部分窗口行为只在 X11 下保证。当前项目默认按 Ubuntu 22.04 X11 验证。
