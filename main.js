const { app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage } = require('electron');
const { exec } = require('child_process');
const net = require('net');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const crypto = require('crypto');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let vpnCleanedUp = false;
const MANAGEMENT_PORT = 7505;

// 配置文件远程更新
const CONFIG_URL = 'https://www.patheagames.com/pathea/pathea.ovpn';
const CONFIG_KEY = Buffer.from('fd43930fd7b3288b54d6868114ebdf76758f4e10d7fc83888081c4ab6f8ee91e', 'hex');

// 快捷方式定义（label 由语言决定）
const SHORTCUTS = [
  { key: 'ad', url: 'https://account.patheagames.com:9252' },
  { key: 'itsm', url: 'https://itsm.pathea.com' },
  { key: 'portal', url: 'https://hao.pathea.com' },
  { key: 'wiki', url: 'https://wiki.pathea.com' },
  { key: 'rustdesk', rustdesk: true }
];

// 托盘菜单翻译
const MENU_STRINGS = {
  zh: {
    tooltip: 'Pathea助手',
    openMain: '打开主界面',
    connectVpn: '连接 VPN',
    disconnectVpn: '断开 VPN',
    quit: '退出',
    ad: 'AD 账号密码管理',
    itsm: 'IT 服务支持',
    portal: 'Pathea 门户导航',
    wiki: 'Wiki 知识库',
    rustdesk: 'RustDesk 远程协助',
    startFailed: '启动失败: ',
    openvpnNotFound: '未找到 openvpn，请先安装（brew install openvpn）',
    configNotFound: '未找到 pathea.ovpn：'
  },
  en: {
    tooltip: 'Pathea Assistant',
    openMain: 'Open Main Window',
    connectVpn: 'Connect VPN',
    disconnectVpn: 'Disconnect VPN',
    quit: 'Quit',
    ad: 'AD Account Management',
    itsm: 'IT Service Support',
    portal: 'Pathea Portal',
    wiki: 'Wiki',
    rustdesk: 'RustDesk Remote Desktop',
    startFailed: 'Failed to start: ',
    openvpnNotFound: 'openvpn not found. Install via: brew install openvpn',
    configNotFound: 'pathea.ovpn not found: '
  }
};

function menuLang() {
  return (app.getLocale() || 'zh').toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function mt(key) {
  const s = MENU_STRINGS[menuLang()] || MENU_STRINGS.zh;
  return s[key] || MENU_STRINGS.zh[key] || key;
}

const RUSTDESK_URL = 'https://soft.pathea.com/software/ruskdesk_windows_x64.zip';

function getConfigDir() {
  return app.isPackaged ? process.resourcesPath : path.join(__dirname, 'resources');
}

function getBundledConfigPath() {
  return path.join(getConfigDir(), 'pathea.ovpn');
}

function getUpdatedConfigPath() {
  return path.join(app.getPath('userData'), 'pathea.ovpn');
}

function getConfigVersionPath() {
  return path.join(app.getPath('userData'), 'config-version.txt');
}

function getCertPath() {
  return path.join(getConfigDir(), 'main1.cer');
}

function getCredentialsPath() {
  return path.join(app.getPath('userData'), 'credentials.json');
}

function saveCredentials(username, password) {
  fs.writeFileSync(getCredentialsPath(), JSON.stringify({ username, password }), 'utf8');
}

function loadCredentials() {
  try {
    return JSON.parse(fs.readFileSync(getCredentialsPath(), 'utf8'));
  } catch (e) {
    return null;
  }
}

function getOpenVpnDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'openvpn')
    : path.join(__dirname, 'resources', 'openvpn');
}

// 优先用打包的 OpenVPN，找不到再用系统 OpenVPN（Homebrew 等）
function findOpenVpn() {
  const bundled = path.join(getOpenVpnDir(), 'openvpn');
  if (fs.existsSync(bundled)) return bundled;
  const candidates = [
    '/opt/homebrew/sbin/openvpn',  // Apple Silicon Homebrew（实际在 sbin）
    '/opt/homebrew/bin/openvpn',
    '/usr/local/sbin/openvpn',     // Intel Homebrew
    '/usr/local/bin/openvpn',
    '/opt/local/sbin/openvpn',     // MacPorts
    '/opt/local/bin/openvpn',
    '/usr/sbin/openvpn'
  ];
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch (e) { /* 忽略 */ }
  }
  return null;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 420,
    height: 760,
    minWidth: 360,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  mainWindow.loadFile('index.html');
  // 点关闭时隐藏到菜单栏，不退出
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function showMainWindow() {
  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
    app.dock && app.dock.show();
  }
}

function launchRustdesk() {
  const candidates = [
    '/Applications/RustDesk.app',
    path.join(os.homedir(), 'Applications', 'RustDesk.app')
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        exec(`open "${p}"`);
        return true;
      }
    } catch (e) { /* 忽略 */ }
  }
  return false;
}

// 把根证书安装到用户钥匙串，让浏览器信任内部 HTTPS 站点
function trustRootCert() {
  const certPath = getCertPath();
  if (!fs.existsSync(certPath)) return;
  exec(`security add-trusted-cert -d -r trustRoot -k ~/Library/Keychains/login.keychain-db "${certPath}"`, (err) => {
    // 已安装会返回错误，忽略
  });
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(getConfigDir(), 'icon.png'));
  const trayIcon = icon.resize({ width: 18, height: 18 });
  trayIcon.setTemplateImage(true); // 自适应深浅色菜单栏
  tray = new Tray(trayIcon);
  tray.setToolTip(mt('tooltip'));
  tray.on('click', () => showMainWindow());

  const shortcutItems = SHORTCUTS.map((s) => ({
    label: mt(s.key),
    click: () => {
      if (s.rustdesk) {
        if (!launchRustdesk()) shell.openExternal(RUSTDESK_URL);
      } else {
        shell.openExternal(s.url);
      }
    }
  }));

  const menu = Menu.buildFromTemplate([
    { label: mt('openMain'), click: () => showMainWindow() },
    { type: 'separator' },
    ...shortcutItems,
    { type: 'separator' },
    { label: mt('connectVpn'), click: () => connectVpnFromTray() },
    { label: mt('disconnectVpn'), click: () => {
        signalOpenVpnTerm();
        mainWindow && mainWindow.webContents.send('vpn-state', 'disconnected');
      }
    },
    { type: 'separator' },
    { label: mt('quit'), click: () => { isQuitting = true; app.quit(); } }
  ]);
  tray.setContextMenu(menu);
}

function connectVpnFromTray() {
  const creds = loadCredentials();
  if (!creds || !creds.username || !creds.password) {
    showMainWindow();
    return;
  }
  showMainWindow();
  mainWindow && mainWindow.webContents.send('vpn-state', 'connecting');
  doConnectVpn(creds.username, creds.password);
}

// 通过管理接口发 SIGTERM，优雅退出
function signalOpenVpnTerm() {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    const sock = net.connect(MANAGEMENT_PORT, '127.0.0.1', () => {
      sock.write('signal SIGTERM\n');
      setTimeout(() => { try { sock.end(); } catch (e) {} done(); }, 500);
    });
    sock.on('error', () => {
      exec('pkill -f "openvpn.*pathea"', () => done());
    });
    setTimeout(done, 4000);
  });
}

// 提升权限启动 openvpn（macOS 用 osascript 弹密码框，创建 utun 需要 root）
function startOpenVpnElevated(openvpnPath, args, logPath) {
  const argStr = args.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ');
  const scriptPath = path.join(app.getPath('userData'), 'start-openvpn.sh');
  const script = `#!/bin/bash\nnohup ${openvpnPath} ${argStr} > ${logPath} 2>&1 &\n`;
  fs.writeFileSync(scriptPath, script, 'utf8');
  fs.chmodSync(scriptPath, 0o755);
  const appleScript = `do shell script "${scriptPath}" with administrator privileges`;
  return new Promise((resolve, reject) => {
    exec(`osascript -e ${JSON.stringify(appleScript)}`, { timeout: 60000 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message || '').trim()));
      else resolve();
    });
  });
}

// 轮询日志检测连接状态
function pollOpenVpnLog(logPath) {
  let lastLen = 0;
  let connectedSent = false;
  const timer = setInterval(() => {
    try {
      const content = fs.readFileSync(logPath, 'utf8');
      if (content.length > lastLen) {
        const delta = content.slice(lastLen);
        lastLen = content.length;
        mainWindow && mainWindow.webContents.send('vpn-log', delta);
      }
      if (!connectedSent && content.includes('Initialization Sequence Completed')) {
        connectedSent = true;
        mainWindow && mainWindow.webContents.send('vpn-state', 'connected');
      }
    } catch (e) { /* 日志文件可能还没创建 */ }
  }, 1000);
  setTimeout(() => {
    clearInterval(timer);
    if (!connectedSent) {
      mainWindow && mainWindow.webContents.send('vpn-state', 'disconnected');
    }
  }, 45000);
}

// macOS 不需要 register-dns / block-outside-dns（Windows 专用）
function stripWindowsOnly(config) {
  return config.split('\n').filter((line) => {
    const s = line.trim();
    return s !== 'register-dns' && s !== 'block-outside-dns';
  }).join('\n');
}

function doConnectVpn(username, password) {
  try {
    const openvpnPath = findOpenVpn();
    const updatedConfigPath = getUpdatedConfigPath();
    const configPath = fs.existsSync(updatedConfigPath)
      ? updatedConfigPath
      : getBundledConfigPath();
    const credsPath = path.join(app.getPath('userData'), 'creds.txt');
    const logPath = path.join(app.getPath('userData'), 'openvpn.log');

    if (!openvpnPath) {
      return { error: mt('openvpnNotFound') };
    }
    if (!fs.existsSync(configPath)) {
      return { error: mt('configNotFound') + configPath };
    }

    fs.writeFileSync(credsPath, `${username}\n${password}`, 'utf8');
    fs.writeFileSync(logPath, '', 'utf8');

    signalOpenVpnTerm();

    const args = [
      '--config', configPath,
      '--auth-user-pass', credsPath,
      '--management', '127.0.0.1', String(MANAGEMENT_PORT),
      '--log', logPath,
      '--suppress-timestamps'
    ];

    startOpenVpnElevated(openvpnPath, args, logPath).then(() => {
      pollOpenVpnLog(logPath);
    }).catch((err) => {
      mainWindow && mainWindow.webContents.send('vpn-log', mt('startFailed') + err.message);
      mainWindow && mainWindow.webContents.send('vpn-state', 'disconnected');
    });

    return true;
  } catch (e) {
    return { error: e.message };
  }
}

// ---- 配置文件远程更新 ----

function decryptConfig(payloadBase64) {
  const buf = Buffer.from(payloadBase64, 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(buf.length - 16);
  const enc = buf.subarray(12, buf.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', CONFIG_KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

function fetchConfig() {
  return new Promise((resolve, reject) => {
    const req = https.get(CONFIG_URL, { timeout: 15000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode));
        return;
      }
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

function checkConfigUpdate() {
  fetchConfig().then((text) => {
    const lines = text.trim().split(/\r?\n/);
    const m = (lines[0] || '').match(/^PATHEA-CONFIG v(\d+)$/);
    if (!m || !lines[1]) return;
    const version = parseInt(m[1], 10);
    let localVersion = -1;
    try {
      localVersion = parseInt(fs.readFileSync(getConfigVersionPath(), 'utf8'), 10);
    } catch (e) { /* 首次无本地版本 */ }
    if (version <= localVersion) return;
    const ovpn = decryptConfig(lines[1].trim());
    if (!ovpn || ovpn.length < 10) return;
    fs.writeFileSync(getUpdatedConfigPath(), stripWindowsOnly(ovpn), 'utf8');
    fs.writeFileSync(getConfigVersionPath(), String(version), 'utf8');
  }).catch(() => { /* 离线或服务器不可达，忽略 */ });
}

// ---- IPC ----

ipcMain.handle('ping', (event, host) => {
  return new Promise((resolve) => {
    exec(`ping -c 1 -t 2 ${host}`, (error) => resolve(!error));
  });
});

ipcMain.handle('save-credentials', (event, username, password) => {
  saveCredentials(username, password);
  return true;
});

ipcMain.handle('load-credentials', () => loadCredentials());

ipcMain.handle('connect-vpn', (event, username, password) => doConnectVpn(username, password));

ipcMain.handle('disconnect-vpn', async () => {
  await signalOpenVpnTerm();
  return true;
});

ipcMain.handle('launch-rustdesk', () => launchRustdesk());

ipcMain.handle('open-external', (event, url) => {
  shell.openExternal(url);
  return true;
});

app.whenReady().then(() => {
  trustRootCert();
  checkConfigUpdate();
  createWindow();
  createTray();
  setInterval(checkConfigUpdate, 6 * 60 * 60 * 1000); // 每 6 小时检查一次更新
});

// 退出前优雅断开 VPN，避免残留
app.on('before-quit', (event) => {
  if (vpnCleanedUp) return;
  event.preventDefault();
  vpnCleanedUp = true;
  signalOpenVpnTerm().then(() => app.quit());
});

app.on('activate', () => {
  showMainWindow();
});
