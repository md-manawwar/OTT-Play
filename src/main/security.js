const path = require('path');
const fs = require('fs');
const os = require('os');
const appConfig = require('./app-config');

const VIDEO_EXT_SET = new Set(appConfig.VIDEO_EXTENSIONS);
const SUB_EXT_SET = new Set(appConfig.SUBTITLE_EXTENSIONS);
const PLAYLIST_EXT_SET = new Set(appConfig.PLAYLIST_EXTENSIONS);
const CACHE_KEY_RE = /^[a-f0-9]{40}$/;
const WINDOWS_RESERVED_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const ALLOWED_AUDIO_LANGS = new Set([
  'file', 'hi', 'en', 'ta', 'te', 'ml', 'kn', 'bn', 'mr', 'pa', 'ja', 'ko', 'de', 'es', 'fr', 'zh', 'ar', 'ru', 'it', 'pt'
]);
const ALLOWED_SUB_LANGS = new Set(['file', 'off', 'en', 'hi', 'forced']);
const ALLOWED_LOOP_MODES = new Set(['off', 'one', 'all']);
const ALLOWED_VIEW_MODES = new Set(['flat', 'folder']);
const ALLOWED_DISPLAY_MODES = new Set(['fit', 'crop', 'stretch']);
const ALLOWED_ASPECT_MODES = new Set(['default', '16:9', '4:3', '21:9', '16:10', '5:4']);
const ALLOWED_RESIZE_EDGES = new Set(['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']);

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normCase(p) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function isValidCacheKey(key) {
  return typeof key === 'string' && CACHE_KEY_RE.test(key);
}

function isUncPath(rawPath) {
  if (typeof rawPath !== 'string') return false;
  const s = rawPath.trim();
  if (/^\\\\\?\\UNC\\/i.test(s)) return true;
  if (/^\\\\[^\\?.]/.test(s)) return true;
  if (/^\/\/[^/]/.test(s)) return true;
  return false;
}

function hasUrlScheme(rawPath) {
  if (typeof rawPath !== 'string') return false;
  const s = rawPath.trim();
  // Windows drive letter like C:\ or C:/ is NOT a URL scheme
  if (/^[a-zA-Z]:[\\/]/.test(s)) return false;
  return URL_SCHEME_RE.test(s);
}

function isPathInsideDir(targetPath, rootDir, useRealpath = false) {
  if (typeof targetPath !== 'string' || typeof rootDir !== 'string' || !targetPath || !rootDir) {
    return false;
  }
  try {
    let resolvedTarget = path.resolve(targetPath);
    let resolvedRoot = path.resolve(rootDir);
    if (useRealpath) {
      if (fs.existsSync(resolvedRoot)) {
        resolvedRoot = fs.realpathSync(resolvedRoot);
      }
      if (fs.existsSync(resolvedTarget)) {
        resolvedTarget = fs.realpathSync(resolvedTarget);
      }
    }
    const t = normCase(resolvedTarget);
    const r = normCase(resolvedRoot).replace(/[\\/]+$/, '');
    const sep = path.sep;
    return t === r || t.startsWith(r + sep);
  } catch {
    return false;
  }
}

function isDriveRoot(rawPath) {
  if (typeof rawPath !== 'string') return false;
  const resolved = path.resolve(rawPath);
  if (process.platform === 'win32') {
    return /^[a-zA-Z]:[\\/]*$/.test(resolved);
  }
  return resolved === '/';
}

function isSystemDirectory(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return true;
  const resolved = path.resolve(rawPath);
  const lower = normCase(resolved).replace(/[\\/]+$/, '');

  if (process.platform === 'win32') {
    const sysDrive = (process.env.SystemDrive || 'C:').toLowerCase();
    const blocked = [
      process.env.WINDIR || `${sysDrive}\\windows`,
      `${sysDrive}\\windows`,
      process.env.ProgramFiles || `${sysDrive}\\program files`,
      process.env['ProgramFiles(x86)'] || `${sysDrive}\\program files (x86)`,
      process.env.ProgramData || `${sysDrive}\\programdata`,
      `${sysDrive}\\$recycle.bin`,
      `${sysDrive}\\system volume information`,
      `${sysDrive}\\recovery`
    ].filter(Boolean).map((d) => normCase(path.resolve(d)).replace(/[\\/]+$/, ''));
    return blocked.some((b) => lower === b || lower.startsWith(b + '\\'));
  }

  const posixBlocked = ['/etc', '/proc', '/sys', '/dev', '/boot', '/bin', '/sbin', '/usr', '/lib', '/lib64', '/var/log'];
  return posixBlocked.some((b) => lower === b || lower.startsWith(b + '/'));
}

function isAllowedThumbPath(filePath, userDataDir) {
  if (typeof filePath !== 'string' || !userDataDir || !filePath.trim()) return false;
  if (hasUrlScheme(filePath) || isUncPath(filePath)) return false;
  const thumbsDir = path.join(userDataDir, 'thumbs');
  const previewsDir = path.join(userDataDir, 'previews');
  const inside = isPathInsideDir(filePath, thumbsDir, true) || isPathInsideDir(filePath, previewsDir, true);
  if (!inside) return false;
  const ext = path.extname(filePath).toLowerCase();
  return ext === '.jpg' || ext === '.jpeg' || ext === '.png' || ext === '.webp';
}

function isAllowedLocalMediaPath(filePath, allowedExts = VIDEO_EXT_SET) {
  if (typeof filePath !== 'string' || !filePath.trim()) return { ok: false, error: 'Empty path' };
  const cleaned = filePath.trim();
  if (cleaned.startsWith('-')) return { ok: false, error: 'Invalid leading dash' };
  if (hasUrlScheme(cleaned)) return { ok: false, error: 'URL schemes are not allowed' };
  const resolved = path.resolve(cleaned);
  if (!path.isAbsolute(resolved)) return { ok: false, error: 'Path must be absolute' };
  const ext = path.extname(resolved).toLowerCase();
  if (PLAYLIST_EXT_SET.has(ext)) return { ok: false, error: 'Playlist files are not allowed' };
  if (!allowedExts.has(ext)) return { ok: false, error: `Unsupported extension: ${ext || '(none)'}` };
  try {
    if (!fs.existsSync(resolved)) return { ok: false, error: 'File does not exist' };
    const st = fs.statSync(resolved);
    if (!st.isFile()) return { ok: false, error: 'Path is not a regular file' };
    return { ok: true, resolved, stat: st, ext };
  } catch {
    return { ok: false, error: 'Unable to access file' };
  }
}

function isAllowedVideoInRoots(filePath, allowedRoots, options = {}) {
  const { allowSystem = false } = options;
  const base = isAllowedLocalMediaPath(filePath, VIDEO_EXT_SET);
  if (!base.ok) return base;
  if (isDriveRoot(base.resolved)) return { ok: false, error: 'Drive root is not allowed' };
  if (!allowSystem && isSystemDirectory(base.resolved)) {
    return { ok: false, error: 'System directory is not allowed' };
  }
  if (Array.isArray(allowedRoots) && allowedRoots.length > 0) {
    const allowed = allowedRoots.some((root) => root && isPathInsideDir(base.resolved, root, true));
    if (!allowed) return { ok: false, error: 'File is outside allowed library/scan locations' };
  }
  return base;
}

function validateRenameBaseName(rawName) {
  if (typeof rawName !== 'string') return { ok: false, error: 'Invalid filename.' };
  // Reject trailing spaces/dots before trimming comparison
  if (/[\s.]$/.test(rawName)) {
    return { ok: false, error: 'Filename cannot end with a space or dot.' };
  }
  const trimmed = rawName.trim();
  if (!trimmed) return { ok: false, error: 'Filename cannot be empty.' };
  if (trimmed.length > 200) return { ok: false, error: 'Filename is too long (max 200 chars).' };
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(trimmed)) {
    return { ok: false, error: 'Filename cannot contain \\ / : * ? " < > |' };
  }
  if (trimmed === '.' || trimmed === '..') {
    return { ok: false, error: 'Invalid filename.' };
  }
  if (WINDOWS_RESERVED_RE.test(trimmed)) {
    return { ok: false, error: 'Filename uses a reserved Windows device name.' };
  }
  return { ok: true, name: trimmed };
}

function sanitizeFilenamePart(rawName, fallback = 'OTT-Play') {
  const safe = String(rawName || fallback)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/[\s.]+$/g, '')
    .trim()
    .slice(0, 60);
  if (!safe || WINDOWS_RESERVED_RE.test(safe)) return fallback;
  return safe;
}

function clampNumber(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeSettingsPatch(rawPatch) {
  if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
    return {};
  }
  const out = {};
  for (const key of Object.keys(rawPatch)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    const val = rawPatch[key];
    switch (key) {
      case 'autoNext':
      case 'dialogueNormalizer':
      case 'mute':
      case 'showRemainingTime':
      case 'scanConsentGiven':
      case 'includeAppData':
        if (typeof val === 'boolean') out[key] = val;
        break;
      case 'autoNextDelay': {
        const n = Math.round(Number(val));
        if ([0, 5, 8, 10].includes(n)) out[key] = n;
        break;
      }
      case 'skipIntroSeconds':
        if (Number.isFinite(Number(val))) out[key] = Math.round(clampNumber(val, 5, 300, 85));
        break;
      case 'defaultAudioLang':
        if (typeof val === 'string' && ALLOWED_AUDIO_LANGS.has(val)) out[key] = val;
        break;
      case 'defaultSubLang':
        if (typeof val === 'string' && ALLOWED_SUB_LANGS.has(val)) out[key] = val;
        break;
      case 'loopMode':
        if (typeof val === 'string' && ALLOWED_LOOP_MODES.has(val)) out[key] = val;
        break;
      case 'avViewMode':
        if (typeof val === 'string' && ALLOWED_VIEW_MODES.has(val)) out[key] = val;
        break;
      case 'volume':
        if (Number.isFinite(Number(val))) out[key] = Math.round(clampNumber(val, 0, 200, 100));
        break;
      case 'subScale':
        if (Number.isFinite(Number(val))) out[key] = Math.round(clampNumber(val, 0.5, 2.0, 1.0) * 100) / 100;
        break;
      case 'speed':
        if (Number.isFinite(Number(val))) {
          const sp = val === 1.2 ? 1.25 : Number(val);
          out[key] = Math.round(clampNumber(sp, 0.25, 3.0, 1.0) * 100) / 100;
        }
        break;
      case 'searchQuery':
        if (typeof val === 'string') out[key] = val.slice(0, 200);
        break;
      case 'avSort':
        if (['newest', 'name', 'size', 'duration'].includes(val)) out[key] = val;
        break;
      case 'avMinSize10MB':
        if (typeof val === 'boolean') out[key] = val;
        break;
      default:
        // Unknown keys are strictly rejected
        break;
    }
  }
  return out;
}

function validateScreenMode(raw) {
  const mode = raw && typeof raw === 'object' ? raw : {};
  const display = ALLOWED_DISPLAY_MODES.has(mode.display) ? mode.display : 'fit';
  const aspect = ALLOWED_ASPECT_MODES.has(mode.aspect) ? mode.aspect : 'default';
  return { display, aspect };
}

function validateResizeEdge(edge) {
  const s = String(edge || '').toLowerCase();
  return ALLOWED_RESIZE_EDGES.has(s) ? s : null;
}

function validateScanRootList(roots, allowConfirmedSystem = false) {
  if (!Array.isArray(roots)) return { ok: false, roots: [], rejected: [] };
  const accepted = [];
  const rejected = [];
  for (const r of roots) {
    if (typeof r !== 'string' || !r.trim()) continue;
    const raw = r.trim();
    if (hasUrlScheme(raw) || isUncPath(raw)) {
      rejected.push({ path: raw, reason: 'Network/UNC or URL paths are blocked for safety' });
      continue;
    }
    const resolved = path.resolve(raw);
    if (!allowConfirmedSystem && !isDriveRoot(resolved) && isSystemDirectory(resolved)) {
      rejected.push({ path: resolved, reason: 'System directory requires explicit confirmation' });
      continue;
    }
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        accepted.push(resolved);
      }
    } catch {
      rejected.push({ path: resolved, reason: 'Directory unreadable' });
    }
  }
  return { ok: accepted.length > 0, roots: accepted, rejected };
}

function redactHomePath(input) {
  if (typeof input !== 'string') return String(input ?? '');
  try {
    const home = os.homedir();
    if (!home) return input;
    const esc = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return input.replace(new RegExp(esc, 'gi'), '<USER_HOME>');
  } catch {
    return input;
  }
}

module.exports = {
  VIDEO_EXT_SET,
  SUB_EXT_SET,
  PLAYLIST_EXT_SET,
  ALLOWED_DISPLAY_MODES,
  ALLOWED_ASPECT_MODES,
  ALLOWED_RESIZE_EDGES,
  DANGEROUS_KEYS,
  isValidCacheKey,
  isUncPath,
  hasUrlScheme,
  isPathInsideDir,
  isDriveRoot,
  isSystemDirectory,
  isAllowedThumbPath,
  isAllowedLocalMediaPath,
  isAllowedVideoInRoots,
  validateRenameBaseName,
  sanitizeFilenamePart,
  clampNumber,
  sanitizeSettingsPatch,
  validateScreenMode,
  validateResizeEdge,
  validateScanRootList,
  redactHomePath
};
