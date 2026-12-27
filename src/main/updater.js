const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const appConfig = require('./app-config');

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const EXACT_INSTALLER_NAME = 'OTT-Play-Setup.exe';
const MAX_JSON_BYTES = 2 * 1024 * 1024; // 2 MB cap
const MAX_CHECKSUM_BYTES = 128 * 1024; // 128 KB cap
const TOTAL_API_DEADLINE_MS = 12000;
const TOTAL_DOWNLOAD_DEADLINE_MS = 180000; // 3 min total deadline

// Strict host allowlist — NO wildcard *.githubusercontent.com! (C3)
const ALLOWED_GITHUB_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
]);

function getElectron() {
  try {
    const e = require('electron');
    return e && typeof e === 'object' ? e : null;
  } catch {
    return null;
  }
}

function isAllowedGithubUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_GITHUB_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isRepoConfigured(repo) {
  const value = String(repo || '').trim();
  if (!value || /YOUR_USERNAME|YOUR_REPO|OWNER\/REPO/i.test(value)) return false;
  return REPO_PATTERN.test(value);
}

function getAllReleasesUrl(repo = appConfig.GITHUB_REPO) {
  const clean = String(repo || '').trim();
  if (!isRepoConfigured(clean)) return '';
  return `https://github.com/${clean}/releases`;
}

// Proper SemVer 2.0.0 parsing including prerelease comparison (L3)
function parseSemver(version) {
  const cleaned = String(version || '').trim().replace(/^v/i, '');
  const [corePart, prePart] = cleaned.split('-', 2);
  const nums = (corePart || '').split('.').map((p) => {
    const n = parseInt(p, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  const prerelease = prePart
    ? prePart.split('+')[0].split('.').filter(Boolean)
    : [];
  return {
    major: nums[0] || 0,
    minor: nums[1] || 0,
    patch: nums[2] || 0,
    prerelease
  };
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (const field of ['major', 'minor', 'patch']) {
    if (pa[field] > pb[field]) return 1;
    if (pa[field] < pb[field]) return -1;
  }
  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1; // 1.0.0 > 1.0.0-beta
  if (bPre.length === 0) return -1; // 1.0.0-beta < 1.0.0
  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i];
    const bi = bPre[i];
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const diff = Number(ai) - Number(bi);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (ai !== bi) {
      return ai > bi ? 1 : -1;
    }
  }
  return 0;
}

// Main-process trusted state (C3 — renderer never passes URL or installer path!)
let lastCheckState = null; // { tagName, latestVersion, htmlUrl, downloadUrl, assetName, assetSize, sha256AssetUrl }
let activeDownload = null; // { aborted, dirPath, partPath }
let verifiedDownload = null; // { filePath, dirPath, expectedSha256, tagName }

function resetDownloadTemp(dirPath) {
  if (!dirPath) return;
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  } catch {}
}

function getHttpRequester() {
  // Respect system/env proxy settings via Electron net.request when inside Electron (L36)
  const el = getElectron();
  if (el && el.net && typeof el.net.request === 'function' && el.app && el.app.isReady && el.app.isReady()) {
    return 'electron';
  }
  return 'node';
}

function requestTextWithRedirects(url, headers, options = {}, redirectsLeft = 4, deadlineAt = null) {
  const maxBytes = options.maxBytes || MAX_JSON_BYTES;
  const timeoutMs = options.timeoutMs || 9000;
  const deadline = deadlineAt || (Date.now() + TOTAL_API_DEADLINE_MS);

  return new Promise((resolve, reject) => {
    if (!isAllowedGithubUrl(url)) {
      reject(new Error('Blocked non-GitHub URL'));
      return;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(new Error('TIMEOUT'));
      return;
    }

    const useElectron = getHttpRequester() === 'electron' && !options.forceNode;
    let finished = false;
    let activeReq = null;
    const deadlineTimer = setTimeout(() => {
      if (!finished) {
        finished = true;
        try { if (activeReq) activeReq.abort ? activeReq.abort() : activeReq.destroy(); } catch {}
        reject(new Error('TIMEOUT'));
      }
    }, Math.min(timeoutMs, remaining));

    const done = (fn, val) => {
      if (finished) return;
      finished = true;
      clearTimeout(deadlineTimer);
      fn(val);
    };

    const handleResponse = (code, respHeaders, onData, onEnd, onError, abortStream) => {
      const loc = respHeaders.location || respHeaders.Location;
      const locStr = Array.isArray(loc) ? loc[0] : loc;
      if ([301, 302, 303, 307, 308].includes(code) && locStr && redirectsLeft > 0) {
        abortStream();
        let nextUrl;
        try {
          nextUrl = new URL(locStr, url).toString();
        } catch {
          done(reject, new Error('Invalid redirect URL from GitHub.'));
          return;
        }
        clearTimeout(deadlineTimer);
        finished = true;
        requestTextWithRedirects(nextUrl, headers, options, redirectsLeft - 1, deadline).then(resolve, reject);
        return;
      }

      const chunks = [];
      let totalBytes = 0;
      onData((chunk) => {
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
          abortStream();
          done(reject, new Error('RESPONSE_TOO_LARGE'));
          return;
        }
        chunks.push(chunk);
      });
      onError((err) => done(reject, err));
      onEnd(() => {
        const text = Buffer.concat(chunks).toString('utf8');
        done(resolve, { statusCode: code, headers: respHeaders, text });
      });
    };

    if (useElectron) {
      const { net } = getElectron();
      const req = net.request({ method: 'GET', url, redirect: 'manual' });
      activeReq = req;
      for (const [k, v] of Object.entries(headers || {})) {
        req.setHeader(k, v);
      }
      req.on('response', (res) => {
        handleResponse(
          res.statusCode || 0,
          res.headers || {},
          (cb) => res.on('data', cb),
          (cb) => res.on('end', cb),
          (cb) => res.on('error', cb),
          () => { try { req.abort(); } catch {} }
        );
      });
      req.on('error', (err) => done(reject, err));
      req.on('redirect', (_code, _method, redirectUrl) => {
        if (!isAllowedGithubUrl(redirectUrl)) {
          try { req.abort(); } catch {}
          done(reject, new Error('Blocked non-GitHub redirect URL'));
        } else {
          req.followRedirect();
        }
      });
      req.end();
    } else {
      const req = https.get(url, { headers, timeout: Math.min(timeoutMs, remaining) }, (res) => {
        handleResponse(
          res.statusCode || 0,
          res.headers || {},
          (cb) => res.on('data', cb),
          (cb) => res.on('end', cb),
          (cb) => res.on('error', cb),
          () => { try { res.destroy(); req.destroy(); } catch {} }
        );
      });
      activeReq = req;
      req.on('timeout', () => {
        try { req.destroy(new Error('TIMEOUT')); } catch {}
      });
      req.on('error', (err) => done(reject, err));
    }
  });
}

async function defaultFetchJson(url, headers, timeoutMs = 9000) {
  const res = await requestTextWithRedirects(url, headers, { maxBytes: MAX_JSON_BYTES, timeoutMs });
  const ct = String((res.headers && (res.headers['content-type'] || res.headers['Content-Type'])) || '').toLowerCase();
  if (res.statusCode >= 200 && res.statusCode < 300) {
    if (ct && !ct.includes('json')) {
      throw new Error('Unexpected non-JSON response from GitHub.');
    }
    try {
      return { statusCode: res.statusCode, headers: res.headers, data: JSON.parse(res.text) };
    } catch {
      throw new Error('Invalid JSON response from GitHub.');
    }
  }
  return { statusCode: res.statusCode, headers: res.headers, data: null };
}

function pickInstallerAsset(assets) {
  if (!Array.isArray(assets)) return null;
  // Require EXACT asset name OTT-Play-Setup.exe (C3 / L4)
  return assets.find(
    (a) =>
      a &&
      typeof a.name === 'string' &&
      a.name.toLowerCase() === EXACT_INSTALLER_NAME.toLowerCase() &&
      isAllowedGithubUrl(a.browser_download_url)
  ) || null;
}

function pickChecksumAsset(assets) {
  if (!Array.isArray(assets)) return null;
  return assets.find(
    (a) =>
      a &&
      typeof a.name === 'string' &&
      /^(OTT-Play-Setup\.exe\.sha256|SHA256SUMS(\.txt)?)$/i.test(a.name) &&
      isAllowedGithubUrl(a.browser_download_url)
  ) || null;
}

function parseExpectedSha256(text, targetAssetName = EXACT_INSTALLER_NAME) {
  if (typeof text !== 'string') return null;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    // Match either "<64-hex>  OTT-Play-Setup.exe" or bare "<64-hex>"
    const named = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (named) {
      const filePart = path.basename(named[2].trim()).toLowerCase();
      if (filePart === targetAssetName.toLowerCase()) {
        return named[1].toLowerCase();
      }
      continue;
    }
    const bare = line.match(/^([a-fA-F0-9]{64})$/);
    if (bare) {
      return bare[1].toLowerCase();
    }
  }
  return null;
}

async function checkForUpdates(currentVersion, opts = {}) {
  const version = String(currentVersion || '1.0.0').trim().replace(/^v/i, '');
  const repo = String(opts.repo !== undefined ? opts.repo : appConfig.GITHUB_REPO).trim();
  const isMocked = typeof opts.fetchJson === 'function';

  if (!isRepoConfigured(repo)) {
    if (!isMocked) lastCheckState = null;
    return {
      status: 'unconfigured',
      currentVersion: version,
      message: 'GitHub repo not connected yet. When you publish OTT Play on GitHub, set GITHUB_REPO in app-config.js to enable updates.'
    };
  }

  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const headers = {
    'User-Agent': `OTT-Play/${version}`,
    Accept: 'application/vnd.github+json'
  };

  let res;
  try {
    const fetcher = isMocked ? opts.fetchJson : defaultFetchJson;
    res = await fetcher(apiUrl, headers, opts.timeoutMs || 9000);
  } catch (err) {
    const code = err && err.message;
    const msg = code === 'TIMEOUT'
      ? 'Update check timed out. Please check your internet connection.'
      : code === 'RESPONSE_TOO_LARGE'
        ? 'GitHub response exceeded safety size limit.'
        : 'Could not reach GitHub. You appear to be offline or behind a blocked network.';
    return { status: 'error', currentVersion: version, message: msg };
  }

  if (!res || typeof res.statusCode !== 'number') {
    return { status: 'error', currentVersion: version, message: 'Unexpected response while checking for updates.' };
  }

  if (res.statusCode === 404) {
    return { status: 'error', currentVersion: version, message: 'No published releases found for this repository yet.' };
  }

  if (res.statusCode === 403) {
    const rem = res.headers && (res.headers['x-ratelimit-remaining'] || res.headers['X-RateLimit-Remaining']);
    const msg = String(rem) === '0'
      ? 'GitHub API rate limit reached. Please try again later.'
      : 'GitHub denied the update check (HTTP 403).';
    return { status: 'error', currentVersion: version, message: msg };
  }

  if (res.statusCode < 200 || res.statusCode >= 300 || !res.data || typeof res.data !== 'object') {
    return { status: 'error', currentVersion: version, message: `GitHub returned HTTP ${res.statusCode} while checking for updates.` };
  }

  const release = res.data;
  const tagName = String(release.tag_name || '').trim();
  const latestVersion = tagName.replace(/^v/i, '');
  if (!latestVersion) {
    return { status: 'error', currentVersion: version, message: 'Latest release is missing a version tag.' };
  }

  const htmlUrl = isAllowedGithubUrl(release.html_url)
    ? release.html_url
    : `https://github.com/${repo}/releases/latest`;

  if (compareSemver(latestVersion, version) <= 0) {
    if (!isMocked) lastCheckState = null;
    return {
      status: 'up-to-date',
      currentVersion: version,
      latestVersion,
      tagName: tagName || `v${latestVersion}`,
      htmlUrl,
      message: `You're on the latest version (v${version})`
    };
  }

  const asset = pickInstallerAsset(release.assets);
  const checksumAsset = pickChecksumAsset(release.assets);
  const rawNotes = String(release.body || '').trim();
  const notes = rawNotes.length > 360 ? `${rawNotes.slice(0, 357)}...` : rawNotes;

  if (!isMocked) {
    lastCheckState = {
      tagName: tagName || `v${latestVersion}`,
      latestVersion,
      htmlUrl,
      downloadUrl: asset ? asset.browser_download_url : '',
      assetName: asset ? asset.name : EXACT_INSTALLER_NAME,
      assetSize: asset && typeof asset.size === 'number' ? asset.size : 0,
      sha256AssetUrl: checksumAsset ? checksumAsset.browser_download_url : ''
    };
  }

  return {
    status: 'update-available',
    currentVersion: version,
    latestVersion,
    tagName: tagName || `v${latestVersion}`,
    notes,
    htmlUrl,
    hasInstaller: Boolean(asset),
    hasChecksum: Boolean(checksumAsset),
    assetName: asset ? asset.name : EXACT_INSTALLER_NAME,
    assetSize: asset && typeof asset.size === 'number' ? asset.size : 0,
    message: `Update available: v${latestVersion}`
  };
}

function getLastReleaseHtmlUrl() {
  return lastCheckState && isAllowedGithubUrl(lastCheckState.htmlUrl) ? lastCheckState.htmlUrl : '';
}

function downloadStreamToFile(url, partPath, expectedSize, hardCapBytes, onProgress, dlToken, redirectsLeft = 5, deadlineAt = null) {
  const deadline = deadlineAt || (Date.now() + TOTAL_DOWNLOAD_DEADLINE_MS);
  return new Promise((resolve, reject) => {
    if (dlToken.aborted) {
      reject(new Error('Download canceled.'));
      return;
    }
    if (!isAllowedGithubUrl(url)) {
      reject(new Error('Blocked non-GitHub download URL.'));
      return;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(new Error('Download timed out.'));
      return;
    }

    const el = getElectron();
    const version = el && el.app && el.app.getVersion ? el.app.getVersion() : '1.0.0';
    const req = https.get(url, { headers: { 'User-Agent': `OTT-Play/${version}` }, timeout: Math.min(30000, remaining) }, (res) => {
      const code = res.statusCode || 0;
      const loc = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(code) && loc && redirectsLeft > 0) {
        res.resume();
        let nextUrl;
        try {
          nextUrl = new URL(loc, url).toString();
        } catch {
          reject(new Error('Invalid download redirect URL.'));
          return;
        }
        downloadStreamToFile(nextUrl, partPath, expectedSize, hardCapBytes, onProgress, dlToken, redirectsLeft - 1, deadline).then(resolve, reject);
        return;
      }

      if (code < 200 || code >= 300) {
        res.resume();
        reject(new Error(`Download failed (HTTP ${code}).`));
        return;
      }

      const contentLen = parseInt(res.headers['content-length'] || '0', 10) || 0;
      const total = contentLen || expectedSize || 0;
      if (contentLen > hardCapBytes) {
        res.resume();
        reject(new Error('Installer exceeds maximum allowed size.'));
        return;
      }

      const hash = crypto.createHash('sha256');
      const fileStream = fs.createWriteStream(partPath, { flags: 'w', mode: 0o600 });
      let received = 0;
      let lastEmit = 0;
      let failed = false;

      const fail = (err) => {
        if (failed) return;
        failed = true;
        try { res.destroy(); } catch {}
        try { req.destroy(); } catch {}
        fileStream.destroy();
        try { fs.unlinkSync(partPath); } catch {}
        reject(err);
      };

      dlToken.cancel = () => fail(new Error('Download canceled.'));

      res.on('data', (chunk) => {
        if (failed) return;
        if (dlToken.aborted) {
          fail(new Error('Download canceled.'));
          return;
        }
        received += chunk.length;
        if (received > hardCapBytes) {
          fail(new Error('Installer download exceeded maximum allowed size.'));
          return;
        }
        hash.update(chunk);
        const now = Date.now();
        if (typeof onProgress === 'function' && (now - lastEmit >= 120 || (total > 0 && received >= total))) {
          lastEmit = now;
          const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
          onProgress({ received, total, percent });
        }
      });

      res.pipe(fileStream);

      fileStream.on('finish', () => {
        if (failed) return;
        fileStream.close(() => {
          if (expectedSize > 0 && received !== expectedSize) {
            try { fs.unlinkSync(partPath); } catch {}
            reject(new Error(`Installer size mismatch (got ${received}, expected ${expectedSize}).`));
            return;
          }
          resolve({ ok: true, received, sha256: hash.digest('hex') });
        });
      });

      res.on('error', fail);
      fileStream.on('error', fail);
    });

    req.on('timeout', () => {
      req.destroy(new Error('Download timed out.'));
    });
    req.on('error', (err) => reject(err));
  });
}

function cancelDownload() {
  if (activeDownload) {
    activeDownload.aborted = true;
    if (typeof activeDownload.cancel === 'function') {
      activeDownload.cancel();
    }
    resetDownloadTemp(activeDownload.dirPath);
    activeDownload = null;
  }
}

async function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

// Takes NO URL/name args from renderer — uses main-process state only! (C3, H8)
async function downloadUpdate(onProgress) {
  if (activeDownload) {
    return { ok: false, error: 'An update download is already in progress.' };
  }
  if (!lastCheckState || !lastCheckState.downloadUrl) {
    return { ok: false, error: 'No verified update is available. Click Check for Updates first.' };
  }
  if (!lastCheckState.sha256AssetUrl) {
    return {
      ok: false,
      error: 'Release is missing a SHA-256 checksum file (.sha256). Refusing to download/run an unverified installer — use View Release instead.'
    };
  }

  const el = getElectron();
  if (!el || !el.app) {
    return { ok: false, error: 'Electron app context unavailable.' };
  }

  const stateSnapshot = { ...lastCheckState };
  const tempRoot = el.app.getPath('temp');
  const dirPath = path.join(tempRoot, `ott-play-upd-${crypto.randomBytes(8).toString('hex')}`);
  const randomBase = `installer-${crypto.randomBytes(8).toString('hex')}`;
  const partPath = path.join(dirPath, `${randomBase}.part`);
  const finalPath = path.join(dirPath, `${randomBase}.exe`);

  const dlToken = { aborted: false, dirPath, partPath, cancel: null };
  activeDownload = dlToken;

  // Clean any prior verified download directory
  if (verifiedDownload && verifiedDownload.dirPath) {
    resetDownloadTemp(verifiedDownload.dirPath);
    verifiedDownload = null;
  }

  try {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });

    // 1. Fetch & parse published SHA-256 checksum first
    const csRes = await requestTextWithRedirects(
      stateSnapshot.sha256AssetUrl,
      { 'User-Agent': `OTT-Play/${el.app.getVersion()}` },
      { maxBytes: MAX_CHECKSUM_BYTES, timeoutMs: 12000 }
    );
    if (csRes.statusCode < 200 || csRes.statusCode >= 300) {
      throw new Error('Could not fetch release SHA-256 checksum.');
    }
    const expectedSha256 = parseExpectedSha256(csRes.text, stateSnapshot.assetName || EXACT_INSTALLER_NAME);
    if (!expectedSha256) {
      throw new Error('Release checksum file did not contain a valid SHA-256 entry for OTT-Play-Setup.exe.');
    }

    // 2. Download to private temp .part file with hard cap + expected size check
    const res = await downloadStreamToFile(
      stateSnapshot.downloadUrl,
      partPath,
      stateSnapshot.assetSize,
      appConfig.MAX_INSTALLER_BYTES,
      onProgress,
      dlToken
    );

    // 3. Verify SHA-256 BEFORE renaming to .exe
    if (res.sha256.toLowerCase() !== expectedSha256.toLowerCase()) {
      throw new Error('Downloaded installer failed SHA-256 verification. Aborting.');
    }

    fs.renameSync(partPath, finalPath);
    verifiedDownload = {
      filePath: finalPath,
      dirPath,
      expectedSha256,
      tagName: stateSnapshot.tagName
    };
    return { ok: true, bytes: res.received, verified: true, tagName: stateSnapshot.tagName };
  } catch (err) {
    resetDownloadTemp(dirPath);
    return { ok: false, error: err && err.message ? err.message : 'Download failed.' };
  } finally {
    if (activeDownload === dlToken) {
      activeDownload = null;
    }
  }
}

// Takes NO path arg from renderer — runs ONLY the main-process verified download! (C3)
async function runInstaller() {
  if (!verifiedDownload || !verifiedDownload.filePath || !verifiedDownload.expectedSha256) {
    return { ok: false, error: 'No verified downloaded installer is ready.' };
  }
  const { filePath, expectedSha256 } = verifiedDownload;
  if (!fs.existsSync(filePath)) {
    verifiedDownload = null;
    return { ok: false, error: 'Downloaded installer file is no longer available.' };
  }

  // Re-verify SHA-256 immediately before launch (TOCTOU guard)
  try {
    const actual = await computeFileSha256(filePath);
    if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
      resetDownloadTemp(verifiedDownload.dirPath);
      verifiedDownload = null;
      return { ok: false, error: 'Installer integrity check failed before launch. Aborted.' };
    }
  } catch {
    return { ok: false, error: 'Could not verify downloaded installer.' };
  }

  const el = getElectron();
  if (!el || !el.shell) {
    return { ok: false, error: 'Shell unavailable.' };
  }
  const errMsg = await el.shell.openPath(filePath);
  if (errMsg) {
    return { ok: false, error: errMsg };
  }
  return { ok: true };
}

module.exports = {
  checkForUpdates,
  downloadUpdate,
  cancelDownload,
  runInstaller,
  compareSemver,
  parseExpectedSha256,
  pickInstallerAsset,
  pickChecksumAsset,
  isAllowedGithubUrl,
  isRepoConfigured,
  getAllReleasesUrl,
  getLastReleaseHtmlUrl
};
