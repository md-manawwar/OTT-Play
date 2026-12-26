const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app } = require('electron');
const store = require('./store');
const win32 = require('./win32-native');

const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.mkv', '.avi', '.webm', '.mov',
  '.m4v', '.ts', '.flv', '.wmv', '.mpg',
  '.mpeg', '.3gp', '.3g2', '.ogv', '.ogm',
  '.vob', '.mts', '.m2ts', '.asf', '.f4v',
  '.divx', '.rmvb', '.rm', '.mxf', '.wtv', '.dv'
]);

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
    const epMatch = baseName.match(/\b(?:EP|E|Episode)[\s._-]*(\d{1,3})\b/i);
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

function collectVideosRecursive(dir, rootDir, depth = 0, maxDepth = 3, out = []) {
  if (depth > maxDepth) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      // Skip hidden or system folders
      if (entry.name.startsWith('.') || entry.name === '$RECYCLE.BIN' || entry.name === 'System Volume Information') {
        continue;
      }
      if (win32.isHiddenOrSystem(fullPath)) {
        continue;
      }
      collectVideosRecursive(fullPath, rootDir, depth + 1, maxDepth, out);
    } else if (entry.isFile()) {
      if (entry.name.startsWith('.') || win32.isHiddenOrSystem(fullPath)) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (VIDEO_EXTENSIONS.has(ext)) {
        try {
          const stat = fs.statSync(fullPath);
          const cacheKey = makeCacheKey(fullPath, stat);
          const info = parseEpisodeInfo(fullPath, rootDir);
          const cachedMeta = store.getMediaMeta(cacheKey);
          const thumbPath = cachedMeta && cachedMeta.thumbPath && fs.existsSync(cachedMeta.thumbPath)
            ? cachedMeta.thumbPath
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
  if (!video || !video.path || !video.cacheKey) return;
  if (video.thumbPath && video.duration > 0 && fs.existsSync(video.thumbPath)) return;
  if (queuedKeys.has(video.cacheKey)) return;

  queuedKeys.add(video.cacheKey);
  if (highPriority) {
    queue.unshift(video);
  } else {
    queue.push(video);
  }
  drainQueue();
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

    const args = [
      '--no-config',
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
      videoPath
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

    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });

    proc.on('close', finish);
    proc.on('error', finish);
  });
}

async function processItem(video) {
  const thumbsDir = getThumbsDir();
  const finalThumb = path.join(thumbsDir, `${video.cacheKey}.jpg`);
  const tempDir = path.join(thumbsDir, `tmp_${video.cacheKey}`);

  try {
    fs.mkdirSync(tempDir, { recursive: true });
    let res = await runMpvExtract(video.path, tempDir, '12%');
    if (!res.ok) {
      res = await runMpvExtract(video.path, tempDir, '0');
    }

    let thumbPath = fs.existsSync(finalThumb) ? finalThumb : null;
    if (res.ok && res.frameFile && fs.existsSync(res.frameFile)) {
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
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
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

  const pipePath = `\\\\.\\pipe\\ottplay-prev-${process.pid}-${Date.now()}`;
  const proc = spawn(mpvBin, [
    '--no-config',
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

function prewarmPreviews(videoPath, duration) {
  if (!videoPath || !duration || duration < 10 || !fs.existsSync(videoPath)) return;
  let stat;
  try { stat = fs.statSync(videoPath); } catch { return; }
  const fileKey = makeCacheKey(videoPath, stat).slice(0, 16);
  const bucketSize = getBucketSize(duration);
  const previewsDir = getPreviewsDir();

  // Gently pre-warm ~16 evenly spaced keyframe thumbnails in the background
  const steps = Math.min(16, Math.max(4, Math.floor(duration / bucketSize)));
  const queue = [];
  for (let i = 1; i <= steps; i++) {
    const sec = (duration * i) / (steps + 1);
    const bucket = Math.floor(sec / bucketSize) * bucketSize;
    const outFile = path.join(previewsDir, `${fileKey}_${bucket}.jpg`);
    if (!fs.existsSync(outFile)) {
      queue.push({ videoPath, fileKey, bucket, outFile });
    }
  }
  prewarmQueue = queue;
  scheduleNextPrewarm();
}

function requestPreviewFrame(videoPath, seconds, duration = 0) {
  return new Promise((resolve) => {
    if (!videoPath || !fs.existsSync(videoPath)) {
      resolve({ ok: false });
      return;
    }
    let stat;
    try { stat = fs.statSync(videoPath); } catch {
      resolve({ ok: false });
      return;
    }

    const sec = Math.max(0, Number(seconds) || 0);
    const bucketSize = getBucketSize(duration);
    const bucket = Math.floor(sec / bucketSize) * bucketSize;
    const fileKey = makeCacheKey(videoPath, stat).slice(0, 16);
    const memKey = `${fileKey}_${bucket}`;
    const cachedMem = previewMemCache.get(memKey);
    if (cachedMem && fs.existsSync(cachedMem)) {
      resolve({ ok: true, previewPath: cachedMem, bucket, cached: true });
      return;
    }

    const outFile = path.join(getPreviewsDir(), `${fileKey}_${bucket}.jpg`);
    if (fs.existsSync(outFile)) {
      lruSet(memKey, outFile);
      resolve({ ok: true, previewPath: outFile, bucket, cached: true });
      return;
    }

    // Latest-wins: cancel/resolve stale pending hover request immediately
    if (latestHoverReq) {
      latestHoverReq.resolve({ ok: false, stale: true });
    }
    latestHoverReq = { videoPath, fileKey, bucket, outFile, resolve };
    drainPreviewQueue();
  });
}

module.exports = {
  VIDEO_EXTENSIONS,
  getMpvBinaryPath,
  scanFolder,
  queueFolderThumbnails,
  enqueueExtraction,
  setOnThumbReady,
  requestPreviewFrame,
  prewarmPreviews,
  cancelPreviewWorker
};
