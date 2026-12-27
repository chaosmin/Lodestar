const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const CONFIG_NAME = 'site-config.json';
const PROFILE_PATTERN = /^[0-9a-f-]{36}$/;

// Directory that holds the app itself: next to the .app bundle on macOS,
// next to the .exe on Windows.
function resolveConfigDir({ packaged, platform, exePath, appPath, env }) {
  if (env.LODESTAR_CONFIG_DIR) return env.LODESTAR_CONFIG_DIR;
  if (!packaged) return appPath;
  if (platform === 'darwin') return path.resolve(exePath, '..', '..', '..', '..');
  // The portable build unpacks itself to a temp dir; this variable points at the real .exe.
  return env.PORTABLE_EXECUTABLE_DIR || path.dirname(exePath);
}

// Returns a normalized http(s) URL, or null when the input is not one.
function normalizeUrl(input) {
  const text = String(input ?? '').trim();
  if (!text || /\s/.test(text)) return null;
  let candidate = text;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const isLocal = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?([/?#]|$)/i.test(text);
    candidate = `${isLocal ? 'http' : 'https'}://${text}`;
  }
  try {
    const url = new URL(candidate);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname ? url.href : null;
  } catch {
    return null;
  }
}

// Returns { url, profile }. url is null when the app still has to be set up.
function loadConfig(dir) {
  let raw = {};
  try {
    const text = fs.readFileSync(path.join(dir, CONFIG_NAME), 'utf8').replace(/^\uFEFF/, '');
    raw = JSON.parse(text) || {};
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn(`Ignoring unreadable config: ${error.message}`);
  }
  return {
    url: normalizeUrl(raw.url),
    profile: PROFILE_PATTERN.test(raw.profile) ? raw.profile : randomUUID(),
  };
}

function saveConfig(dir, config) {
  fs.writeFileSync(path.join(dir, CONFIG_NAME), `${JSON.stringify(config, null, 2)}\n`);
}

module.exports = { CONFIG_NAME, resolveConfigDir, normalizeUrl, loadConfig, saveConfig };
