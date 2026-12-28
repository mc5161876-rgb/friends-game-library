// Runs a game that comes with its own server, such as Breakline, on this computer.
// The server is locked in: it can read its own files, but it can't write files, start programs or see anything else here.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { lstat, mkdir, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join, sep } from 'node:path'
import { x as unpack } from 'tar'
import { inside } from './changes.js'

const REGISTRY = 'https://registry.npmjs.org/'
const START_WITHIN = 30_000

// Gets the packages a game's package-lock.json asks for. Every download is checked, and no package gets to run anything.
// Returns the folder they are in, or null when the game needs none.
export async function getPackages(game, folder, registry = REGISTRY) {
  const text = await readFile(join(game, 'package-lock.json'), 'utf8').catch(() => null)
  if (!text) return null
  let packages
  try {
    packages = Object.entries(JSON.parse(text).packages).filter(([path, item]) => path.startsWith('node_modules/') && !item.dev && !item.optional && !item.link)
  } catch {
    throw new Error("The game's package-lock.json is broken. Ask Claude to fix it.")
  }
  if (!packages.length) return null
  const target = join(folder, createHash('sha256').update(JSON.stringify(packages)).digest('hex').slice(0, 20))
  if (existsSync(target)) return target
  const fresh = `${target}.new`
  await rm(fresh, { recursive: true, force: true })
  for (const [path, { resolved, integrity }] of packages) {
    if (!resolved?.startsWith(REGISTRY) || !integrity?.startsWith('sha512-')) throw new Error(`The game uses a package the app can't check: ${path.slice(13)}`)
    const response = await fetch(registry + resolved.slice(REGISTRY.length), { signal: AbortSignal.timeout(120_000) })
    if (!response.ok) throw new Error(`Couldn't download a part of the game (${response.status}). Try again.`)
    const data = Buffer.from(await response.arrayBuffer())
    if (!integrity.split(' ').includes(`sha512-${createHash('sha512').update(data).digest('base64')}`)) throw new Error('A part of the game was damaged on the way. Try again.')
    const place = inside(fresh, path)
    await mkdir(place, { recursive: true })
    const file = `${place}.tgz`
    await writeFile(file, data)
    await unpack({ file, cwd: place, strip: 1 })
    await rm(file)
  }
  await rename(fresh, target)
  return target
}

// Shows the packages to the game as its node_modules. A node_modules that someone made themselves stays.
async function linkPackages(game, packages) {
  const link = join(game, 'node_modules')
  const wanted = join(packages, 'node_modules')
  const now = await lstat(link).catch(() => null)
  if (now && !now.isSymbolicLink()) return
  if (now) {
    if ((await readlink(link)).replace(/[\\/]$/, '') === wanted) return
    await rm(link)
  }
  await symlink(wanted, link, 'junction')
}

const listen = (port) => new Promise((done, fail) => {
  const server = createServer()
  server.once('error', fail)
  server.listen(port, '127.0.0.1', () => {
    const free = server.address().port
    server.close(() => done(free))
  })
})

// The same game gets the same address each time when it can, because browsers keep saved settings per address.
async function findPort(name) {
  const usual = 20_000 + (createHash('sha256').update(name).digest().readUInt16BE() % 20_000)
  return listen(usual).catch(() => listen(0))
}

export async function runGame({ name, run, ...folders }) {
  // The lock goes by a folder's real path, and a Mac's temporary folders are behind a shortcut.
  const game = realpathSync(folders.game)
  const packages = folders.packages && realpathSync(folders.packages)
  if (packages) await linkPackages(game, packages)
  const port = await findPort(name)
  const readable = [game, packages].filter(Boolean)
  const child = spawn(process.execPath, ['--permission', ...readable.map((folder) => `--allow-fs-read=${folder}${sep}`), run], {
    cwd: game,
    env: { ELECTRON_RUN_AS_NODE: '1', PORT: String(port), ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot }) },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  })
  let said = ''
  let ended = false
  child.stderr.on('data', (data) => (said = (said + data).slice(-4_000)))
  child.on('error', () => (ended = true))
  child.on('exit', () => (ended = true))
  const stop = () => child.kill()
  const url = `http://127.0.0.1:${port}/`
  const until = Date.now() + START_WITHIN
  while (!ended && Date.now() < until) {
    const answer = await fetch(url, { signal: AbortSignal.timeout(2_000) }).catch(() => null)
    if (answer?.ok && !ended) return { url, stop }
    await new Promise((done) => setTimeout(done, 100))
  }
  stop()
  const why = said.split('\n').find((line) => /Error/.test(line))?.trim().slice(0, 200)
  throw new Error(`The game's server didn't start.${why ? ` It said: ${why}` : ''}`)
}
