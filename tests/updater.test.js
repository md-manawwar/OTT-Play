const test = require('node:test');
const assert = require('node:assert/strict');
const updater = require('../src/main/updater');

test('compareSemver orders stable and prerelease versions accurately', () => {
  assert.equal(updater.compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(updater.compareSemver('1.0.1', '1.0.0'), 1);
  assert.equal(updater.compareSemver('1.0.0', '1.0.1'), -1);
  assert.equal(updater.compareSemver('1.10.0', '1.2.0'), 1);
  assert.equal(updater.compareSemver('v2.0.0-alpha.1', '2.0.0'), -1);
  assert.equal(updater.compareSemver('2.0.0-beta.2', '2.0.0-beta.1'), 1);
  assert.equal(updater.compareSemver('2.0.0-alpha.1', '2.0.0-alpha.beta'), -1);
});

test('isAllowedGithubUrl strictly allows only exact GitHub HTTPS hosts', () => {
  assert.equal(updater.isAllowedGithubUrl('https://github.com/md-manawwar/OTT-Play/releases'), true);
  assert.equal(updater.isAllowedGithubUrl('https://api.github.com/repos/md-manawwar/OTT-Play/releases/latest'), true);
  assert.equal(updater.isAllowedGithubUrl('https://objects.githubusercontent.com/abc'), true);
  assert.equal(updater.isAllowedGithubUrl('https://release-assets.githubusercontent.com/abc'), true);
  assert.equal(updater.isAllowedGithubUrl('https://evil.githubusercontent.com/abc'), false);
  assert.equal(updater.isAllowedGithubUrl('http://github.com/md-manawwar/OTT-Play'), false);
  assert.equal(updater.isAllowedGithubUrl('https://evil.com/OTT-Play-Setup.exe'), false);
});

test('pickInstallerAsset requires exact OTT-Play-Setup.exe name', () => {
  const assets = [
    { name: 'OTT-Play-Setup-evil.exe', browser_download_url: 'https://github.com/x/y' },
    { name: 'OTT-Play-Setup.exe', browser_download_url: 'https://github.com/md-manawwar/OTT-Play/releases/download/v1.0.1/OTT-Play-Setup.exe', size: 123 }
  ];
  assert.equal(updater.pickInstallerAsset(assets).name, 'OTT-Play-Setup.exe');
  assert.equal(updater.pickInstallerAsset([assets[0]]), null);
});

test('parseExpectedSha256 extracts matching digest strictly', () => {
  const hash = 'a'.repeat(64);
  assert.equal(updater.parseExpectedSha256(`${hash}  OTT-Play-Setup.exe\n`, 'OTT-Play-Setup.exe'), hash);
  assert.equal(updater.parseExpectedSha256(`${hash}\n`, 'OTT-Play-Setup.exe'), hash);
  assert.equal(updater.parseExpectedSha256(`${hash}  other-file.exe\n`, 'OTT-Play-Setup.exe'), null);
  assert.equal(updater.parseExpectedSha256('not-a-hash', 'OTT-Play-Setup.exe'), null);
});
