'use strict';

/**
 * Workbuddy Agent 桌面版。
 *
 * 和手机端一样：启动本地 Go 网关（workbuddy2api），再把网页管理面板放进一个桌面窗口。
 * 账号、配置、日志都留在本机用户目录（app.getPath('userData')/gateway）里。
 */

const { app, BrowserWindow, dialog, shell, Menu } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');

const DEFAULT_PORT = 7863;
const HEALTH_PATH = '/healthz';

let gateway = null;
let win = null;
let quitting = false;

function binName() {
  return process.platform === 'win32' ? 'wb2api.exe' : 'wb2api';
}

/** 找网关可执行文件：环境变量 > 安装包内 resources/gateway > 源码目录 desktop/gateway。 */
function findGatewayBinary() {
  const candidates = [];
  if (process.env.WORKBUDDY_GATEWAY) candidates.push(process.env.WORKBUDDY_GATEWAY);
  if (app.isPackaged) candidates.push(path.join(process.resourcesPath, 'gateway', binName()));
  candidates.push(path.join(__dirname, 'gateway', binName()));
  candidates.push(path.join(__dirname, '..', 'gateway', binName()));
  candidates.push(path.join(__dirname, '..', '..', 'workbuddy2api-panel', binName()));
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

function canListen(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

async function choosePort() {
  if (await canListen(DEFAULT_PORT)) return DEFAULT_PORT;
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

function parsePort(listen) {
  const s = String(listen || '');
  const m = s.match(/:(\d+)$/);
  const p = m ? parseInt(m[1], 10) : 0;
  return p > 0 ? p : 0;
}

/** 首次启动生成最小配置（和手机端一致）；已有配置原样使用。 */
async function ensureConfig(dir) {
  fs.mkdirSync(path.join(dir, 'auths'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  const file = path.join(dir, 'config.json');
  if (fs.existsSync(file) && fs.statSync(file).size > 2) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      // 配置坏了就备份重来
      fs.renameSync(file, file + '.broken-' + Date.now());
    }
  }
  const port = await choosePort();
  const cfg = {
    listen: `127.0.0.1:${port}`,
    api_key: crypto.randomBytes(24).toString('hex'),
    auth_dir: './auths',
    state_file: './data/state.json',
    panel: { package_detail_limit: 5, announcements: false, update_check: false },
    server: { read_timeout: '300s' },
    logging: { request_archive_enabled: true, request_retention_days: 7, request_archive_max_mb: 100 },
    schedule: {
      checkin_enabled: true,
      travel_enabled: true,
      activity_enabled: true,
      keepalive_enabled: true,
      growth_enabled: true,
      balance_refresh_enabled: true,
      balance_refresh_minutes: 5,
      // 登录状态保活：每 10 分钟一次会话心跳，账号不容易掉登录
      session_heartbeat_enabled: true,
      session_heartbeat_minutes: 10,
    },
  };
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  return cfg;
}

function startGateway(bin, dir) {
  const out = fs.openSync(path.join(dir, 'gateway.log'), 'a');
  const proc = spawn(bin, [], {
    cwd: dir,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  proc.on('exit', () => {
    if (gateway === proc) gateway = null;
  });
  return proc;
}

function waitHealthy(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(
        { host: '127.0.0.1', port, path: HEALTH_PATH, timeout: 1500 },
        (res) => {
          res.resume();
          if (res.statusCode > 0) return resolve();
          retry();
        }
      );
      req.on('error', retry);
      req.on('timeout', () => req.destroy());
    };
    const retry = () => {
      if (Date.now() > deadline) return reject(new Error('网关启动超时'));
      setTimeout(attempt, 500);
    };
    attempt();
  });
}

function logTail(dir, lines = 20) {
  try {
    const text = fs.readFileSync(path.join(dir, 'gateway.log'), 'utf8');
    return text.trim().split(/\r?\n/).slice(-lines).join('\n');
  } catch (e) {
    return '';
  }
}

function createWindow(port) {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    title: 'Workbuddy Agent',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // 站内链接留窗口内，外链用系统浏览器打开
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const u = new URL(url);
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
  win.loadURL(`http://127.0.0.1:${port}/panel/`);
  win.on('closed', () => {
    win = null;
  });
  return win;
}

function stopGateway() {
  if (!gateway) return;
  const proc = gateway;
  gateway = null;
  try {
    if (process.platform === 'win32') proc.kill();
    else proc.kill('SIGTERM');
  } catch (e) {
    // ignore
  }
  // 兜底：1.5 秒后还在就强杀
  setTimeout(() => {
    try {
      if (!proc.killed) proc.kill('SIGKILL');
    } catch (e) {
      // ignore
    }
  }, 1500);
}

async function boot() {
  const dir = path.join(app.getPath('userData'), 'gateway');
  const cfg = await ensureConfig(dir);
  const port = parsePort(cfg.listen);
  if (!port) {
    dialog.showErrorBox('配置有误', 'config.json 里的 listen 端口无效：' + String(cfg.listen));
    app.quit();
    return;
  }
  const bin = findGatewayBinary();
  if (!bin) {
    dialog.showErrorBox(
      '找不到网关程序',
      '需要把 workbuddy2api 网关（' + binName() + '）放到 resources/gateway/，或用环境变量 WORKBUDDY_GATEWAY 指定路径。'
    );
    app.quit();
    return;
  }
  gateway = startGateway(bin, dir);
  try {
    await waitHealthy(port, 30000);
  } catch (e) {
    const tail = logTail(dir);
    dialog.showErrorBox('网关启动失败', e.message + (tail ? '\n\n' + tail : ''));
    app.quit();
    return;
  }
  createWindow(port);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    boot().catch((e) => {
      dialog.showErrorBox('启动失败', String(e && e.stack ? e.stack : e));
      app.quit();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    quitting = true;
    stopGateway();
  });
}
