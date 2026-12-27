const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const security = require('../src/main/security');

test('isValidCacheKey enforces strict 40-char lowercase SHA-1 hex', () => {
  assert.equal(security.isValidCacheKey('a'.repeat(40)), true);
  assert.equal(security.isValidCacheKey('0123456789abcdef'.repeat(2) + '01234567'), true);
  assert.equal(security.isValidCacheKey('A'.repeat(40)), false);
  assert.equal(security.isValidCacheKey('../' + 'a'.repeat(37)), false);
  assert.equal(security.isValidCacheKey('a'.repeat(39)), false);
  assert.equal(security.isValidCacheKey('a'.repeat(41)), false);
  assert.equal(security.isValidCacheKey(null), false);
});

test('isPathInsideDir rejects traversal and sibling prefix bypass', () => {
  const base = path.join(os.tmpdir(), 'ott-sec-base');
  assert.equal(security.isPathInsideDir(path.join(base, 'sub', 'a.jpg'), base, false), true);
  assert.equal(security.isPathInsideDir(path.join(base, '..', 'evil.jpg'), base, false), false);
  assert.equal(security.isPathInsideDir(base + '-evil/a.jpg', base, false), false);
});

test('validateRenameBaseName rejects invalid chars and Windows reserved names', () => {
  assert.equal(security.validateRenameBaseName('Good Movie 2026').ok, true);
  assert.equal(security.validateRenameBaseName('').ok, false);
  assert.equal(security.validateRenameBaseName('bad/name').ok, false);
  assert.equal(security.validateRenameBaseName('bad:name').ok, false);
  assert.equal(security.validateRenameBaseName('CON').ok, false);
  assert.equal(security.validateRenameBaseName('con.part').ok, false);
  assert.equal(security.validateRenameBaseName('NUL').ok, false);
  assert.equal(security.validateRenameBaseName('COM1').ok, false);
  assert.equal(security.validateRenameBaseName('LPT9').ok, false);
  assert.equal(security.validateRenameBaseName('trail.').ok, false);
});

test('sanitizeSettingsPatch allowlists keys and clamps ranges', () => {
  const clean = security.sanitizeSettingsPatch({
    volume: 999,
    skipIntroSeconds: 1,
    autoNextDelay: 999,
    defaultAudioLang: 'en',
    includeAppData: true,
    __proto__: { polluted: true },
    unknownKey: 'drop-me',
    loopMode: 'invalid'
  });
  assert.equal(clean.volume, 200);
  assert.equal(clean.skipIntroSeconds, 5);
  assert.equal('autoNextDelay' in clean, false);
  assert.equal(clean.defaultAudioLang, 'en');
  assert.equal(clean.includeAppData, true);
  assert.equal('unknownKey' in clean, false);
  assert.equal('loopMode' in clean, false);
  assert.equal(({}).polluted, undefined);
});

test('validateScanRootList rejects UNC and system dirs while accepting valid local folders', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ott-roots-'));
  try {
    const res = security.validateScanRootList([
      '\\\\server\\share\\videos',
      'C:\\Windows',
      'C:\\',
      tmpDir
    ]);
    assert.equal(res.ok, true);
    assert.equal(res.roots.includes(path.resolve(tmpDir)), true);
    assert.equal(res.rejected.length, 2);
    assert.equal(res.roots.some((r) => r.startsWith('\\\\')), false);
    assert.equal(res.roots.some((r) => r.toLowerCase() === 'c:\\windows'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hasUrlScheme and isUncPath block remote paths', () => {
  assert.equal(security.hasUrlScheme('http://example.com/v.mp4'), true);
  assert.equal(security.hasUrlScheme('file:///C:/v.mp4'), true);
  assert.equal(security.hasUrlScheme('C:\\Videos\\a.mp4'), false);
  assert.equal(security.isUncPath('\\\\server\\share\\a.mp4'), true);
  assert.equal(security.isUncPath('C:\\Videos\\a.mp4'), false);
});

test('validateScreenMode and validateResizeEdge enforce allowlists', () => {
  assert.deepEqual(security.validateScreenMode({ display: 'crop', aspect: '21:9' }), { display: 'crop', aspect: '21:9' });
  assert.deepEqual(security.validateScreenMode({ display: 'evil', aspect: '99:1' }), { display: 'fit', aspect: 'default' });
  assert.equal(security.validateResizeEdge('se'), 'se');
  assert.equal(security.validateResizeEdge('invalid'), null);
});
