const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { app } = require('electron');
const { VIDEO_EXTENSIONS } = require('./media-scanner');
const store = require('./store');
const win32 = require('./win32-native');

const { execSync } = require('child_process');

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
  'cache',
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
  'temp',
  'tmp',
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

function getFixedLocalDrives() {
  if (process.platform !== 'win32') return ['/'];
  try {
    const out = execSync(
      'powershell.exe -NoProfile -NonInteractive -Command "(Get-CimInstance Win32_LogicalDisk -Filter \\"DriveType=3\\").DeviceID"',
      { encoding: 'utf8', windowsHide: true, timeout: 4000 }
    );
    const drives = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => /^[A-Za-z]:$/.test(s))
      .map((s) => `${s.toUpperCase()}\\`)
      .filter((d) => {
        try { return fs.existsSync(d); } catch { return false; }
      });
    if (drives.length > 0) return drives;
  } catch {}

  const fallback = [];
  for (let code = 67; code <= 90; code++) {
    const drive = `${String.fromCharCode(code)}:\\`;
    try {
      if (fs.existsSync(drive)) fallback.push(drive);
    } catch {}
  }
  return fallback;
}

function getDefaultScanRoots() {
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
      if (d.path && fs.existsSync(d.path)) {
        roots.push(d);
      }
    } catch {}
  }

  // Dedicated AppData\Local and AppData\Roaming roots: skip Hidden attribute check on the
  // parent AppData container itself, then strictly enforce FILE_ATTRIBUTE_HIDDEN/SYSTEM on all children!
  const appDataDirs = [
    { label: 'AppData Local', path: process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), group: 'appdata' },
    { label: 'AppData Roaming', path: process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), group: 'appdata' }
  ];
  for (const d of appDataDirs) {
    try {
      if (d.path && fs.existsSync(d.path)) {
        roots.push(d);
      }
    } catch {}
  }

  for (const drive of getFixedLocalDrives()) {
    roots.push({ label: `Drive ${drive.slice(0, 2)}`, path: drive, group: 'drive' });
  }

  return roots;
}

function getAutoScanRoots() {
  const all = getDefaultScanRoots();
  // Scan user folders first, then data drives (D:\, E:\...), then AppData\Local & Roaming, then system drive (C:\)
  const userPaths = all.filter((r) => r.group === 'user').map((r) => r.path);
  const appDataPaths = all.filter((r) => r.group === 'appdata').map((r) => r.path);
  const sysDrive = (process.env.SystemDrive || 'C:').toUpperCase() + '\\';
  const dataDrives = all.filter((r) => r.group === 'drive' && r.path.toUpperCase() !== sysDrive).map((r) => r.path);
  const systemDrives = all.filter((r) => r.group === 'drive' && r.path.toUpperCase() === sysDrive).map((r) => r.path);
  return [...userPaths, ...dataDrives, ...appDataPaths, ...systemDrives];
}

function pruneMissingFromCache() {
  const cache = store.getPcScanCache();
  if (!cache || !Array.isArray(cache.videos) || cache.videos.length === 0) return cache;
  let dirty = false;
  const kept = [];
  for (const v of cache.videos) {
    try {
      if (!v || !v.path || !fs.existsSync(v.path)) { dirty = true; continue; }
      if (isJunkVideoName(v.rawName || path.basename(v.path))) { dirty = true; continue; }
      const lower = v.path.toLowerCase();
      if (SKIP_PATH_SUBSTRINGS.some((sub) => lower.includes(sub))) { dirty = true; continue; }
      if (win32.isHiddenOrSystem(v.path)) { dirty = true; continue; }
      const ad = classifyAppData(v.path);
      if (v.isAppData !== ad.isAppData || v.appDataZone !== ad.appDataZone) {
        dirty = true;
        kept.push({ ...v, ...ad });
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
    // Strictly obey real Windows Hidden / System attributes on every child directory!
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

async function startScan({ roots = [], minSizeMB = 1, isFullScan = false } = {}, onProgress, onBatch) {
  if (isScanning) {
    cancelScan();
    const waitStart = Date.now();
    while (isScanning && Date.now() - waitStart < 600) {
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  const token = { canceled: false };
  scanCancelToken = token;
  isScanning = true;

  const minBytes = Math.max(0, Number(minSizeMB) || 0) * 1024 * 1024;
  const seenFiles = new Set();
  const seenDirs = new Set();
  const seenRealDirs = new Set();
  const results = [];
  let pendingBatch = [];
  let scannedDirs = 0;
  let lastEmitAt = 0;
  let lastBatchAt = 0;

  const emitBatch = (force = false) => {
    if (!onBatch || pendingBatch.length === 0) return;
    const now = Date.now();
    if (!force && now - lastBatchAt < 480 && pendingBatch.length < 30) return;
    lastBatchAt = now;
    const chunk = pendingBatch;
    pendingBatch = [];
    onBatch(chunk);
  };

  const emitProgress = (currentDir, done = false) => {
    const now = Date.now();
    if (!done && now - lastEmitAt < 140) return;
    lastEmitAt = now;
    if (onProgress) {
      onProgress({
        scannedDirs,
        foundCount: results.length,
        currentDir,
        done,
        canceled: token.canceled,
        isFullScan
      });
    }
  };

  try {
    const queue = [];
    for (const r of roots) {
      if (!r || typeof r !== 'string') continue;
      try {
        const norm = path.resolve(r);
        const key = norm.toLowerCase();
        if (!seenDirs.has(key) && fs.existsSync(norm)) {
          seenDirs.add(key);
          queue.push(norm);
        }
      } catch {}
    }

    let sinceYield = 0;
    while (queue.length > 0 && !token.canceled) {
      const dir = queue.shift();
      // Cycle / junction guard via realpath
      try {
        const real = (await fsp.realpath(dir)).toLowerCase();
        if (seenRealDirs.has(real)) continue;
        seenRealDirs.add(real);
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
        const name = entry.name;
        const fullPath = path.join(dir, name);

        if (entry.isDirectory()) {
          if (shouldSkipDir(name, fullPath)) continue;
          const dKey = fullPath.toLowerCase();
          if (!seenDirs.has(dKey)) {
            seenDirs.add(dKey);
            queue.push(fullPath);
          }
        } else if (entry.isFile()) {
          if (name.startsWith('.') || isJunkVideoName(name)) continue;
          const ext = path.extname(name).toLowerCase();
          if (!VIDEO_EXTENSIONS.has(ext)) continue;

          // Strictly skip truly Hidden / System files!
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

          seenFiles.add(fKey);
          const cacheKey = makeCacheKey(fullPath, stat);
          const cachedMeta = store.getMediaMeta(cacheKey);
          const thumbPath = cachedMeta && cachedMeta.thumbPath && fs.existsSync(cachedMeta.thumbPath)
            ? cachedMeta.thumbPath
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
    if (scanCancelToken === token) {
      isScanning = false;
    }
    emitProgress('', true);
  }

  const prev = store.getPcScanCache();
  const payload = {
    videos: results,
    lastScannedAt: token.canceled ? (prev.lastScannedAt || Date.now()) : Date.now(),
    minSizeMB: Number(minSizeMB) || 0,
    selectedRoots: roots,
    isFullScan: Boolean(isFullScan && !token.canceled),
    manualScanAt: !isFullScan && !token.canceled ? Date.now() : (prev.manualScanAt || null)
  };
  if (!token.canceled) {
    store.setPcScanCache(payload);
  } else if (results.length > 0 && !prev.isFullScan) {
    store.setPcScanCache(payload);
  }

  return {
    canceled: token.canceled,
    ...payload
  };
}

function startAutoScan(onProgress, onBatch) {
  const roots = getAutoScanRoots();
  // 1 MB floor skips tiny .ts TypeScript dev files & micro-clips while preserving 1-9 MB clips for "All sizes"
  return startScan({ roots, minSizeMB: 1, isFullScan: true }, onProgress, onBatch);
}

module.exports = {
  getDefaultScanRoots,
  getAutoScanRoots,
  pruneMissingFromCache,
  startScan,
  startAutoScan,
  cancelScan,
  getIsScanning
};
