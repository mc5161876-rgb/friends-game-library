const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('library', {
  view: () => ipcRenderer.invoke('view'),
  refresh: () => ipcRenderer.invoke('refresh'),
  play: (slug) => ipcRenderer.invoke('play', slug),
  openLink: (url) => ipcRenderer.invoke('open-link', url),
  shareName: (name, color) => ipcRenderer.invoke('share-name', name, color),
  skipName: () => ipcRenderer.invoke('skip-name'),
  signIn: () => ipcRenderer.invoke('sign-in'),
  signInPage: () => ipcRenderer.invoke('sign-in-page'),
  cancelSignIn: () => ipcRenderer.invoke('cancel-sign-in'),
  signOut: () => ipcRenderer.invoke('sign-out'),
  pull: (number) => ipcRenderer.invoke('pull', number),
  playPull: (number, sha, slug) => ipcRenderer.invoke('play-pull', number, sha, slug),
  comment: (number, text) => ipcRenderer.invoke('comment', number, text),
  review: (number, sha, approve, text) => ipcRenderer.invoke('review', number, sha, approve, text),
  merge: (number, sha) => ipcRenderer.invoke('merge', number, sha),
  update: () => ipcRenderer.invoke('update'),
  onView: (listen) => ipcRenderer.on('view', (_event, view) => listen(view)),
  onProgress: (listen) => ipcRenderer.on('progress', (_event, slug, progress) => listen(slug, progress)),
})
