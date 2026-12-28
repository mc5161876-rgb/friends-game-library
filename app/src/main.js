import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } from 'electron'
import updater from 'electron-updater'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { isHttps, Library, REPO } from './library.js'
import { sendFile, sendGameFile, typeOf } from './serve.js'

const { autoUpdater } = updater
const here = fileURLToPath(new URL('.', import.meta.url))
const REFRESH_EVERY = 10 * 60_000
const UPDATE_EVERY = 6 * 60 * 60_000
const RELEASES = `https://github.com/${REPO}/releases/latest`

// Tests point these at a pretend GitHub. An installed app ignores them.
const testing = app.isPackaged ? {} : { folder: process.env.LIBRARY_FOLDER, api: process.env.LIBRARY_API, raw: process.env.LIBRARY_RAW }
if (testing.folder) app.setPath('userData', testing.folder)

protocol.registerSchemesAsPrivileged([
  { scheme: 'game', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } },
  { scheme: 'cover', privileges: { standard: true, secure: true } },
])

const library = new Library({
  folder: join(app.getPath('userData'), 'library'),
  ...(testing.api && { api: testing.api }),
  ...(testing.raw && { raw: testing.raw }),
})
const gameWindows = new Map()
let home
let problem = null
let refreshing = null
let update = null // null, 'install' (Windows, downloaded) or 'download' (Mac)

const openLink = (url) => isHttps(url) && shell.openExternal(url)

function view() {
  const { games, news, ready } = library.state
  return {
    games: Object.entries(games).map(([slug, game]) => ({
      slug,
      title: game.title,
      owner: game.owner,
      description: game.description,
      cover: `cover://${slug}/${game.files[game.cover].hash}`,
      online: Boolean(game.url),
      downloaded: Boolean(ready[slug]),
      size: Object.values(game.files).reduce((sum, file) => sum + file.size, 0),
    })),
    people: library.people(),
    me: library.me(),
    news,
    problem,
    loading: Boolean(refreshing),
    update,
  }
}
const show = () => home && !home.isDestroyed() && home.webContents.send('view', view())

function refresh() {
  refreshing ??= library
    .refresh()
    .then(() => (problem = null))
    .catch((error) => (problem = error instanceof TypeError || error.name === 'TimeoutError' ? "You're offline." : error.message))
    .finally(() => {
      refreshing = null
      show()
    })
  show()
  return refreshing
}

// After someone shares their name on GitHub, look for it when they come back. New issues can take a moment to show up.
const LOOK_AGAIN = [0, 4_000, 15_000]
let looking = false
async function lookForName() {
  if (looking || library.me().status !== 'unsent') return
  looking = true
  for (const wait of LOOK_AGAIN) {
    await new Promise((done) => setTimeout(done, wait))
    await library.readActivity().then(() => library.save()).catch(() => {})
    show()
    if (library.me().status !== 'unsent') break
  }
  looking = false
}

async function play(slug) {
  const open = gameWindows.get(slug)
  if (open) return open.focus()
  const game = await library.prepare(slug, (progress) => home?.webContents.send('progress', slug, progress))

  // Each game gets its own storage, and no access to the computer or to other games.
  const own = session.fromPartition(`persist:game-${slug}`)
  if (own.protocol.isProtocolHandled('game')) own.protocol.unhandle('game')
  own.protocol.handle('game', (request) => sendGameFile(library, slug, game, request))
  const allowed = new Set(['pointerLock', 'fullscreen', 'clipboard-sanitized-write'])
  own.setPermissionRequestHandler((_contents, permission, answer) => answer(allowed.has(permission)))
  own.setPermissionCheckHandler((_contents, permission) => allowed.has(permission))

  const start = game.url ?? `game://${slug}/${game.start.split('/').map(encodeURIComponent).join('/')}`
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    title: game.title,
    backgroundColor: '#17324d',
    webPreferences: { session: own, sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  gameWindows.set(slug, window)
  window.on('closed', () => gameWindows.delete(slug))
  window.on('page-title-updated', (event) => event.preventDefault())

  const { host, protocol: scheme } = new URL(start)
  const stays = (url) => URL.canParse(url) && new URL(url).host === host && new URL(url).protocol === scheme
  window.webContents.setWindowOpenHandler(({ url }) => {
    openLink(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event) => {
    if (stays(event.url)) return
    event.preventDefault()
    openLink(event.url)
  })
  window.webContents.on('will-redirect', (event) => {
    if (event.isMainFrame && !stays(event.url)) event.preventDefault()
  })
  // A game may ask "are you sure?" when it closes. Here that would silently stop the window from closing.
  window.webContents.on('will-prevent-unload', (event) => event.preventDefault())
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.key !== 'F11') return
    event.preventDefault()
    window.setFullScreen(!window.isFullScreen())
  })

  // A server that is off still sends a page, such as "This service has been suspended". The status says it isn't the game.
  let status = 200
  window.webContents.on('did-navigate', (_event, _url, code) => (status = code))
  try {
    await window.loadURL(start)
  } catch {
    if (window.isDestroyed()) return
    window.destroy()
    throw new Error(game.url ? "This game is online and didn't answer. Check your internet and try again." : "The game didn't open. Try again.")
  }
  if (status >= 400) {
    if (!window.isDestroyed()) window.destroy()
    const owner = library.people()[game.owner.toLowerCase()]?.name ?? game.owner
    throw new Error(`${game.title}'s server is offline. It may be waking up, so try again in a minute. If it stays offline, ${owner} needs to turn it back on.`)
  }
  if (!window.isDestroyed()) window.show()
}

function openHome() {
  home = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 480,
    minHeight: 500,
    title: 'Friends Game Library',
    backgroundColor: '#cfe6dc',
    webPreferences: { preload: join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  home.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  home.webContents.on('will-navigate', (event) => event.preventDefault())
  home.loadFile(join(here, '../ui/index.html'))
  home.on('focus', lookForName)
  home.on('closed', () => (home = null))
}

async function checkForUpdate() {
  if (process.platform === 'win32') return autoUpdater.checkForUpdates()
  // A Mac app can only update itself when it has a paid Apple signature, so point to the download instead.
  const latest = await library.ask('releases/latest')
  const newer = latest.tag_name.replace(/^v/, '').localeCompare(app.getVersion(), 'en', { numeric: true }) > 0
  if (newer) update = 'download'
  show()
}

const fromHome = (event) => home && event.sender === home.webContents
const answer = (name, work) => ipcMain.handle(name, (event, ...values) => (fromHome(event) ? work(...values) : null))
answer('view', view)
answer('refresh', refresh)
answer('play', async (slug) => {
  try {
    await play(slug)
    return null
  } catch (error) {
    return error instanceof TypeError ? "You're offline, and this game isn't downloaded yet." : error.message
  } finally {
    show()
  }
})
answer('open-link', (url) => void openLink(url))
answer('share-name', async (name, color) => {
  try {
    openLink(name === undefined ? library.sharePage() : await library.setName(name, color))
    return null
  } catch (error) {
    return error.message
  } finally {
    show()
  }
})
answer('skip-name', async () => {
  await library.skipName()
  show()
})
answer('update', () => (update === 'install' ? autoUpdater.quitAndInstall() : openLink(RELEASES)))

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (!home) return openHome()
    if (home.isMinimized()) home.restore()
    home.focus()
  })
  app.whenReady().then(async () => {
    // Windows menus add shortcuts such as Ctrl+W, which would close a game while someone is crouching and running.
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null)
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, reply) => reply(false))
    protocol.handle('cover', (request) => {
      const { hostname, pathname } = new URL(request.url)
      const game = library.state.games[hostname]
      if (!game || game.files[game.cover].hash !== pathname.slice(1)) return new Response('Not found', { status: 404 })
      return sendFile(library.filePath(pathname.slice(1)), typeOf(game.cover), request)
    })
    try {
      await library.open()
    } catch (error) {
      dialog.showErrorBox("The library couldn't open", error.message)
      return app.quit()
    }
    openHome()
    refresh()
    setInterval(refresh, REFRESH_EVERY)
    if (app.isPackaged) {
      autoUpdater.on('error', () => {}) // Offline or GitHub is busy. It checks again later.
      autoUpdater.on('update-downloaded', () => {
        update = 'install'
        show()
      })
      const check = () => checkForUpdate().catch(() => {})
      check()
      setInterval(check, UPDATE_EVERY)
    }
  })
  app.on('activate', () => app.isReady() && !home && openHome())
  app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit())
}
