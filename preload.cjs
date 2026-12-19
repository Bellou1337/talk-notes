const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, listener) {
  const wrapped = (_event, value) => listener(value);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

contextBridge.exposeInMainWorld('overlay', Object.freeze({
  getAppState: () => ipcRenderer.invoke('overlay:state'),
  prepareSpeech: () => ipcRenderer.invoke('overlay:prepare-speech'),
  answer: (payload) => ipcRenderer.invoke('overlay:answer', payload),
  transcribe: (payload) => ipcRenderer.invoke('overlay:transcribe', payload),
  cancel: (requestId) => ipcRenderer.invoke('overlay:cancel', requestId),
  setPinned: (enabled) => ipcRenderer.invoke('overlay:pin', enabled),
  minimize: () => ipcRenderer.invoke('overlay:minimize'),
  hide: () => ipcRenderer.invoke('overlay:hide'),
  close: () => ipcRenderer.invoke('overlay:close'),
  openDeck: (bytes) => ipcRenderer.invoke('overlay:open-deck', bytes),
  deckPage: (number) => ipcRenderer.invoke('overlay:deck-page', number),
  closeDeck: () => ipcRenderer.invoke('overlay:close-deck'),
  onShortcut: (listener) => subscribe('overlay:shortcut', listener),
  onVisibility: (listener) => subscribe('overlay:visibility', listener),
  onModelProgress: (listener) => subscribe('overlay:model-progress', listener),
  onDeckEvent: (listener) => subscribe('overlay:deck-event', listener),
}));
