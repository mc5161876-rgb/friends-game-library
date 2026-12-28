import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, protocol, safeStorage, session, shell } from 'electron'
import updater from 'electron-updater'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { copyFile, link, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { Changes, inside } from './changes.js'
import { GitHub } from './github.js'
import { isHttps, Library, REPO } from './library.js'
import { readPull, whatICanDo } from './pull.js'
import { getPackages, runGame } from './run.js'
import { sendFile, sendGameFile, typeOf } from './serve.js'

const { autoUpdater } = updater
const here = fileURLToPath(new URL('.', import.meta.url))
const REFRESH_EVERY = 10 * 60_000
const UPDATE_EVERY = 6 * 60 * 60_000
const RELEASES = `https://github.com/${REPO}/releases/latest`

// Tests point these at a pretend GitHub. An installed app ignores them.
const testing = app.isPackaged ? {} : { folder: process.env.LIBRARY_FOLDER, api: process.env.LIBRARY_API, raw: process.env.LIBRARY_RAW, archives: process.env.LIBRARY_ARCHIVES, web: process.env.LIBRARY_WEB, clientId: process.env.LIBRARY_CLIENT_ID, changes: process.env.LIBRARY_CHANGES }
if (testing.folder) app.setPath('userData', testing.folder)

protocol.registerSchemesAsPrivileged([
  { scheme: 'game', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } },
  { scheme: 'cover', privileges: { standard: true, secure: true } },
])

// The computer's own password store locks the sign-in file, so copying the file isn't enough to use it.
const signInFile = join(app.getPath('userData'), 'sign-in')
const github = new GitHub({
  ...(testing.api && { api: testing.api, web: testing.web, clientId: testing.clientId }),
  load: async () => JSON.parse(safeStorage.decryptString(await readFile(signInFile))),
  store: async (saved) => {
    if (!saved) return rm(signInFile, { force: true })
    if (safeStorage.isEncryptionAvailable()) await writeFile(signInFile, safeStorage.encryptString(JSON.stringify(saved)), { mode: 0o600 })
  },
})
const library = new Library({
  folder: join(app.getPath('userData'), 'library'),
  github,
  ...(testing.raw && { raw: testing.raw, archives: testing.archives }),
})
// In the home folder, because Macs ask for permission before an app can use Documents.
const changes = new Changes({
  library,
  folder: testing.changes ?? join(app.getPath('home'), 'Friends Game Library'),
  trash: (path) => shell.trashItem(path),
})
const gameWindows = new Map()
let home
let problem = null
let refreshing = null
let signInProblem = null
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
      runs: Boolean(game.code),
      changing: Object.hasOwn(changes.all, slug),
      downloaded: Boolean(ready[slug]),
      size: Object.values(game.files).reduce((sum, file) => sum + file.size, 0),
    })),
    adding: changes.adding(),
    people: library.people(),
    me: library.me(),
    account: { ready: github.ready, login: github.login, code: github.signingIn?.code ?? null, problem: signInProblem },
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
  if (gameWindows.has(slug)) return gameWindows.get(slug).focus()
  const game = await library.prepare(slug, (progress) => home?.webContents.send('progress', slug, progress))
  await openGame({ key: slug, slug, game, title: game.title, storage: `persist:game-${slug}` })
}

// A pull request's version gets storage that disappears afterwards, so trying it can't touch your saved progress.
async function playPull(number, sha, slug, repo) {
  const key = `pull-${number}-${slug}`
  if (gameWindows.has(key)) return gameWindows.get(key).focus()
  const onProgress = (progress) => home?.webContents.send('progress', key, progress)
  const game = repo === library.repo ? await library.prepareFrom(sha, slug, onProgress) : await library.prepareCode(slug, sha, onProgress)
  await openGame({ key, slug, game, title: `${game.title}, pull request ${number}`, storage: `${key}-${sha}` })
}

// Plays an online game from this computer, for when its server is off. Friends can't join this one.
async function playHere(slug) {
  const key = `here-${slug}`
  if (gameWindows.has(key)) return gameWindows.get(key).focus()
  const game = await library.prepareCode(slug, null, (progress) => home?.webContents.send('progress', slug, progress))
  await openGame({ key, slug, game, title: `${game.title}, on this computer`, storage: `persist:${key}` })
}

// Starts a game's own server. Its files are laid out in a folder first, unless they already are.
const packages = join(app.getPath('userData'), 'library', 'packages')
const running = join(app.getPath('userData'), 'library', 'running')
const servers = new Set()
async function startServer(key, game) {
  const folder = game.folder ?? join(running, key)
  if (!game.folder) {
    await rm(folder, { recursive: true, force: true })
    for (const [path, { hash }] of Object.entries(game.files)) {
      const target = inside(folder, path)
      await mkdir(dirname(target), { recursive: true })
      // The server can't write, so it can share the library's copy instead of filling the disk.
      await link(library.filePath(hash), target).catch(() => copyFile(library.filePath(hash), target))
    }
  }
  const server = await runGame({ name: key, game: folder, run: game.run, packages: await getPackages(folder, packages) })
  servers.add(server)
  return {
    url: server.url,
    stop() {
      if (!servers.delete(server)) return
      server.stop()
      if (!game.folder) rm(folder, { recursive: true, force: true, maxRetries: 5 }).catch(() => {}) // Cleared at the next start too.
    },
  }
}

// While someone changes a game, they can play the old version and theirs, and take a picture of each.
async function playChange(slug, which) {
  const key = `${which}-${slug}`
  gameWindows.get(key)?.destroy() // It may be showing files from before the last edit.
  const { game: old } = changes.get(slug)
  const version = which === 'before' ? 'old' : await changes.version(slug)
  const game = which === 'before' ? old : await changes.playable(slug)
  const take = (window, chosen) => takePicture(window, slug, which, { version, chosen })
  const window = await openGame({ key, slug, game, title: `${old.title}, ${which === 'before' ? 'the old version' : 'your version'}. Press ${PICTURE_KEY} to pick the picture for your PR`, storage: key, takePicture: (window) => take(window, true) })
  if (!window || window.isDestroyed()) return
  const from = Date.now()
  const timer = setInterval(() => take(window, false).catch(() => {}), PICTURE_EVERY)
  window.on('closed', async () => {
    clearInterval(timer)
    if (which === 'after' && Object.hasOwn(changes.all, slug)) await changes.countPlay(slug, version, (Date.now() - from) / 1000)
    home?.webContents.send('change', slug)
  })
}

const PICTURE_KEY = process.platform === 'darwin' ? '⌘P' : 'Ctrl+P'
const PICTURE_EVERY = 15_000
async function takePicture(window, slug, which, about) {
  const picture = await window.webContents.capturePage()
  const { width } = picture.getSize()
  if (!width) return
  const kept = await changes.keepPicture(slug, which, (width > 1600 ? picture.resize({ width: 1600 }) : picture).toJPEG(85), about)
  if (kept && about.chosen && !window.isDestroyed()) window.setTitle('Got it. This picture goes on your PR.')
  home?.webContents.send('change', slug)
}

async function openGame({ key, slug, game, title, storage, takePicture }) {
  // Each game gets its own storage, and no access to the computer or to other games.
  const own = session.fromPartition(storage)
  if (own.protocol.isProtocolHandled('game')) own.protocol.unhandle('game')
  own.protocol.handle('game', (request) => sendGameFile(library, slug, game, request))
  const allowed = new Set(['pointerLock', 'fullscreen', 'clipboard-sanitized-write'])
  own.setPermissionRequestHandler((_contents, permission, answer) => answer(allowed.has(permission)))
  own.setPermissionCheckHandler((_contents, permission) => allowed.has(permission))

  const server = game.run ? await startServer(key, game) : null
  const start = server?.url ?? game.url ?? `game://${slug}/${game.start.split('/').map(encodeURIComponent).join('/')}`
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    title,
    backgroundColor: '#17324d',
    webPreferences: { session: own, sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  gameWindows.set(key, window)
  window.on('closed', () => {
    gameWindows.delete(key)
    server?.stop()
  })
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
    if (input.type !== 'keyDown') return
    if (takePicture && (process.platform === 'darwin' ? input.meta : input.control) && input.key.toLowerCase() === 'p') {
      event.preventDefault()
      if (!input.isAutoRepeat) takePicture(window).catch(() => window.isDestroyed() || window.setTitle("The picture didn't work. Try again."))
      return
    }
    if (input.key !== 'F11') return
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
    throw new Error(`${game.title}'s server is offline. It may be waking up, so try again in a minute. If it stays offline, ${owner} needs to turn it back on.${game.code ? ' You can still play by yourself.' : ''}`)
  }
  if (window.isDestroyed()) return null
  window.show()
  return window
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
answer('play-here', (slug) => attempt(playHere)(slug))
answer('open-link', (url) => void openLink(url))
// Runs something for the home screen, and returns what went wrong, or null.
const attempt = (work) => async (...values) => {
  try {
    await work(...values)
    return null
  } catch (error) {
    return error instanceof TypeError || error.name === 'TimeoutError' ? "You're offline. Try again when you're back online." : error.message
  } finally {
    show()
  }
}

const isRepo = (value) => library.repos().includes(value)
async function sendName() {
  await library.sendName()
  lookForName()
}
answer('share-name', attempt(async (name, color) => {
  if (name !== undefined) await library.setName(name, color)
  if (github.login) await sendName()
  else if (!github.ready) openLink(library.sharePage())
}))
answer('sign-in', attempt(async () => {
  signInProblem = null
  try {
    if (!(await github.signIn(show))) return
  } catch (error) {
    signInProblem = error.message
    throw error
  }
  show()
  await library.readActivity()
  if (library.me().status === 'unsent') await sendName()
}))
answer('sign-in-page', () => {
  if (!github.signingIn) return
  clipboard.writeText(github.signingIn.code)
  openLink(github.signingIn.page)
})
answer('cancel-sign-in', () => {
  github.cancelSignIn()
  signInProblem = null
  show()
})
answer('sign-out', attempt(() => github.signOut()))

const isNumber = (value) => Number.isSafeInteger(value) && value > 0
const isCommit = (value) => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
const words = (value) => (typeof value === 'string' ? value.trim().slice(0, 60_000) : '')
answer('pull', async (number, repo) => {
  if (!isNumber(number) || !isRepo(repo)) return null
  try {
    const pull = await readPull(library, number, repo)
    return { ...pull, can: whatICanDo(pull, github.login) }
  } catch (error) {
    return { problem: error instanceof TypeError || error.name === 'TimeoutError' ? "You're offline, so the chat can't load." : error.message }
  }
})
answer('play-pull', attempt(async (number, sha, slug, repo) => {
  if (isNumber(number) && isCommit(sha) && isRepo(repo) && typeof slug === 'string') await playPull(number, sha, slug, repo)
}))
answer('comment', attempt(async (number, text, repo) => {
  if (isNumber(number) && isRepo(repo) && words(text)) await github.write('POST', `issues/${number}/comments`, { body: words(text) }, repo)
}))
// The commit goes along, so an approval can't land on changes that arrived after the person looked.
answer('review', attempt(async (number, sha, approve, text, repo) => {
  if (!isNumber(number) || !isCommit(sha) || !isRepo(repo)) return
  if (!approve && !words(text)) throw new Error('Say what you want changed first.')
  await github.write('POST', `pulls/${number}/reviews`, { commit_id: sha, event: approve ? 'APPROVE' : 'REQUEST_CHANGES', body: words(text) }, repo)
}))
answer('merge', attempt(async (number, sha, repo) => {
  if (!isNumber(number) || !isCommit(sha) || !isRepo(repo)) return
  await github.write('PUT', `pulls/${number}/merge`, { sha, merge_method: 'squash' }, repo)
  refresh()
}))
answer('skip-name', async () => {
  await library.skipName()
  show()
})
// Everything for "Change this game". The name of the game has to be one the library knows.
const forGame = (work) => attempt(async (slug, ...rest) => {
  if (!Object.hasOwn(library.state.games, slug) && !Object.hasOwn(changes.all, slug)) throw new Error("That game isn't in the library any more.")
  await work(slug, ...rest)
})
answer('change-look', async (slug) => {
  try {
    return await changes.look(slug)
  } catch (error) {
    return { problem: error.message }
  }
})
answer('change-start', forGame((slug) => changes.start(slug, (progress) => home?.webContents.send('progress', `change-${slug}`, progress))))
answer('change-add', async (title, wish) => {
  if (!words(title) || !words(wish)) return { problem: 'Fill in both boxes first.' }
  try {
    const slug = await changes.add(words(title).slice(0, 60))
    return { slug, problem: await openClaude(slug, wish).then(() => null, (error) => error.message) }
  } catch (error) {
    return { problem: error.message }
  } finally {
    show()
  }
})
async function openClaude(slug, wish) {
  if (!words(wish)) throw new Error('Say what you want to change first.')
  try {
    await shell.openExternal(changes.claudeLink(slug, words(wish).slice(0, 4_000)))
  } catch {
    throw new Error("The Claude app didn't open. Get it from claude.com/download, or open the folder and use another AI app.")
  }
}
answer('change-claude', forGame(openClaude))
answer('change-folder', forGame(async (slug) => {
  const problem = await shell.openPath(changes.get(slug).dir)
  if (problem) throw new Error(problem)
}))
answer('change-play', forGame((slug, which) => playChange(slug, which === 'before' ? 'before' : 'after')))
answer('change-put-back', forGame((slug, path) => changes.putBack(slug, String(path))))
answer('change-throw-away', forGame(async (slug) => {
  for (const which of ['before', 'after']) gameWindows.get(`${which}-${slug}`)?.destroy()
  await changes.throwAway(slug)
}))
answer('change-send', forGame(async (slug, form) => {
  const [sentence, changed, proof] = [words(form?.sentence), words(form?.changed), words(form?.proof)]
  if (!sentence || !changed || !proof) throw new Error('Fill in all three boxes first, so the owner knows what they are looking at. The app fills in the last one when you play your version.')
  await changes.send(slug, { sentence, changed, proof })
  refresh()
}))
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
      await github.open()
      await library.open()
      await rm(running, { recursive: true, force: true }).catch(() => {}) // Left over if the app was closed suddenly.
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
  app.on('will-quit', () => servers.forEach((server) => server.stop()))
  app.on('activate', () => app.isReady() && !home && openHome())
  app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit())
}
