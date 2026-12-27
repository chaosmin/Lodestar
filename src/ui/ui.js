const $ = (id) => document.getElementById(id);
const { action, onState, onFocusAddress } = window.browser;
let state = { tabs: [] };
let shownTab = null;

function renderTab(tab) {
  const element = document.createElement('div');
  element.className = 'tab';
  element.title = tab.title || tab.url;
  element.setAttribute('role', 'tab');
  element.setAttribute('aria-selected', String(tab.id === state.activeId));

  if (tab.loading) {
    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    element.append(spinner);
  } else if (tab.favicon) {
    const icon = document.createElement('img');
    icon.alt = '';
    icon.onerror = () => icon.remove();
    icon.src = tab.favicon;
    element.append(icon);
  }

  const title = document.createElement('span');
  title.className = 'title';
  title.textContent = tab.title || tab.url || '新标签页';

  const close = document.createElement('button');
  close.className = 'close';
  close.textContent = '×';
  close.setAttribute('aria-label', '关闭标签页');
  close.onclick = () => action('close-tab', tab.id);

  element.append(title, close);
  // mousedown, because a re-render between press and release would lose the click.
  element.onmousedown = (event) => {
    if (event.target === close) return;
    if (event.button === 0) action('activate-tab', tab.id);
    if (event.button === 1) {
      event.preventDefault();
      action('close-tab', tab.id);
    }
  };
  return element;
}

onState((next) => {
  const tabsChanged = JSON.stringify([next.tabs, next.activeId]) !== JSON.stringify([state.tabs, state.activeId]);
  state = next;
  const active = state.tabs.find((tab) => tab.id === state.activeId);

  const firstSetup = state.setup && $('setup').hidden;
  $('setup').hidden = !state.setup;
  $('toolbar').hidden = state.setup;
  $('config-path').textContent = state.configPath;
  if (firstSetup) $('setup-url').focus();

  if (tabsChanged) $('tabs').replaceChildren(...state.tabs.map(renderTab));
  $('back').disabled = !state.canGoBack;
  $('forward').disabled = !state.canGoForward;
  $('reload').textContent = active?.loading ? '✕' : '↻';
  $('reload').title = active?.loading ? '停止加载' : '重新加载';

  // Do not overwrite what the user is typing, unless they switched tabs.
  if (document.activeElement !== $('address') || shownTab !== state.activeId) {
    $('address').value = active?.url ?? '';
    $('address').classList.remove('invalid');
  }
  shownTab = state.activeId;

  $('error').hidden = !active?.error;
  $('error-url').textContent = active?.url ?? '';
  $('error-detail').textContent = active?.error ?? '';
});

onFocusAddress(() => {
  $('address').focus();
  $('address').select();
});

for (const name of ['new-tab', 'back', 'forward', 'home']) $(name).onclick = () => action(name);
$('reload').onclick = () => {
  action(state.tabs.find((tab) => tab.id === state.activeId)?.loading ? 'stop' : 'reload');
};
$('retry').onclick = () => action('reload');

$('address').onfocus = () => $('address').select();
$('address').oninput = () => $('address').classList.remove('invalid');
$('nav').onsubmit = async (event) => {
  event.preventDefault();
  const ok = await action('navigate', $('address').value);
  $('address').classList.toggle('invalid', !ok);
  if (ok) $('address').blur();
};

$('setup-form').onsubmit = async (event) => {
  event.preventDefault();
  $('setup-error').textContent = (await action('setup', $('setup-url').value)) ?? '';
};

action('ready');
