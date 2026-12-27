const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browser', {
  action: (name, arg) => ipcRenderer.invoke('action', name, arg),
  onState: (listener) => ipcRenderer.on('state', (_event, state) => listener(state)),
  onFocusAddress: (listener) => ipcRenderer.on('focus-address', () => listener()),
});
