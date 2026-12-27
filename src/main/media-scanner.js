const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app } = require('electron');
const store = require('./store');
const win32 = require('./win32-native');
const appConfig = require('./app-config');
const security = require('./security');

const VIDEO_EXTENSIONS = security.VIDEO_EXT_SET;
const MAX_THUMB_QUEUE = 400;
const MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_THUMB_CACHE_FILES = 3000;
const MAX_PREVIEW_CACHE_FILES = 1200;

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base'
});

function getMpvBinaryPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'bin', 'mpv.exe');
  }
  return path.join(__dirname, '../../resources/bin/mpv.exe');
}

function getThumbsDir() {
  const dir = path.join(app.getPath('userData'), 'thumbs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function makeCacheKey(filePath, stat) {
  const raw = `${filePath}|${stat.size}|${Math.floor(stat.mtimeMs)}`;
  return crypto.createHash('sha1').update(raw).digest('hex');
}

function parseEpisodeInfo(filePath, rootFolder) {
  const baseName = path.basename(filePath, path.extname(filePath));
  const relDir = path.relative(rootFolder, path.dirname(filePath));

  // Extract SxxExx or EPxx patterns for clean OTT badges
  let season = null;
  let episode = null;

  const seMatch = baseName.match(/\bS(\d{1,2})[\s._-]*E(\d{1,3})\b/i);
  if (seMatch) {
    season = parseInt(seMatch[1], 10);
    episode = parseInt(seMatch[2], 10);
  } else {
    // Avoid false positives like "Wall E 2" by requiring EP/Episode prefix or attached E## (no space) (L11)
    const epMatch = baseName.match(/\b(?:EP|Episode)[\s._-]*(\d{1,3})\b/i) || baseName.match(/\bE(\d{2,3})\b/i);
    if (epMatch) {
      episode = parseInt(epMatch[1], 10);
    }
    const dirSeason = relDir.match(/\b(?:Season|S)[\s._-]*(\d{1,2})\b/i);
    if (dirSeason) {
      season = parseInt(dirSeason[1], 10);
    }
  }

  let episodeLabel = '';
  if (season !== null && episode !== null) {
    episodeLabel = `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
  } else if (episode !== null) {
    episodeLabel = `EP${String(episode).padStart(2, '0')}`;
  }

  const cleanTitle = baseName
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    title: cleanTitle || baseName,
    rawName: path.basename(filePath),
    season,
    episode,
    episodeLabel,
    subFolder: relDir && relDir !== '.' ? relDir : ''
  };
}

async function collectVideosAsync(dir, rootDir, maxDepth = 5, maxFiles = appConfig.MAX_LIBRARY_FILES || 15000) {
  const out = [];
  const queueDirs = [{ dir, depth: 0 }];
  let qIdx = 0;
  let seen = 0;
  const userDataDir = app.getPath('userData');
  let truncated = false;

  while (qIdx < queueDirs.length) {
    const { dir: curDir, depth } = queueDirs[qIdx++];
    if (depth > maxDepth) continue;
    let entries;
    try {
      entries = await fs.promises.readdir(curDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (out.length >= maxFiles) {
        truncated = true;
        break;
      }
      if (++seen % 128 === 0) {
        await new Promise((r) => setImmediate(r));
      }
      const fullPath = path.join(curDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || entry.name === '$RECYCLE.BIN' || entry.name === 'System Volume Information') {
          continue;
        }
        if (win32.isHiddenOrSystem(fullPath)) continue;
        if (depth + 1 <= maxDepth) {
          queueDirs.push({ dir: fullPath, depth: depth + 1 });
        }
      } else if (entry.isFile()) {
        if (entry.name.startsWith('.') || win32.isHiddenOrSystem(fullPath)) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!VIDEO_EXTENSIONS.has(ext)) continue;
        try {
          const stat = await fs.promises.stat(fullPath);
          const cacheKey = makeCacheKey(fullPath, stat);
          const info = parseEpisodeInfo(fullPath, rootDir);
          const cachedMeta = store.getMediaMeta(cacheKey);
          const candidateThumb = cachedMeta && cachedMeta.thumbPath;
          let thumbPath = null;
          if (candidateThumb && security.isAllowedThumbPath(candidateThumb, userDataDir)) {
            try {
              await fs.promises.access(candidateThumb, fs.constants.R_OK);
              thumbPath = candidateThumb;
            } catch {}
          }
          out.push({
            path: fullPath,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            cacheKey,
            duration: cachedMeta ? cachedMeta.duration || 0 : 0,
            thumbPath,
            ...info
          });
        } catch {
          // Ignore unreadable file
        }
      }
    }
    if (truncated) break;
  }
  return { videos: out, truncated };
}

function collectVideosRecursive(dir, rootDir, depth = 0, maxDepth = 3, out = [], maxFiles = appConfig.MAX_LIBRARY_FILES || 15000) {
  if (depth > maxDepth || out.length >= maxFiles) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }

  for (const entry of entries) {
    if (out.length >= maxFiles) break;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || entry.name === '$RECYCLE.BIN' || entry.name === 'System Volume Information') {
        continue;
      }
      if (win32.isHiddenOrSystem(fullPath)) {
        continue;
      }
      collectVideosRecursive(fullPath, rootDir, depth + 1, maxDepth, out, maxFiles);
    } else if (entry.isFile()) {
      if (entry.name.startsWith('.') || win32.isHiddenOrSystem(fullPath)) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (VIDEO_EXTENSIONS.has(ext)) {
        try {
          const stat = fs.statSync(fullPath);
          const cacheKey = makeCacheKey(fullPath, stat);
          const info = parseEpisodeInfo(fullPath, rootDir);
          const cachedMeta = store.getMediaMeta(cacheKey);
          const candidateThumb = cachedMeta && cachedMeta.thumbPath;
          const thumbPath = candidateThumb && security.isAllowedThumbPath(candidateThumb, app.getPath('userData')) && fs.existsSync(candidateThumb)
            ? candidateThumb
            : null;
          out.push({
            path: fullPath,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            cacheKey,
            duration: cachedMeta ? cachedMeta.duration || 0 : 0,
            thumbPath,
            ...info
          });
        } catch {
          // Ignore unreadable file
        }
      }
    }
  }
  return out;
}

async function scanFolderAsync(folderRecord) {
  if (!folderRecord || !folderRecord.path) {
    return { ...folderRecord, exists: false, videos: [], count: 0, thumbPath: null };
  }
  try {
    await fs.promises.access(folderRecord.path, fs.constants.R_OK);
  } catch {
    return { ...folderRecord, exists: false, videos: [], count: 0, thumbPath: null };
  }

  const { videos, truncated } = await collectVideosAsync(folderRecord.path, folderRecord.path);
  videos.sort((a, b) => {
    const relA = path.relative(folderRecord.path, a.path);
    const relB = path.relative(folderRecord.path, b.path);
    return naturalCollator.compare(relA, relB);
  });

  const firstThumb = videos.length > 0 ? (videos.find((v) => v.thumbPath)?.thumbPath || null) : null;
  return {
    ...folderRecord,
    exists: true,
    videos,
    count: videos.length,
    truncated,
    isSeries: videos.some((v) => v.episode !== null || v.season !== null),
    thumbPath: firstThumb
  };
}

function scanFolder(folderRecord) {
  if (!folderRecord || !folderRecord.path || !fs.existsSync(folderRecord.path)) {
    return {
      ...folderRecord,
      exists: false,
      videos: [],
      count: 0,
      thumbPath: null
    };
  }

  const videos = collectVideosRecursive(folderRecord.path, folderRecord.path);

  // Natural sort across relative path (so Season 1/EP01..EP10 stays exact)
  videos.sort((a, b) => {
    const relA = path.relative(folderRecord.path, a.path);
    const relB = path.relative(folderRecord.path, b.path);
    return naturalCollator.compare(relA, relB);
  });

  const firstThumb = videos.length > 0 ? (videos.find((v) => v.thumbPath)?.thumbPath || null) : null;

  return {
    ...folderRecord,
    exists: true,
    videos,
    count: videos.length,
    isSeries: videos.some((v) => v.episode !== null || v.season !== null),
    thumbPath: firstThumb
  };
}

// Background Thumbnail & Duration Extraction Queue
const queue = [];
const queuedKeys = new Set();
let activeCount = 0;
const MAX_CONCURRENT = 2;
let onThumbReadyCallback = null;

function setOnThumbReady(cb) {
  onThumbReadyCallback = cb;
}

function enqueueExtraction(video, highPriority = false) {
  if (!video || !video.path || !security.isValidCacheKey(video.cacheKey)) return;
  if (video.thumbPath && video.duration > 0 && security.isAllowedThumbPath(video.thumbPath, app.getPath('userData')) && fs.existsSync(video.thumbPath)) return;
  if (queuedKeys.has(video.cacheKey)) return;
  if (queue.length >= MAX_THUMB_QUEUE) return;

  queuedKeys.add(video.cacheKey);
  if (highPriority) {
    queue.unshift(video);
  } else {
    queue.push(video);
  }
  drainQueue();
}

function cancelQueuedThumbsForPaths(pathsSet) {
  if (!pathsSet || pathsSet.size === 0) return;
  for (let i = queue.length - 1; i >= 0; i--) {
    const item = queue[i];
    if (item && pathsSet.has(String(item.path || '').toLowerCase())) {
      queuedKeys.delete(item.cacheKey);
      queue.splice(i, 1);
    }
  }
}

function clearThumbQueue() {
  queue.length = 0;
  queuedKeys.clear();
}

function pruneCacheDir(dirPath, maxFiles) {
  try {
    if (!fs.existsSync(dirPath)) return;
    const files = fs.readdirSync(dirPath)
      .filter((name) => name.endsWith('.jpg'))
      .map((name) => {
        const fp = path.join(dirPath, name);
        try {
          return { fp, mtimeMs: fs.statSync(fp).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    if (files.length <= maxFiles) return;
    files.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const removeCount = files.length - maxFiles;
    for (let i = 0; i < removeCount; i++) {
      try { fs.unlinkSync(files[i].fp); } catch {}
    }
  } catch {}
}

function parseDurationFromMpvOutput(text) {
  // Match custom OTT_DUR=1234.56 or status line "V: 00:05:12 / 00:51:32"
  const custom = text.match(/OTT_DUR=([\d.]+)/);
  if (custom) {
    const val = parseFloat(custom[1]);
    if (!Number.isNaN(val) && val > 0) return val;
  }
  const timeMatch = text.match(/\/\s*(\d{2}):(\d{2}):(\d{2})/);
  if (timeMatch) {
    const h = parseInt(timeMatch[1], 10);
    const m = parseInt(timeMatch[2], 10);
    const s = parseInt(timeMatch[3], 10);
    return h * 3600 + m * 60 + s;
  }
  return 0;
}

function runMpvExtract(videoPath, outDir, startArg) {
  return new Promise((resolve) => {
    const mpvBin = getMpvBinaryPath();
    if (!fs.existsSync(mpvBin)) {
      resolve({ ok: false, duration: 0 });
      return;
    }

    const check = security.isAllowedLocalMediaPath(videoPath, VIDEO_EXTENSIONS);
    if (!check.ok) {
      resolve({ ok: false, duration: 0 });
      return;
    }

    const args = [
      '--no-config',
      '--load-scripts=no',
      '--no-audio',
      '--no-sub',
      '--frames=1',
      `--start=${startArg}`,
      '--vo=image',
      '--vo-image-format=jpg',
      '--vo-image-jpeg-quality=82',
      `--vo-image-outdir=${outDir}`,
      '--vf=scale=480:-2',
      '--term-playing-msg=OTT_DUR=${=duration}',
      '--ytdl=no',
      '--',
      check.resolved
    ];

    const proc = spawn(mpvBin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const duration = parseDurationFromMpvOutput(stdout + '\n' + stderr);
      const frameFile = path.join(outDir, '00000001.jpg');
      resolve({ ok: fs.existsSync(frameFile), frameFile, duration });
    };
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch {}
      finish();
    }, 15000);

    proc.stdout.on('data', (d) => {
      stdout = (stdout + d.toString()).slice(-MAX_OUTPUT_BYTES);
    });
    proc.stderr.on('data', (d) => {
      stderr = (stderr + d.toString()).slice(-MAX_OUTPUT_BYTES);
    });

    proc.on('close', finish);
    proc.on('error', finish);
  });
}

async function processItem(video) {
  // Strict SHA-1 hex validation prevents path traversal & arbitrary rmSync! (C4)
  if (!video || !security.isValidCacheKey(video.cacheKey)) {
    return;
  }
  const thumbsDir = getThumbsDir();
  const finalThumb = path.resolve(thumbsDir, `${video.cacheKey}.jpg`);
  const tempDir = path.resolve(thumbsDir, `tmp_${video.cacheKey}`);
  if (!security.isPathInsideDir(finalThumb, thumbsDir, false) || !security.isPathInsideDir(tempDir, thumbsDir, false)) {
    queuedKeys.delete(video.cacheKey);
    return;
  }

  try {
    fs.mkdirSync(tempDir, { recursive: true });
    let res = await runMpvExtract(video.path, tempDir, '12%');
    if (!res.ok) {
      res = await runMpvExtract(video.path, tempDir, '0');
    }

    let thumbPath = fs.existsSync(finalThumb) ? finalThumb : null;
    if (res.ok && res.frameFile && security.isPathInsideDir(res.frameFile, tempDir, false) && fs.existsSync(res.frameFile)) {
      fs.renameSync(res.frameFile, finalThumb);
      thumbPath = finalThumb;
    }

    const prevMeta = store.getMediaMeta(video.cacheKey) || {};
    const meta = {
      thumbPath: thumbPath || prevMeta.thumbPath || null,
      duration: res.duration || prevMeta.duration || 0
    };
    store.setMediaMeta(video.cacheKey, meta);

    if (onThumbReadyCallback && (meta.thumbPath || meta.duration)) {
      onThumbReadyCallback({
        videoPath: video.path,
        cacheKey: video.cacheKey,
        thumbPath: meta.thumbPath,
        duration: meta.duration
      });
    }
  } catch {
    // Ignore extraction failure
  } finally {
    try {
      if (security.isPathInsideDir(tempDir, thumbsDir, false)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    } catch {}
    queuedKeys.delete(video.cacheKey);
  }
}

function drainQueue() {
  while (activeCount < MAX_CONCURRENT && queue.length > 0) {
    const item = queue.shift();
    activeCount++;
    processItem(item).finally(() => {
      activeCount--;
      drainQueue();
    });
  }
}

function queueFolderThumbnails(scannedFolder) {
  if (!scannedFolder || !scannedFolder.videos || scannedFolder.videos.length === 0) return;
  scannedFolder.videos.forEach((v, idx) => {
    if (!v.thumbPath || !v.duration) {
      enqueueExtraction(v, idx === 0);
    }
  });
}

// ==================== FAST PERSISTENT SEEK BAR HOVER PREVIEW WORKER ====================
const net = require('net');

let previewWorker = null; // { proc, socket, pipePath, videoPath, fileKey, ready, reqId, pending, buf }
let previewBusy = false;
let latestHoverReq = null; // latest-wins slot: { videoPath, bucket, outFile, resolve }
let prewarmQueue = [];
let prewarmTimer = null;
let workerGeneration = 0;
const previewMemCache = new Map(); // cacheKey -> previewPath (LRU cap 400)
const PREVIEW_MEM_CAP = 400;

function getPreviewsDir() {
  const dir = path.join(app.getPath('userData'), 'previews');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function lruSet(key, val) {
  if (previewMemCache.has(key)) previewMemCache.delete(key);
  previewMemCache.set(key, val);
  if (previewMemCache.size > PREVIEW_MEM_CAP) {
    const oldest = previewMemCache.keys().next().value;
    previewMemCache.delete(oldest);
  }
}

function getBucketSize(duration) {
  if (!duration || !Number.isFinite(duration) || duration <= 0) return 2;
  return Math.max(2, Math.round(duration / 180));
}

function cancelPreviewWorker() {
  workerGeneration++;
  if (prewarmTimer) {
    clearTimeout(prewarmTimer);
    prewarmTimer = null;
  }
  prewarmQueue = [];
  if (latestHoverReq) {
    latestHoverReq.resolve({ ok: false, stale: true });
    latestHoverReq = null;
  }
  if (previewWorker) {
    const w = previewWorker;
    previewWorker = null;
    try {
      if (w.socket && !w.socket.destroyed) {
        w.socket.write(JSON.stringify({ command: ['quit'] }) + '\n');
        w.socket.destroy();
      }
    } catch {}
    try {
      if (w.proc && w.proc.pid) {
        w.proc.kill('SIGKILL');
      }
    } catch {}
    if (w.pending) {
      for (const [, p] of w.pending) p.resolve({ error: 'canceled' });
      w.pending.clear();
    }
  }
  previewBusy = false;
}

function workerSend(w, cmdArgs, timeoutMs = 4000) {
  if (!w || !w.socket || w.socket.destroyed) {
    return Promise.resolve({ error: 'no-socket' });
  }
  const id = w.reqId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      w.pending.delete(id);
      resolve({ error: 'timeout' });
    }, timeoutMs);
    w.pending.set(id, {
      resolve: (msg) => {
        clearTimeout(timer);
        resolve(msg);
      }
    });
    try {
      w.socket.write(JSON.stringify({ command: cmdArgs, request_id: id }) + '\n');
    } catch {
      clearTimeout(timer);
      w.pending.delete(id);
      resolve({ error: 'write-fail' });
    }
  });
}

async function ensurePreviewWorker(videoPath, fileKey) {
  if (previewWorker && previewWorker.ready && previewWorker.videoPath === videoPath && previewWorker.socket && !previewWorker.socket.destroyed) {
    return previewWorker;
  }
  cancelPreviewWorker();

  const mpvBin = getMpvBinaryPath();
  if (!fs.existsSync(mpvBin)) return null;

  // Cryptographically random preview IPC pipe name (H5)
  const pipePath = `\\\\.\\pipe\\ottplay-prev-${crypto.randomBytes(16).toString('hex')}`;
  const proc = spawn(mpvBin, [
    '--no-config',
    '--load-scripts=no',
    '--idle=yes',
    '--pause=yes',
    '--no-audio',
    '--no-sub',
    '--vid=1',
    '--hr-seek=no',
    '--vd-lavc-fast',
    '--vd-lavc-skiploopfilter=all',
    '--vf=scale=220:-2',
    '--screenshot-format=jpg',
    '--screenshot-jpeg-quality=72',
    '--screenshot-high-bit-depth=no',
    '--vo=gpu',
    '--gpu-context=d3d11',
    '--force-window=no',
    '--no-border',
    '--geometry=16x16+-32000+-32000',
    '--no-osc',
    '--title=',
    '--hwdec=no',
    '--ytdl=no',
    `--input-ipc-server=${pipePath}`
  ], {
    stdio: ['ignore', 'ignore', 'ignore'],
    windowsHide: true
  });

  const w = {
    proc,
    socket: null,
    pipePath,
    videoPath,
    fileKey,
    ready: false,
    reqId: 1,
    pending: new Map(),
    buf: ''
  };
  previewWorker = w;

  proc.on('exit', () => {
    if (previewWorker === w) {
      previewWorker = null;
    }
    for (const [, p] of w.pending) p.resolve({ error: 'exited' });
    w.pending.clear();
  });

  const connected = await new Promise((resolve) => {
    let attempts = 0;
    const tryConn = () => {
      if (previewWorker !== w || proc.killed || proc.exitCode !== null) {
        resolve(false);
        return;
      }
      const sock = net.connect(pipePath, () => {
        w.socket = sock;
        sock.on('data', (chunk) => {
          w.buf += chunk.toString('utf8');
          if (w.buf.length > MAX_OUTPUT_BYTES) {
            const lastNl = w.buf.lastIndexOf('\n');
            w.buf = lastNl >= 0 ? w.buf.slice(lastNl + 1) : '';
          }
          let idx;
          while ((idx = w.buf.indexOf('\n')) >= 0) {
            const line = w.buf.slice(0, idx).trim();
            w.buf = w.buf.slice(idx + 1);
            if (!line) continue;
            try {
              const msg = JSON.parse(line);
              if (msg.request_id && w.pending.has(msg.request_id)) {
                const p = w.pending.get(msg.request_id);
                w.pending.delete(msg.request_id);
                p.resolve(msg);
              }
            } catch {}
          }
        });
        sock.on('error', () => {});
        resolve(true);
      });
      sock.on('error', () => {
        sock.destroy();
        attempts++;
        if (attempts < 40) setTimeout(tryConn, 60);
        else resolve(false);
      });
    };
    tryConn();
  });

  if (!connected || previewWorker !== w) {
    if (previewWorker === w) cancelPreviewWorker();
    return null;
  }

  await workerSend(w, ['loadfile', videoPath, 'replace'], 5000);
  // Wait briefly until demuxer exposes duration (usually 40-200ms)
  for (let i = 0; i < 30; i++) {
    if (previewWorker !== w) return null;
    const d = await workerSend(w, ['get_property', 'duration'], 1000);
    if (d && typeof d.data === 'number' && d.data > 0) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  if (previewWorker !== w) return null;
  w.ready = true;
  return w;
}

async function captureFrameWithWorker(req) {
  const { videoPath, fileKey, bucket, outFile } = req;
  if (fs.existsSync(outFile)) {
    lruSet(`${fileKey}_${bucket}`, outFile);
    return { ok: true, previewPath: outFile, bucket, cached: true };
  }
  const w = await ensurePreviewWorker(videoPath, fileKey);
  if (!w) return { ok: false };

  await workerSend(w, ['seek', bucket, 'absolute+keyframes'], 3500);
  const res = await workerSend(w, ['screenshot-to-file', outFile, 'video'], 3500);
  if (res && res.error === 'success' && fs.existsSync(outFile)) {
    lruSet(`${fileKey}_${bucket}`, outFile);
    return { ok: true, previewPath: outFile, bucket };
  }
  return { ok: false };
}

async function drainPreviewQueue() {
  if (previewBusy) return;
  const gen = workerGeneration;
  previewBusy = true;
  try {
    while (latestHoverReq && gen === workerGeneration) {
      const req = latestHoverReq;
      latestHoverReq = null;
      const result = await captureFrameWithWorker(req);
      req.resolve(result);
    }
  } finally {
    if (gen === workerGeneration) {
      previewBusy = false;
      if (latestHoverReq) {
        drainPreviewQueue();
      } else {
        scheduleNextPrewarm();
      }
    }
  }
}

function scheduleNextPrewarm() {
  if (prewarmTimer || prewarmQueue.length === 0 || latestHoverReq || previewBusy) return;
  const gen = workerGeneration;
  prewarmTimer = setTimeout(async () => {
    prewarmTimer = null;
    if (gen !== workerGeneration || latestHoverReq || previewBusy || prewarmQueue.length === 0) return;
    const item = prewarmQueue.shift();
    if (item && !fs.existsSync(item.outFile)) {
      previewBusy = true;
      try {
        await captureFrameWithWorker(item);
      } catch {} finally {
        if (gen === workerGeneration) previewBusy = false;
      }
    }
    if (gen !== workerGeneration) return;
    if (latestHoverReq) drainPreviewQueue();
    else scheduleNextPrewarm();
  }, 240);
}

async function prewarmPreviews(videoPath, duration) {
  if (!videoPath || !duration || duration < 10) return;
  const check = security.isAllowedLocalMediaPath(videoPath, VIDEO_EXTENSIONS);
  if (!check.ok) return;
  const safePath = check.resolved;
  let stat;
  try { stat = await fs.promises.stat(safePath); } catch { return; }
  // Full 160-bit SHA-1 key prevents collisions (L13)
  const fileKey = makeCacheKey(safePath, stat);
  const bucketSize = getBucketSize(duration);
  const previewsDir = getPreviewsDir();

  // Gently pre-warm ~16 evenly spaced keyframe thumbnails in the background
  const steps = Math.min(16, Math.max(4, Math.floor(duration / bucketSize)));
  const queue = [];
  for (let i = 1; i <= steps; i++) {
    const sec = (duration * i) / (steps + 1);
    const bucket = Math.floor(sec / bucketSize) * bucketSize;
    const outFile = path.join(previewsDir, `${fileKey}_${bucket}.jpg`);
    try {
      await fs.promises.access(outFile, fs.constants.R_OK);
    } catch {
      queue.push({ videoPath: safePath, fileKey, bucket, outFile });
    }
  }
  prewarmQueue = queue;
  scheduleNextPrewarm();
}

async function requestPreviewFrame(videoPath, seconds, duration = 0) {
  const check = security.isAllowedLocalMediaPath(videoPath, VIDEO_EXTENSIONS);
  if (!check.ok) return { ok: false };
  const safePath = check.resolved;
  let stat;
  try { stat = await fs.promises.stat(safePath); } catch { return { ok: false }; }

  const sec = Math.max(0, Number(seconds) || 0);
  const bucketSize = getBucketSize(duration);
  const bucket = Math.floor(sec / bucketSize) * bucketSize;
  const fileKey = makeCacheKey(safePath, stat);
  const memKey = `${fileKey}_${bucket}`;
  const cachedMem = previewMemCache.get(memKey);
  if (cachedMem) {
    try {
      await fs.promises.access(cachedMem, fs.constants.R_OK);
      return { ok: true, previewPath: cachedMem, bucket, cached: true };
    } catch {
      previewMemCache.delete(memKey);
    }
  }

  const outFile = path.join(getPreviewsDir(), `${fileKey}_${bucket}.jpg`);
  try {
    await fs.promises.access(outFile, fs.constants.R_OK);
    lruSet(memKey, outFile);
    return { ok: true, previewPath: outFile, bucket, cached: true };
  } catch {}

  return new Promise((resolve) => {
    // Latest-wins: cancel/resolve stale pending hover request immediately
    if (latestHoverReq) {
      latestHoverReq.resolve({ ok: false, stale: true });
    }
    latestHoverReq = { videoPath: safePath, fileKey, bucket, outFile, resolve };
    drainPreviewQueue();
  });
}

module.exports = {
  VIDEO_EXTENSIONS,
  getMpvBinaryPath,
  scanFolder,
  scanFolderAsync,
  queueFolderThumbnails,
  enqueueExtraction,
  cancelQueuedThumbsForPaths,
  clearThumbQueue,
  pruneCacheDir,
  getThumbsDir,
  getPreviewsDir,
  MAX_THUMB_CACHE_FILES,
  MAX_PREVIEW_CACHE_FILES,
  setOnThumbReady,
  requestPreviewFrame,
  prewarmPreviews,
  cancelPreviewWorker
};
