const { app, BrowserWindow, dialog } = require('electron');
const net = require('net');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

let backendPort;
let logFile;

function writeLog(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  console.log(line.trim());
  try { if (logFile) fs.appendFileSync(logFile, line); } catch (_) {}
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(address.port));
    });
  });
}

function waitForHealth(port, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const request = require('http').get(`http://127.0.0.1:${port}/api/health`, response => {
        response.resume();
        if (response.statusCode === 200) return resolve();
        retry();
      });
      request.on('error', retry);
      request.setTimeout(1000, () => { request.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() - started >= timeoutMs) return reject(new Error(`Backend health check timed out on port ${port}`));
      setTimeout(check, 150);
    };
    check();
  });
}

async function startBackend() {
  const dataDir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  logFile = path.join(app.getPath('userData'), 'startup.log');
  backendPort = await findFreePort();
  const backendPath = path.join(__dirname, '..', 'dist', 'index.js');
  process.env.NODE_ENV = 'production';
  process.env.PORT = String(backendPort);
  process.env.FINOVA_DATA_DIR = dataDir;
  process.env.FINOVA_DESKTOP = '1';
  writeLog(`Starting backend: ${backendPath}, port=${backendPort}, data=${dataDir}`);
  await import(pathToFileURL(backendPath).href);
  await waitForHealth(backendPort);
  writeLog('Backend health check passed');
  return backendPort;
}

async function createWindow() {
  const port = await startBackend();
  const win = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#f6f1e8',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  win.webContents.setZoomFactor(1.05);
  await win.loadURL(`http://127.0.0.1:${port}`);
}

app.whenReady().then(createWindow).catch(async error => {
  writeLog(`Startup failed: ${error.stack || error}`);
  await dialog.showMessageBox({
    type: 'error',
    title: 'Finova не запустился',
    message: 'Не удалось запустить локальный backend Finova.',
    detail: `${error.message}\n\nЛог: ${logFile || 'startup.log'}`,
  });
  app.quit();
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
