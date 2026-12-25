const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('oneSwitch', {
  sdk: {
    info: () => ipcRenderer.invoke('sdk:info'),
    setCamera: (id) => ipcRenderer.invoke('sdk:setCamera', id),
    start: () => ipcRenderer.invoke('sdk:start'),
    stop: () => ipcRenderer.invoke('sdk:stop'),
    destroy: () => ipcRenderer.invoke('sdk:destroy'),
    onPreview: (cb) => {
      ipcRenderer.removeAllListeners('sdk:preview');
      ipcRenderer.on('sdk:preview', (_e, pixels, w, h, frameW, frameH) => cb(pixels, w, h, frameW, frameH));
    },
    onEvent: (cb) => {
      ipcRenderer.removeAllListeners('sdk:event');
      ipcRenderer.on('sdk:event', (_e, name, ...args) => cb(name, ...args));
    },
  },
  recording: {
    begin: (kind) => ipcRenderer.invoke('recording:begin', kind),
    append: (name, text) => ipcRenderer.invoke('recording:append', name, text),
    list: () => ipcRenderer.invoke('recording:list'),
    read: (name) => ipcRenderer.invoke('recording:read', name),
  },
  readSample: () => ipcRenderer.invoke('sample:read'),
  profile: {
    get: () => ipcRenderer.invoke('profile:get'),
    save: (json) => ipcRenderer.invoke('profile:save', json),
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    saveKey: (key) => ipcRenderer.invoke('settings:saveKey', key),
    removeKey: () => ipcRenderer.invoke('settings:removeKey'),
  },
  data: {
    openFolder: () => ipcRenderer.invoke('data:openFolder'),
    deleteAll: () => ipcRenderer.invoke('data:deleteAll'),
  },
});
