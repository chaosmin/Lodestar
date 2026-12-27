const { app, BrowserWindow, WebContentsView, Menu, clipboard, dialog, ipcMain, session, shell } = require('electron');
const path = require('node:path');
const { CONFIG_NAME, resolveConfigDir, normalizeUrl, loadConfig, saveConfig } = require('./config');

const isMac = process.platform === 'darwin';
const TOOLBAR_HEIGHT = 80; // keep in sync with --toolbar-height in ui/style.css
const ERR_ABORTED = -3;

const configDir = resolveConfigDir({
  packaged: app.isPackaged,
  platform: process.platform,
  exePath: app.getPath('exe'),
  appPath: app.getAppPath(),
  env: process.env,
});
const configPath = path.join(configDir, CONFIG_NAME);
const config = loadConfig(configDir);

// Cookies and logins live in a profile named by the config file, so deleting the
// file is a full reset and copies of the app for different sites stay separate.
app.setPath('userData', path.join(app.getPath('userData'), 'profiles', config.profile));

// Some sites refuse to sign in when the user agent mentions Electron.
app.userAgentFallback = app.userAgentFallback
  .replace(/\sElectron\/\S+/, '')
  .replace(new RegExp(`\\s${app.getName()}/\\S+`, 'i'), '');

let win = null;
let tabs = [];
let activeId = null;
let nextId = 1;
let htmlFullScreen = false;
let closingWindow = false;
const closedUrls = [];

const activeTab = () => tabs.find((tab) => tab.id === activeId);

// ---------- layout and state ----------

function layout() {
  if (!win || win.isDestroyed()) return;
  const { width, height } = win.getContentBounds();
  const top = htmlFullScreen ? 0 : TOOLBAR_HEIGHT;
  for (const tab of tabs) {
    tab.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
    // Errors are drawn by the toolbar page, underneath the tab view.
    tab.view.setVisible(tab.id === activeId && !tab.error);
  }
}

function pushState() {
  if (!win || win.isDestroyed()) return;
  const tab = activeTab();
  const history = tab?.view.webContents.navigationHistory;
  win.setTitle(tab?.title || app.getName());
  win.webContents.send('state', {
    setup: !config.url,
    configPath,
    activeId,
    canGoBack: history?.canGoBack() ?? false,
    canGoForward: history?.canGoForward() ?? false,
    tabs: tabs.map(({ id, title, url, favicon, loading, error }) => ({ id, title, url, favicon, loading, error })),
  });
}

function refresh() {
  layout();
  pushState();
}

// ---------- tabs ----------

function addTab({ url, webContents, background = false }) {
  const view = new WebContentsView(
    webContents ? { webContents } : { webPreferences: { sandbox: true, contextIsolation: true } },
  );
  const tab = { id: nextId++, view, title: '', url: url || '', favicon: null, loading: true, error: null, hung: false };
  const index = tabs.findIndex((item) => item.id === activeId);
  tabs.splice(webContents || background ? index + 1 : tabs.length, 0, tab);
  view.setBackgroundColor('#ffffff');
  win.contentView.addChildView(view);
  wireTab(tab);
  if (background) refresh();
  else activateTab(tab.id);
  if (!webContents) view.webContents.loadURL(url).catch(() => {}); // reported by did-fail-load
  return tab;
}

function wireTab(tab) {
  const contents = tab.view.webContents;
  const update = (changes) => {
    Object.assign(tab, changes);
    refresh();
  };
  wireContents(contents);

  contents.on('page-title-updated', (_event, title) => update({ title }));
  contents.on('page-favicon-updated', (_event, icons) => update({ favicon: icons[0] || null }));
  contents.on('did-start-loading', () => update({ loading: true }));
  contents.on('did-stop-loading', () => update({ loading: false }));
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) update({ error: null });
  });
  contents.on('did-navigate', (_event, url) => update({ url, favicon: null, title: contents.getTitle() }));
  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (isMainFrame) update({ url });
  });
  contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (isMainFrame && code !== ERR_ABORTED) update({ url, title: url, error: `${description} (${code})` });
  });
  contents.on('render-process-gone', (_event, { reason }) => {
    if (reason !== 'clean-exit') update({ loading: false, error: `页面进程已退出 (${reason})` });
  });
  contents.on('unresponsive', () => { tab.hung = true; });
  contents.on('responsive', () => { tab.hung = false; });
  contents.on('enter-html-full-screen', () => {
    htmlFullScreen = true;
    win.setFullScreen(true);
    layout();
  });
  contents.on('leave-html-full-screen', () => {
    htmlFullScreen = false;
    win.setFullScreen(false);
    layout();
  });
  contents.on('will-prevent-unload', () => { closingWindow = false; });
  contents.once('destroyed', () => removeTab(tab));
}

function removeTab(tab) {
  const index = tabs.indexOf(tab);
  if (index < 0) return;
  tabs.splice(index, 1);
  if (tab.url) closedUrls.push(tab.url);
  if (!win || win.isDestroyed()) return;
  win.contentView.removeChildView(tab.view);
  if (!tabs.length) {
    win.destroy();
  } else if (activeId === tab.id) {
    htmlFullScreen = false;
    activateTab(tabs[Math.min(index, tabs.length - 1)].id);
  } else {
    refresh();
  }
}

function activateTab(id) {
  const tab = tabs.find((item) => item.id === id);
  if (!tab) return;
  activeId = id;
  refresh();
  tab.view.webContents.focus();
}

// Runs the page's "unsaved changes" check first; the tab goes away on 'destroyed'.
function closeTab(tab) {
  tab?.view.webContents.close({ waitForBeforeUnload: !tab.hung && !tab.error });
}

function cycleTab(step) {
  if (!tabs.length) return;
  const index = tabs.findIndex((tab) => tab.id === activeId);
  activateTab(tabs[(index + step + tabs.length) % tabs.length].id);
}

const newTab = () => config.url && addTab({ url: config.url });
const reopenTab = () => closedUrls.length && addTab({ url: closedUrls.pop() });

// ---------- behavior shared by tabs and popup windows ----------

function wireContents(contents) {
  contents.setWindowOpenHandler(({ url, disposition }) => {
    if (!/^(https?:|about:blank|blob:)/i.test(url)) {
      // mailto:, tel: and similar go through the permission prompt below.
      openExternal(url, contents);
      return { action: 'deny' };
    }
    // window.open() with size features, e.g. OAuth sign-in: keep it a real popup.
    if (disposition === 'new-window') return { action: 'allow', outlivesOpener: true };
    return {
      action: 'allow',
      outlivesOpener: true, // otherwise closing a tab also closes the tabs it opened
      createWindow: (options) =>
        addTab({ url, webContents: options.webContents, background: disposition === 'background-tab' })
          .view.webContents,
    };
  });
  contents.on('did-create-window', (child) => {
    if (child !== win) wireContents(child.webContents);
  });
  contents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      message: '要离开此页面吗？',
      detail: '你所做的更改可能不会保存。',
      buttons: ['离开', '取消'],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice === 0) event.preventDefault();
  });
  contents.on('context-menu', (_event, params) => showContextMenu(contents, params));
}

function showContextMenu(contents, params) {
  const { editFlags, linkURL, mediaType, srcURL, selectionText, isEditable, x, y } = params;
  const items = [];
  if (/^https?:/i.test(linkURL)) {
    items.push(
      { label: '在新标签页中打开链接', click: () => addTab({ url: linkURL, background: true }) },
      { label: '复制链接地址', click: () => clipboard.writeText(linkURL) },
      { type: 'separator' },
    );
  }
  if (mediaType === 'image') {
    items.push(
      { label: '复制图片', click: () => contents.copyImageAt(x, y) },
      { label: '图片另存为…', click: () => contents.downloadURL(srcURL) },
      { type: 'separator' },
    );
  }
  if (isEditable) {
    items.push(
      { label: '剪切', enabled: editFlags.canCut, click: () => contents.cut() },
      { label: '复制', enabled: editFlags.canCopy, click: () => contents.copy() },
      { label: '粘贴', enabled: editFlags.canPaste, click: () => contents.paste() },
      { label: '全选', click: () => contents.selectAll() },
      { type: 'separator' },
    );
  } else if (selectionText.trim()) {
    items.push({ label: '复制', click: () => contents.copy() }, { type: 'separator' });
  }
  const history = contents.navigationHistory;
  items.push(
    { label: '后退', enabled: history.canGoBack(), click: () => history.goBack() },
    { label: '前进', enabled: history.canGoForward(), click: () => history.goForward() },
    { label: '重新加载', click: () => contents.reload() },
    { type: 'separator' },
    { label: '检查', click: () => contents.inspectElement(x, y) },
  );
  Menu.buildFromTemplate(items).popup();
}

// ---------- permissions ----------

const SILENT_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
const PROMPT_PERMISSIONS = {
  media: '使用摄像头或麦克风',
  geolocation: '获取你的位置',
  notifications: '发送通知',
  'clipboard-read': '读取剪贴板',
};
const decisions = new Map(); // "origin permission" -> boolean, until the app quits

const originOf = (url) => {
  try { return new URL(url).origin; } catch { return ''; }
};

async function ask(message) {
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', message, buttons: ['允许', '拒绝'], defaultId: 1, cancelId: 1,
  });
  return response === 0;
}

async function openExternal(url, contents) {
  if (/^(file|javascript|data):/i.test(url)) return;
  if (await ask(`${originOf(contents.getURL())} 想用其他应用打开：\n${url.slice(0, 200)}`)) {
    shell.openExternal(url).catch((error) => dialog.showErrorBox('无法打开', error.message));
  }
}

function setupPermissions() {
  session.defaultSession.setPermissionRequestHandler(async (_contents, permission, callback, details) => {
    if (SILENT_PERMISSIONS.has(permission)) return callback(true);
    const origin = originOf(details.requestingUrl);
    if (permission === 'openExternal') {
      return callback(await ask(`${origin} 想用其他应用打开：\n${String(details.externalURL).slice(0, 200)}`));
    }
    if (!PROMPT_PERMISSIONS[permission]) return callback(false);
    const key = `${origin} ${permission}`;
    if (!decisions.has(key)) decisions.set(key, await ask(`${origin} 想要${PROMPT_PERMISSIONS[permission]}`));
    callback(decisions.get(key));
  });
  session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) =>
    SILENT_PERMISSIONS.has(permission) || decisions.get(`${originOf(origin)} ${permission}`) === true);
}

// ---------- menu ----------

// Popup windows get reload, zoom and so on applied to themselves.
function targetContents() {
  const focused = BrowserWindow.getFocusedWindow();
  return focused && focused !== win ? focused.webContents : activeTab()?.view.webContents;
}

function closeCurrent() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && focused !== win) focused.close();
  else if (tabs.length) closeTab(activeTab());
  else win?.close();
}

function reload(ignoreCache = false) {
  const contents = targetContents();
  if (ignoreCache) contents?.reloadIgnoringCache();
  else contents?.reload();
}

function zoom(step) {
  const contents = targetContents();
  if (contents) contents.setZoomLevel(step ? contents.getZoomLevel() + step : 0);
}

function buildMenu() {
  const item = (label, accelerator, click, extra = {}) => ({ label, accelerator, click: () => click(), ...extra });
  const hidden = { visible: false };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: '文件',
      submenu: [
        item('新建标签页', 'CmdOrCtrl+T', newTab),
        item('重新打开关闭的标签页', 'CmdOrCtrl+Shift+T', reopenTab),
        item('关闭标签页', 'CmdOrCtrl+W', closeCurrent),
        { type: 'separator' },
        item('打印…', 'CmdOrCtrl+P', () => targetContents()?.print()),
        item('显示配置文件', undefined, () => shell.showItemInFolder(configPath)),
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit', label: '退出' }]),
      ],
    },
    { role: 'editMenu', label: '编辑' },
    {
      label: '查看',
      submenu: [
        item('重新加载', 'CmdOrCtrl+R', () => reload()),
        item('重新加载', 'F5', () => reload(), hidden),
        item('强制重新加载', 'CmdOrCtrl+Shift+R', () => reload(true)),
        item('主页', 'CmdOrCtrl+Shift+H', goHome),
        item('后退', isMac ? 'Cmd+[' : 'Alt+Left', () => targetContents()?.navigationHistory.goBack()),
        item('前进', isMac ? 'Cmd+]' : 'Alt+Right', () => targetContents()?.navigationHistory.goForward()),
        item('定位到地址栏', 'CmdOrCtrl+L', () => {
          win?.webContents.focus();
          win?.webContents.send('focus-address');
        }),
        { type: 'separator' },
        item('放大', 'CmdOrCtrl+Plus', () => zoom(0.5)),
        item('放大', 'CmdOrCtrl+=', () => zoom(0.5), hidden),
        item('缩小', 'CmdOrCtrl+-', () => zoom(-0.5)),
        item('实际大小', 'CmdOrCtrl+0', () => zoom(0)),
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
        item('开发者工具', isMac ? 'Alt+Cmd+I' : 'F12', () => targetContents()?.toggleDevTools()),
      ],
    },
    {
      label: '标签页',
      submenu: [
        item('下一个标签页', 'Ctrl+Tab', () => cycleTab(1)),
        item('上一个标签页', 'Ctrl+Shift+Tab', () => cycleTab(-1)),
        ...Array.from({ length: 9 }, (_, i) =>
          item(`标签页 ${i + 1}`, `CmdOrCtrl+${i + 1}`, () => {
            const tab = i === 8 ? tabs.at(-1) : tabs[i];
            if (tab) activateTab(tab.id);
          }, hidden)),
      ],
    },
  ]));
}

function goHome() {
  activeTab()?.view.webContents.loadURL(config.url).catch(() => {});
}

// ---------- toolbar and setup page ----------

const actions = {
  ready: pushState,
  'new-tab': newTab,
  'activate-tab': (id) => activateTab(id),
  'close-tab': (id) => closeTab(tabs.find((tab) => tab.id === id)),
  back: () => activeTab()?.view.webContents.navigationHistory.goBack(),
  forward: () => activeTab()?.view.webContents.navigationHistory.goForward(),
  reload: () => activeTab()?.view.webContents.reload(),
  stop: () => activeTab()?.view.webContents.stop(),
  home: goHome,
  navigate: (input) => {
    const url = normalizeUrl(input);
    const contents = activeTab()?.view.webContents;
    if (!url || !contents) return false;
    contents.loadURL(url).catch(() => {});
    contents.focus();
    return true;
  },
  setup: (input) => {
    if (config.url) return null;
    const url = normalizeUrl(input);
    if (!url) return '网址无效，请输入 http 或 https 网址，例如 https://example.com';
    try {
      saveConfig(configDir, { url, profile: config.profile });
    } catch (error) {
      return configDir.includes('/AppTranslocation/')
        ? 'macOS 正在隔离运行此应用。请退出，用访达把应用移动到其他文件夹（如“应用程序”），再重新打开。'
        : `无法写入 ${configPath}：${error.message}。请把应用移动到有写入权限的文件夹。`;
    }
    config.url = url;
    addTab({ url });
    return null;
  },
};

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 480,
    minHeight: 320,
    title: app.getName(),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true },
  });
  win.on('page-title-updated', (event) => event.preventDefault());
  win.on('resize', layout);
  win.on('close', (event) => {
    // Give every tab the chance to ask about unsaved changes. The window is
    // destroyed when the last tab is gone.
    if (!tabs.length) return;
    event.preventDefault();
    if (closingWindow) return;
    closingWindow = true;
    for (const tab of [...tabs]) closeTab(tab);
  });
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  if (config.url) addTab({ url: config.url });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    ipcMain.handle('action', (event, name, arg) => {
      if (event.sender !== win?.webContents || !Object.hasOwn(actions, name)) return undefined;
      const result = actions[name](arg);
      return ['navigate', 'setup'].includes(name) ? result : undefined;
    });
    setupPermissions();
    buildMenu();
    createWindow();
  });
}
