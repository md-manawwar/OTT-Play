const { app, BrowserWindow, ipcMain, dialog, screen, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const store = require('./store');
const scanner = require('./media-scanner');
const pcScanner = require('./pc-scanner');
const MpvController = require('./mpv-controller');
const win32 = require('./win32-native');
const appConfig = require('./app-config');
const updater = require('./updater');
const logger = require('./logger');

let hostWin = null;
let uiWin = null;
let videoChild = null; // { hwnd, wid }
let mpv = null;

let isPlayerMode = false;
let isPipMode = false;
let isQuitting = false;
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
let isRecoveringMpv = false;
let mpvRecoveryCount = 0;
let mpvStableTimer = null;
let sessionGamma = 0; // Gentle MPV gamma boost (0..25), kept across episodes in session

// Global crash diagnostics
process.on('uncaughtException', (err) => {
  logger.error('main', 'uncaughtException', err);
});
process.on('unhandledRejection', (reason) => {
  logger.error('main', 'unhandledRejection', reason);
});

function scheduleSettingsWrite(partial) {
  pendingSettingsPatch = { ...pendingSettingsPatch, ...partial };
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
    try { store.updateSettings(patch); } catch {}
  }
}

let rendererReady = false;
let mpvReady = false;
let pendingOpenFile = extractVideoPathFromArgv(process.argv.slice(app.isPackaged ? 1 : 2));

const PIP_RADIUS_DIP = 14;
const PIP_MIN_WIDTH = 280;
const PIP_MIN_HEIGHT = 158;

function extractVideoPathFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (const raw of argv) {
    if (!raw || typeof raw !== 'string') continue;
    if (raw.startsWith('-') || raw === '.') continue;
    const cleaned = raw.replace(/^"+|"+$/g, '').trim();
    if (!cleaned) continue;
    try {
      const resolved = path.resolve(cleaned);
      const ext = path.extname(resolved).toLowerCase();
      if (scanner.VIDEO_EXTENSIONS.has(ext) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        return resolved;
      }
    } catch {
      // Ignore invalid argument
    }
  }
  return null;
}

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    const extFile = extractVideoPathFromArgv(commandLine.slice(app.isPackaged ? 1 : 2));
    if (hostWin) {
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
  const ico = app.isPackaged
    ? path.join(process.resourcesPath, 'build', 'icon.ico')
    : path.join(__dirname, '../../build/icon.ico');
  if (fs.existsSync(ico)) return ico;
  const png = path.join(__dirname, '../../icon.png');
  return fs.existsSync(png) ? png : undefined;
}

function getNativeWid(win) {
  if (!win || win.isDestroyed()) return 0;
  const buf = win.getNativeWindowHandle();
  if (buf.length >= 8) {
    return Number(buf.readBigUInt64LE(0));
  }
  return buf.readUInt32LE(0);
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

function getWindowStatePayload() {
  return {
    isMaximized: hostWin ? hostWin.isMaximized() : false,
    isFullScreen: hostWin ? hostWin.isFullScreen() : false,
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

  // Never call SetWindowRgn on transparent Chromium uiWin (freezes DComp frames on Win11);
  // use CSS border-radius on uiWin + real OS SetWindowRgn on hostWin & MPV videoChild HWND!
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

  const drawerPx = isPipMode ? 0 : Math.round(Math.max(0, activeDrawerWidthDip) * sf);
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

function tryOpenPendingExternalFile() {
  if (pendingOpenFile && rendererReady && mpvReady) {
    const target = pendingOpenFile;
    pendingOpenFile = null;
    openExternalVideoFile(target);
  }
}

function openExternalVideoFile(filePath) {
  if (!uiWin || uiWin.isDestroyed()) return;
  if (!filePath || !fs.existsSync(filePath)) return;

  const parentDir = path.dirname(filePath);
  const folderName = path.basename(parentDir) || parentDir;
  const scanned = scanner.scanFolder({
    id: `ext-${crypto.createHash('sha1').update(parentDir).digest('hex').slice(0, 12)}`,
    path: parentDir,
    name: folderName,
    addedAt: Date.now(),
    isExternal: true
  });

  scanner.queueFolderThumbnails(scanned);
  const normTarget = path.resolve(filePath).toLowerCase();
  let startIndex = scanned.videos.findIndex((v) => path.resolve(v.path).toLowerCase() === normTarget);
  if (startIndex < 0) {
    startIndex = 0;
  }

  uiWin.webContents.send('app:open-external-file', {
    folder: scanned,
    startIndex
  });
}

function createWindows() {
  const icon = getIconPath();

  // Pure frameless host window — NO loadURL so Chromium never paints over the native MPV child HWND!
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
      nodeIntegration: false
    }
  });
  hostWin.setMenu(null);
  hostWin.setMenuBarVisibility(false);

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
      webSecurity: false
    }
  });
  uiWin.setMenu(null);
  uiWin.setMenuBarVisibility(false);
  uiWin.on('page-title-updated', (e) => e.preventDefault());

  uiWin.loadFile(path.join(__dirname, '../renderer/index.html'));

  uiWin.once('ready-to-show', async () => {
    hostWin.show();
    const hostWid = getNativeWid(hostWin);
    const uiWid = getNativeWid(uiWin);

    // Prevent Windows 11 from ever rendering a ghost translucent caption/titlebar
    // Keep hostWin's taskbar/Alt+Tab title intact, strip only caption style; clear uiWin completely
    uiWin.setTitle('');
    win32.stripWindowCaption(hostWid);
    win32.stripWindowCaption(uiWid, { clearTitle: true, stripBorder: true });

    // Create dedicated native Win32 child HWND inside hostWin for MPV
    const clientPx = win32.getClientSizePx(hostWid) || { width: 1280, height: 740 };
    videoChild = win32.createVideoChildWindow(hostWid, clientPx.width, clientPx.height);
    if (videoChild) {
      win32.positionVideoChildWindow(videoChild.hwnd, 0, 0, clientPx.width, clientPx.height, false);
    }

    syncOverlayBounds();
    uiWin.show();
    uiWin.focus();

    mpv = new MpvController();
    mpv.onLog = (lvl, msg, detail) => {
      if (lvl === 'error') logger.error('mpv', msg, detail);
      else if (lvl === 'warn') logger.warn('mpv', msg, detail);
      else logger.info('mpv', msg, detail);
    };
    wireMpvEvents(mpv);
    try {
      const targetWid = videoChild ? videoChild.wid : hostWid;
      await mpv.init(targetWid);
      mpvReady = true;
      tryOpenPendingExternalFile();
    } catch (err) {
      logger.error('mpv', 'Failed to start MPV', err);
      console.error('Failed to start MPV:', err);
    }
  });

  // Freeze / renderer crash diagnostics & graceful recovery
  hostWin.on('unresponsive', () => logger.warn('hostWin', 'Window became unresponsive'));
  hostWin.on('responsive', () => logger.info('hostWin', 'Window became responsive again'));
  uiWin.on('unresponsive', () => logger.warn('uiWin', 'Renderer overlay became unresponsive'));
  uiWin.on('responsive', () => logger.info('uiWin', 'Renderer overlay became responsive again'));
  hostWin.webContents.on('render-process-gone', (_ev, details) => {
    logger.error('hostWin', 'render-process-gone', details);
  });
  uiWin.webContents.on('render-process-gone', (_ev, details) => {
    logger.error('uiWin', 'render-process-gone', details);
    if (!isQuitting && uiWin && !uiWin.isDestroyed()) {
      setTimeout(() => {
        try {
          if (!isQuitting && uiWin && !uiWin.isDestroyed()) {
            uiWin.loadFile(path.join(__dirname, '../renderer/index.html'));
          }
        } catch {}
      }, 300);
    }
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
    if (uiWin && !uiWin.isDestroyed()) {
      uiWin.hide();
    }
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
    if (isPipMode && !isTop) {
      enforcePipTopmost();
    }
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
    if (isPipMode && !isTop) {
      enforcePipTopmost();
    }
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
  if (mpvStableTimer) {
    clearTimeout(mpvStableTimer);
    mpvStableTimer = null;
  }
  flushPendingSettings();
  flushCurrentProgress(true);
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
    if (currentContext && d > 0) {
      currentContext.duration = d;
    }
    send('mpv:duration', d);
  });

  ctrl.on('pause', (p) => {
    send('mpv:pause', p);
    try { flushCurrentProgress(true); } catch {}
  });

  ctrl.on('eof-state', (flag) => {
    send('mpv:eof-state', Boolean(flag));
  });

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
      if (isQuitting || !isPlayerMode || !currentContext) return;
      const targetWid = videoChild ? videoChild.wid : getNativeWid(hostWin);
      await ctrl.init(targetWid);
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
      if (resumePaused) {
        await ctrl.setPaused(true).catch(() => {});
      }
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
      send('mpv:crashed', { code, recoverable: true, error: err && err.message });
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

function buildLibrarySnapshot() {
  const rawFolders = store.getFolders();
  const scannedFolders = rawFolders.map((f) => {
    const scanned = scanner.scanFolder(f);
    scanner.queueFolderThumbnails(scanned);
    return scanned;
  });

  const progressMap = store.getVideoProgressMap();
  const continueWatching = store.getContinueWatching()
    .filter((item) => fs.existsSync(item.videoPath))
    .map((item) => {
      for (const folder of scannedFolders) {
        const match = folder.videos.find((v) => v.path === item.videoPath);
        if (match) {
          return {
            ...item,
            thumbPath: match.thumbPath || item.thumbPath,
            duration: match.duration || item.duration
          };
        }
      }
      return item;
    });

  return {
    folders: scannedFolders,
    continueWatching,
    progressMap,
    watchedMap: store.getWatchedMap(),
    hiddenFolders: store.getHiddenFolders(),
    settings: store.getSettings(),
    pcScanCache: pcScanner.pruneMissingFromCache()
  };
}

function togglePipInternal() {
  if (!hostWin) return getWindowStatePayload();

  if (!isPipMode) {
    wasFullScreenBeforePip = hostWin.isFullScreen();
    wasMaximizedBeforePip = hostWin.isMaximized();
    if (wasFullScreenBeforePip) hostWin.setFullScreen(false);
    if (wasMaximizedBeforePip) hostWin.unmaximize();
    savedBoundsBeforePip = hostWin.getBounds();

    const disp = screen.getDisplayMatching(savedBoundsBeforePip);
    const wa = disp.workArea;
    const ar = getNaturalAspectRatio();
    const pipW = 440;
    const pipH = Math.max(PIP_MIN_HEIGHT, Math.round(pipW / ar));

    isPipMode = true;
    activeDrawerWidthDip = 0;
    lastRoundingKey = '';
    hostWin.setResizable(false);
    hostWin.setMinimumSize(PIP_MIN_WIDTH, PIP_MIN_HEIGHT);
    hostWin.setBounds({
      x: Math.round(wa.x + wa.width - pipW - 24),
      y: Math.round(wa.y + wa.height - pipH - 24),
      width: pipW,
      height: pipH
    });
    enforcePipTopmost();
  } else {
    isPipMode = false;
    lastRoundingKey = '';
    const hostWid = getNativeWid(hostWin);
    const uiWid = getNativeWid(uiWin);
    hostWin.setAlwaysOnTop(false);
    uiWin.setAlwaysOnTop(false);
    win32.setWindowTopmost(uiWid, false);
    win32.setWindowTopmost(hostWid, false);
    hostWin.setResizable(true);
    hostWin.setMinimumSize(960, 540);
    if (savedBoundsBeforePip) {
      hostWin.setBounds(savedBoundsBeforePip);
    }
    if (wasMaximizedBeforePip) {
      hostWin.maximize();
    }
    if (wasFullScreenBeforePip) {
      hostWin.setFullScreen(true);
    }
  }

  syncOverlayBounds();
  emitWindowState();
  // Re-apply rounding and topmost on next tick after DWM processes style/bounds transition
  setTimeout(() => {
    applyRounding(true);
    if (isPipMode) enforcePipTopmost();
  }, 80);
  return getWindowStatePayload();
}

function registerIpc() {
  scanner.setOnThumbReady((info) => {
    if (uiWin && !uiWin.isDestroyed()) {
      uiWin.webContents.send('library:thumb-ready', info);
    }
  });

  ipcMain.on('app:renderer-ready', () => {
    rendererReady = true;
    tryOpenPendingExternalFile();
  });

  ipcMain.handle('library:get-all', () => buildLibrarySnapshot());

  ipcMain.handle('library:add-folder', async () => {
    const res = await dialog.showOpenDialog(uiWin || hostWin, {
      title: 'Select Movies or Web Series Folder',
      properties: ['openDirectory']
    });
    if (res.canceled || !res.filePaths.length) {
      return { canceled: true };
    }

    const folderPath = res.filePaths[0];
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
    return { canceled: false, library: buildLibrarySnapshot() };
  });

  ipcMain.handle('library:remove-folder', (_ev, folderId) => {
    const folders = store.getFolders().filter((f) => f.id !== folderId);
    store.setFolders(folders);
    return buildLibrarySnapshot();
  });

  ipcMain.handle('library:refresh', () => buildLibrarySnapshot());

  ipcMain.handle('library:remove-continue-watching', (_ev, videoPath) => {
    store.removeContinueWatching(videoPath);
    return buildLibrarySnapshot();
  });

  ipcMain.handle('library:show-in-folder', (_ev, filePath) => {
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('library:open-file-playlist', (_ev, filePath) => {
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false };
    }
    const parentDir = path.dirname(filePath);
    const folderName = path.basename(parentDir) || parentDir;
    const scanned = scanner.scanFolder({
      id: `ext-${crypto.createHash('sha1').update(parentDir).digest('hex').slice(0, 12)}`,
      path: parentDir,
      name: folderName,
      addedAt: Date.now(),
      isExternal: true
    });
    scanner.queueFolderThumbnails(scanned);
    const normTarget = path.resolve(filePath).toLowerCase();
    const startIndex = Math.max(
      0,
      scanned.videos.findIndex((v) => path.resolve(v.path).toLowerCase() === normTarget)
    );
    return { ok: true, folder: scanned, startIndex };
  });

  ipcMain.handle('library:request-thumb', (_ev, video) => {
    if (video && video.path && video.cacheKey) {
      scanner.enqueueExtraction(video, false);
    }
  });

  ipcMain.handle('library:set-watched', (_ev, { videoPath, watched }) => {
    return store.setWatched(videoPath, Boolean(watched));
  });

  ipcMain.handle('library:hide-folder', (_ev, folderPath) => {
    return store.hideFolder(folderPath);
  });

  ipcMain.handle('library:unhide-folder', (_ev, folderPath) => {
    return store.unhideFolder(folderPath);
  });

  ipcMain.handle('library:get-hidden-folders', () => store.getHiddenFolders());

  ipcMain.handle('library:reset-saved-tracks', () => {
    const res = store.clearSavedTrackOverrides();
    if (currentContext) {
      currentContext.externalSubPath = null;
    }
    return { ...res, library: buildLibrarySnapshot() };
  });

  ipcMain.handle('library:check-sibling-sub', (_ev, videoPath) => {
    if (!videoPath || typeof videoPath !== 'string') return { exists: false, subPaths: [] };
    const dir = path.dirname(videoPath);
    const ext = path.extname(videoPath);
    const base = path.basename(videoPath, ext);
    const subExts = ['.srt', '.ass', '.ssa', '.vtt'];
    const found = [];
    for (const se of subExts) {
      const candidate = path.join(dir, base + se);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          found.push(candidate);
        }
      } catch {}
    }
    return { exists: found.length > 0, subPaths: found };
  });

  ipcMain.handle('library:rename-video', async (_ev, { oldPath, newBaseName, renameSubs = true }) => {
    if (!oldPath || typeof oldPath !== 'string' || !fs.existsSync(oldPath)) {
      return { ok: false, error: 'Original file not found.' };
    }
    const trimmed = String(newBaseName || '').trim();
    if (!trimmed) {
      return { ok: false, error: 'Filename cannot be empty.' };
    }
    if (/[\\/:*?"<>|]/.test(trimmed)) {
      return { ok: false, error: 'Filename cannot contain \\ / : * ? " < > |' };
    }
    if (trimmed === '.' || trimmed === '..' || trimmed.endsWith('.')) {
      return { ok: false, error: 'Invalid filename.' };
    }

    const dir = path.dirname(oldPath);
    const ext = path.extname(oldPath);
    const oldBase = path.basename(oldPath, ext);
    const newRawName = trimmed + ext;
    const newPath = path.join(dir, newRawName);

    if (newPath.toLowerCase() === oldPath.toLowerCase() && newRawName === path.basename(oldPath)) {
      return { ok: true, unchanged: true, oldPath, newPath, newRawName };
    }
    if (newPath.toLowerCase() !== oldPath.toLowerCase() && fs.existsSync(newPath)) {
      return { ok: false, error: 'A file with that name already exists in this folder.' };
    }

    // Release MPV file handle if currently loaded
    let unloadedActive = false;
    if (currentContext && currentContext.videoPath && currentContext.videoPath.toLowerCase() === oldPath.toLowerCase()) {
      flushCurrentProgress(true);
      currentContext = null;
      unloadedActive = true;
      if (mpv) {
        await mpv.stop().catch(() => {});
        await new Promise((r) => setTimeout(r, 150));
      }
    }

    try {
      await fs.promises.rename(oldPath, newPath);
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Rename failed (file may be in use).' };
    }

    const renamedSubs = [];
    if (renameSubs) {
      for (const se of ['.srt', '.ass', '.ssa', '.vtt']) {
        const oldSub = path.join(dir, oldBase + se);
        const newSub = path.join(dir, trimmed + se);
        try {
          if (fs.existsSync(oldSub) && !fs.existsSync(newSub)) {
            await fs.promises.rename(oldSub, newSub);
            renamedSubs.push({ oldSub, newSub });
          }
        } catch {}
      }
    }

    const newTitle = trimmed.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim() || trimmed;
    store.renameVideoReferences(oldPath, newPath, newRawName, newTitle);
    return {
      ok: true,
      oldPath,
      newPath,
      newRawName,
      newTitle,
      renamedSubs,
      unloadedActive,
      library: buildLibrarySnapshot()
    };
  });

  ipcMain.handle('library:trash-videos', async (_ev, filePaths) => {
    const list = Array.isArray(filePaths) ? filePaths.filter((p) => typeof p === 'string' && p.length > 0) : [];
    if (list.length === 0) {
      return { ok: false, trashed: [], failed: [], unloadedActive: false };
    }

    // Release MPV file handle if any selected file is currently loaded
    const lowerTargets = new Set(list.map((p) => p.toLowerCase()));
    let unloadedActive = false;
    if (currentContext && currentContext.videoPath && lowerTargets.has(currentContext.videoPath.toLowerCase())) {
      flushCurrentProgress(true);
      currentContext = null;
      unloadedActive = true;
      scanner.cancelPreviewWorker();
      if (mpv) {
        await mpv.stop().catch(() => {});
        await new Promise((r) => setTimeout(r, 180));
      }
    }

    const trashed = [];
    const failed = [];
    for (const fp of list) {
      try {
        if (!fs.existsSync(fp)) {
          trashed.push(fp); // Already gone — prune references cleanly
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
    }

    return {
      ok: trashed.length > 0 || failed.length === 0,
      trashed,
      failed,
      unloadedActive,
      library: buildLibrarySnapshot()
    };
  });

  ipcMain.handle('pcscan:get-roots', () => pcScanner.getDefaultScanRoots());
  ipcMain.handle('pcscan:get-cache', () => pcScanner.pruneMissingFromCache());
  ipcMain.handle('pcscan:start', async (_ev, opts) => {
    return pcScanner.startScan(
      opts || {},
      (progress) => {
        if (uiWin && !uiWin.isDestroyed()) {
          uiWin.webContents.send('pcscan:progress', progress);
        }
      },
      (batch) => {
        if (uiWin && !uiWin.isDestroyed()) {
          uiWin.webContents.send('pcscan:batch', batch);
        }
      }
    );
  });
  ipcMain.handle('pcscan:start-auto', async () => {
    return pcScanner.startAutoScan(
      (progress) => {
        if (uiWin && !uiWin.isDestroyed()) {
          uiWin.webContents.send('pcscan:progress', progress);
        }
      },
      (batch) => {
        if (uiWin && !uiWin.isDestroyed()) {
          uiWin.webContents.send('pcscan:batch', batch);
        }
      }
    );
  });
  ipcMain.handle('pcscan:cancel', () => pcScanner.cancelScan());

  ipcMain.handle('player:play', async (_ev, payload) => {
    const { videoPath, folderId, folderName, title, episodeLabel, thumbPath, duration, startSeconds } = payload;
    if (currentContext) {
      flushCurrentProgress(true);
    }

    isPlayerMode = true;
    if (hostWin && !hostWin.isDestroyed()) {
      hostWin.setBackgroundColor('#000000');
    }
    layoutVideoPane();

    const saved = store.getVideoProgress(videoPath);
    const settings = store.getSettings();

    let resumeAt = typeof startSeconds === 'number' ? startSeconds : (saved ? saved.position : 0);
    if (saved && saved.duration > 30 && resumeAt >= saved.duration - 8) {
      resumeAt = 0;
    }

    currentContext = {
      videoPath,
      folderId: folderId || (saved && saved.folderId) || '',
      folderName: folderName || (saved && saved.folderName) || '',
      title: title || path.basename(videoPath),
      episodeLabel: episodeLabel || '',
      thumbPath: thumbPath || (saved && saved.thumbPath) || null,
      duration: duration || (saved && saved.duration) || 0,
      externalSubPath: saved ? saved.externalSubPath : null
    };
    lastSavedAt = Date.now();

    if (!mpv) {
      return { ok: false, error: 'MPV engine not initialized' };
    }

    try {
      await mpv.loadFile(videoPath, {
        startSeconds: resumeAt,
        volume: typeof settings.volume === 'number' ? settings.volume : 100,
        mute: Boolean(settings.mute),
        aid: saved ? saved.aid : undefined,
        sid: saved ? saved.sid : undefined,
        defaultAudioLang: settings.defaultAudioLang || 'file',
        defaultSubLang: settings.defaultSubLang || 'file',
        dialogueNormalizer: Boolean(settings.dialogueNormalizer),
        externalSubPath: saved ? saved.externalSubPath : null,
        speed: payload.speed || 1,
        subScale: typeof settings.subScale === 'number' ? settings.subScale : 1.0,
        gamma: sessionGamma,
        loopFile: Boolean(payload.loopFile)
      });
    } catch (err) {
      logger.error('mpv', 'loadFile failed', err);
      return { ok: false, error: err && err.message ? err.message : 'Failed to load video' };
    }

    layoutVideoPane();
    applyRounding();
    return { ok: true, resumeAt };
  });

  ipcMain.handle('player:stop', async () => {
    flushCurrentProgress(true);
    currentContext = null;
    isPlayerMode = false;
    activeDrawerWidthDip = 0;
    sessionGamma = 0;
    if (isPipMode) {
      togglePipInternal();
    }
    if (hostWin && !hostWin.isDestroyed()) {
      if (hostWin.isFullScreen()) {
        hostWin.setFullScreen(false);
      }
      hostWin.setBackgroundColor('#0f0f0f');
    }
    layoutVideoPane();
    scanner.cancelPreviewWorker();
    if (mpv) {
      await mpv.setGamma(0).catch(() => {});
      await mpv.stop();
    }
    return buildLibrarySnapshot();
  });

  ipcMain.handle('player:set-drawer-width', (_ev, widthDip) => {
    activeDrawerWidthDip = Math.max(0, Number(widthDip) || 0);
    layoutVideoPane();
  });

  ipcMain.handle('player:toggle-pause', () => mpv && mpv.togglePause());
  ipcMain.handle('player:set-paused', (_ev, p) => mpv && mpv.setPaused(p));
  ipcMain.handle('player:seek-abs', (_ev, s) => mpv && mpv.seekAbsolute(s));
  ipcMain.handle('player:seek-rel', (_ev, d) => mpv && mpv.seekRelative(d));
  ipcMain.handle('player:set-volume', (_ev, v) => mpv && mpv.setVolume(v));
  ipcMain.handle('player:set-volume-transient', async (_ev, { volume, suppressPersist }) => {
    const nextSuppress = Boolean(suppressPersist);
    if (nextSuppress) {
      if (!suppressVolumePersist) {
        savedVolumeBeforeFade = mpv ? mpv.state.volume : store.getSettings().volume;
      }
      suppressVolumePersist = true;
      if (mpv && typeof volume === 'number') {
        await mpv.setVolume(volume).catch(() => {});
      }
    } else {
      if (mpv && typeof volume === 'number') {
        await mpv.setVolume(volume).catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 80));
      suppressVolumePersist = false;
      savedVolumeBeforeFade = null;
    }
  });
  ipcMain.handle('player:toggle-mute', () => mpv && mpv.toggleMute());
  ipcMain.handle('player:set-speed', (_ev, sp) => mpv && mpv.setSpeed(sp));
  ipcMain.handle('player:set-audio', (_ev, aid) => mpv && mpv.setAudioTrack(aid));
  ipcMain.handle('player:set-subtitle', (_ev, sid) => {
    if (currentContext && (sid === 'no' || sid === false)) {
      currentContext.externalSubPath = null;
    }
    return mpv && mpv.setSubtitleTrack(sid);
  });

  ipcMain.handle('player:load-subtitle-file', async () => {
    const res = await dialog.showOpenDialog(uiWin || hostWin, {
      title: 'Load Subtitle File',
      filters: [
        { name: 'Subtitle Files', extensions: ['srt', 'ass', 'ssa', 'vtt', 'sub'] },
        { name: 'All Files', extensions: ['*'] }
      ],
      properties: ['openFile']
    });
    if (res.canceled || !res.filePaths.length) return { canceled: true };
    const subPath = res.filePaths[0];
    if (currentContext) {
      currentContext.externalSubPath = subPath;
    }
    if (mpv) {
      try {
        await mpv.addExternalSubtitle(subPath);
        const tracks = await mpv.getProperty('track-list').catch(() => []);
        if (uiWin && !uiWin.isDestroyed()) {
          uiWin.webContents.send('mpv:tracks', tracks);
        }
      } catch (err) {
        logger.warn('mpv', 'addExternalSubtitle failed', err);
      }
    }
    flushCurrentProgress(true);
    return { canceled: false, subPath };
  });

  ipcMain.handle('player:set-sub-scale', (_ev, scale) => {
    const num = Math.max(0.4, Math.min(2.5, Math.round((Number(scale) || 1.0) * 100) / 100));
    scheduleSettingsWrite({ subScale: num });
    return mpv && mpv.setSubtitleScale(num);
  });

  ipcMain.handle('player:set-gamma', (_ev, val) => {
    const clamped = Math.max(0, Math.min(25, Math.round(Number(val) || 0)));
    sessionGamma = clamped;
    return mpv && mpv.setGamma(clamped);
  });

  ipcMain.handle('player:set-rotate', (_ev, deg) => mpv && mpv.setRotate(deg));

  ipcMain.handle('player:set-dialogue-normalizer', (_ev, enabled) => {
    const flag = Boolean(enabled);
    store.updateSettings({ dialogueNormalizer: flag });
    return mpv && mpv.setDialogueNormalizer(flag);
  });

  ipcMain.handle('player:set-ab-loop', (_ev, { a, b }) => mpv && mpv.setAbLoop(a, b));
  ipcMain.handle('player:set-loop-file', (_ev, enabled) => mpv && mpv.setLoopFile(Boolean(enabled)));

  ipcMain.handle('player:frame-step', () => mpv && mpv.frameStep());

  ipcMain.handle('app:open-profile', async () => {
    try {
      const parsed = new URL(appConfig.GITHUB_PROFILE_URL);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        await shell.openExternal(parsed.toString());
        return { ok: true, url: parsed.toString() };
      }
      return { ok: false };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle('app:get-version', () => app.getVersion());
  ipcMain.handle('app:get-log-path', () => logger.getLogPath() || '');
  ipcMain.handle('window:force-quit', () => {
    isQuitting = true;
    cleanupResources();
    app.quit();
  });

  ipcMain.handle('updater:check', () => updater.checkForUpdates(app.getVersion()));

  ipcMain.handle('updater:download', (_ev, { downloadUrl, assetName } = {}) => {
    return updater.downloadUpdate(downloadUrl, assetName, (progress) => {
      if (uiWin && !uiWin.isDestroyed()) {
        uiWin.webContents.send('updater:progress', progress);
      }
    });
  });

  ipcMain.handle('updater:run-installer', async (_ev, filePath) => {
    const res = await updater.runInstaller(filePath);
    if (res && res.ok) {
      setTimeout(() => app.quit(), 300);
    }
    return res;
  });

  ipcMain.handle('updater:open-release', async (_ev, url) => {
    if (updater.isAllowedGithubUrl(url)) {
      await shell.openExternal(url);
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('updater:open-all-releases', async () => {
    const url = updater.getAllReleasesUrl();
    if (updater.isAllowedGithubUrl(url)) {
      await shell.openExternal(url);
      return { ok: true, url };
    }
    return { ok: false };
  });

  ipcMain.handle('player:request-preview', (_ev, { videoPath, seconds, duration }) => {
    return scanner.requestPreviewFrame(videoPath, seconds, duration || 0);
  });

  ipcMain.handle('player:prewarm-previews', (_ev, { videoPath, duration }) => {
    scanner.prewarmPreviews(videoPath, duration || 0);
  });

  ipcMain.handle('player:cancel-previews', () => {
    scanner.cancelPreviewWorker();
  });

  ipcMain.handle('player:screenshot', async () => {
    if (!mpv || !currentContext) return { ok: false, error: 'No active video' };
    try {
      const picDir = path.join(app.getPath('pictures'), 'OTT Play Screenshots');
      fs.mkdirSync(picDir, { recursive: true });
      const base = (currentContext.title || 'OTT-Play').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const outPath = path.join(picDir, `${base}_${stamp}.png`);
      await mpv.takeScreenshot(outPath);
      return { ok: true, path: outPath };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Screenshot failed' };
    }
  });

  ipcMain.handle('player:set-screen-mode', (_ev, mode) => mpv && mpv.setScreenMode(mode));

  ipcMain.handle('settings:update', (_ev, partial) => store.updateSettings(partial));

  // Window controls
  ipcMain.handle('window:minimize', () => {
    if (hostWin) hostWin.minimize();
  });

  ipcMain.handle('window:toggle-maximize', () => {
    if (!hostWin) return;
    if (isPipMode) togglePipInternal();
    if (hostWin.isMaximized()) hostWin.unmaximize();
    else hostWin.maximize();
  });

  ipcMain.handle('window:close', () => {
    if (hostWin) hostWin.close();
  });

  ipcMain.handle('window:toggle-fullscreen', () => {
    if (!hostWin) return getWindowStatePayload();
    if (isPipMode) togglePipInternal();
    hostWin.setFullScreen(!hostWin.isFullScreen());
    return getWindowStatePayload();
  });

  ipcMain.handle('window:set-fullscreen', (_ev, flag) => {
    if (!hostWin) return getWindowStatePayload();
    if (flag && isPipMode) togglePipInternal();
    hostWin.setFullScreen(Boolean(flag));
    return getWindowStatePayload();
  });

  ipcMain.handle('window:toggle-pip', () => togglePipInternal());
  ipcMain.handle('window:get-state', () => getWindowStatePayload());

  // Lockstep dual-window dragging (hostWin + uiWin move together without drift or resize jitter)
  ipcMain.on('window:drag-start', () => {
    if (!hostWin || hostWin.isFullScreen()) return;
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

  ipcMain.on('window:drag-step', () => {
    if (!dragState || !hostWin) return;
    const cursor = screen.getCursorScreenPoint();
    const nx = Math.round(dragState.startWinX + (cursor.x - dragState.startCursorX));
    const ny = Math.round(dragState.startWinY + (cursor.y - dragState.startCursorY));
    hostWin.setBounds({
      x: nx,
      y: ny,
      width: dragState.width,
      height: dragState.height
    });
    if (uiWin && !uiWin.isDestroyed()) {
      uiWin.setBounds({
        x: nx + dragState.uiOffsetX,
        y: ny + dragState.uiOffsetY,
        width: dragState.uiWidth,
        height: dragState.uiHeight
      });
    }
    if (isPipMode) applyRounding();
  });

  ipcMain.on('window:drag-end', () => {
    dragState = null;
    if (isPipMode) {
      applyRounding();
      enforcePipTopmost();
    }
  });

  // PiP corner/edge resizing (aspect-ratio preserved)
  ipcMain.on('window:pip-resize-start', (_ev, edge) => {
    if (!isPipMode || !hostWin) return;
    const cursor = screen.getCursorScreenPoint();
    const bounds = hostWin.getBounds();
    pipResizeState = {
      edge: String(edge || 'se'),
      startCursorX: cursor.x,
      startCursorY: cursor.y,
      startBounds: { ...bounds },
      aspect: getNaturalAspectRatio()
    };
  });

  ipcMain.on('window:pip-resize-step', () => {
    if (!pipResizeState || !isPipMode || !hostWin) return;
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

    // Clamp while maintaining aspect ratio
    if (nextW < PIP_MIN_WIDTH) {
      nextW = PIP_MIN_WIDTH;
      nextH = Math.round(nextW / ar);
    }
    if (nextH < PIP_MIN_HEIGHT) {
      nextH = PIP_MIN_HEIGHT;
      nextW = Math.round(nextH * ar);
    }
    if (nextW > maxW) {
      nextW = maxW;
      nextH = Math.round(nextW / ar);
    }
    if (nextH > maxH) {
      nextH = maxH;
      nextW = Math.round(nextH * ar);
    }

    let nextX = sb.x;
    let nextY = sb.y;
    if (edge.includes('w')) {
      nextX = sb.x + (sb.width - nextW);
    }
    if (edge.includes('n')) {
      nextY = sb.y + (sb.height - nextH);
    }

    hostWin.setBounds({
      x: Math.round(nextX),
      y: Math.round(nextY),
      width: Math.round(nextW),
      height: Math.round(nextH)
    });
    syncOverlayBounds();
  });

  ipcMain.on('window:pip-resize-end', () => {
    pipResizeState = null;
    if (isPipMode) {
      syncOverlayBounds();
      enforcePipTopmost();
    }
  });
}

app.whenReady().then(() => {
  logger.init(app);
  registerIpc();
  createWindows();
});

app.on('before-quit', () => {
  cleanupResources();
});

app.on('window-all-closed', () => {
  cleanupResources();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

process.on('exit', () => {
  if (mpv) {
    mpv.dispose();
    mpv = null;
  }
});
