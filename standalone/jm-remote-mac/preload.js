// The only bridge between JM Remote's windows and its main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jm', {
  // screen sharing worker
  onOffer: (fn) => ipcRenderer.on('offer', (_e, d) => fn(d)),
  onHangup: (fn) => ipcRenderer.on('hangup', () => fn()),
  answer: (d) => ipcRenderer.send('answer', d),
  input: (raw) => ipcRenderer.send('input', raw),
  rtcState: (s) => ipcRenderer.send('rtc-state', s),
  onToPhone: (fn) => ipcRenderer.on('to-phone', (_e, msg) => fn(msg)),
  onRecapture: (fn) => ipcRenderer.on('recapture', () => fn()),
  captureEnded: () => ipcRenderer.send('capture-ended'),
  // status window
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  getState: () => ipcRenderer.invoke('get-state'),
  pair: () => ipcRenderer.invoke('pair'),
  cancelPair: () => ipcRenderer.invoke('cancel-pair'),
  devices: () => ipcRenderer.invoke('devices'),
  removeDevice: (id) => ipcRenderer.invoke('remove-device', id),
  askAccessibility: () => ipcRenderer.invoke('ask-accessibility'),
  openSettings: (pane) => ipcRenderer.invoke('open-settings', pane),
  disconnect: () => ipcRenderer.invoke('disconnect'),
  restart: () => ipcRenderer.invoke('restart'),
});
