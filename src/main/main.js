// One Switch: Electron main process.
// The SmartSpectra SDK runs here with native camera capture (30 fps; copying frames from the window
// only reached ~10 fps in our earlier CrossRoads project). The window gets SDK events over IPC and a
// small, throttled preview of the camera so the person can see what is being measured.

const { app, BrowserWindow, ipcMain, safeStorage, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { SmartSpectraSDK, CameraSelection } = require('@smartspectra/node-sdk');
const { REQUESTED_METRICS } = require('../core/metrics');

const appRoot = app.getAppPath();
if (!app.isPackaged) require('dotenv').config({ path: path.join(appRoot, '.env'), quiet: true });

// Dev: data lives in the project folder. Installed: per-user app data (the package is read-only).
const dataRoot = app.isPackaged ? app.getPath('userData') : appRoot;
const recordingsDir = path.join(dataRoot, 'recordings');
const profileFile = path.join(dataRoot, 'profile.json');
const keyFile = path.join(app.getPath('userData'), 'presage-key.bin');
// ONESWITCH_CAPTURE=640x360 asks the camera for a smaller picture: about 4x less work, for slower
// computers or when a screen recorder is running. Face points are ratios of the face size, so it still works.
const CAPTURE = (() => {
  const m = /^(\d+)x(\d+)$/.exec(process.env.ONESWITCH_CAPTURE || "");
  return m ? { width: Number(m[1]), height: Number(m[2]), fps: 30 } : { width: 1280, height: 720, fps: 30 };
})();

let savedKey = '';
async function loadSavedKey() {
  try {
    if (!fs.existsSync(keyFile) || !(await safeStorage.isAsyncEncryptionAvailable())) return;
    savedKey = (await safeStorage.decryptStringAsync(fs.readFileSync(keyFile))).result;
  } catch {
    savedKey = '';
  }
}
const apiKey = () => (process.env.PRESAGE_API_KEY || '').trim() || savedKey;
const keySource = () => ((process.env.PRESAGE_API_KEY || '').trim() ? 'env' : savedKey ? 'saved' : 'none');

let win = null;
let sdk = null;
let cameraId = null;

function listCameras() {
  try {
    return SmartSpectraSDK.availableCameras();
  } catch {
    return [];
  }
}

const cameraSelection = () => (cameraId ? CameraSelection.byId(cameraId) : CameraSelection.default);

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

// ---------- Live preview (downscaled copy of the SDK's own frames) ----------
const PREVIEW_WIDTH = 320;
const PREVIEW_INTERVAL_MS = 66;
const BYTES_PER_PIXEL = { 0: 3, 1: 3, 2: 4, 3: 4 }; // RGB, BGR, RGBA, BGRA
let lastPreviewAt = 0;

function onVideoFrame(buf, width, height, stride, pixelFormat) {
  const now = Date.now();
  if (now - lastPreviewAt < PREVIEW_INTERVAL_MS || !win || win.isDestroyed()) return;
  const bpp = BYTES_PER_PIXEL[pixelFormat];
  if (!bpp || !width || !height) return;
  lastPreviewAt = now;
  const outW = PREVIEW_WIDTH;
  const outH = Math.round((height * outW) / width);
  const out = Buffer.alloc(outW * outH * 4);
  const bgr = pixelFormat === 1 || pixelFormat === 3;
  for (let y = 0; y < outH; y++) {
    const row = Math.floor((y * height) / outH) * stride;
    for (let x = 0; x < outW; x++) {
      const i = row + Math.floor((x * width) / outW) * bpp;
      const o = (y * outW + x) * 4;
      out[o] = buf[i + (bgr ? 2 : 0)];
      out[o + 1] = buf[i + 1];
      out[o + 2] = buf[i + (bgr ? 0 : 2)];
      out[o + 3] = 255;
    }
  }
  send('sdk:preview', out, outW, outH, width, height);
}

// ---------- SDK ----------
function ensureSdk() {
  if (sdk) return sdk;
  sdk = new SmartSpectraSDK({ apiKey: apiKey(), requestedMetrics: REQUESTED_METRICS, enableTelemetry: false });
  for (const name of ['metrics', 'validationStatus', 'processingStatus', 'error', 'frameSentThrough']) {
    sdk.on(name, (...args) => send('sdk:event', name, ...args));
  }
  sdk.on('videoOutput', onVideoFrame);
  sdk.useCamera(cameraSelection(), CAPTURE);
  return sdk;
}

async function destroySdk() {
  if (!sdk) return;
  const old = sdk;
  sdk = null;
  try { await old.stopAsync(); } catch { /* already stopped */ }
  await old.destroy();
}

const serializeError = (err) => ({ message: err.message, code: err.code ?? null, retryable: err.retryable ?? null });

ipcMain.handle('sdk:start', () => {
  try {
    if (!apiKey()) return { ok: false, error: { message: 'No API key', code: 'NO_KEY', retryable: false } };
    ensureSdk().start();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: serializeError(err) };
  }
});
ipcMain.handle('sdk:stop', async () => { if (sdk) await sdk.stopAsync(); });
ipcMain.handle('sdk:destroy', destroySdk);
ipcMain.handle('sdk:info', () => ({
  version: SmartSpectraSDK.version, hasKey: !!apiKey(), keySource: keySource(), cameras: listCameras(), cameraId,
  // Development only: a test handle in the page, and ONESWITCH_USELOG=1 logs each switch pick (label + time, no face data).
  dev: !app.isPackaged,
  useLog: !app.isPackaged && !!process.env.ONESWITCH_USELOG,
}));
ipcMain.handle('sdk:setCamera', async (_e, id) => {
  if (!id || !listCameras().some((c) => c.id === id)) return null;
  cameraId = id;
  await destroySdk(); // the next start uses the new camera
  return cameraId;
});

// ---------- Recordings (numbers only, never video) ----------
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
function safeRecordingPath(name) {
  const base = path.basename(String(name));
  if (!base.endsWith('.jsonl')) throw new Error('Not a recording file');
  return path.join(recordingsDir, base);
}
ipcMain.handle('recording:begin', (_e, kind) => {
  fs.mkdirSync(recordingsDir, { recursive: true });
  const name = `${String(kind || 'session').replace(/[^\w-]/g, '')}-${stamp()}.jsonl`;
  fs.writeFileSync(path.join(recordingsDir, name), '', 'utf8');
  return name;
});
ipcMain.handle('recording:append', (_e, name, text) => fs.appendFileSync(safeRecordingPath(name), String(text), 'utf8'));
ipcMain.handle('recording:list', () => (fs.existsSync(recordingsDir)
  ? fs.readdirSync(recordingsDir).filter((f) => f.endsWith('.jsonl')).sort().reverse() : []));
ipcMain.handle('recording:read', (_e, name) => fs.readFileSync(safeRecordingPath(name), 'utf8'));

// The bundled sample session, so the app can be tried without a camera or an API key.
ipcMain.handle('sample:read', () => {
  const file = path.join(appRoot, 'samples', 'sample.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
});

// ---------- Switch profile (which action, its thresholds, scan speed) ----------
ipcMain.handle('profile:get', () => {
  try { return JSON.parse(fs.readFileSync(profileFile, 'utf8')); } catch { return null; }
});
ipcMain.handle('profile:save', (_e, json) => {
  fs.mkdirSync(path.dirname(profileFile), { recursive: true });
  fs.writeFileSync(profileFile, JSON.stringify(JSON.parse(String(json)), null, 2), 'utf8');
});

// ---------- Settings & data ----------
ipcMain.handle('settings:get', async () => ({
  appVersion: app.getVersion(), sdkVersion: SmartSpectraSDK.version, keySource: keySource(),
  encryptionAvailable: await safeStorage.isAsyncEncryptionAvailable(), dataDir: dataRoot, telemetry: false,
}));
ipcMain.handle('settings:saveKey', async (_e, key) => {
  const value = String(key || '').trim();
  if (!value) throw new Error('The key is empty');
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Secure storage is not available on this computer');
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, await safeStorage.encryptStringAsync(value));
  savedKey = value;
  await destroySdk();
  return keySource();
});
ipcMain.handle('settings:removeKey', async () => {
  fs.rmSync(keyFile, { force: true });
  savedKey = '';
  await destroySdk();
  return keySource();
});
ipcMain.handle('data:openFolder', () => shell.openPath(dataRoot));
ipcMain.handle('data:deleteAll', () => {
  fs.rmSync(recordingsDir, { recursive: true, force: true });
  fs.rmSync(profileFile, { force: true });
});

// ---------- Window ----------
function createWindow() {
  const devSize = !app.isPackaged && process.env.ONESWITCH_SIZE ? process.env.ONESWITCH_SIZE.split('x').map(Number) : null;
  win = new BrowserWindow({
    width: devSize ? devSize[0] : 1320,
    height: devSize ? devSize[1] : 880,
    useContentSize: !!devSize,
    backgroundColor: '#0f1115',
    title: 'One Switch',
    icon: path.join(appRoot, 'assets/icon.png'),
    webPreferences: { preload: path.join(appRoot, 'dist/preload.js'), contextIsolation: true, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.webContents.on('console-message', (e) => console.log(`[renderer] ${e.message}`));
  win.loadFile(path.join(appRoot, 'src/renderer/index.html'));

  // Dev only: ONESWITCH_SHOTS=<folder> saves a window screenshot every 2 s (for checking the UI).
  const shotsDir = app.isPackaged ? null : process.env.ONESWITCH_SHOTS;
  if (shotsDir) {
    fs.mkdirSync(shotsDir, { recursive: true });
    let n = 0;
    const timer = setInterval(async () => {
      if (win.isDestroyed()) return clearInterval(timer);
      try {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(path.join(shotsDir, `shot-${String(n++).padStart(3, '0')}.png`), img.toPNG());
      } catch { /* minimised */ }
    }, 2000);
  }
  // Dev only: ONESWITCH_JS="<js>" runs a script in the page after load (drives screens for screenshots).
  if (!app.isPackaged && process.env.ONESWITCH_JS) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => win.webContents.executeJavaScript(process.env.ONESWITCH_JS).catch((e) => console.log('ONESWITCH_JS', e.message)), 800);
    });
  }
}

if (process.platform === 'win32') app.setAppUserModelId('com.pawanbhandari.oneswitch');
app.whenReady().then(loadSavedKey).then(createWindow);

let quitting = false;
app.on('before-quit', (e) => {
  if (quitting || !sdk) return;
  e.preventDefault();
  quitting = true;
  destroySdk().finally(() => app.quit());
});
app.on('window-all-closed', () => app.quit());
