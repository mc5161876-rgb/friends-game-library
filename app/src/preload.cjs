const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('library', {
  view: () => ipcRenderer.invoke('view'),
  refresh: () => ipcRenderer.invoke('refresh'),
  play: (slug) => ipcRenderer.invoke('play', slug),
  openLink: (url) => ipcRenderer.invoke('open-link', url),
  update: () => ipcRenderer.invoke('update'),
  onView: (listen) => ipcRenderer.on('view', (_event, view) => listen(view)),
  onProgress: (listen) => ipcRenderer.on('progress', (_event, slug, progress) => listen(slug, progress)),
})
