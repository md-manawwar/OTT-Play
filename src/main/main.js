const { app, BrowserWindow, ipcMain, dialog, screen, shell, protocol, session } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const store = require('./store');
const scanner = require('./media-scanner');
const pcScanner = require('./pc-scanner');
const MpvController = require('./mpv-controller');
const win32 = require('./win32-native');
const appConfig = require('./app-config');
const updater = require('./updater');
const logger = require('./logger');
const security = require('./security');

// Register custom privileged protocol for cached thumbnails/previews BEFORE app.whenReady() (C1)
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'ott-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: false,
      corsEnabled: false,
      stream: false
    }
  }
]);

const ENTRY_HTML_PATH = path.resolve(__dirname, '../renderer/index.html');
const ENTRY_FILE_URL = pathToFileURL(ENTRY_HTML_PATH).toString().toLowerCase();

const STRICT_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' ott-media: data:",
  "media-src 'self' ott-media:",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ');

let hostWin = null;
let uiWin = null;
let videoChild = null; // { hwnd, wid }
let mpv = null;

let isPlayerMode = false;
let isPipMode = false;
let isQuitting = false;
let cleanedUp = false;
let activeDrawerWidthDip = 0;
let savedBoundsBeforePip = null;
let wasMaximizedBeforePip = false;
let wasFullScreenBeforePip = false;

let dragState = null;
let pipResizeState = null;
let currentContext = null;
let lastSavedAt = 0;
let settingsWriteTimer = null;
let pendingSettingsPatch = {};
let suppressVolumePersist = false;
let savedVolumeBeforeFade = null;
let fadeClearTimer = null;
let isRecoveringMpv = false;
let mpvRecoveryCount = 0;
let mpvStableTimer = null;
let playbackGeneration = 0;
let opQueue = Promise.resolve();
let sessionGamma = 0;

let rendererReady = false;
let rendererReloadAttempts = 0;
let mpvReady = false;
let pendingOpenFile = extractVideoPathFromArgv(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd());

const PIP_RADIUS_DIP = 14;
const PIP_MIN_WIDTH = 280;
const PIP_MIN_HEIGHT = 158;
const MAX_DRAWER_WIDTH_DIP = 520;
const MAX_RENDERER_RELOADS = 3;

function enqueueOp(fn) {
  const next = opQueue.then(() => fn(), () => fn());
  opQueue = next.catch(() => {});
  return next;
}

// Global crash diagnostics (L9: log + graceful quit dialog on uncaughtException)
let handlingFatal = false;
process.on('uncaughtException', (err) => {
  logger.error('main', 'uncaughtException', err);
  if (!handlingFatal && !isQuitting && app.isReady()) {
    handlingFatal = true;
    try {
      const choice = dialog.showMessageBoxSync({
        type: 'error',
        title: 'OTT Play — Unexpected Error',
        message: 'OTT Play encountered an unexpected error and needs to close.',
        detail: err && err.message ? security.redactHomePath(err.message) : 'Unknown error',
        buttons: ['Quit'],
        defaultId: 0
      });
      if (choice === 0) {
        isQuitting = true;
        cleanupResources();
        app.exit(1);
      }
    } catch {
      app.exit(1);
    }
  }
});
process.on('unhandledRejection', (reason) => {
  logger.error('main', 'unhandledRejection', reason);
});

function scheduleSettingsWrite(partial) {
  const clean = security.sanitizeSettingsPatch(partial);
  if (Object.keys(clean).length === 0) return;
  pendingSettingsPatch = { ...pendingSettingsPatch, ...clean };
  if (settingsWriteTimer) return;
  settingsWriteTimer = setTimeout(() => {
    settingsWriteTimer = null;
    const patch = pendingSettingsPatch;
    pendingSettingsPatch = {};
    try {
      if (Object.keys(patch).length > 0) {
        store.updateSettings(patch);
      }
    } catch (err) {
      logger.warn('store', 'Debounced settings write failed', err);
    }
  }, 400);
}

function flushPendingSettings() {
  if (settingsWriteTimer) {
    clearTimeout(settingsWriteTimer);
    settingsWriteTimer = null;
  }
  const patch = pendingSettingsPatch;
  pendingSettingsPatch = {};
  if (Object.keys(patch).length > 0) {
    try { store.updateSettings(patch, true); } catch {}
  }
}

function extractVideoPathFromArgv(argv, baseDir = process.cwd()) {
  if (!Array.isArray(argv)) return null;
  for (const raw of argv) {
    if (!raw || typeof raw !== 'string') continue;
    if (raw.startsWith('-') || raw === '.') continue;
    const cleaned = raw.replace(/^"+|"+$/g, '').trim();
    if (!cleaned || security.hasUrlScheme(cleaned)) continue;
    try {
      const resolved = path.isAbsolute(cleaned) ? path.resolve(cleaned) : path.resolve(baseDir || process.cwd(), cleaned);
      const check = security.isAllowedLocalMediaPath(resolved, security.VIDEO_EXT_SET);
      if (check.ok) return check.resolved;
    } catch {}
  }
  return null;
}

// Single-instance lock (H13: guard whenReady completely!)
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine, workingDirectory) => {
    const extFile = extractVideoPathFromArgv(commandLine.slice(app.isPackaged ? 1 : 2), workingDirectory);
    if (hostWin && !hostWin.isDestroyed()) {
      if (hostWin.isMinimized()) hostWin.restore();
      hostWin.show();
      hostWin.focus();
    }
    if (uiWin && !uiWin.isDestroyed()) {
      uiWin.show();
      uiWin.focus();
    }
    if (extFile) {
      if (rendererReady && mpvReady) {
        openExternalVideoFile(extFile);
      } else {
        pendingOpenFile = extFile;
      }
    }
  });
}

function getIconPath() {
  const buildPng = app.isPackaged
    ? path.join(process.resourcesPath, 'build', 'icon.png')
    : path.join(__dirname, '../../build/icon.png');
  const ico = app.isPackaged
    ? path.join(process.resourcesPath, 'build', 'icon.ico')
    : path.join(__dirname, '../../build/icon.ico');
  if (fs.existsSync(ico)) return ico;
  if (fs.existsSync(buildPng)) return buildPng;
  return undefined;
}

function getNativeWid(win) {
  if (!win || win.isDestroyed()) return 0;
  try {
    const buf = win.getNativeWindowHandle();
    if (buf.length >= 8) {
      return Number(buf.readBigUInt64LE(0));
    }
    return buf.readUInt32LE(0);
  } catch {
    return 0;
  }
}

function getScaleFactor() {
  try {
    if (hostWin && !hostWin.isDestroyed()) {
      return screen.getDisplayMatching(hostWin.getBounds()).scaleFactor || 1;
    }
  } catch {}
  return 1;
}

function getNaturalAspectRatio() {
  const vp = mpv && mpv.state && mpv.state.videoParams;
  if (vp && vp.w > 0 && vp.h > 0) {
    const ar = vp.aspect && vp.aspect > 0 ? vp.aspect : (vp.w / vp.h);
    return Math.max(0.6, Math.min(2.8, ar));
  }
  return 16 / 9;
}

function clampBoundsToVisibleDisplay(bounds) {
  try {
    const disp = screen.getDisplayMatching(bounds);
    const wa = disp ? disp.workArea : screen.getPrimaryDisplay().workArea;
    const width = Math.min(bounds.width, wa.width);
    const height = Math.min(bounds.height, wa.height);
    const minVisibleX = wa.x - width + 120;
    const maxVisibleX = wa.x + wa.width - 120;
    const minVisibleY = wa.y;
    const maxVisibleY = wa.y + wa.height - 60;
    return {
      x: Math.round(Math.max(minVisibleX, Math.min(maxVisibleX, bounds.x))),
      y: Math.round(Math.max(minVisibleY, Math.min(maxVisibleY, bounds.y))),
      width: Math.round(width),
      height: Math.round(height)
    };
  } catch {
    return bounds;
  }
}

function getWindowStatePayload() {
  const alive = hostWin && !hostWin.isDestroyed();
  return {
    isMaximized: alive ? hostWin.isMaximized() : false,
    isFullScreen: alive ? hostWin.isFullScreen() : false,
    isPip: isPipMode
  };
}

function emitWindowState() {
  if (uiWin && !uiWin.isDestroyed()) {
    uiWin.webContents.send('window:state', getWindowStatePayload());
  }
}

let lastRoundingKey = '';
let isSyncingBounds = false;
let isEnforcingTopmost = false;

function enforcePipTopmost() {
  if (!isPipMode || isEnforcingTopmost) return;
  if (!hostWin || hostWin.isDestroyed() || !uiWin || uiWin.isDestroyed()) return;
  isEnforcingTopmost = true;
  try {
    const hostWid = getNativeWid(hostWin);
    const uiWid = getNativeWid(uiWin);
    hostWin.setAlwaysOnTop(true, 'screen-saver');
    uiWin.setAlwaysOnTop(true, 'screen-saver');
    win32.setWindowTopmost(uiWid, true, hostWid);
  } finally {
    isEnforcingTopmost = false;
  }
}

function applyRounding(force = false) {
  if (!hostWin || hostWin.isDestroyed() || !uiWin || uiWin.isDestroyed()) return;
  const hostWid = getNativeWid(hostWin);
  const uiWid = getNativeWid(uiWin);
  const sf = getScaleFactor();
  const hostSize = win32.getWindowSizePx(hostWid);
  const isMax = hostWin.isMaximized();
  const isFs = hostWin.isFullScreen();
  const key = `${isPipMode}|${isMax}|${isFs}|${hostSize ? `${hostSize.width}x${hostSize.height}` : '0'}|${sf}`;
  if (!force && key === lastRoundingKey) return;
  lastRoundingKey = key;

  if (isPipMode) {
    const rPx = Math.round(PIP_RADIUS_DIP * sf);
    win32.setCornerPreference(hostWid, 'round');
    win32.setCornerPreference(uiWid, 'round');
    if (hostSize) {
      win32.applyRoundRectRegion(hostWid, hostSize.width, hostSize.height, rPx);
      if (videoChild && videoChild.hwnd) {
        win32.applyRoundRectRegion(videoChild.hwnd, hostSize.width, hostSize.height, rPx);
      }
    }
    enforcePipTopmost();
  } else if (isFs || isMax) {
    win32.clearWindowRegion(hostWid);
    if (videoChild && videoChild.hwnd) win32.clearWindowRegion(videoChild.hwnd);
    win32.setCornerPreference(hostWid, 'square');
    win32.setCornerPreference(uiWid, 'square');
  } else {
    win32.clearWindowRegion(hostWid);
    if (videoChild && videoChild.hwnd) win32.clearWindowRegion(videoChild.hwnd);
    win32.setCornerPreference(hostWid, 'round');
    win32.setCornerPreference(uiWid, 'default');
  }
}

function layoutVideoPane() {
  if (!hostWin || hostWin.isDestroyed() || !videoChild || !videoChild.hwnd) return;
  if (hostWin.isMinimized()) return;

  const hostWid = getNativeWid(hostWin);
  const clientPx = win32.getClientSizePx(hostWid);
  const sf = getScaleFactor();
  const content = hostWin.getContentBounds();
  const totalW = clientPx && clientPx.width > 0 ? clientPx.width : Math.round(content.width * sf);
  const totalH = clientPx && clientPx.height > 0 ? clientPx.height : Math.round(content.height * sf);

  if (!isPlayerMode) {
    win32.positionVideoChildWindow(videoChild.hwnd, 0, 0, totalW, totalH, false);
    return;
  }

  const drawerPx = isPipMode ? 0 : Math.round(Math.max(0, Math.min(MAX_DRAWER_WIDTH_DIP, activeDrawerWidthDip)) * sf);
  const paneW = Math.max(120, totalW - drawerPx);
  win32.positionVideoChildWindow(videoChild.hwnd, 0, 0, paneW, totalH, true);
}

function syncOverlayBounds() {
  if (isSyncingBounds) return;
  if (!hostWin || hostWin.isDestroyed() || !uiWin || uiWin.isDestroyed()) return;
  if (hostWin.isMinimized()) return;

  isSyncingBounds = true;
  try {
    const content = hostWin.getContentBounds();
    const isNormal = !hostWin.isMaximized() && !hostWin.isFullScreen() && !isPipMode;
    const inset = isNormal ? 4 : 0;

    uiWin.setBounds({
      x: content.x + inset,
      y: content.y + inset,
      width: Math.max(200, content.width - inset * 2),
      height: Math.max(140, content.height - inset * 2)
    });

    layoutVideoPane();
    applyRounding();
  } finally {
    isSyncingBounds = false;
  }
}

function getAllAllowedRoots() {
  const roots = [];
  for (const f of store.getFolders()) {
    if (f && f.path) roots.push(f.path);
  }
  const cache = store.getPcScanCache();
  if (Array.isArray(cache.selectedRoots)) {
    for (const r of cache.selectedRoots) {
      if (typeof r === 'string' && r) roots.push(r);
    }
  }
  if (Array.isArray(cache.videos)) {
    for (const v of cache.videos) {
      if (v && v.dirPath) roots.push(v.dirPath);
    }
  }
  for (const cw of store.getContinueWatching()) {
    if (cw && cw.videoPath) roots.push(path.dirname(cw.videoPath));
  }
  if (currentContext && currentContext.videoPath) {
    roots.push(path.dirname(currentContext.videoPath));
  }
  return Array.from(new Set(roots));
}

function tryOpenPendingExternalFile() {
  if (pendingOpenFile && rendererReady && mpvReady) {
    const target = pendingOpenFile;
    pendingOpenFile = null;
    openExternalVideoFile(target);
  }
}

async function openExternalVideoFile(filePath) {
  if (!uiWin || uiWin.isDestroyed()) return { ok: false, error: 'Window unavailable' };
  const check = security.isAllowedLocalMediaPath(filePath, security.VIDEO_EXT_SET);
  if (!check.ok) return { ok: false, error: check.error };

  const resolved = check.resolved;
  const parentDir = path.dirname(resolved);
  const folderName = path.basename(parentDir) || parentDir;
  const scanned = await scanner.scanFolderAsync({
    id: `ext-${crypto.createHash('sha1').update(parentDir).digest('hex').slice(0, 12)}`,
    path: parentDir,
    name: folderName,
    addedAt: Date.now(),
    isExternal: true
  });

  scanner.queueFolderThumbnails(scanned);
  const normTarget = resolved.toLowerCase();
  const startIndex = scanned.videos.findIndex((v) => path.resolve(v.path).toLowerCase() === normTarget);
  if (startIndex < 0) {
    // Do NOT silently fall back to the wrong video (M5)!
    return { ok: false, error: 'Requested video file could not be found in folder.' };
  }

  uiWin.webContents.send('app:open-external-file', {
    folder: scanned,
    startIndex
  });
  return { ok: true };
}

function applyWebContentsLockdown(wc, allowAppEntry = false) {
  if (!wc || wc.isDestroyed()) return;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event, targetUrl) => {
    if (!allowAppEntry) {
      event.preventDefault();
      return;
    }
    const clean = String(targetUrl || '').split('#')[0].split('?')[0].toLowerCase();
    if (clean !== ENTRY_FILE_URL) {
      event.preventDefault();
      logger.warn('security', 'Blocked navigation attempt', targetUrl);
    }
  });
  if (wc.session) {
    wc.session.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  }
}

function registerCustomProtocols() {
  // Serve ONLY realpath-contained cached thumbnails/previews via ott-media:// (C1)
  protocol.handle('ott-media', async (request) => {
    try {
      const parsed = new URL(request.url);
      if (parsed.hostname !== 'local') {
        return new Response('Forbidden', { status: 403 });
      }
      const rawParam = parsed.searchParams.get('p');
      if (!rawParam) {
        return new Response('Bad Request', { status: 400 });
      }
      let decoded;
      try {
        decoded = decodeURIComponent(rawParam);
      } catch {
        return new Response('Bad Request', { status: 400 });
      }
      const userDataDir = app.getPath('userData');
      if (!security.isAllowedThumbPath(decoded, userDataDir)) {
        return new Response('Forbidden', { status: 403 });
      }
      const real = fs.realpathSync(decoded);
      if (!security.isAllowedThumbPath(real, userDataDir)) {
        return new Response('Forbidden', { status: 403 });
      }
      const ext = path.extname(real).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      const bytes = await fs.promises.readFile(real);
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff'
        }
      });
    } catch {
      return new Response('Not Found', { status: 404 });
    }
  });
}

function installCspHeaders() {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...(details.responseHeaders || {}) };
    if (details.url && details.url.toLowerCase().startsWith(ENTRY_FILE_URL)) {
      responseHeaders['Content-Security-Policy'] = [STRICT_CSP];
    }
    callback({ responseHeaders });
  });
}

function getScreenshotsDir() {
  const picDir = path.join(app.getPath('pictures'), 'OTT Play Screenshots');
  fs.mkdirSync(picDir, { recursive: true });
  return picDir;
}

function createWindows() {
  const icon = getIconPath();

  // Pure frameless host window — NO loadURL, sandbox: true, webSecurity: true (C1, M1)
  hostWin = new BrowserWindow({
    width: 1280,
    height: 740,
    minWidth: 960,
    minHeight: 540,
    frame: false,
    autoHideMenuBar: true,
    hasShadow: true,
    backgroundColor: '#0f0f0f',
    title: 'OTT Play',
    icon,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });
  hostWin.setMenu(null);
  hostWin.setMenuBarVisibility(false);
  applyWebContentsLockdown(hostWin.webContents, false);

  uiWin = new BrowserWindow({
    width: 1272,
    height: 732,
    parent: hostWin,
    frame: false,
    autoHideMenuBar: true,
    transparent: true,
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    title: '',
    backgroundColor: '#00000000',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });
  uiWin.setMenu(null);
  uiWin.setMenuBarVisibility(false);
  uiWin.on('page-title-updated', (e) => e.preventDefault());
  applyWebContentsLockdown(uiWin.webContents, true);

  uiWin.webContents.on('did-fail-load', (_ev, errorCode, errorDesc) => {
    logger.error('uiWin', 'did-fail-load', { errorCode, errorDesc });
    if (!isQuitting) {
      dialog.showErrorBox('OTT Play Failed to Load', `Could not load the interface (${errorCode}): ${errorDesc}`);
    }
  });

  uiWin.loadFile(ENTRY_HTML_PATH);

  uiWin.once('ready-to-show', async () => {
    try {
      if (!hostWin || hostWin.isDestroyed() || !uiWin || uiWin.isDestroyed()) return;
      hostWin.show();
      const hostWid = getNativeWid(hostWin);
      const uiWid = getNativeWid(uiWin);

      win32.registerOwnedWindow(hostWid);
      win32.registerOwnedWindow(uiWid);

      uiWin.setTitle('');
      win32.stripWindowCaption(hostWid);
      win32.stripWindowCaption(uiWid, { clearTitle: true, stripBorder: true });

      const clientPx = win32.getClientSizePx(hostWid) || { width: 1280, height: 740 };
      videoChild = win32.createVideoChildWindow(hostWid, clientPx.width, clientPx.height);
      if (videoChild) {
        win32.positionVideoChildWindow(videoChild.hwnd, 0, 0, clientPx.width, clientPx.height, false);
      }

      syncOverlayBounds();
      uiWin.show();
      uiWin.focus();

      mpv = new MpvController();
      mpv.allowedScreenshotsDir = getScreenshotsDir();
      mpv.onLog = (lvl, msg, detail) => {
        if (lvl === 'error') logger.error('mpv', msg, detail);
        else if (lvl === 'warn') logger.warn('mpv', msg, detail);
        else logger.info('mpv', msg, detail);
      };
      wireMpvEvents(mpv);

      const targetWid = videoChild ? videoChild.wid : hostWid;
      await mpv.init(targetWid);
      mpvReady = true;
      tryOpenPendingExternalFile();
    } catch (err) {
      logger.error('main', 'Startup initialization error', err);
      if (!isQuitting) {
        dialog.showMessageBox({
          type: 'error',
          title: 'OTT Play — Video Engine Error',
          message: 'OTT Play started, but the bundled MPV video engine could not initialize.',
          detail: err && err.message ? security.redactHomePath(err.message) : 'Check that resources/bin/mpv.exe is present.'
        }).catch(() => {});
      }
    }
  });

  // Freeze / renderer crash diagnostics & bounded exponential backoff recovery (H14)
  hostWin.on('unresponsive', () => logger.warn('hostWin', 'Window became unresponsive'));
  hostWin.on('responsive', () => logger.info('hostWin', 'Window became responsive again'));
  uiWin.on('unresponsive', () => logger.warn('uiWin', 'Renderer overlay became unresponsive'));
  uiWin.on('responsive', () => logger.info('uiWin', 'Renderer overlay became responsive again'));

  hostWin.webContents.on('render-process-gone', (_ev, details) => {
    logger.error('hostWin', 'render-process-gone', details);
    if (!isQuitting && hostWin && !hostWin.isDestroyed()) {
      dialog.showMessageBox(hostWin, {
        type: 'error',
        title: 'OTT Play',
        message: 'The host window process stopped unexpectedly.',
        buttons: ['Quit']
      }).finally(() => {
        isQuitting = true;
        cleanupResources();
        app.quit();
      });
    }
  });

  uiWin.webContents.on('render-process-gone', (_ev, details) => {
    logger.error('uiWin', 'render-process-gone', details);
    rendererReady = false;
    if (isQuitting || !uiWin || uiWin.isDestroyed()) return;

    if (rendererReloadAttempts >= MAX_RENDERER_RELOADS) {
      dialog.showMessageBox(hostWin || undefined, {
        type: 'error',
        title: 'OTT Play — Interface Crashed',
        message: 'The player interface crashed repeatedly.',
        buttons: ['Retry', 'Quit'],
        defaultId: 0
      }).then((res) => {
        if (res.response === 0 && uiWin && !uiWin.isDestroyed()) {
          rendererReloadAttempts = 0;
          uiWin.loadFile(ENTRY_HTML_PATH);
        } else {
          isQuitting = true;
          cleanupResources();
          app.quit();
        }
      }).catch(() => app.quit());
      return;
    }

    const delay = 400 * Math.pow(2, rendererReloadAttempts);
    rendererReloadAttempts++;
    setTimeout(() => {
      try {
        if (!isQuitting && uiWin && !uiWin.isDestroyed()) {
          uiWin.loadFile(ENTRY_HTML_PATH);
        }
      } catch {}
    }, delay);
  });

  const syncEvents = ['move', 'moved', 'resize', 'resized', 'show', 'restore'];
  syncEvents.forEach((ev) => {
    hostWin.on(ev, () => {
      if (ev === 'restore' || ev === 'show') {
        if (uiWin && !uiWin.isDestroyed() && !uiWin.isVisible()) {
          uiWin.show();
        }
      }
      syncOverlayBounds();
    });
  });

  hostWin.on('minimize', () => {
    if (uiWin && !uiWin.isDestroyed()) uiWin.hide();
  });

  hostWin.on('maximize', () => {
    syncOverlayBounds();
    emitWindowState();
  });

  hostWin.on('unmaximize', () => {
    syncOverlayBounds();
    emitWindowState();
  });

  hostWin.on('enter-full-screen', () => {
    if (uiWin && !uiWin.isDestroyed()) {
      win32.stripWindowCaption(getNativeWid(uiWin), { clearTitle: true, stripBorder: true });
    }
    syncOverlayBounds();
    emitWindowState();
  });

  hostWin.on('leave-full-screen', () => {
    if (uiWin && !uiWin.isDestroyed()) {
      win32.stripWindowCaption(getNativeWid(uiWin), { clearTitle: true, stripBorder: true });
    }
    syncOverlayBounds();
    emitWindowState();
  });

  hostWin.on('focus', () => {
    if (isPipMode) {
      applyRounding();
      enforcePipTopmost();
    }
    if (uiWin && !uiWin.isDestroyed() && uiWin.isVisible()) {
      win32.stripWindowCaption(getNativeWid(uiWin), { clearTitle: true, stripBorder: true });
      uiWin.focus();
    }
  });

  hostWin.on('blur', () => {
    if (isPipMode) {
      applyRounding();
      enforcePipTopmost();
    }
  });

  hostWin.on('always-on-top-changed', (_ev, isTop) => {
    if (isPipMode && !isTop) enforcePipTopmost();
  });

  uiWin.on('focus', () => {
    win32.stripWindowCaption(getNativeWid(uiWin), { clearTitle: true, stripBorder: true });
    if (isPipMode) {
      applyRounding();
      enforcePipTopmost();
    }
  });

  uiWin.on('blur', () => {
    if (isPipMode) {
      applyRounding();
      enforcePipTopmost();
    }
  });

  uiWin.on('always-on-top-changed', (_ev, isTop) => {
    if (isPipMode && !isTop) enforcePipTopmost();
  });

  uiWin.on('close', () => {
    if (hostWin && !hostWin.isDestroyed() && !isQuitting) {
      hostWin.close();
    }
  });

  hostWin.on('close', () => {
    isQuitting = true;
    cleanupResources();
  });

  hostWin.on('closed', () => {
    uiWin = null;
    hostWin = null;
  });
}

function cleanupResources() {
  if (cleanedUp) return;
  cleanedUp = true;
  playbackGeneration++;
  if (mpvStableTimer) {
    clearTimeout(mpvStableTimer);
    mpvStableTimer = null;
  }
  if (fadeClearTimer) {
    clearTimeout(fadeClearTimer);
    fadeClearTimer = null;
  }
  flushPendingSettings();
  flushCurrentProgress(true);
  store.flush();
  updater.cancelDownload();
  scanner.clearThumbQueue();
  scanner.cancelPreviewWorker();
  pcScanner.cancelScan();
  if (mpv) {
    mpv.dispose();
    mpv = null;
  }
  if (videoChild && videoChild.hwnd) {
    win32.destroyVideoChildWindow(videoChild.hwnd);
    videoChild = null;
  }
}

function flushCurrentProgress(force = false) {
  if (!currentContext || !mpv) return;
  const now = Date.now();
  if (!force && now - lastSavedAt < 4500) return;

  const pos = mpv.state.timePos || 0;
  const dur = mpv.state.duration || currentContext.duration || 0;
  if (pos < 0.5 && !force) return;

  lastSavedAt = now;
  const volToSave = suppressVolumePersist
    ? (typeof savedVolumeBeforeFade === 'number' ? savedVolumeBeforeFade : store.getSettings().volume)
    : mpv.state.volume;
  store.saveVideoProgress({
    videoPath: currentContext.videoPath,
    folderId: currentContext.folderId,
    folderName: currentContext.folderName,
    title: currentContext.title,
    episodeLabel: currentContext.episodeLabel,
    thumbPath: currentContext.thumbPath || null,
    position: pos,
    duration: dur,
    volume: volToSave,
    mute: mpv.state.mute,
    aid: mpv.state.aid,
    sid: mpv.state.sid,
    externalSubPath: currentContext.externalSubPath || null
  });
}

function wireMpvEvents(ctrl) {
  const send = (channel, data) => {
    if (uiWin && !uiWin.isDestroyed()) {
      uiWin.webContents.send(channel, data);
    }
  };

  ctrl.on('time', (t) => {
    send('mpv:time', t);
    try { flushCurrentProgress(false); } catch {}
  });

  ctrl.on('duration', (d) => {
    if (currentContext && d > 0) currentContext.duration = d;
    send('mpv:duration', d);
  });

  ctrl.on('pause', (p) => {
    send('mpv:pause', p);
    try { flushCurrentProgress(true); } catch {}
  });

  ctrl.on('eof-state', (flag) => send('mpv:eof-state', Boolean(flag)));

  ctrl.on('volume', (v) => {
    send('mpv:volume', v);
    if (isPlayerMode && !suppressVolumePersist) {
      scheduleSettingsWrite({ volume: v });
    }
  });

  ctrl.on('mute', (m) => {
    send('mpv:mute', m);
    if (isPlayerMode) {
      scheduleSettingsWrite({ mute: m });
    }
  });

  ctrl.on('mpv-exit', async (code) => {
    if (isQuitting || !isPlayerMode || !currentContext || isRecoveringMpv) return;
    const myGen = playbackGeneration;
    if (mpvRecoveryCount >= 2) {
      logger.error('mpv', `MPV exited repeatedly (code ${code}); stopping auto-recovery`);
      send('mpv:crashed', { code, recoverable: false });
      return;
    }
    isRecoveringMpv = true;
    mpvRecoveryCount++;
    const resumeCtx = { ...currentContext };
    const resumePos = Math.max(0, ctrl.state.timePos || 0);
    const resumePaused = Boolean(ctrl.state.paused);
    logger.warn('mpv', `Attempting MPV crash recovery #${mpvRecoveryCount}`, { code, resumePos });

    try {
      await new Promise((r) => setTimeout(r, 250));
      // Abort recovery if playback state/video changed or app is quitting (H15)!
      if (isQuitting || !isPlayerMode || !currentContext || playbackGeneration !== myGen) return;
      const targetWid = videoChild ? videoChild.wid : getNativeWid(hostWin);
      await ctrl.init(targetWid);
      if (isQuitting || !isPlayerMode || !currentContext || playbackGeneration !== myGen) return;
      const settings = store.getSettings();
      await ctrl.loadFile(resumeCtx.videoPath, {
        startSeconds: resumePos,
        volume: typeof settings.volume === 'number' ? settings.volume : 100,
        mute: Boolean(settings.mute),
        defaultAudioLang: settings.defaultAudioLang || 'file',
        defaultSubLang: settings.defaultSubLang || 'file',
        dialogueNormalizer: Boolean(settings.dialogueNormalizer),
        externalSubPath: resumeCtx.externalSubPath || null,
        speed: ctrl.state.speed || 1,
        subScale: typeof settings.subScale === 'number' ? settings.subScale : 1.0,
        gamma: sessionGamma,
        loopFile: Boolean(ctrl.state.loopFile)
      });
      if (resumePaused && playbackGeneration === myGen) {
        await ctrl.setPaused(true).catch(() => {});
      }
      if (playbackGeneration !== myGen) return;
      layoutVideoPane();
      applyRounding();
      send('mpv:recovered', { attempt: mpvRecoveryCount, position: resumePos });
      if (mpvStableTimer) clearTimeout(mpvStableTimer);
      mpvStableTimer = setTimeout(() => {
        mpvRecoveryCount = 0;
        mpvStableTimer = null;
      }, 10000);
    } catch (err) {
      logger.error('mpv', 'MPV crash recovery failed', err);
      if (playbackGeneration === myGen) {
        send('mpv:crashed', { code, recoverable: true, error: err && err.message });
      }
    } finally {
      isRecoveringMpv = false;
    }
  });

  ctrl.on('speed', (s) => send('mpv:speed', s));
  ctrl.on('tracks', (list) => send('mpv:tracks', list));
  ctrl.on('aid', (aid) => {
    send('mpv:aid', aid);
    if (currentContext) {
      try { flushCurrentProgress(true); } catch {}
    }
  });
  ctrl.on('sid', (sid) => {
    send('mpv:sid', sid);
    if (currentContext) {
      try { flushCurrentProgress(true); } catch {}
    }
  });
  ctrl.on('video-params', (vp) => send('mpv:video-params', vp));
  ctrl.on('file-loaded', (st) => send('mpv:file-loaded', st));
  ctrl.on('eof', () => {
    if (currentContext) {
      try {
        store.setWatched(currentContext.videoPath, true);
        flushCurrentProgress(true);
      } catch {}
    }
    send('mpv:eof', true);
  });
}

async function buildLibrarySnapshot() {
  const rawFolders = store.getFolders();
  const scannedFolders = [];
  for (const f of rawFolders) {
    const scanned = await scanner.scanFolderAsync(f);
    scanner.queueFolderThumbnails(scanned);
    scannedFolders.push(scanned);
  }

  const ud = app.getPath('userData');
  const continueWatching = store.getContinueWatching()
    .filter((item) => item && item.videoPath && fs.existsSync(item.videoPath))
    .map((item) => {
      const validItemThumb = item.thumbPath && security.isAllowedThumbPath(item.thumbPath, ud) ? item.thumbPath : null;
      for (const folder of scannedFolders) {
        const match = folder.videos.find((v) => v.path === item.videoPath);
        if (match) {
          return { ...item, thumbPath: match.thumbPath || validItemThumb, duration: match.duration || item.duration };
        }
      }
      return { ...item, thumbPath: validItemThumb };
    });

  return {
    folders: scannedFolders,
    continueWatching,
    progressMap: store.getVideoProgressMap(),
    watchedMap: store.getWatchedMap(),
    hiddenFolders: store.getHiddenFolders(),
    settings: store.getSettings(),
    pcScanCache: await pcScanner.pruneMissingFromCache()
  };
}

function togglePipInternal() {
  if (!hostWin || hostWin.isDestroyed()) return getWindowStatePayload();

  if (!isPipMode) {
    wasFullScreenBeforePip = hostWin.isFullScreen();
    wasMaximizedBeforePip = hostWin.isMaximized();
    if (wasFullScreenBeforePip) hostWin.setFullScreen(false);
    if (wasMaximizedBeforePip) hostWin.unmaximize();
    savedBoundsBeforePip = clampBoundsToVisibleDisplay(hostWin.getBounds());

    const disp = screen.getDisplayMatching(savedBoundsBeforePip);
    const wa = disp.workArea;
    const ar = getNaturalAspectRatio();
    const pipW = Math.min(440, Math.max(PIP_MIN_WIDTH, Math.round(wa.width * 0.3)));
    const pipH = Math.max(PIP_MIN_HEIGHT, Math.round(pipW / ar));

    isPipMode = true;
    activeDrawerWidthDip = 0;
    lastRoundingKey = '';
    hostWin.setResizable(false);
    hostWin.setMinimumSize(PIP_MIN_WIDTH, PIP_MIN_HEIGHT);
    hostWin.setBounds(clampBoundsToVisibleDisplay({
      x: Math.round(wa.x + wa.width - pipW - 24),
      y: Math.round(wa.y + wa.height - pipH - 24),
      width: pipW,
      height: pipH
    }));
    enforcePipTopmost();
  } else {
    isPipMode = false;
    lastRoundingKey = '';
    if (uiWin && !uiWin.isDestroyed()) {
      const hostWid = getNativeWid(hostWin);
      const uiWid = getNativeWid(uiWin);
      hostWin.setAlwaysOnTop(false);
      uiWin.setAlwaysOnTop(false);
      win32.setWindowTopmost(uiWid, false);
      win32.setWindowTopmost(hostWid, false);
    }
    hostWin.setResizable(true);
    hostWin.setMinimumSize(960, 540);
    if (savedBoundsBeforePip) {
      hostWin.setBounds(clampBoundsToVisibleDisplay(savedBoundsBeforePip));
    }
    if (wasMaximizedBeforePip) hostWin.maximize();
    if (wasFullScreenBeforePip) hostWin.setFullScreen(true);
  }

  syncOverlayBounds();
  emitWindowState();
  setTimeout(() => {
    applyRounding(true);
    if (isPipMode) enforcePipTopmost();
  }, 80);
  return getWindowStatePayload();
}

// IPC sender validation wrapper (H2) — only uiWin.webContents may call privileged handlers!
function assertUiSender(event) {
  if (!uiWin || uiWin.isDestroyed() || !event || event.sender !== uiWin.webContents) {
    logger.warn('security', 'Rejected IPC call from unauthorized sender');
    throw new Error('Unauthorized IPC sender');
  }
}

function secureHandle(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    assertUiSender(event);
    return handler(event, ...args);
  });
}

function secureOn(channel, listener) {
  ipcMain.on(channel, (event, ...args) => {
    try {
      assertUiSender(event);
    } catch {
      return;
    }
    listener(event, ...args);
  });
}

// SHA-256 of first 1MB + last 1MB for accurate duplicate confirmation (H17)
async function computePartialFileHash(filePath) {
  const CHUNK = 1024 * 1024;
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const stat = await fh.stat();
    const hash = crypto.createHash('sha256');
    hash.update(String(stat.size) + '|');
    const headLen = Math.min(CHUNK, stat.size);
    const headBuf = Buffer.alloc(headLen);
    if (headLen > 0) {
      await fh.read(headBuf, 0, headLen, 0);
      hash.update(headBuf);
    }
    if (stat.size > CHUNK) {
      const tailLen = Math.min(CHUNK, stat.size - headLen);
      const tailBuf = Buffer.alloc(tailLen);
      await fh.read(tailBuf, 0, tailLen, Math.max(headLen, stat.size - tailLen));
      hash.update(tailBuf);
    }
    return hash.digest('hex');
  } finally {
    await fh.close();
  }
}

function registerIpc() {
  scanner.setOnThumbReady((info) => {
    if (uiWin && !uiWin.isDestroyed()) {
      uiWin.webContents.send('library:thumb-ready', info);
    }
  });

  // Security guards on ALL future webContents (C2)
  app.on('web-contents-created', (_ev, contents) => {
    applyWebContentsLockdown(contents, contents === (uiWin && uiWin.webContents));
  });

  secureOn('app:renderer-ready', () => {
    rendererReady = true;
    rendererReloadAttempts = 0;
    tryOpenPendingExternalFile();
  });

  secureHandle('library:get-all', () => buildLibrarySnapshot());

  secureHandle('library:add-folder', async () => {
    const res = await dialog.showOpenDialog(uiWin || hostWin, {
      title: 'Select Movies or Web Series Folder',
      properties: ['openDirectory']
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };

    const folderPath = path.resolve(res.filePaths[0]);
    if (security.isUncPath(folderPath)) {
      const confirm = await dialog.showMessageBox(uiWin || hostWin, {
        type: 'warning',
        title: 'Network Folder',
        message: 'This is a network (UNC) folder. Scanning it sends your Windows credentials to the remote host.',
        buttons: ['Add Anyway', 'Cancel'],
        defaultId: 1
      });
      if (confirm.response !== 0) return { canceled: true };
    }

    const folders = store.getFolders();
    const exists = folders.some((f) => f.path.toLowerCase() === folderPath.toLowerCase());
    if (!exists) {
      folders.push({
        id: crypto.randomUUID(),
        path: folderPath,
        name: path.basename(folderPath) || folderPath,
        addedAt: Date.now()
      });
      store.setFolders(folders);
    }
    return { canceled: false, library: await buildLibrarySnapshot() };
  });

  secureHandle('library:remove-folder', async (_ev, folderId) => {
    if (typeof folderId !== 'string' || !folderId) return buildLibrarySnapshot();
    const removed = store.getFolders().find((f) => f.id === folderId);
    const folders = store.getFolders().filter((f) => f.id !== folderId);
    store.setFolders(folders);
    if (removed && removed.path) {
      const lower = removed.path.toLowerCase();
      const dropSet = new Set();
      for (const cw of store.getContinueWatching()) {
        if (cw.videoPath && cw.videoPath.toLowerCase().startsWith(lower)) {
          dropSet.add(cw.videoPath.toLowerCase());
        }
      }
      scanner.cancelQueuedThumbsForPaths(dropSet);
    }
    return buildLibrarySnapshot();
  });

  secureHandle('library:refresh', () => buildLibrarySnapshot());

  secureHandle('library:remove-continue-watching', (_ev, videoPath) => {
    if (typeof videoPath === 'string' && videoPath) {
      store.removeContinueWatching(videoPath);
    }
    return buildLibrarySnapshot();
  });

  secureHandle('library:show-in-folder', (_ev, filePath) => {
    const check = security.isAllowedVideoInRoots(filePath, getAllAllowedRoots());
    if (check.ok) {
      shell.showItemInFolder(check.resolved);
      return { ok: true };
    }
    return { ok: false, error: check.error };
  });

  secureHandle('library:open-file-playlist', async (_ev, filePath) => {
    const check = security.isAllowedVideoInRoots(filePath, getAllAllowedRoots());
    if (!check.ok) return { ok: false, error: check.error };
    const parentDir = path.dirname(check.resolved);
    const folderName = path.basename(parentDir) || parentDir;
    const scanned = await scanner.scanFolderAsync({
      id: `ext-${crypto.createHash('sha1').update(parentDir).digest('hex').slice(0, 12)}`,
      path: parentDir,
      name: folderName,
      addedAt: Date.now(),
      isExternal: true
    });
    scanner.queueFolderThumbnails(scanned);
    const normTarget = check.resolved.toLowerCase();
    const startIndex = scanned.videos.findIndex((v) => path.resolve(v.path).toLowerCase() === normTarget);
    if (startIndex < 0) return { ok: false, error: 'File not found in folder' };
    return { ok: true, folder: scanned, startIndex };
  });

  secureHandle('library:request-thumb', (_ev, video) => {
    if (!video || typeof video !== 'object') return { ok: false };
    // Strict SHA-1 hex validation prevents path traversal & arbitrary rmSync (C4)
    if (!security.isValidCacheKey(video.cacheKey)) return { ok: false, error: 'Invalid cacheKey' };
    const check = security.isAllowedVideoInRoots(video.path, getAllAllowedRoots());
    if (!check.ok) return { ok: false, error: check.error };
    scanner.enqueueExtraction({ ...video, path: check.resolved }, false);
    return { ok: true };
  });

  secureHandle('library:set-watched', (_ev, payload) => {
    const { videoPath, watched } = payload && typeof payload === 'object' ? payload : {};
    if (typeof videoPath !== 'string' || !videoPath) return store.getWatchedMap();
    return store.setWatched(videoPath, Boolean(watched));
  });

  secureHandle('library:hide-folder', (_ev, folderPath) => {
    if (typeof folderPath !== 'string' || !folderPath) return store.getHiddenFolders();
    return store.hideFolder(folderPath);
  });

  secureHandle('library:unhide-folder', (_ev, folderPath) => {
    if (typeof folderPath !== 'string' || !folderPath) return store.getHiddenFolders();
    return store.unhideFolder(folderPath);
  });

  secureHandle('library:get-hidden-folders', () => store.getHiddenFolders());

  secureHandle('library:reset-saved-tracks', async () => {
    const res = store.clearSavedTrackOverrides();
    if (currentContext) currentContext.externalSubPath = null;
    return { ...res, library: await buildLibrarySnapshot() };
  });

  secureHandle('library:check-sibling-sub', (_ev, videoPath) => {
    const check = security.isAllowedVideoInRoots(videoPath, getAllAllowedRoots());
    if (!check.ok) return { exists: false, subPaths: [] };
    const dir = path.dirname(check.resolved);
    const ext = path.extname(check.resolved);
    const base = path.basename(check.resolved, ext);
    const found = [];
    for (const se of ['.srt', '.ass', '.ssa', '.vtt']) {
      const candidate = path.join(dir, base + se);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) found.push(candidate);
      } catch {}
    }
    return { exists: found.length > 0, subPaths: found };
  });

  secureHandle('library:hash-candidates', async (_ev, filePaths) => {
    if (!Array.isArray(filePaths)) return {};
    const roots = getAllAllowedRoots();
    const out = {};
    const unique = Array.from(new Set(filePaths.filter((p) => typeof p === 'string'))).slice(0, 200);
    for (const fp of unique) {
      const check = security.isAllowedVideoInRoots(fp, roots);
      if (!check.ok) continue;
      try {
        out[fp] = await computePartialFileHash(check.resolved);
      } catch {}
    }
    return out;
  });

  secureHandle('library:rename-video', (_ev, payload) => enqueueOp(async () => {
    const { oldPath, newBaseName, renameSubs = true } = payload && typeof payload === 'object' ? payload : {};
    const check = security.isAllowedVideoInRoots(oldPath, getAllAllowedRoots());
    if (!check.ok) {
      return { ok: false, error: check.error || 'Original file is not allowed or not found.' };
    }
    const nameCheck = security.validateRenameBaseName(newBaseName);
    if (!nameCheck.ok) return { ok: false, error: nameCheck.error };

    const safeOldPath = check.resolved;
    const trimmed = nameCheck.name;
    const dir = path.dirname(safeOldPath);
    const ext = check.ext;
    const oldBase = path.basename(safeOldPath, ext);
    const newRawName = trimmed + ext;
    const newPath = path.join(dir, newRawName);

    if (newPath.toLowerCase() === safeOldPath.toLowerCase() && newRawName === path.basename(safeOldPath)) {
      return { ok: true, unchanged: true, oldPath: safeOldPath, newPath, newRawName };
    }
    if (newPath.toLowerCase() !== safeOldPath.toLowerCase() && fs.existsSync(newPath)) {
      return { ok: false, error: 'A file with that name already exists in this folder.' };
    }

    const prevCtx = currentContext ? { ...currentContext } : null;
    let unloadedActive = false;
    if (currentContext && currentContext.videoPath && currentContext.videoPath.toLowerCase() === safeOldPath.toLowerCase()) {
      flushCurrentProgress(true);
      playbackGeneration++;
      currentContext = null;
      unloadedActive = true;
      scanner.cancelPreviewWorker();
      if (mpv) {
        await mpv.stop().catch(() => {});
        await new Promise((r) => setTimeout(r, 150));
      }
    }

    try {
      await fs.promises.rename(safeOldPath, newPath);
    } catch (err) {
      if (unloadedActive && prevCtx) currentContext = prevCtx;
      return { ok: false, error: err && err.message ? err.message : 'Rename failed (file may be in use).' };
    }

    const renamedSubs = [];
    const failedSubs = [];
    if (renameSubs) {
      for (const se of ['.srt', '.ass', '.ssa', '.vtt']) {
        const oldSub = path.join(dir, oldBase + se);
        const newSub = path.join(dir, trimmed + se);
        try {
          if (fs.existsSync(oldSub) && !fs.existsSync(newSub)) {
            await fs.promises.rename(oldSub, newSub);
            renamedSubs.push({ oldSub, newSub });
          }
        } catch (err) {
          failedSubs.push({ oldSub, reason: err && err.message ? err.message : 'Failed' });
        }
      }
    }

    const newTitle = trimmed.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim() || trimmed;
    store.renameVideoReferences(safeOldPath, newPath, newRawName, newTitle);
    let library = null;
    try {
      library = await buildLibrarySnapshot();
    } catch (err) {
      logger.warn('library', 'Snapshot after rename failed', err);
    }
    return { ok: true, oldPath: safeOldPath, newPath, newRawName, newTitle, renamedSubs, failedSubs, unloadedActive, library };
  }));

  secureHandle('library:trash-videos', (_ev, filePaths) => enqueueOp(async () => {
    const rawList = Array.isArray(filePaths) ? filePaths.filter((p) => typeof p === 'string' && p.trim()) : [];
    const seen = new Set();
    const list = [];
    for (const fp of rawList) {
      const k = path.resolve(fp).toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        list.push(path.resolve(fp));
      }
    }
    if (list.length === 0) return { ok: false, trashed: [], failed: [], unloadedActive: false };
    if (list.length > appConfig.MAX_TRASH_BATCH) {
      return { ok: false, error: `Cannot trash more than ${appConfig.MAX_TRASH_BATCH} videos at once.`, trashed: [], failed: [], unloadedActive: false };
    }

    const roots = getAllAllowedRoots();
    const validTargets = [];
    const failed = [];
    for (const fp of list) {
      const check = security.isAllowedVideoInRoots(fp, roots);
      if (!check.ok) {
        failed.push({ path: fp, reason: check.error || 'Not allowed' });
      } else {
        validTargets.push(check.resolved);
      }
    }

    const lowerTargets = new Set(validTargets.map((p) => p.toLowerCase()));
    const prevCtx = currentContext ? { ...currentContext } : null;
    let unloadedActive = false;
    if (currentContext && currentContext.videoPath && lowerTargets.has(currentContext.videoPath.toLowerCase())) {
      flushCurrentProgress(true);
      playbackGeneration++;
      currentContext = null;
      unloadedActive = true;
      scanner.cancelPreviewWorker();
      if (mpv) {
        await mpv.stop().catch(() => {});
        await new Promise((r) => setTimeout(r, 180));
      }
    }

    const trashed = [];
    for (const fp of validTargets) {
      try {
        if (!fs.existsSync(fp)) {
          failed.push({ path: fp, reason: 'File no longer exists' });
          continue;
        }
        await shell.trashItem(fp);
        trashed.push(fp);
      } catch (err) {
        failed.push({ path: fp, reason: err && err.message ? err.message : 'Unable to move to Recycle Bin' });
      }
    }

    if (trashed.length > 0) {
      store.removeVideoReferences(trashed);
      scanner.cancelQueuedThumbsForPaths(new Set(trashed.map((p) => p.toLowerCase())));
    } else if (unloadedActive && prevCtx) {
      currentContext = prevCtx;
    }

    let library = null;
    try {
      library = await buildLibrarySnapshot();
    } catch {}
    return { ok: failed.length === 0 && trashed.length > 0, trashed, failed, unloadedActive, library };
  }));

  secureHandle('pcscan:get-roots', (_ev, includeAppData) => {
    const useAppData = typeof includeAppData === 'boolean' ? includeAppData : Boolean(store.getSettings().includeAppData);
    return pcScanner.getDefaultScanRoots(useAppData);
  });

  secureHandle('pcscan:get-cache', () => pcScanner.pruneMissingFromCache());

  secureHandle('pcscan:start', async (_ev, opts) => {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    return pcScanner.startScan(
      {
        roots: Array.isArray(safeOpts.roots) ? safeOpts.roots : [],
        minSizeMB: security.clampNumber(safeOpts.minSizeMB, 0, 5000, 1),
        isFullScan: false,
        allowConfirmedSystem: Boolean(safeOpts.allowConfirmedSystem)
      },
      (progress) => {
        if (uiWin && !uiWin.isDestroyed()) uiWin.webContents.send('pcscan:progress', progress);
      },
      (batch) => {
        if (uiWin && !uiWin.isDestroyed()) uiWin.webContents.send('pcscan:batch', batch);
      }
    );
  });

  secureHandle('pcscan:start-auto', async () => {
    if (!store.getSettings().scanConsentGiven) {
      return { canceled: true, consentRequired: true, videos: [] };
    }
    return pcScanner.startAutoScan(
      (progress) => {
        if (uiWin && !uiWin.isDestroyed()) uiWin.webContents.send('pcscan:progress', progress);
      },
      (batch) => {
        if (uiWin && !uiWin.isDestroyed()) uiWin.webContents.send('pcscan:batch', batch);
      }
    );
  });

  secureHandle('pcscan:cancel', () => pcScanner.cancelScan());

  secureHandle('player:play', (_ev, payload) => enqueueOp(async () => {
    const p = payload && typeof payload === 'object' ? payload : {};
    const check = security.isAllowedVideoInRoots(p.videoPath, getAllAllowedRoots());
    if (!check.ok) {
      return { ok: false, error: check.error || 'Video file not allowed or missing' };
    }
    if (!mpv) return { ok: false, error: 'MPV engine not initialized' };

    if (currentContext) flushCurrentProgress(true);
    playbackGeneration++;

    const safePath = check.resolved;
    const saved = store.getVideoProgress(safePath);
    const settings = store.getSettings();
    let resumeAt = typeof p.startSeconds === 'number' && Number.isFinite(p.startSeconds)
      ? Math.max(0, p.startSeconds)
      : (saved ? saved.position : 0);
    if (saved && saved.duration > 30 && resumeAt >= saved.duration - 8) resumeAt = 0;

    const safeSpeed = security.clampNumber(p.speed, 0.25, 3.0, 1);

    try {
      await mpv.loadFile(safePath, {
        startSeconds: resumeAt,
        volume: typeof settings.volume === 'number' ? settings.volume : 100,
        mute: Boolean(settings.mute),
        aid: saved ? saved.aid : undefined,
        sid: saved ? saved.sid : undefined,
        defaultAudioLang: settings.defaultAudioLang || 'file',
        defaultSubLang: settings.defaultSubLang || 'file',
        dialogueNormalizer: Boolean(settings.dialogueNormalizer),
        externalSubPath: saved ? saved.externalSubPath : null,
        speed: safeSpeed,
        subScale: typeof settings.subScale === 'number' ? settings.subScale : 1.0,
        gamma: sessionGamma,
        loopFile: Boolean(p.loopFile)
      });
    } catch (err) {
      logger.error('mpv', 'loadFile failed', err);
      return { ok: false, error: err && err.message ? err.message : 'Failed to load video' };
    }

    // Commit context & player mode ONLY after loadFile succeeds (H16)!
    isPlayerMode = true;
    currentContext = {
      videoPath: safePath,
      folderId: typeof p.folderId === 'string' ? p.folderId : ((saved && saved.folderId) || ''),
      folderName: typeof p.folderName === 'string' ? p.folderName : ((saved && saved.folderName) || ''),
      title: typeof p.title === 'string' && p.title ? p.title : path.basename(safePath),
      episodeLabel: typeof p.episodeLabel === 'string' ? p.episodeLabel : '',
      thumbPath: p.thumbPath && security.isAllowedThumbPath(p.thumbPath, app.getPath('userData')) ? p.thumbPath : null,
      duration: security.clampNumber(p.duration, 0, 86400 * 7, (saved && saved.duration) || 0),
      externalSubPath: saved ? saved.externalSubPath : null
    };
    lastSavedAt = Date.now();
    if (hostWin && !hostWin.isDestroyed()) hostWin.setBackgroundColor('#000000');
    layoutVideoPane();
    applyRounding();
    return { ok: true, resumeAt };
  }));

  secureHandle('player:stop', () => enqueueOp(async () => {
    flushCurrentProgress(true);
    playbackGeneration++;
    currentContext = null;
    isPlayerMode = false;
    activeDrawerWidthDip = 0;
    sessionGamma = 0;
    if (isPipMode) togglePipInternal();
    if (hostWin && !hostWin.isDestroyed()) {
      if (hostWin.isFullScreen()) hostWin.setFullScreen(false);
      hostWin.setBackgroundColor('#0f0f0f');
    }
    layoutVideoPane();
    scanner.cancelPreviewWorker();
    if (mpv) {
      await mpv.setGamma(0).catch(() => {});
      await mpv.stop().catch(() => {});
    }
    return buildLibrarySnapshot();
  }));

  secureHandle('player:set-drawer-width', (_ev, widthDip) => {
    activeDrawerWidthDip = security.clampNumber(widthDip, 0, MAX_DRAWER_WIDTH_DIP, 0);
    layoutVideoPane();
  });

  secureHandle('player:toggle-pause', () => mpv && mpv.togglePause().catch(() => {}));
  secureHandle('player:set-paused', (_ev, p) => mpv && mpv.setPaused(Boolean(p)).catch(() => {}));
  secureHandle('player:seek-abs', (_ev, s) => mpv && mpv.seekAbsolute(security.clampNumber(s, 0, 86400 * 7, 0)).catch(() => {}));
  secureHandle('player:seek-rel', (_ev, d) => mpv && mpv.seekRelative(security.clampNumber(d, -3600, 3600, 0)).catch(() => {}));
  secureHandle('player:set-volume', (_ev, v) => mpv && mpv.setVolume(Math.round(security.clampNumber(v, 0, 200, 100))).catch(() => {}));

  secureHandle('player:set-volume-transient', async (_ev, payload) => {
    const { volume, suppressPersist } = payload && typeof payload === 'object' ? payload : {};
    if (fadeClearTimer) {
      clearTimeout(fadeClearTimer);
      fadeClearTimer = null;
    }
    const nextSuppress = Boolean(suppressPersist);
    if (nextSuppress) {
      if (!suppressVolumePersist) {
        savedVolumeBeforeFade = mpv ? mpv.state.volume : store.getSettings().volume;
      }
      suppressVolumePersist = true;
      if (mpv && typeof volume === 'number') {
        await mpv.setVolume(Math.round(security.clampNumber(volume, 0, 200, 100))).catch(() => {});
      }
    } else {
      if (mpv && typeof volume === 'number') {
        await mpv.setVolume(Math.round(security.clampNumber(volume, 0, 200, 100))).catch(() => {});
      }
      fadeClearTimer = setTimeout(() => {
        fadeClearTimer = null;
        suppressVolumePersist = false;
        savedVolumeBeforeFade = null;
      }, 100);
    }
  });

  secureHandle('player:toggle-mute', () => mpv && mpv.toggleMute().catch(() => {}));
  secureHandle('player:set-speed', (_ev, sp) => mpv && mpv.setSpeed(security.clampNumber(sp, 0.25, 3.0, 1)).catch(() => {}));
  secureHandle('player:set-audio', (_ev, aid) => {
    const n = Number(aid);
    if (!Number.isInteger(n) || n < 1 || n > 1000) return undefined;
    return mpv && mpv.setAudioTrack(n).catch(() => {});
  });
  secureHandle('player:set-subtitle', (_ev, sid) => {
    if (sid === 'no' || sid === false || sid === null) {
      if (currentContext) currentContext.externalSubPath = null;
      return mpv && mpv.setSubtitleTrack('no').catch(() => {});
    }
    const n = Number(sid);
    if (!Number.isInteger(n) || n < 1 || n > 1000) return undefined;
    return mpv && mpv.setSubtitleTrack(n).catch(() => {});
  });

  secureHandle('player:load-subtitle-file', async () => {
    const res = await dialog.showOpenDialog(uiWin || hostWin, {
      title: 'Load Subtitle File',
      filters: [
        { name: 'Subtitle Files', extensions: ['srt', 'ass', 'ssa', 'vtt', 'sub'] },
        { name: 'All Files', extensions: ['*'] }
      ],
      properties: ['openFile']
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const subCheck = security.isAllowedLocalMediaPath(res.filePaths[0], security.SUB_EXT_SET);
    if (!subCheck.ok) return { canceled: false, error: subCheck.error };

    if (currentContext) currentContext.externalSubPath = subCheck.resolved;
    if (mpv) {
      try {
        await mpv.addExternalSubtitle(subCheck.resolved);
        const tracks = await mpv.getProperty('track-list').catch(() => []);
        if (uiWin && !uiWin.isDestroyed()) uiWin.webContents.send('mpv:tracks', tracks);
      } catch (err) {
        logger.warn('mpv', 'addExternalSubtitle failed', err);
        return { canceled: false, error: err && err.message ? err.message : 'Failed to load subtitle' };
      }
    }
    flushCurrentProgress(true);
    return { canceled: false, subPath: subCheck.resolved };
  });

  secureHandle('player:set-sub-scale', (_ev, scale) => {
    const num = Math.round(security.clampNumber(scale, 0.5, 2.0, 1.0) * 100) / 100;
    scheduleSettingsWrite({ subScale: num });
    return mpv && mpv.setSubtitleScale(num).catch(() => {});
  });

  secureHandle('player:set-gamma', (_ev, val) => {
    const clamped = Math.round(security.clampNumber(val, 0, 25, 0));
    sessionGamma = clamped;
    return mpv && mpv.setGamma(clamped).catch(() => {});
  });

  secureHandle('player:set-rotate', (_ev, deg) => {
    const norm = ((Math.round(Number(deg) || 0) % 360) + 360) % 360;
    if (![0, 90, 180, 270].includes(norm)) return undefined;
    return mpv && mpv.setRotate(norm).catch(() => {});
  });

  secureHandle('player:set-dialogue-normalizer', (_ev, enabled) => {
    const flag = Boolean(enabled);
    scheduleSettingsWrite({ dialogueNormalizer: flag });
    return mpv && mpv.setDialogueNormalizer(flag).catch(() => {});
  });

  secureHandle('player:set-ab-loop', (_ev, payload) => {
    const { a, b } = payload && typeof payload === 'object' ? payload : {};
    const safeA = typeof a === 'number' && Number.isFinite(a) ? Math.max(0, a) : null;
    const safeB = typeof b === 'number' && Number.isFinite(b) ? Math.max(0, b) : null;
    return mpv && mpv.setAbLoop(safeA, safeB).catch(() => {});
  });

  secureHandle('player:set-loop-file', (_ev, enabled) => mpv && mpv.setLoopFile(Boolean(enabled)).catch(() => {}));
  secureHandle('player:frame-step', () => mpv && mpv.frameStep().catch(() => {}));

  secureHandle('app:open-profile', async () => {
    try {
      const parsed = new URL(appConfig.GITHUB_PROFILE_URL);
      if (parsed.protocol === 'https:') {
        await shell.openExternal(parsed.toString());
        return { ok: true };
      }
      return { ok: false };
    } catch {
      return { ok: false };
    }
  });

  secureHandle('app:get-version', () => app.getVersion());
  // Do NOT leak full user filesystem path/username to renderer (L2)
  secureHandle('app:get-log-status', () => ({ enabled: Boolean(logger.getLogPath()) }));

  secureHandle('window:force-quit', () => {
    isQuitting = true;
    cleanupResources();
    app.quit();
  });

  // Updater IPC — main process owns URL, checksum & downloaded file path! (C3)
  secureHandle('updater:check', () => updater.checkForUpdates(app.getVersion()));
  secureHandle('updater:download', () => updater.downloadUpdate((progress) => {
    if (uiWin && !uiWin.isDestroyed()) uiWin.webContents.send('updater:progress', progress);
  }));
  secureHandle('updater:cancel-download', () => {
    updater.cancelDownload();
    return { ok: true };
  });
  secureHandle('updater:run-installer', async () => {
    const res = await updater.runInstaller();
    if (res && res.ok) {
      isQuitting = true;
      setTimeout(() => app.quit(), 300);
    }
    return res;
  });
  secureHandle('updater:open-release', async () => {
    const url = updater.getLastReleaseHtmlUrl();
    if (updater.isAllowedGithubUrl(url)) {
      try {
        await shell.openExternal(url);
        return { ok: true };
      } catch {}
    }
    return { ok: false };
  });
  secureHandle('updater:open-all-releases', async () => {
    const url = updater.getAllReleasesUrl();
    if (updater.isAllowedGithubUrl(url)) {
      try {
        await shell.openExternal(url);
        return { ok: true };
      } catch {}
    }
    return { ok: false };
  });

  secureHandle('player:request-preview', (_ev, payload) => {
    const { videoPath, seconds, duration } = payload && typeof payload === 'object' ? payload : {};
    const check = security.isAllowedVideoInRoots(videoPath, getAllAllowedRoots());
    if (!check.ok) return { ok: false };
    return scanner.requestPreviewFrame(
      check.resolved,
      security.clampNumber(seconds, 0, 86400 * 7, 0),
      security.clampNumber(duration, 0, 86400 * 7, 0)
    );
  });

  secureHandle('player:prewarm-previews', (_ev, payload) => {
    const { videoPath, duration } = payload && typeof payload === 'object' ? payload : {};
    const check = security.isAllowedVideoInRoots(videoPath, getAllAllowedRoots());
    if (!check.ok) return;
    scanner.prewarmPreviews(check.resolved, security.clampNumber(duration, 0, 86400 * 7, 0));
  });

  secureHandle('player:cancel-previews', () => scanner.cancelPreviewWorker());

  secureHandle('player:screenshot', async () => {
    if (!mpv || !currentContext) return { ok: false, error: 'No active video' };
    try {
      const picDir = getScreenshotsDir();
      mpv.allowedScreenshotsDir = picDir;
      const base = security.sanitizeFilenamePart(currentContext.title, 'OTT-Play');
      const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}_${crypto.randomBytes(3).toString('hex')}`;
      const outPath = path.join(picDir, `${base}_${stamp}.png`);
      await mpv.takeScreenshot(outPath);
      return { ok: true, fileName: path.basename(outPath) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Screenshot failed' };
    }
  });

  secureHandle('player:set-screen-mode', (_ev, mode) => {
    const clean = security.validateScreenMode(mode);
    return mpv && mpv.setScreenMode(clean).catch(() => {});
  });

  secureHandle('settings:update', (_ev, partial) => store.updateSettings(partial, true));

  // Window controls
  secureHandle('window:minimize', () => {
    if (hostWin && !hostWin.isDestroyed()) hostWin.minimize();
  });

  secureHandle('window:toggle-maximize', () => {
    if (!hostWin || hostWin.isDestroyed()) return;
    if (isPipMode) togglePipInternal();
    if (hostWin.isMaximized()) hostWin.unmaximize();
    else hostWin.maximize();
  });

  secureHandle('window:close', () => {
    if (hostWin && !hostWin.isDestroyed()) hostWin.close();
  });

  secureHandle('window:toggle-fullscreen', () => {
    if (!hostWin || hostWin.isDestroyed()) return getWindowStatePayload();
    if (isPipMode) togglePipInternal();
    hostWin.setFullScreen(!hostWin.isFullScreen());
    return getWindowStatePayload();
  });

  secureHandle('window:set-fullscreen', (_ev, flag) => {
    if (!hostWin || hostWin.isDestroyed()) return getWindowStatePayload();
    if (flag && isPipMode) togglePipInternal();
    hostWin.setFullScreen(Boolean(flag));
    return getWindowStatePayload();
  });

  secureHandle('window:toggle-pip', () => togglePipInternal());
  secureHandle('window:get-state', () => getWindowStatePayload());

  // Lockstep dual-window dragging clamped to active display
  secureOn('window:drag-start', () => {
    if (!hostWin || hostWin.isDestroyed() || hostWin.isFullScreen()) return;
    if (hostWin.isMaximized() && !isPipMode) return;
    const cursor = screen.getCursorScreenPoint();
    const hBounds = hostWin.getBounds();
    const uBounds = uiWin && !uiWin.isDestroyed() ? uiWin.getBounds() : null;
    dragState = {
      startCursorX: cursor.x,
      startCursorY: cursor.y,
      startWinX: hBounds.x,
      startWinY: hBounds.y,
      width: hBounds.width,
      height: hBounds.height,
      uiOffsetX: uBounds ? uBounds.x - hBounds.x : 0,
      uiOffsetY: uBounds ? uBounds.y - hBounds.y : 0,
      uiWidth: uBounds ? uBounds.width : hBounds.width,
      uiHeight: uBounds ? uBounds.height : hBounds.height
    };
  });

  secureOn('window:drag-step', () => {
    if (!dragState || !hostWin || hostWin.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    const clamped = clampBoundsToVisibleDisplay({
      x: Math.round(dragState.startWinX + (cursor.x - dragState.startCursorX)),
      y: Math.round(dragState.startWinY + (cursor.y - dragState.startCursorY)),
      width: dragState.width,
      height: dragState.height
    });
    hostWin.setBounds(clamped);
    if (uiWin && !uiWin.isDestroyed()) {
      uiWin.setBounds({
        x: clamped.x + dragState.uiOffsetX,
        y: clamped.y + dragState.uiOffsetY,
        width: dragState.uiWidth,
        height: dragState.uiHeight
      });
    }
    if (isPipMode) applyRounding();
  });

  secureOn('window:drag-end', () => {
    dragState = null;
    if (isPipMode) {
      applyRounding();
      enforcePipTopmost();
    }
  });

  // PiP corner/edge resizing (validated edge string + aspect-ratio preserved)
  secureOn('window:pip-resize-start', (_ev, edge) => {
    if (!isPipMode || !hostWin || hostWin.isDestroyed()) return;
    const safeEdge = security.validateResizeEdge(edge);
    if (!safeEdge) return;
    const cursor = screen.getCursorScreenPoint();
    pipResizeState = {
      edge: safeEdge,
      startCursorX: cursor.x,
      startCursorY: cursor.y,
      startBounds: { ...hostWin.getBounds() },
      aspect: getNaturalAspectRatio()
    };
  });

  secureOn('window:pip-resize-step', () => {
    if (!pipResizeState || !isPipMode || !hostWin || hostWin.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    const dx = cursor.x - pipResizeState.startCursorX;
    const dy = cursor.y - pipResizeState.startCursorY;
    const sb = pipResizeState.startBounds;
    const ar = pipResizeState.aspect;
    const edge = pipResizeState.edge;

    const disp = screen.getDisplayMatching(sb);
    const maxW = Math.max(PIP_MIN_WIDTH, Math.round(disp.workArea.width * 0.75));
    const maxH = Math.max(PIP_MIN_HEIGHT, Math.round(disp.workArea.height * 0.75));

    let nextW = sb.width;
    let nextH = sb.height;

    if (edge === 'e' || edge === 'w') {
      nextW = edge === 'e' ? sb.width + dx : sb.width - dx;
      nextH = Math.round(nextW / ar);
    } else if (edge === 'n' || edge === 's') {
      nextH = edge === 's' ? sb.height + dy : sb.height - dy;
      nextW = Math.round(nextH * ar);
    } else {
      const signedDx = edge.includes('e') ? dx : -dx;
      const signedDy = edge.includes('s') ? dy : -dy;
      if (Math.abs(signedDx) >= Math.abs(signedDy * ar)) {
        nextW = sb.width + signedDx;
        nextH = Math.round(nextW / ar);
      } else {
        nextH = sb.height + signedDy;
        nextW = Math.round(nextH * ar);
      }
    }

    if (nextW < PIP_MIN_WIDTH) { nextW = PIP_MIN_WIDTH; nextH = Math.round(nextW / ar); }
    if (nextH < PIP_MIN_HEIGHT) { nextH = PIP_MIN_HEIGHT; nextW = Math.round(nextH * ar); }
    if (nextW > maxW) { nextW = maxW; nextH = Math.round(nextW / ar); }
    if (nextH > maxH) { nextH = maxH; nextW = Math.round(nextH * ar); }

    let nextX = sb.x;
    let nextY = sb.y;
    if (edge.includes('w')) nextX = sb.x + (sb.width - nextW);
    if (edge.includes('n')) nextY = sb.y + (sb.height - nextH);

    hostWin.setBounds(clampBoundsToVisibleDisplay({
      x: Math.round(nextX),
      y: Math.round(nextY),
      width: Math.round(nextW),
      height: Math.round(nextH)
    }));
    syncOverlayBounds();
  });

  secureOn('window:pip-resize-end', () => {
    pipResizeState = null;
    if (isPipMode) {
      syncOverlayBounds();
      enforcePipTopmost();
    }
  });
}

// Guard startup strictly behind single-instance lock (H13)!
if (gotTheLock) {
  app.whenReady().then(() => {
    store.init(app.getPath('userData'));
    logger.init(app);
    // Prune stale disk caches safely in the background
    setTimeout(() => {
      try {
        scanner.pruneCacheDir(scanner.getThumbsDir(), scanner.MAX_THUMB_CACHE_FILES);
        scanner.pruneCacheDir(scanner.getPreviewsDir(), scanner.MAX_PREVIEW_CACHE_FILES);
        store.pruneStaleEntries();
      } catch {}
    }, 5000);
    registerCustomProtocols();
    installCspHeaders();
    registerIpc();
    createWindows();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    cleanupResources();
  });

  app.on('window-all-closed', () => {
    isQuitting = true;
    cleanupResources();
    if (process.platform !== 'darwin') app.quit();
  });
}
