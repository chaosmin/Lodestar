const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const root = path.join(__dirname, '..');
// Set APP_EXE to test a packaged build instead of the source tree.
const executablePath = process.env.APP_EXE || require('electron');

async function until(check, what) {
  const deadline = Date.now() + 20000;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out: ${what} (last: ${last})`);
}

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodestar-app-'));
  const hits = {};
  const agents = new Set();
  const server = http.createServer((req, res) => {
    hits[req.url] = (hits[req.url] || 0) + 1;
    agents.add(req.headers['user-agent']);
    res.setHeader('content-type', 'text/html');
    if (req.url === '/') res.setHeader('set-cookie', 'login=yes; Max-Age=9999');
    res.end(`<title>page ${req.url}</title><a id="blank" href="/blank" target="_blank">x</a>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const site = `http://127.0.0.1:${server.address().port}`;
  const running = new Set();
  t.after(async () => {
    for (const app of running) await app.evaluate(({ app: a }) => a.exit()).catch(() => {});
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  async function launch() {
    const app = await _electron.launch({
      executablePath,
      args: [...(process.env.APP_EXE ? [] : [root]), `--user-data-dir=${path.join(dir, 'data')}`],
      env: { ...process.env, LODESTAR_CONFIG_DIR: dir },
    });
    running.add(app);
    app.on('close', () => running.delete(app));
    const ui = await until(() => app.windows().find((page) => page.url().endsWith('/ui/index.html')), 'ui page');
    const tabs = () => ui.locator('.tab .title').allTextContents();
    const active = () => ui.locator('.tab[aria-selected=true] .title').textContent();
    const inTab = (code) => app.evaluate(({ webContents }, [script, suffix]) =>
      webContents.getAllWebContents().find((c) => c.getURL().endsWith(suffix)).executeJavaScript(script, true), code);
    const menu = (label) => app.evaluate(({ Menu }, text) => {
      const find = (items) => items.flatMap((i) => [i, ...(i.submenu ? find(i.submenu.items) : [])]);
      find(Menu.getApplicationMenu().items).find((i) => i.label === text).click();
    }, label);
    return { app, ui, tabs, active, inTab, menu };
  }
  return { dir, site, hits, agents, launch, file: path.join(dir, 'site-config.json') };
}

async function equal(get, expected, what) {
  let actual;
  try {
    await until(async () => JSON.stringify(actual = await get()) === JSON.stringify(expected), what);
  } catch {
    assert.deepEqual(actual, expected, what);
  }
}

test('first run asks for a URL, later runs open it, deleting the file resets', async (t) => {
  const { site, launch, file } = await setup(t);

  let { app, ui, tabs, inTab } = await launch();
  await ui.locator('#setup').waitFor();
  await ui.fill('#setup-url', 'file:///etc/passwd');
  await ui.press('#setup-url', 'Enter');
  await until(async () => (await ui.textContent('#setup-error')).includes('网址无效'), 'validation error');
  assert.equal(fs.existsSync(file), false);
  await ui.fill('#setup-url', site);
  await ui.press('#setup-url', 'Enter');
  await equal(tabs, ['page /'], 'tabs after setup');
  assert.equal(await ui.locator('#setup').isVisible(), false);
  assert.equal(JSON.parse(fs.readFileSync(file)).url, `${site}/`);
  await app.close();

  ({ app, ui, tabs, inTab } = await launch());
  await equal(tabs, ['page /'], 'tabs on second run');
  assert.match(await inTab(['document.cookie', '/']), /login=yes/);
  await app.close();

  fs.rmSync(file);
  ({ app, ui } = await launch());
  await ui.locator('#setup').waitFor();
  await app.close();
});

test('tabs, reload, navigation and errors', async (t) => {
  const { site, hits, agents, launch, file } = await setup(t);
  fs.writeFileSync(file, JSON.stringify({ url: site }));
  const { app, ui, tabs, active, inTab, menu } = await launch();
  await equal(tabs, ['page /'], 'initial tab');
  assert.ok([...agents].every((agent) => !/electron|lodestar/i.test(agent)), [...agents].join());

  // One tab: no strip, and the page fills the window.
  const pageTop = () => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].contentView.children
      .filter((v) => v.webContents && v.getVisible() && v.webContents.getURL().startsWith('http'))
      .map((v) => v.getBounds().y));
  const loaded = () => until(async () => (await ui.locator('.spinner').count()) === 0, 'loading finished');
  assert.equal(await ui.locator('#tab-strip').isVisible(), false);
  assert.deepEqual(await pageTop(), [0]);

  await loaded();
  const before = hits['/'];
  await menu('重新加载');
  await until(() => hits['/'] === before + 1, 'menu reload');
  await loaded();

  await menu('新建标签页');
  await equal(tabs, ['page /', 'page /'], 'new tab');
  await ui.locator('#tab-strip').waitFor();
  assert.deepEqual(await pageTop(), [38]);
  await app.evaluate(({ BrowserWindow }, url) => {
    BrowserWindow.getAllWindows()[0].contentView.children
      .find((v) => v.webContents && v.getVisible() && v.webContents.getURL().startsWith('http')).webContents.loadURL(url).catch(() => {});
  }, `${site}/two`);
  await equal(tabs, ['page /', 'page /two'], 'navigation');

  await inTab(["document.getElementById('blank').click()", '/two']);
  await equal(tabs, ['page /', 'page /two', 'page /blank'], 'target=_blank');
  await equal(active, 'page /blank', 'active tab');

  // window.open() keeps the link to its opener, and closing itself removes the tab.
  await inTab(["window.open('/opened').document; 0", '/blank']);
  await equal(active, 'page /opened', 'window.open tab');
  assert.equal(await inTab(['!!window.opener', '/opened']), true);
  await inTab(['window.close()', '/opened']);
  await equal(tabs, ['page /', 'page /two', 'page /blank'], 'self-closed tab');

  // Sized popups are separate windows, not tabs.
  await inTab(["window.open('/popup', '', 'width=300,height=300'); 0", '/blank']);
  // The request arrives before the popup has a URL, so wait for the loaded page.
  await until(() => app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().some((c) => c.getTitle() === 'page /popup')), 'popup');
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 2);
  assert.equal((await tabs()).length, 3);
  await inTab(['window.close()', '/popup']);

  await ui.locator('.tab').first().click();
  await equal(active, 'page /', 'switched tab');
  const visible = () => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].contentView.children
      .filter((v) => v.webContents && v.getVisible() && v.getBounds().y > 0).map((v) => v.webContents.getTitle()));
  assert.deepEqual(await visible(), ['page /']);

  await ui.locator('.tab').nth(1).locator('.close').click();
  await equal(tabs, ['page /', 'page /blank'], 'closed tab');
  await menu('重新打开关闭的标签页');
  await equal(active, 'page /two', 'reopened tab');
  await loaded();

  await app.evaluate(({ BrowserWindow }, url) => {
    BrowserWindow.getAllWindows()[0].contentView.children
      .find((v) => v.webContents && v.getVisible() && v.webContents.getURL().startsWith('http')).webContents.loadURL(url).catch(() => {});
  }, 'http://127.0.0.1:1/');
  await ui.locator('#error').waitFor();
  assert.deepEqual(await visible(), []);
  await menu('后退');
  await equal(active, 'page /two', 'back from error');
  assert.equal(await ui.locator('#error').isVisible(), false);

  // Back to one tab: the strip goes away again.
  await ui.locator('.tab[aria-selected=false] .close').first().click();
  await equal(async () => (await tabs()).length, 2, 'two tabs left');
  await ui.locator('.tab[aria-selected=false] .close').first().click();
  await ui.locator('#tab-strip').waitFor({ state: 'hidden' });
  assert.deepEqual(await pageTop(), [0]);

  const closed = app.waitForEvent('close');
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); }).catch(() => {});
  await closed;
});
