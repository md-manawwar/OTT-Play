const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { execFile } = require('child_process');
const { app } = require('electron');
const { VIDEO_EXTENSIONS } = require('./media-scanner');
const appConfig = require('./app-config');
const security = require('./security');
const store = require('./store');
const win32 = require('./win32-native');

const SKIP_DIRS = new Set([
  'windows',
  'windowsapps',
  'wpsystem',
  'wudownloadcache',
  'program files',
  'program files (x86)',
  'programdata',
  'programs',
  'packages',
  'microsoft',
  'crashdumps',
  'squirreltemp',
  'd3dscache',
  'code cache',
  'gpucache',
  'service worker',
  'web-accessible-resources',
  'extensions',
  'chromemcp',
  'bravesoftware',
  'opera software',
  'appdata',
  '$recycle.bin',
  'system volume information',
  'recovery',
  'perflogs',
  'msocache',
  'config.msi',
  'onedrivetemp',
  'deliveryoptimization',
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '.cache',
  '.npm',
  '.vscode',
  '.gemini',
  '.nuget',
  '.gradle',
  '.m2',
  '__pycache__',
  'venv',
  '.venv',
  'site-packages',
  'winsxs',
  'system32',
  'syswow64',
  'driverstore',
  'intel',
  'amd',
  'nvidia',
  'nvidia corporation'
]);

const SKIP_PATH_SUBSTRINGS = [
  '\\chrome\\user data',
  '\\edge\\user data',
  '\\brave-browser\\user data',
  '\\opera software\\',
  '\\mozilla\\firefox\\profiles',
  '\\web-accessible-resources',
  '\\chromemcp\\'
];

function isJunkVideoName(fileName) {
  return /^noopmp4(\.|$)/i.test(fileName || '');
}

// Guard against indexing TypeScript source files (.ts) as MPEG-TS videos (L17)
function looksLikeTypeScriptFile(fullPath, size) {
  if (path.extname(fullPath).toLowerCase() !== '.ts') return false;
  if (size > 2 * 1024 * 1024) return false; // Real MPEG-TS clips are usually larger
  try {
    const fd = fs.openSync(fullPath, 'r');
    const buf = Buffer.alloc(188);
    const n = fs.readSync(fd, buf, 0, 188, 0);
    fs.closeSync(fd);
    if (n === 0) return true;
    // MPEG-TS sync byte is 0x47 at byte 0
    if (buf[0] === 0x47) return false;
    // Check if text-like ASCII/UTF-8 code
    const sample = buf.slice(0, Math.min(n, 64)).toString('utf8');
    if (/\b(import|export|interface|type|const|let|function|class)\b/.test(sample)) return true;
  } catch {}
  return false;
}

function classifyAppData(filePath) {
  if (!filePath) return { isAppData: false, appDataZone: null };
  const lower = filePath.toLowerCase();
  const localRoot = (process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')).toLowerCase().replace(/[\\/]+$/, '') + '\\';
  const roamRoot = (process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')).toLowerCase().replace(/[\\/]+$/, '') + '\\';
  if (lower.startsWith(localRoot) || lower.includes('\\appdata\\local\\')) {
    return { isAppData: true, appDataZone: 'local' };
  }
  if (lower.startsWith(roamRoot) || lower.includes('\\appdata\\roaming\\')) {
    return { isAppData: true, appDataZone: 'roaming' };
  }
  return { isAppData: false, appDataZone: null };
}

let scanCancelToken = { canceled: false };
let isScanning = false;
let activeScanPromise = null;

function getFixedLocalDrivesAsync() {
  if (process.platform !== 'win32') return Promise.resolve(['/']);
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3").DeviceID'],
      { encoding: 'utf8', windowsHide: true, timeout: 4000 },
      (err, stdout) => {
        if (!err && stdout) {
          const drives = stdout
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter((s) => /^[A-Za-z]:$/.test(s))
            .map((s) => `${s.toUpperCase()}\\`)
            .filter((d) => {
              try { return fs.existsSync(d); } catch { return false; }
            });
          if (drives.length > 0) {
            resolve(drives);
            return;
          }
        }
        // Fallback: check SystemDrive + common local fixed drives without touching network drives
        const sysDrive = (process.env.SystemDrive || 'C:').toUpperCase() + '\\';
        const fallback = [];
        try {
          if (fs.existsSync(sysDrive)) fallback.push(sysDrive);
        } catch {}
        resolve(fallback);
      }
    );
  });
}

async function getDefaultScanRoots(includeAppData = false) {
  const roots = [];
  const home = os.homedir();

  const userDirs = [
    { label: 'Desktop', path: app.getPath('desktop') || path.join(home, 'Desktop'), group: 'user' },
    { label: 'Downloads', path: app.getPath('downloads') || path.join(home, 'Downloads'), group: 'user' },
    { label: 'Videos', path: app.getPath('videos') || path.join(home, 'Videos'), group: 'user' },
    { label: 'Documents', path: app.getPath('documents') || path.join(home, 'Documents'), group: 'user' }
  ];

  for (const d of userDirs) {
    try {
      if (d.path && fs.existsSync(d.path)) roots.push(d);
    } catch {}
  }

  // AppData is OFF by default behind a user settings toggle (H6)
  if (includeAppData) {
    const appDataDirs = [
      { label: 'AppData Local', path: process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), group: 'appdata' },
      { label: 'AppData Roaming', path: process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), group: 'appdata' }
    ];
    for (const d of appDataDirs) {
      try {
        if (d.path && fs.existsSync(d.path)) roots.push(d);
      } catch {}
    }
  }

  const drives = await getFixedLocalDrivesAsync();
  for (const drive of drives) {
    roots.push({ label: `Drive ${drive.slice(0, 2)}`, path: drive, group: 'drive' });
  }

  return roots;
}

async function getAutoScanRoots(includeAppData = false) {
  const all = await getDefaultScanRoots(includeAppData);
  const userPaths = all.filter((r) => r.group === 'user').map((r) => r.path);
  const appDataPaths = includeAppData ? all.filter((r) => r.group === 'appdata').map((r) => r.path) : [];
  const sysDrive = (process.env.SystemDrive || 'C:').toUpperCase() + '\\';
  const dataDrives = all.filter((r) => r.group === 'drive' && r.path.toUpperCase() !== sysDrive).map((r) => r.path);
  const systemDrives = all.filter((r) => r.group === 'drive' && r.path.toUpperCase() === sysDrive).map((r) => r.path);
  return [...userPaths, ...dataDrives, ...appDataPaths, ...systemDrives];
}

async function pruneMissingFromCacheAsync() {
  const cache = store.getPcScanCache();
  if (!cache || !Array.isArray(cache.videos) || cache.videos.length === 0) return cache;
  let dirty = false;
  const kept = [];
  const ud = app.getPath('userData');
  let i = 0;
  for (const v of cache.videos) {
    i++;
    if (i % 100 === 0) await yieldTick();
    try {
      if (!v || !v.path || !fs.existsSync(v.path)) { dirty = true; continue; }
      if (isJunkVideoName(v.rawName || path.basename(v.path))) { dirty = true; continue; }
      const lower = v.path.toLowerCase();
      if (SKIP_PATH_SUBSTRINGS.some((sub) => lower.includes(sub))) { dirty = true; continue; }
      if (win32.isHiddenOrSystem(v.path)) { dirty = true; continue; }
      const ad = classifyAppData(v.path);
      const validThumb = v.thumbPath && security.isAllowedThumbPath(v.thumbPath, ud) && fs.existsSync(v.thumbPath)
        ? v.thumbPath
        : null;
      if (v.isAppData !== ad.isAppData || v.appDataZone !== ad.appDataZone || v.thumbPath !== validThumb) {
        dirty = true;
        kept.push({ ...v, ...ad, thumbPath: validThumb });
      } else {
        kept.push(v);
      }
    } catch {
      dirty = true;
    }
  }
  if (dirty) {
    const next = { ...cache, videos: kept };
    store.setPcScanCache(next);
    return next;
  }
  return cache;
}

function makeCacheKey(filePath, stat) {
  const raw = `${filePath}|${stat.size}|${Math.floor(stat.mtimeMs)}`;
  return crypto.createHash('sha1').update(raw).digest('hex');
}

function shouldSkipDir(dirName, fullPath = '') {
  if (!dirName) return true;
  if (dirName.startsWith('.') || dirName.startsWith('$')) return true;
  if (SKIP_DIRS.has(dirName.toLowerCase())) return true;
  if (fullPath) {
    const lower = fullPath.toLowerCase();
    for (const sub of SKIP_PATH_SUBSTRINGS) {
      if (lower.includes(sub)) return true;
    }
    if (win32.isHiddenOrSystem(fullPath)) return true;
  }
  return false;
}

function yieldTick() {
  return new Promise((resolve) => setImmediate(resolve));
}

function cancelScan() {
  scanCancelToken.canceled = true;
  return { canceled: true };
}

function getIsScanning() {
  return isScanning;
}

async function startScan({ roots = [], minSizeMB = 1, isFullScan = false, allowConfirmedSystem = false } = {}, onProgress, onBatch) {
  // Strictly wait for any prior active scan to finish before starting a new one (M25)
  if (isScanning && activeScanPromise) {
    cancelScan();
    try {
      await activeScanPromise;
    } catch {}
  }

  const rootCheck = security.validateScanRootList(roots, Boolean(allowConfirmedSystem));
  if (!rootCheck.ok) {
    return {
      canceled: false,
      error: rootCheck.rejected.length > 0 ? rootCheck.rejected[0].reason : 'No valid scan folders selected.',
      rejected: rootCheck.rejected,
      videos: [],
      lastScannedAt: null,
      minSizeMB: Number(minSizeMB) || 0,
      selectedRoots: [],
      isFullScan: false,
      truncated: false,
      hiddenCheckFailed: win32.hasNativeLoadFailed()
    };
  }

  const token = { canceled: false };
  scanCancelToken = token;
  isScanning = true;

  const run = async () => {
    const minBytes = Math.max(0, security.clampNumber(minSizeMB, 0, 5000, 1)) * 1024 * 1024;
    const seenFiles = new Set();
    const seenDirs = new Set();
    const seenRealDirs = new Set();
    const rootRealPaths = [];
    const results = [];
    const ud = app.getPath('userData');
    let pendingBatch = [];
    let scannedDirs = 0;
    let truncated = false;
    let lastEmitAt = 0;
    let lastBatchAt = 0;

    const safeCall = (fn, arg) => {
      if (typeof fn !== 'function') return;
      try { fn(arg); } catch {}
    };

    const emitBatch = (force = false) => {
      if (pendingBatch.length === 0) return;
      const now = Date.now();
      if (!force && now - lastBatchAt < 480 && pendingBatch.length < 30) return;
      lastBatchAt = now;
      const chunk = pendingBatch;
      pendingBatch = [];
      safeCall(onBatch, chunk);
    };

    const emitProgress = (currentDir, done = false) => {
      const now = Date.now();
      if (!done && now - lastEmitAt < 140) return;
      lastEmitAt = now;
      safeCall(onProgress, {
        scannedDirs,
        foundCount: results.length,
        currentDir,
        done,
        canceled: token.canceled,
        isFullScan,
        truncated,
        hiddenCheckFailed: win32.hasNativeLoadFailed()
      });
    };

    const queue = [];
    for (const norm of rootCheck.roots) {
      try {
        const key = norm.toLowerCase();
        if (!seenDirs.has(key)) {
          seenDirs.add(key);
          const real = await fsp.realpath(norm);
          rootRealPaths.push(real);
          queue.push({ dir: norm, depth: 0, rootReal: real });
        }
      } catch {}
    }

    let qIdx = 0; // O(1) index pointer instead of O(n) queue.shift()! (M26)
    try {
      let sinceYield = 0;
      while (qIdx < queue.length && !token.canceled) {
        if (results.length >= appConfig.MAX_SCAN_RESULTS) {
          truncated = true;
          break;
        }
        const { dir, depth, rootReal } = queue[qIdx++];
        if (depth > appConfig.MAX_SCAN_DEPTH) continue;

        let realDir;
        try {
          realDir = await fsp.realpath(dir);
          // Prevent junctions/symlinks from escaping the authorized scan root (M28)
          if (!security.isPathInsideDir(realDir, rootReal, false)) continue;
          const realKey = realDir.toLowerCase();
          if (seenRealDirs.has(realKey)) continue;
          seenRealDirs.add(realKey);
        } catch {
          continue;
        }

        scannedDirs++;
        emitProgress(dir, false);
        emitBatch(false);

        let entries;
        try {
          entries = await fsp.readdir(dir, { withFileTypes: true });
        } catch {
          continue;
        }

        for (const entry of entries) {
          if (token.canceled) break;
          if (results.length >= appConfig.MAX_SCAN_RESULTS) {
            truncated = true;
            break;
          }
          const name = entry.name;
          const fullPath = path.join(dir, name);

          if (entry.isDirectory()) {
            if (depth + 1 > appConfig.MAX_SCAN_DEPTH) continue;
            if (shouldSkipDir(name, fullPath)) continue;
            const dKey = fullPath.toLowerCase();
            if (!seenDirs.has(dKey)) {
              seenDirs.add(dKey);
              queue.push({ dir: fullPath, depth: depth + 1, rootReal });
            }
          } else if (entry.isFile()) {
            if (name.startsWith('.') || isJunkVideoName(name)) continue;
            const ext = path.extname(name).toLowerCase();
            if (!VIDEO_EXTENSIONS.has(ext)) continue;
            if (win32.isHiddenOrSystem(fullPath)) continue;

            const fKey = fullPath.toLowerCase();
            if (seenFiles.has(fKey)) continue;

            let stat;
            try {
              stat = await fsp.stat(fullPath);
            } catch {
              continue;
            }
            if (!stat.isFile() || stat.size < minBytes) continue;
            if (looksLikeTypeScriptFile(fullPath, stat.size)) continue;

            seenFiles.add(fKey);
            const cacheKey = makeCacheKey(fullPath, stat);
            const cachedMeta = store.getMediaMeta(cacheKey);
            const candidateThumb = cachedMeta && cachedMeta.thumbPath;
            const thumbPath = candidateThumb && security.isAllowedThumbPath(candidateThumb, ud) && fs.existsSync(candidateThumb)
              ? candidateThumb
              : null;
            const baseName = path.basename(fullPath, ext);
            const cleanTitle = baseName.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim() || baseName;

            const ad = classifyAppData(fullPath);
            const item = {
              path: fullPath,
              dirPath: path.dirname(fullPath),
              parentName: path.basename(path.dirname(fullPath)) || path.dirname(fullPath),
              rawName: name,
              title: cleanTitle,
              size: stat.size,
              mtimeMs: stat.mtimeMs,
              cacheKey,
              duration: cachedMeta ? cachedMeta.duration || 0 : 0,
              thumbPath,
              source: 'scan',
              isAppData: ad.isAppData,
              appDataZone: ad.appDataZone
            };
            results.push(item);
            pendingBatch.push(item);
          }
        }

        sinceYield++;
        if (sinceYield >= 12) {
          sinceYield = 0;
          await yieldTick();
        }
      }
    } finally {
      emitBatch(true);
      try { emitProgress('', true); } catch {}
    }

    const prev = store.getPcScanCache();
    const payload = {
      videos: results,
      lastScannedAt: token.canceled ? (prev.lastScannedAt || Date.now()) : Date.now(),
      minSizeMB: Number(minSizeMB) || 0,
      selectedRoots: rootCheck.roots,
      isFullScan: Boolean(isFullScan && !token.canceled),
      partial: Boolean(token.canceled || truncated),
      truncated,
      manualScanAt: !isFullScan && !token.canceled ? Date.now() : (prev.manualScanAt || null)
    };
    // Only overwrite cache on completed scans (M27)
    if (!token.canceled) {
      store.setPcScanCache(payload);
    }

    return {
      canceled: token.canceled,
      rejected: rootCheck.rejected,
      hiddenCheckFailed: win32.hasNativeLoadFailed(),
      ...payload
    };
  };

  try {
    activeScanPromise = run();
    return await activeScanPromise;
  } finally {
    if (scanCancelToken === token) {
      isScanning = false;
      activeScanPromise = null;
    }
  }
}

async function startAutoScan(onProgress, onBatch) {
  const settings = store.getSettings();
  const includeAppData = Boolean(settings.includeAppData);
  const roots = await getAutoScanRoots(includeAppData);
  return startScan({ roots, minSizeMB: 1, isFullScan: true }, onProgress, onBatch);
}

module.exports = {
  getDefaultScanRoots,
  getAutoScanRoots,
  pruneMissingFromCache: pruneMissingFromCacheAsync,
  startScan,
  startAutoScan,
  cancelScan,
  getIsScanning
};
