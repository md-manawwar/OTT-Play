const https = require('https');
const fs = require('fs');
const path = require('path');
const appConfig = require('./app-config');

function getElectron() {
  return require('electron');
}

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ALLOWED_GITHUB_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
]);

function isAllowedGithubUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_GITHUB_HOSTS.has(host) || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

function isRepoConfigured(repo) {
  const value = String(repo || '').trim();
  if (!value || /YOUR_USERNAME|YOUR_REPO|OWNER\/REPO/i.test(value)) return false;
  return REPO_PATTERN.test(value);
}

function parseSemver(version) {
  const cleaned = String(version || '').trim().replace(/^v/i, '').split('-')[0];
  const parts = cleaned.split('.').map((p) => {
    const n = parseInt(p, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

/**
 * Compare two semantic versions (strips leading 'v').
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

function requestHttpsJson(url, headers, timeoutMs = 9000, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    if (!isAllowedGithubUrl(url)) {
      reject(new Error('Blocked non-GitHub URL'));
      return;
    }

    const req = https.get(url, { headers, timeout: timeoutMs }, (res) => {
      const code = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && redirectsLeft > 0) {
        res.resume();
        let nextUrl;
        try {
          nextUrl = new URL(res.headers.location, url).toString();
        } catch {
          reject(new Error('Invalid redirect URL from GitHub.'));
          return;
        }
        requestHttpsJson(nextUrl, headers, timeoutMs, redirectsLeft - 1).then(resolve, reject);
        return;
      }

      let raw = '';
      res.setEncoding('utf8');
      res.on('error', reject);
      res.on('data', (chunk) => {
        if (raw.length < 2 * 1024 * 1024) raw += chunk;
      });
      res.on('end', () => {
        if (code >= 200 && code < 300) {
          try {
            resolve({ statusCode: code, data: JSON.parse(raw) });
          } catch {
            reject(new Error('Invalid JSON response from GitHub.'));
          }
        } else {
          resolve({ statusCode: code, data: null });
        }
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error('TIMEOUT'));
    });
    req.on('error', (err) => {
      reject(err);
    });
  });
}

function pickInstallerAsset(assets) {
  if (!Array.isArray(assets)) return null;
  const exeAssets = assets.filter(
    (a) => a && typeof a.name === 'string' && /\.exe$/i.test(a.name) && isAllowedGithubUrl(a.browser_download_url)
  );
  if (exeAssets.length === 0) return null;
  const exact = exeAssets.find((a) => /^OTT-Play-Setup\.exe$/i.test(a.name));
  const versioned = exeAssets.find((a) => /^OTT-Play-Setup.*\.exe$/i.test(a.name));
  const preferred = exeAssets.find((a) => /setup|installer/i.test(a.name));
  return exact || versioned || preferred || exeAssets[0];
}

function getAllReleasesUrl(repo = appConfig.GITHUB_REPO) {
  const clean = String(repo || '').trim();
  if (!isRepoConfigured(clean)) return '';
  return `https://github.com/${clean}/releases`;
}

async function checkForUpdates(currentVersion, opts = {}) {
  const version = String(currentVersion || '1.0.0').trim().replace(/^v/i, '');
  const repo = String(opts.repo !== undefined ? opts.repo : appConfig.GITHUB_REPO).trim();

  if (!isRepoConfigured(repo)) {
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
    const fetcher = typeof opts.fetchJson === 'function' ? opts.fetchJson : requestHttpsJson;
    res = await fetcher(apiUrl, headers, opts.timeoutMs || 9000);
  } catch (err) {
    const msg = err && err.message === 'TIMEOUT'
      ? 'Update check timed out. Please check your internet connection.'
      : 'Could not reach GitHub. You appear to be offline.';
    return {
      status: 'error',
      currentVersion: version,
      message: msg
    };
  }

  if (!res || typeof res.statusCode !== 'number') {
    return {
      status: 'error',
      currentVersion: version,
      message: 'Unexpected response while checking for updates.'
    };
  }

  if (res.statusCode === 404) {
    return {
      status: 'error',
      currentVersion: version,
      message: 'No published releases found for this repository yet.'
    };
  }

  if (res.statusCode === 403) {
    return {
      status: 'error',
      currentVersion: version,
      message: 'GitHub API rate limit reached. Please try again later.'
    };
  }

  if (res.statusCode < 200 || res.statusCode >= 300 || !res.data) {
    return {
      status: 'error',
      currentVersion: version,
      message: `GitHub returned HTTP ${res.statusCode} while checking for updates.`
    };
  }

  const release = res.data;
  const tagName = String(release.tag_name || '').trim();
  const latestVersion = tagName.replace(/^v/i, '');
  if (!latestVersion) {
    return {
      status: 'error',
      currentVersion: version,
      message: 'Latest release is missing a version tag.'
    };
  }

  const htmlUrl = isAllowedGithubUrl(release.html_url)
    ? release.html_url
    : `https://github.com/${repo}/releases/latest`;

  if (compareSemver(latestVersion, version) <= 0) {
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
  const rawNotes = String(release.body || '').trim();
  const notes = rawNotes.length > 360 ? `${rawNotes.slice(0, 357)}...` : rawNotes;

  return {
    status: 'update-available',
    currentVersion: version,
    latestVersion,
    tagName: tagName || `v${latestVersion}`,
    notes,
    htmlUrl,
    downloadUrl: asset ? asset.browser_download_url : '',
    assetName: asset ? asset.name : 'OTT-Play-Setup.exe',
    assetSize: asset && typeof asset.size === 'number' ? asset.size : 0,
    message: `Update available: v${latestVersion}`
  };
}

function downloadStreamWithRedirects(url, destPath, onProgress, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    if (!isAllowedGithubUrl(url)) {
      reject(new Error('Blocked non-GitHub download URL.'));
      return;
    }

    const req = https.get(
      url,
      {
        headers: { 'User-Agent': `OTT-Play/${getElectron().app.getVersion()}` },
        timeout: 30000
      },
      (res) => {
        const code = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(code) && res.headers.location && redirectsLeft > 0) {
          res.resume();
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, url).toString();
          } catch {
            reject(new Error('Invalid download redirect URL.'));
            return;
          }
          downloadStreamWithRedirects(nextUrl, destPath, onProgress, redirectsLeft - 1).then(resolve, reject);
          return;
        }

        if (code < 200 || code >= 300) {
          res.resume();
          reject(new Error(`Download failed (HTTP ${code}).`));
          return;
        }

        const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
        let received = 0;
        let lastEmit = 0;
        const fileStream = fs.createWriteStream(destPath);

        res.on('data', (chunk) => {
          received += chunk.length;
          const now = Date.now();
          if (typeof onProgress === 'function' && (now - lastEmit >= 120 || (total > 0 && received >= total))) {
            lastEmit = now;
            const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
            onProgress({ received, total, percent });
          }
        });

        res.pipe(fileStream);

        fileStream.on('finish', () => {
          fileStream.close(() => resolve({ ok: true, filePath: destPath, received, total }));
        });

        const fail = (err) => {
          fileStream.destroy();
          fs.unlink(destPath, () => {});
          reject(err);
        };

        res.on('error', fail);
        fileStream.on('error', fail);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Download timed out.'));
    });
    req.on('error', reject);
  });
}

async function downloadUpdate(downloadUrl, assetName, onProgress) {
  if (!isAllowedGithubUrl(downloadUrl)) {
    return { ok: false, error: 'Invalid or non-GitHub download URL.' };
  }
  const safeName = path.basename(String(assetName || 'OTT-Play-Setup.exe')).replace(/[\\/:*?"<>|]/g, '_');
  const finalName = /\.exe$/i.test(safeName) ? safeName : 'OTT-Play-Setup.exe';
  const downloadsDir = getElectron().app.getPath('downloads');
  const destPath = path.join(downloadsDir, finalName);

  try {
    const res = await downloadStreamWithRedirects(downloadUrl, destPath, onProgress);
    return { ok: true, filePath: res.filePath, bytes: res.received };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'Download failed.' };
  }
}

async function runInstaller(filePath) {
  if (!filePath || typeof filePath !== 'string' || !/\.exe$/i.test(filePath)) {
    return { ok: false, error: 'Invalid installer path.' };
  }
  if (!fs.existsSync(filePath)) {
    return { ok: false, error: 'Downloaded installer file not found.' };
  }
  const errMsg = await getElectron().shell.openPath(filePath);
  if (errMsg) {
    return { ok: false, error: errMsg };
  }
  return { ok: true };
}

module.exports = {
  checkForUpdates,
  downloadUpdate,
  runInstaller,
  compareSemver,
  isAllowedGithubUrl,
  isRepoConfigured,
  getAllReleasesUrl
};
