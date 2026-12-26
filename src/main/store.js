const Store = require('electron-store');

const store = new Store({
  name: 'ott-play-config',
  defaults: {
    folders: [],
    continueWatching: [],
    videoProgress: {},
    watchedMap: {},
    hiddenAllVideoFolders: [],
    mediaMeta: {},
    settings: {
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
      loopMode: 'off'
    },
    pcScanCache: {
      videos: [],
      lastScannedAt: null,
      minSizeMB: 1,
      selectedRoots: [],
      isFullScan: false
    }
  }
});

function getFolders() {
  return store.get('folders', []);
}

function setFolders(folders) {
  store.set('folders', folders);
}

function getSettings() {
  const saved = store.get('settings', {});
  // Migrate legacy subFontSize (28..72) -> subScale (0.5..2.0) and speed 1.2 -> 1.25 if needed
  let subScale = typeof saved.subScale === 'number' ? saved.subScale : 1.0;
  if (saved.subScale === undefined && typeof saved.subFontSize === 'number') {
    subScale = Math.max(0.5, Math.min(2.0, Math.round((saved.subFontSize / 48) * 20) / 20));
  }
  const migratedSpeed = saved.speed === 1.2 ? 1.25 : saved.speed;
  const out = {
    autoNext: true,
    autoNextDelay: 8,
    skipIntroSeconds: 85,
    defaultAudioLang: 'file',
    defaultSubLang: 'file',
    dialogueNormalizer: false,
    avViewMode: 'flat',
    volume: 100,
    mute: false,
    showRemainingTime: false,
    loopMode: 'off',
    ...saved,
    subScale
  };
  if (typeof migratedSpeed === 'number') {
    out.speed = migratedSpeed;
  }
  return out;
}

function updateSettings(partial) {
  const next = { ...getSettings(), ...partial };
  try {
    store.set('settings', next);
  } catch {}
  return next;
}

function getVideoProgressMap() {
  return store.get('videoProgress', {});
}

function getVideoProgress(videoPath) {
  const map = getVideoProgressMap();
  return map[videoPath] || null;
}

function saveVideoProgress(entry) {
  if (!entry || !entry.videoPath) return;

  const now = Date.now();
  const map = getVideoProgressMap();
  const existing = map[entry.videoPath] || {};
  const merged = {
    ...existing,
    ...entry,
    updatedAt: now
  };
  map[entry.videoPath] = merged;
  store.set('videoProgress', map);

  // Update Continue Watching list (keep up to 24 most recent)
  let cw = store.get('continueWatching', []);
  cw = cw.filter((item) => item.videoPath !== entry.videoPath);

  // Keep in Continue Watching if started (> 1s) or explicitly recorded
  const dur = merged.duration || 0;
  const pos = merged.position || 0;
  const finished = dur > 0 && pos >= dur - 5 && dur > 30;
  if (dur > 0 && pos / dur >= 0.90) {
    setWatched(entry.videoPath, true);
  }

  if (!finished && (pos >= 1 || existing.position >= 1)) {
    cw.unshift({
      videoPath: merged.videoPath,
      folderId: merged.folderId,
      folderName: merged.folderName,
      title: merged.title,
      episodeLabel: merged.episodeLabel || '',
      position: pos,
      duration: dur,
      volume: merged.volume,
      mute: merged.mute,
      aid: merged.aid,
      sid: merged.sid,
      externalSubPath: merged.externalSubPath || null,
      thumbPath: merged.thumbPath || null,
      updatedAt: now
    });
  }

  if (cw.length > 24) {
    cw = cw.slice(0, 24);
  }
  store.set('continueWatching', cw);
  return cw;
}

function getContinueWatching() {
  return store.get('continueWatching', []);
}

function removeContinueWatching(videoPath) {
  const cw = store.get('continueWatching', []).filter((i) => i.videoPath !== videoPath);
  store.set('continueWatching', cw);
  return cw;
}

function getMediaMeta(cacheKey) {
  const all = store.get('mediaMeta', {});
  return all[cacheKey] || null;
}

function setMediaMeta(cacheKey, meta) {
  const all = store.get('mediaMeta', {});
  all[cacheKey] = meta;
  store.set('mediaMeta', all);
}

function getPcScanCache() {
  return {
    videos: [],
    lastScannedAt: null,
    minSizeMB: 1,
    selectedRoots: [],
    isFullScan: false,
    ...store.get('pcScanCache', {})
  };
}

function setPcScanCache(cache) {
  store.set('pcScanCache', {
    ...getPcScanCache(),
    ...cache
  });
}

function getWatchedMap() {
  return store.get('watchedMap', {});
}

function setWatched(videoPath, watched) {
  if (!videoPath) return getWatchedMap();
  const map = { ...getWatchedMap() };
  if (watched) {
    map[videoPath] = true;
  } else {
    delete map[videoPath];
  }
  store.set('watchedMap', map);
  return map;
}

function getHiddenFolders() {
  return store.get('hiddenAllVideoFolders', []);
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
  store.set('hiddenAllVideoFolders', unique);
  return unique;
}

function hideFolder(folderPath) {
  if (!folderPath) return getHiddenFolders();
  return setHiddenFolders([...getHiddenFolders(), folderPath]);
}

function unhideFolder(folderPath) {
  if (!folderPath) return getHiddenFolders();
  const key = folderPath.replace(/[\\/]+$/, '').toLowerCase();
  return setHiddenFolders(getHiddenFolders().filter((p) => p.replace(/[\\/]+$/, '').toLowerCase() !== key));
}

function renameVideoReferences(oldPath, newPath, newRawName, newTitle) {
  const oldLower = oldPath.toLowerCase();

  // 1. pcScanCache
  const cache = getPcScanCache();
  if (Array.isArray(cache.videos)) {
    const nextVideos = cache.videos.map((v) => {
      if (v && v.path && v.path.toLowerCase() === oldLower) {
        return { ...v, path: newPath, rawName: newRawName, title: newTitle };
      }
      return v;
    });
    setPcScanCache({ ...cache, videos: nextVideos });
  }

  // 2. videoProgress
  const pMap = { ...getVideoProgressMap() };
  for (const k of Object.keys(pMap)) {
    if (k.toLowerCase() === oldLower) {
      const val = { ...pMap[k], videoPath: newPath, title: newTitle };
      delete pMap[k];
      pMap[newPath] = val;
    }
  }
  store.set('videoProgress', pMap);

  // 3. continueWatching
  const cw = getContinueWatching().map((item) => {
    if (item && item.videoPath && item.videoPath.toLowerCase() === oldLower) {
      return { ...item, videoPath: newPath, title: newTitle };
    }
    return item;
  });
  store.set('continueWatching', cw);

  // 4. watchedMap
  const wMap = { ...getWatchedMap() };
  for (const k of Object.keys(wMap)) {
    if (k.toLowerCase() === oldLower) {
      const val = wMap[k];
      delete wMap[k];
      wMap[newPath] = val;
    }
  }
  store.set('watchedMap', wMap);
}

function removeVideoReferences(filePaths) {
  const targets = new Set((filePaths || []).filter(Boolean).map((p) => p.toLowerCase()));
  if (targets.size === 0) return;

  const cache = getPcScanCache();
  if (Array.isArray(cache.videos)) {
    setPcScanCache({
      ...cache,
      videos: cache.videos.filter((v) => !v || !v.path || !targets.has(v.path.toLowerCase()))
    });
  }

  const pMap = { ...getVideoProgressMap() };
  for (const k of Object.keys(pMap)) {
    if (targets.has(k.toLowerCase())) delete pMap[k];
  }
  store.set('videoProgress', pMap);

  const cw = getContinueWatching().filter((item) => !item || !item.videoPath || !targets.has(item.videoPath.toLowerCase()));
  store.set('continueWatching', cw);

  const wMap = { ...getWatchedMap() };
  for (const k of Object.keys(wMap)) {
    if (targets.has(k.toLowerCase())) delete wMap[k];
  }
  store.set('watchedMap', wMap);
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
  store.set('videoProgress', pMap);

  const cw = getContinueWatching().map((item) => {
    const next = { ...item };
    delete next.aid;
    delete next.sid;
    next.externalSubPath = null;
    return next;
  });
  store.set('continueWatching', cw);
  return { clearedCount: count };
}

module.exports = {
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
  removeVideoReferences
};
