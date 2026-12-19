const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('deck', {
  bytes: () => ipcRenderer.invoke('deck:bytes'),
  send: event => ipcRenderer.send('deck:event', event),
  onPage: listener => ipcRenderer.on('deck:page', (_, number) => listener(number)),
});
