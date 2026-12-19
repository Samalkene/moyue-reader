const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('moyueDesktop', {
  isDesktop: true,
  version: process.env.npm_package_version || '1.0.0',
  ready: () => ipcRenderer.send('renderer-ready'),
  openPath: filePath => ipcRenderer.invoke('open-path', String(filePath || '')),
  openDefaultApps: () => ipcRenderer.invoke('open-default-apps'),
  getPathForFile: file => {
    try { return webUtils.getPathForFile(file); }
    catch { return ''; }
  },
});
