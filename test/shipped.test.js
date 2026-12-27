// Starts the app exactly as users do and checks that it reads the config file
// next to itself. Set SHIPPED_EXE (what to run) and SHIPPED_DIR (where the app is).
const test = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { SHIPPED_EXE, SHIPPED_DIR } = process.env;

test('shipped app opens the URL from the config file beside it', { skip: !SHIPPED_EXE, timeout: 90000 }, async () => {
  const file = path.join(SHIPPED_DIR, 'site-config.json');
  let visited;
  const visit = new Promise((resolve) => { visited = resolve; });
  const server = http.createServer((_req, res) => { res.end('ok'); visited(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // 'wx' refuses to overwrite a real config.
  fs.writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}/` }), { flag: 'wx' });
  const child = spawn(path.resolve(SHIPPED_EXE), { stdio: 'ignore' });
  try {
    await Promise.race([visit, new Promise((_, reject) => child.once('error', reject))]);
  } finally {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
    else child.kill();
    server.closeAllConnections();
    server.close();
    fs.rmSync(file);
  }
});
