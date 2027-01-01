# Workbuddy Agent 桌面版

把手机端同一套 Go 网关（workbuddy2api）搬到电脑上：桌面窗口里跑的仍然是本地网关 + 网页管理面板，
账号、配置、日志都留在本机用户目录里。

## 和手机端的对应关系

| 手机端 | 桌面端 |
|---|---|
| 内置 `libwb2api.so` 网关 | `wb2api`（Windows 为 `wb2api.exe`），同一份 Go 源码 |
| 原生 Android 界面 | 网页管理面板（`http://127.0.0.1:<端口>/panel/`）放进 Electron 窗口 |
| `config.json` 在 App 私有目录 | `config.json` 在系统用户数据目录（Windows：`%APPDATA%/Workbuddy Agent/gateway`） |

首次启动会生成最小配置（随机 API Key、只监听 127.0.0.1、关闭上游公告）；默认 7863 端口被占用时会自动换一个空闲端口。
和手机端一样，**登录状态保活（会话心跳）默认每 10 分钟一次**（`schedule.session_heartbeat_minutes`）。

## 构建

需要 Node 18+ 和 Go 1.22+。

```bash
# 1) 编译网关（二选一：直接用源码编，或把现成的 wb2api 放到 desktop/gateway/）
git clone --depth 1 https://github.com/Hy-ou/workbuddy2api-panel.git /tmp/panel
(cd /tmp/panel && CGO_ENABLED=0 go build -trimpath -tags timetzdata -ldflags "-s -w" \
  -o "$OLDPWD/gateway/wb2api" ./cmd/server)

# 2) 打包桌面应用
cd desktop
npm install
npm start          # 本地调试
npm run dist       # 产出安装包到 desktop/dist/
```

Windows 下网关产物名用 `wb2api.exe`。GitHub Actions 的 **Build Desktop App** 也会在
Windows / macOS / Linux 上自动编好网关并打包（`.github/workflows/build-desktop.yml`）。

## 使用

1. 启动应用，会先拉起 `wb2api` 网关，等 `/healthz` 就绪后打开管理面板窗口。
2. 在「账号」里添加账号（浏览器授权 / 导入 JSON）。
3. OpenAI 兼容接口：`http://127.0.0.1:<端口>/v1`，API Key 在配置文件的 `api_key` 字段。

应用退出时会自动停掉网关；关窗口就是退出。
