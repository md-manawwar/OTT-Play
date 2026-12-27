const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const security = require('./security');

const SCHEMA_VERSION = 2;
const MAX_PROGRESS_ENTRIES = 1500;
const MAX_WATCHED_ENTRIES = 3000;
const MAX_META_ENTRIES = 4000;
const MAX_CW_ITEMS = 24;
const MAX_SCAN_CACHE_ITEMS = 20000;

const DEFAULT_SETTINGS = {
  autoNext: true,
  autoNextDelay: 8,
  skipIntroSeconds: 85,
  defaultAudioLang: 'file',
  defaultSubLang: 'file',
  dialogueNormalizer: false,
  avViewMode: 'flat',
  volume: 100,
  mute: false,
  subScale: 1.0,
  showRemainingTime: false,
  loopMode: 'off',
  scanConsentGiven: false,
  includeAppData: false,
  avSort: 'newest',
  avMinSize10MB: true
};

const DEFAULT_DATA = {
  schemaVersion: SCHEMA_VERSION,
  folders: [],
  continueWatching: [],
  videoProgress: {},
  watchedMap: {},
  hiddenAllVideoFolders: [],
  mediaMeta: {},
  settings: { ...DEFAULT_SETTINGS },
  pcScanCache: {
    videos: [],
    lastScannedAt: null,
    minSizeMB: 1,
    selectedRoots: [],
    isFullScan: false,
    partial: false,
    truncated: false,
    manualScanAt: null
  }
};

// Lightweight atomic JSON store with .bak recovery, schema sanitization & write coalescing.
// Works seamlessly under both Electron 35 (Phase 1) and Electron 45 + electron-store v12 (Phase 2).
class SafeJsonStore {
  constructor(options = {}) {
    this.name = options.name || 'ott-play-config';
    this.cwd = options.cwd || '';
    this.filePath = '';
    this.bakPath = '';
    this.data = cloneDefaults();
    this.writeTimer = null;
    this.dirty = false;
    this.lastWriteError = null;
    this.recoveredFromBackup = false;
    this.initialized = false;
  }

  init(configDir, force = false) {
    const targetDir = configDir || this.cwd || resolveDefaultConfigDir();
    const targetFile = path.join(targetDir, `${this.name}.json`);
    if (!force && this.initialized && this.filePath === targetFile) return;
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    this.cwd = targetDir;
    this.filePath = targetFile;
    this.bakPath = `${this.filePath}.bak`;
    this.recoveredFromBackup = false;
    try {
      fs.mkdirSync(targetDir, { recursive: true });
    } catch {}
    this._loadWithRecovery();
    this.initialized = true;
  }

  _loadWithRecovery() {
    const primary = tryReadJson(this.filePath);
    if (primary.ok) {
      this.data = sanitizeFullStore(primary.value);
      this._ensureBackupSync();
      return;
    }

    // Corrupt primary JSON — try .bak backup cleanly without crashing startup! (M32 / HIGH)
    if (fs.existsSync(this.filePath)) {
      const corruptCopy = `${this.filePath}.corrupt-${Date.now()}`;
      try { fs.copyFileSync(this.filePath, corruptCopy); } catch {}
    }

    const backup = tryReadJson(this.bakPath);
    if (backup.ok) {
      this.data = sanitizeFullStore(backup.value);
      this.recoveredFromBackup = true;
      this.flushSync();
      return;
    }

    // Fall back to clean defaults
    this.data = cloneDefaults();
    this.recoveredFromBackup = fs.existsSync(this.filePath);
    this.flushSync();
  }

  _ensureBackupSync() {
    try {
      if (fs.existsSync(this.filePath) && !fs.existsSync(this.bakPath)) {
        fs.copyFileSync(this.filePath, this.bakPath);
      }
    } catch {}
  }

  get(key, fallback) {
    this._autoInitIfNeeded();
    if (security.DANGEROUS_KEYS.has(key)) return fallback;
    const v = Object.prototype.hasOwnProperty.call(this.data, key) ? this.data[key] : undefined;
    return v === undefined ? fallback : v;
  }

  set(key, value, immediate = false) {
    this._autoInitIfNeeded();
    if (security.DANGEROUS_KEYS.has(key)) return false;
    this.data[key] = value;
    this.dirty = true;
    if (immediate) return this.flushSync();
    this._scheduleFlush();
    return true;
  }

  batchSet(updates, immediate = false) {
    this._autoInitIfNeeded();
    if (!updates || typeof updates !== 'object') return false;
    for (const key of Object.keys(updates)) {
      if (!security.DANGEROUS_KEYS.has(key)) {
        this.data[key] = updates[key];
      }
    }
    this.dirty = true;
    if (immediate) return this.flushSync();
    this._scheduleFlush();
    return true;
  }

  _autoInitIfNeeded() {
    if (!this.initialized) {
      this.init();
    }
  }

  _scheduleFlush() {
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.flushSync();
    }, 350);
  }

  flushSync() {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    if (!this.filePath) return false;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      // Save previous valid copy as .bak before atomic swap
      if (fs.existsSync(this.filePath)) {
        try { fs.copyFileSync(this.filePath, this.bakPath); } catch {}
      }
      const tmp = `${this.filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      const json = JSON.stringify(this.data, null, 2);
      fs.writeFileSync(tmp, json, 'utf8');
      fs.renameSync(tmp, this.filePath);
      this.dirty = false;
      this.lastWriteError = null;
      return true;
    } catch (err) {
      this.lastWriteError = err;
      return false;
    }
  }
}

function resolveDefaultConfigDir() {
  try {
    const el = require('electron');
    if (el && el.app && typeof el.app.getPath === 'function') {
      return el.app.getPath('userData');
    }
  } catch {}
  return path.join(process.env.APPDATA || process.cwd(), 'ott-play');
}

function tryReadJson(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return { ok: false };
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false };
    return { ok: true, value: parsed };
  } catch {
    return { ok: false };
  }
}

function cloneDefaults() {
  return {
    schemaVersion: SCHEMA_VERSION,
    folders: [],
    continueWatching: [],
    videoProgress: {},
    watchedMap: {},
    hiddenAllVideoFolders: [],
    mediaMeta: {},
    settings: { ...DEFAULT_SETTINGS },
    pcScanCache: { ...DEFAULT_DATA.pcScanCache, videos: [], selectedRoots: [] }
  };
}

function sanitizeSettings(raw) {
  const base = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const clean = security.sanitizeSettingsPatch(raw);
  // Migrate legacy subFontSize -> subScale if subScale wasn't set
  if (raw.subScale === undefined && typeof raw.subFontSize === 'number' && Number.isFinite(raw.subFontSize)) {
    clean.subScale = Math.max(0.5, Math.min(2.0, Math.round((raw.subFontSize / 48) * 20) / 20));
  }
  return { ...base, ...clean };
}

function sanitizeObjectMap(raw, maxEntries) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const keys = Object.keys(raw).filter((k) => !security.DANGEROUS_KEYS.has(k));
  const slice = keys.length > maxEntries ? keys.slice(keys.length - maxEntries) : keys;
  for (const k of slice) {
    out[k] = raw[k];
  }
  return out;
}

function sanitizeFolders(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const f of raw) {
    if (!f || typeof f !== 'object' || typeof f.path !== 'string' || !f.path.trim()) continue;
    const key = f.path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: typeof f.id === 'string' && f.id ? f.id : crypto.randomUUID(),
      path: f.path,
      name: typeof f.name === 'string' && f.name ? f.name : path.basename(f.path) || f.path,
      addedAt: Number.isFinite(Number(f.addedAt)) ? Number(f.addedAt) : Date.now()
    });
  }
  return out;
}

function sanitizeContinueWatching(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((i) => i && typeof i === 'object' && typeof i.videoPath === 'string' && i.videoPath.trim())
    .slice(0, MAX_CW_ITEMS)
    .map((i) => ({
      ...i,
      position: security.clampNumber(i.position, 0, 86400 * 7, 0),
      duration: security.clampNumber(i.duration, 0, 86400 * 7, 0),
      volume: typeof i.volume === 'number' ? Math.round(security.clampNumber(i.volume, 0, 200, 100)) : 100
    }));
}

function sanitizeFullStore(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return cloneDefaults();
  const cache = raw.pcScanCache && typeof raw.pcScanCache === 'object' && !Array.isArray(raw.pcScanCache)
    ? raw.pcScanCache
    : {};
  return {
    schemaVersion: SCHEMA_VERSION,
    folders: sanitizeFolders(raw.folders),
    continueWatching: sanitizeContinueWatching(raw.continueWatching),
    videoProgress: sanitizeObjectMap(raw.videoProgress, MAX_PROGRESS_ENTRIES),
    watchedMap: sanitizeObjectMap(raw.watchedMap, MAX_WATCHED_ENTRIES),
    hiddenAllVideoFolders: Array.isArray(raw.hiddenAllVideoFolders)
      ? raw.hiddenAllVideoFolders.filter((p) => typeof p === 'string' && p.trim())
      : [],
    mediaMeta: sanitizeObjectMap(raw.mediaMeta, MAX_META_ENTRIES),
    settings: sanitizeSettings(raw.settings),
    pcScanCache: {
      videos: Array.isArray(cache.videos)
        ? cache.videos.filter((v) => v && typeof v === 'object' && typeof v.path === 'string').slice(0, MAX_SCAN_CACHE_ITEMS)
        : [],
      lastScannedAt: Number.isFinite(Number(cache.lastScannedAt)) ? Number(cache.lastScannedAt) : null,
      minSizeMB: security.clampNumber(cache.minSizeMB, 0, 5000, 1),
      selectedRoots: Array.isArray(cache.selectedRoots)
        ? cache.selectedRoots.filter((p) => typeof p === 'string' && p.trim())
        : [],
      isFullScan: Boolean(cache.isFullScan),
      partial: Boolean(cache.partial),
      truncated: Boolean(cache.truncated),
      manualScanAt: Number.isFinite(Number(cache.manualScanAt)) ? Number(cache.manualScanAt) : null
    }
  };
}

const store = new SafeJsonStore({ name: 'ott-play-config' });

function init(configDir, force = false) {
  store.init(configDir, force);
  return { recoveredFromBackup: store.recoveredFromBackup };
}

function flush() {
  return store.flushSync();
}

function getLastError() {
  return store.lastWriteError;
}

function getFolders() {
  return sanitizeFolders(store.get('folders', []));
}

function setFolders(folders) {
  return store.set('folders', sanitizeFolders(folders), true);
}

function getSettings() {
  return sanitizeSettings(store.get('settings', {}));
}

function updateSettings(partial, immediate = false) {
  const clean = security.sanitizeSettingsPatch(partial);
  const next = { ...getSettings(), ...clean };
  const ok = store.set('settings', next, immediate);
  return ok ? next : { ...next, _writeError: true };
}

function getVideoProgressMap() {
  return sanitizeObjectMap(store.get('videoProgress', {}), MAX_PROGRESS_ENTRIES);
}

function getVideoProgress(videoPath) {
  if (typeof videoPath !== 'string' || !videoPath || security.DANGEROUS_KEYS.has(videoPath)) return null;
  const map = getVideoProgressMap();
  return Object.prototype.hasOwnProperty.call(map, videoPath) ? map[videoPath] : null;
}

function saveVideoProgress(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.videoPath !== 'string' || !entry.videoPath) {
    return getContinueWatching();
  }
  if (security.DANGEROUS_KEYS.has(entry.videoPath)) return getContinueWatching();

  const now = Date.now();
  const map = { ...getVideoProgressMap() };
  const existing = Object.prototype.hasOwnProperty.call(map, entry.videoPath) ? map[entry.videoPath] : {};
  const merged = {
    ...existing,
    ...entry,
    position: security.clampNumber(entry.position, 0, 86400 * 7, 0),
    duration: security.clampNumber(entry.duration, 0, 86400 * 7, 0),
    volume: typeof entry.volume === 'number' ? Math.round(security.clampNumber(entry.volume, 0, 200, 100)) : existing.volume,
    updatedAt: now
  };
  map[entry.videoPath] = merged;

  // Prune oldest if exceeding cap
  const keys = Object.keys(map);
  if (keys.length > MAX_PROGRESS_ENTRIES) {
    keys.sort((a, b) => ((map[a] && map[a].updatedAt) || 0) - ((map[b] && map[b].updatedAt) || 0));
    for (let i = 0; i < keys.length - MAX_PROGRESS_ENTRIES; i++) {
      delete map[keys[i]];
    }
  }

  let wMap = null;
  const dur = merged.duration || 0;
  const pos = merged.position || 0;
  const finished = dur > 0 && pos >= dur - 5 && dur > 30;
  if (dur > 0 && pos / dur >= 0.90) {
    wMap = { ...getWatchedMap() };
    wMap[entry.videoPath] = true;
  }

  let cw = getContinueWatching().filter((item) => item.videoPath !== entry.videoPath);
  if (!finished && (pos >= 1 || (existing && existing.position >= 1))) {
    cw.unshift({
      videoPath: merged.videoPath,
      folderId: merged.folderId || '',
      folderName: merged.folderName || '',
      title: merged.title || path.basename(merged.videoPath),
      episodeLabel: merged.episodeLabel || '',
      position: pos,
      duration: dur,
      volume: merged.volume,
      mute: Boolean(merged.mute),
      aid: merged.aid,
      sid: merged.sid,
      externalSubPath: merged.externalSubPath || null,
      thumbPath: merged.thumbPath || null,
      updatedAt: now
    });
  }
  if (cw.length > MAX_CW_ITEMS) cw = cw.slice(0, MAX_CW_ITEMS);

  // Single atomic multi-key batch write! (M31)
  const batch = { videoProgress: map, continueWatching: cw };
  if (wMap) batch.watchedMap = wMap;
  store.batchSet(batch, false);
  return cw;
}

function getContinueWatching() {
  return sanitizeContinueWatching(store.get('continueWatching', []));
}

function removeContinueWatching(videoPath) {
  const cw = getContinueWatching().filter((i) => i.videoPath !== videoPath);
  store.set('continueWatching', cw, true);
  return cw;
}

function getMediaMeta(cacheKey) {
  if (!security.isValidCacheKey(cacheKey)) return null;
  const all = sanitizeObjectMap(store.get('mediaMeta', {}), MAX_META_ENTRIES);
  return Object.prototype.hasOwnProperty.call(all, cacheKey) ? all[cacheKey] : null;
}

function setMediaMeta(cacheKey, meta) {
  if (!security.isValidCacheKey(cacheKey) || !meta || typeof meta !== 'object') return false;
  const all = { ...sanitizeObjectMap(store.get('mediaMeta', {}), MAX_META_ENTRIES) };
  all[cacheKey] = {
    thumbPath: typeof meta.thumbPath === 'string' ? meta.thumbPath : null,
    duration: security.clampNumber(meta.duration, 0, 86400 * 7, 0),
    updatedAt: Date.now()
  };
  const keys = Object.keys(all);
  if (keys.length > MAX_META_ENTRIES) {
    keys.sort((a, b) => ((all[a] && all[a].updatedAt) || 0) - ((all[b] && all[b].updatedAt) || 0));
    for (let i = 0; i < keys.length - MAX_META_ENTRIES; i++) delete all[keys[i]];
  }
  return store.set('mediaMeta', all, false);
}

function getPcScanCache() {
  const c = store.get('pcScanCache', DEFAULT_DATA.pcScanCache);
  return {
    videos: Array.isArray(c && c.videos) ? c.videos : [],
    lastScannedAt: c && Number.isFinite(Number(c.lastScannedAt)) ? Number(c.lastScannedAt) : null,
    minSizeMB: c ? security.clampNumber(c.minSizeMB, 0, 5000, 1) : 1,
    selectedRoots: Array.isArray(c && c.selectedRoots) ? c.selectedRoots : [],
    isFullScan: Boolean(c && c.isFullScan),
    partial: Boolean(c && c.partial),
    truncated: Boolean(c && c.truncated),
    manualScanAt: c && Number.isFinite(Number(c.manualScanAt)) ? Number(c.manualScanAt) : null
  };
}

function setPcScanCache(cache) {
  const next = { ...getPcScanCache(), ...(cache && typeof cache === 'object' ? cache : {}) };
  if (Array.isArray(next.videos) && next.videos.length > MAX_SCAN_CACHE_ITEMS) {
    next.videos = next.videos.slice(0, MAX_SCAN_CACHE_ITEMS);
    next.truncated = true;
  }
  return store.set('pcScanCache', next, true);
}

function getWatchedMap() {
  return sanitizeObjectMap(store.get('watchedMap', {}), MAX_WATCHED_ENTRIES);
}

function setWatched(videoPath, watched) {
  if (typeof videoPath !== 'string' || !videoPath || security.DANGEROUS_KEYS.has(videoPath)) {
    return getWatchedMap();
  }
  const map = { ...getWatchedMap() };
  if (watched) {
    map[videoPath] = true;
  } else {
    delete map[videoPath];
  }
  store.set('watchedMap', map, false);
  return map;
}

function getHiddenFolders() {
  const raw = store.get('hiddenAllVideoFolders', []);
  return Array.isArray(raw) ? raw.filter((p) => typeof p === 'string' && p.trim()) : [];
}

function setHiddenFolders(list) {
  const unique = [];
  const seen = new Set();
  for (const p of Array.isArray(list) ? list : []) {
    if (!p || typeof p !== 'string') continue;
    const norm = p.replace(/[\\/]+$/, '');
    const key = norm.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(norm);
    }
  }
  store.set('hiddenAllVideoFolders', unique, true);
  return unique;
}

function hideFolder(folderPath) {
  if (!folderPath || typeof folderPath !== 'string') return getHiddenFolders();
  return setHiddenFolders([...getHiddenFolders(), folderPath]);
}

function unhideFolder(folderPath) {
  if (!folderPath || typeof folderPath !== 'string') return getHiddenFolders();
  const key = folderPath.replace(/[\\/]+$/, '').toLowerCase();
  return setHiddenFolders(getHiddenFolders().filter((p) => p.replace(/[\\/]+$/, '').toLowerCase() !== key));
}

function renameVideoReferences(oldPath, newPath, newRawName, newTitle) {
  const oldLower = oldPath.toLowerCase();
  const newDir = path.dirname(newPath);
  const newParentName = path.basename(newDir) || newDir;
  let newCacheKey = null;
  try {
    const st = fs.statSync(newPath);
    newCacheKey = crypto.createHash('sha1').update(`${newPath}|${st.size}|${Math.floor(st.mtimeMs)}`).digest('hex');
  } catch {}

  const metaAll = { ...sanitizeObjectMap(store.get('mediaMeta', {}), MAX_META_ENTRIES) };

  const cache = getPcScanCache();
  const nextVideos = (cache.videos || []).map((v) => {
    if (v && v.path && v.path.toLowerCase() === oldLower) {
      if (v.cacheKey && metaAll[v.cacheKey]) {
        if (newCacheKey) metaAll[newCacheKey] = { ...metaAll[v.cacheKey], updatedAt: Date.now() };
        delete metaAll[v.cacheKey];
      }
      return {
        ...v,
        path: newPath,
        dirPath: newDir,
        parentName: newParentName,
        rawName: newRawName,
        title: newTitle,
        cacheKey: newCacheKey || v.cacheKey
      };
    }
    return v;
  });

  const pMap = { ...getVideoProgressMap() };
  for (const k of Object.keys(pMap)) {
    if (k.toLowerCase() === oldLower) {
      const val = { ...pMap[k], videoPath: newPath, title: newTitle };
      delete pMap[k];
      pMap[newPath] = val;
    }
  }

  const cw = getContinueWatching().map((item) => {
    if (item && item.videoPath && item.videoPath.toLowerCase() === oldLower) {
      return { ...item, videoPath: newPath, title: newTitle };
    }
    return item;
  });

  const wMap = { ...getWatchedMap() };
  for (const k of Object.keys(wMap)) {
    if (k.toLowerCase() === oldLower) {
      const val = wMap[k];
      delete wMap[k];
      wMap[newPath] = val;
    }
  }

  // Atomic multi-key batch update (M31)
  store.batchSet({
    pcScanCache: { ...cache, videos: nextVideos },
    videoProgress: pMap,
    continueWatching: cw,
    watchedMap: wMap,
    mediaMeta: metaAll
  }, true);
}

function removeVideoReferences(filePaths) {
  const targets = new Set((filePaths || []).filter((p) => typeof p === 'string').map((p) => p.toLowerCase()));
  if (targets.size === 0) return;

  const cache = getPcScanCache();
  const metaAll = { ...sanitizeObjectMap(store.get('mediaMeta', {}), MAX_META_ENTRIES) };
  const nextVideos = (cache.videos || []).filter((v) => {
    if (v && v.path && targets.has(v.path.toLowerCase())) {
      if (v.cacheKey) delete metaAll[v.cacheKey];
      return false;
    }
    return true;
  });

  const pMap = { ...getVideoProgressMap() };
  for (const k of Object.keys(pMap)) {
    if (targets.has(k.toLowerCase())) delete pMap[k];
  }

  const cw = getContinueWatching().filter((item) => !item || !item.videoPath || !targets.has(item.videoPath.toLowerCase()));

  const wMap = { ...getWatchedMap() };
  for (const k of Object.keys(wMap)) {
    if (targets.has(k.toLowerCase())) delete wMap[k];
  }

  store.batchSet({
    pcScanCache: { ...cache, videos: nextVideos },
    videoProgress: pMap,
    continueWatching: cw,
    watchedMap: wMap,
    mediaMeta: metaAll
  }, true);
}

function clearSavedTrackOverrides() {
  const pMap = { ...getVideoProgressMap() };
  let count = 0;
  for (const k of Object.keys(pMap)) {
    const entry = pMap[k];
    if (entry && (entry.aid !== undefined || entry.sid !== undefined || entry.externalSubPath)) {
      const next = { ...entry };
      delete next.aid;
      delete next.sid;
      next.externalSubPath = null;
      pMap[k] = next;
      count++;
    }
  }
  const cw = getContinueWatching().map((item) => {
    const next = { ...item };
    delete next.aid;
    delete next.sid;
    next.externalSubPath = null;
    return next;
  });
  store.batchSet({ videoProgress: pMap, continueWatching: cw }, true);
  return { clearedCount: count };
}

function pruneStaleEntries() {
  const pMap = { ...getVideoProgressMap() };
  let pruned = 0;
  for (const k of Object.keys(pMap)) {
    try {
      if (!fs.existsSync(k)) {
        delete pMap[k];
        pruned++;
      }
    } catch {
      delete pMap[k];
      pruned++;
    }
  }
  const wMap = { ...getWatchedMap() };
  for (const k of Object.keys(wMap)) {
    try {
      if (!fs.existsSync(k)) {
        delete wMap[k];
        pruned++;
      }
    } catch {
      delete wMap[k];
      pruned++;
    }
  }
  const cw = getContinueWatching().filter((item) => {
    try { return item.videoPath && fs.existsSync(item.videoPath); } catch { return false; }
  });
  if (pruned > 0 || cw.length !== getContinueWatching().length) {
    store.batchSet({ videoProgress: pMap, watchedMap: wMap, continueWatching: cw }, false);
  }
  return pruned;
}

module.exports = {
  init,
  flush,
  getLastError,
  getFolders,
  setFolders,
  getSettings,
  updateSettings,
  getVideoProgressMap,
  getVideoProgress,
  saveVideoProgress,
  getContinueWatching,
  removeContinueWatching,
  clearSavedTrackOverrides,
  getMediaMeta,
  setMediaMeta,
  getPcScanCache,
  setPcScanCache,
  getWatchedMap,
  setWatched,
  getHiddenFolders,
  setHiddenFolders,
  hideFolder,
  unhideFolder,
  renameVideoReferences,
  removeVideoReferences,
  pruneStaleEntries,
  // Exposed for unit testing sanitizers directly
  _sanitizeSettings: sanitizeSettings,
  _sanitizeFullStore: sanitizeFullStore,
  _SafeJsonStore: SafeJsonStore
};
