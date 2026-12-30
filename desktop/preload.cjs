'use strict';
const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('soloReview', {
    save: (filename, text, type = 'json') => ipcRenderer.invoke('save-review', filename, text, type),
    reveal: () => ipcRenderer.invoke('reveal-review'),
    copy: text => ipcRenderer.invoke('copy-review', text),
  });
}
