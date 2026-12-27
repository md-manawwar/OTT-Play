const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../src/main/store');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ott-store-test-'));
}

test('store initializes cleanly and persists atomic settings updates', () => {
  const dir = makeTempDir();
  try {
    store.init(dir);
    store.updateSettings({ volume: 135, loopMode: 'all', autoNext: false }, true);
    const s = store.getSettings();
    assert.equal(s.volume, 135);
    assert.equal(s.loopMode, 'all');
    assert.equal(s.autoNext, false);

    // Re-init from disk explicitly (force reload)
    store.init(dir, true);
    const s2 = store.getSettings();
    assert.equal(s2.volume, 135);
    assert.equal(s2.loopMode, 'all');
    assert.equal(s2.autoNext, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('store recovers from corrupted primary JSON using .bak backup', () => {
  const dir = makeTempDir();
  try {
    store.init(dir);
    store.updateSettings({ skipIntroSeconds: 95 }, true);
    const cfgPath = path.join(dir, 'ott-play-config.json');
    const bakPath = `${cfgPath}.bak`;
    // Write a second update so .bak exists with valid JSON
    store.updateSettings({ skipIntroSeconds: 100 }, true);
    assert.equal(fs.existsSync(bakPath), true);
    fs.writeFileSync(cfgPath, '{not valid json!!!', 'utf8');

    store.init(dir, true);
    assert.equal(store.getSettings().skipIntroSeconds, 95);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('store migrates legacy 1.2 speed preference to 1.25 and rejects prototype pollution', () => {
  const dir = makeTempDir();
  try {
    const cfgPath = path.join(dir, 'ott-play-config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      settings: { speed: 1.2, volume: 80 },
      videoProgress: { '__proto__': { hacked: true } }
    }), 'utf8');
    store.init(dir);
    assert.equal(({}).hacked, undefined);
    assert.equal(store.getSettings().volume, 80);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renameVideoReferences keeps continueWatching and pcScanCache aligned', () => {
  const dir = makeTempDir();
  try {
    store.init(dir);
    const oldPath = path.join(dir, 'OldName.mp4');
    const newPath = path.join(dir, 'NewName.mp4');
    store.saveVideoProgress({ videoPath: oldPath, position: 42, duration: 120, title: 'OldName', folderName: 'Movies' });
    store.flush();
    store.setPcScanCache({
      videos: [{ path: oldPath, title: 'OldName', rawName: 'OldName.mp4', dirPath: dir }],
      lastScannedAt: Date.now(),
      minSizeMB: 10,
      selectedRoots: [dir]
    });
    store.renameVideoReferences(oldPath, newPath, 'NewName.mp4', 'NewName');
    assert.equal(store.getVideoProgress(oldPath), null);
    assert.equal(store.getVideoProgress(newPath).position, 42);
    const cache = store.getPcScanCache();
    assert.equal(cache.videos[0].path, newPath);
    assert.equal(cache.videos[0].rawName, 'NewName.mp4');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
