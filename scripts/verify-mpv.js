const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BIN_DIR = path.join(__dirname, '..', 'resources', 'bin');

// Pinned SHA-256 hashes computed from the local verified portable MPV build:
//   mpv v0.42.0-269-gafd386480 (built Dec 7 2026 00:13:17)
//   libplacebo v7.408.0 | FFmpeg N-129634-g20ecb7c5b
// TODO: Record the exact upstream download URL used when updating these binaries.
const EXPECTED_FILES = {
  'mpv.exe': 'ad41d7a5abc4369337a73c22a3b4189807b0b234153c9a93fb252273596c9949',
  'd3dcompiler_43.dll': '4b074a3976399dc735484f5d43d04b519b7bdee8ac719d9ab8ed6bd4e6be0345'
};

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    stream.on('error', reject);
  });
}

(async () => {
  if (process.env.OTT_SKIP_MPV_VERIFY === '1') {
    console.warn('[verify-mpv] Skipped because OTT_SKIP_MPV_VERIFY=1');
    return;
  }
  let ok = true;
  for (const [name, expected] of Object.entries(EXPECTED_FILES)) {
    const full = path.join(BIN_DIR, name);
    if (!fs.existsSync(full)) {
      console.error(`[verify-mpv] MISSING required binary: ${full}`);
      ok = false;
      continue;
    }
    const actual = await sha256File(full);
    if (actual !== expected.toLowerCase()) {
      console.error(`[verify-mpv] SHA-256 MISMATCH for ${name}\n  expected: ${expected}\n  actual:   ${actual}`);
      ok = false;
    } else {
      console.log(`[verify-mpv] OK ${name} (${actual.slice(0, 12)}...)`);
    }
  }
  if (!ok) {
    console.error('[verify-mpv] Build aborted. Place verified Windows x64 MPV binaries into resources/bin/.');
    process.exit(1);
  }
})();
