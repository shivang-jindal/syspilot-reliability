// The only surface exposed to the renderer. No filesystem or Node modules leak
// into the page; every call is a narrow, named IPC message.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('spDesktop', {
  isDesktop: true,
  loadSync: () => ipcRenderer.sendSync('sp:load'),
  saveSync: (data) => {
    const ok = ipcRenderer.sendSync('sp:save', data)
    if (ok !== true) throw new Error('The desktop data file could not be written')
  },
  clearSync: () => ipcRenderer.sendSync('sp:clear'),
  systemInfo: () => ipcRenderer.invoke('sp:system-info'),
  diskUsage: () => ipcRenderer.invoke('sp:disk-usage'),
  networkInterfaces: () => ipcRenderer.invoke('sp:network-interfaces'),
})
