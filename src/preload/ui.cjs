const { contextBridge, ipcRenderer } = require('electron');
// Only the browser's own windows load this file. Web pages get page.cjs instead.
contextBridge.exposeInMainWorld('portico', {
  call: (name, ...args) => ipcRenderer.invoke('ui', name, args).then((r) => { if (r.error) throw new Error(r.error); return r.value; }),
  on: (name, fn) => { const h = (_e, v) => fn(v); ipcRenderer.on(name, h); return () => ipcRenderer.off(name, h); },
});
