const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CONFIG_NAME, resolveConfigDir, normalizeUrl, loadConfig, saveConfig } = require('../src/config');

test('normalizeUrl', () => {
  const cases = {
    'example.com': 'https://example.com/',
    ' https://a.com/x?y=1#z ': 'https://a.com/x?y=1#z',
    'localhost:3000/a': 'http://localhost:3000/a',
    '192.168.1.5': 'http://192.168.1.5/',
    'nas.local:5000': 'https://nas.local:5000/',
    'http://例子.中国/': 'http://xn--fsqu00a.xn--fiqs8s/',
  };
  for (const [input, expected] of Object.entries(cases)) assert.equal(normalizeUrl(input), expected, input);
  for (const bad of ['', '  ', null, undefined, 'a b', 'file:///etc/passwd', 'javascript:alert(1)', 'ftp://a.com', 'https://']) {
    assert.equal(normalizeUrl(bad), null, String(bad));
  }
});

test('resolveConfigDir puts the file next to the app', { skip: process.platform === 'win32' }, () => {
  const base = { packaged: true, appPath: '/src', env: {} };
  assert.equal(resolveConfigDir({ ...base, platform: 'darwin', exePath: '/Apps/S.app/Contents/MacOS/S' }), '/Apps');
  assert.equal(resolveConfigDir({ ...base, platform: 'win32', exePath: '/dir/S.exe' }), '/dir');
  assert.equal(
    resolveConfigDir({ ...base, platform: 'win32', exePath: '/tmp/x/S.exe', env: { PORTABLE_EXECUTABLE_DIR: '/usb' } }),
    '/usb',
  );
  assert.equal(resolveConfigDir({ ...base, packaged: false, platform: 'darwin', exePath: '/e' }), '/src');
});

test('load and save', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodestar-config-'));
  try {
    assert.equal(loadConfig(dir).url, null);
    const profile = loadConfig(dir).profile;
    saveConfig(dir, { url: 'https://a.com/', profile });
    assert.deepEqual(loadConfig(dir), { url: 'https://a.com/', profile });

    // Hand-edited files: BOM, unsafe profile, broken JSON.
    fs.writeFileSync(path.join(dir, CONFIG_NAME), '\uFEFF{"url":"b.com","profile":"../../x"}');
    assert.equal(loadConfig(dir).url, 'https://b.com/');
    assert.match(loadConfig(dir).profile, /^[0-9a-f-]{36}$/);
    fs.writeFileSync(path.join(dir, CONFIG_NAME), '{oops');
    assert.equal(loadConfig(dir).url, null);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
