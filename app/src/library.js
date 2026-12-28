// Reads games and news from the library repo, and keeps a copy on this computer.
// Files are stored by their Git hash, so an update only downloads what changed and a half-finished download can't break a game.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const REPO = 'mc5161876-rgb/friends-game-library'
const DOWNLOADS_AT_ONCE = 6
const COLORS = ['tomato', 'yolk', 'cobalt', 'plum', 'leaf', 'tangerine']

const gitHash = (data) => createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex')
const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/')

export function isHttps(value) {
  return typeof value === 'string' && URL.canParse(value) && new URL(value).protocol === 'https:'
}

// Returns a usable card, or null when game.json is broken. One bad card must not hide the other games.
export function readCard(text, files) {
  let card
  try {
    card = JSON.parse(text)
  } catch {
    return null
  }
  if (!card || typeof card !== 'object') return null
  for (const key of ['title', 'owner', 'description', 'cover']) if (typeof card[key] !== 'string') return null
  if (!files[card.cover]) return null
  const local = typeof card.start === 'string' && Boolean(files[card.start])
  if (!local && !isHttps(card.url)) return null
  const { title, owner, description, cover } = card
  return { title, owner, description, cover, ...(local ? { start: card.start } : { url: card.url }) }
}

// A profile is people/github-name.json. Returns null when it's broken, and the app shows the GitHub name instead.
export function readProfile(text) {
  try {
    const { name, color } = JSON.parse(text)
    if (typeof name !== 'string' || !name.trim() || name.length > 20) return null
    return { name: name.trim(), color: COLORS.includes(color) ? color : null }
  } catch {
    return null
  }
}

// Turns a pull request into a news post, using the headings from the PR template.
export function readPost(pull) {
  const body = (pull.body ?? '').replace(/<!--[\s\S]*?-->/g, '').replace(/\r/g, '')
  const sections = {}
  let current = null
  for (const line of body.split('\n')) {
    const heading = line.match(/^##\s+(.+?)\s*$/)
    if (heading) sections[(current = heading[1].toLowerCase())] = ''
    else if (current) sections[current] += line + '\n'
  }
  const section = (name) => plain(sections[name] ?? '')
  const pictures = [...(sections.pictures ?? '').matchAll(/!\[([^\]]*)\]\((https:\/\/[^)\s]+)\)|<img\b[^>]*\bsrc="(https:\/\/[^"]+)"/g)]
  return {
    number: pull.number,
    author: pull.user?.login ?? 'someone',
    merged: Boolean(pull.merged_at),
    when: pull.merged_at ?? pull.created_at,
    headline: section('in one sentence') || pull.title,
    changed: section('what changed'),
    proof: section('proof it works'),
    pictures: pictures.map(([, label, link, src]) => ({ label: label ?? '', src: link ?? src })),
    link: pull.html_url,
  }
}

function plain(markdown) {
  return markdown
    .split(/\n🤖 Generated with /)[0]
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[*`]{1,3}([^*`\n]+)[*`]{1,3}/g, '$1')
    .trim()
}

export class Library {
  constructor({ folder, api = 'https://api.github.com', raw = 'https://raw.githubusercontent.com', repo = REPO }) {
    Object.assign(this, { folder, api, raw, repo })
    this.stateFile = join(folder, 'library.json')
    this.state = { commit: null, games: {}, people: {}, ready: {}, news: [] }
    this.downloads = new Map()
  }

  async open() {
    await mkdir(join(this.folder, 'files'), { recursive: true })
    try {
      this.state = { ...this.state, ...JSON.parse(await readFile(this.stateFile, 'utf8')) }
    } catch {
      // First run, or the saved copy is damaged. The next refresh rebuilds it.
    }
  }

  async save() {
    await writeFile(`${this.stateFile}.new`, JSON.stringify(this.state))
    await rename(`${this.stateFile}.new`, this.stateFile)
  }

  filePath(hash) {
    if (!/^[0-9a-f]{40}$/.test(hash)) throw new Error('Bad file hash')
    return join(this.folder, 'files', hash)
  }

  async ask(path) {
    const response = await fetch(`${this.api}/repos/${this.repo}/${path}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'friends-game-library' },
      signal: AbortSignal.timeout(20_000),
    })
    if (response.status === 403 || response.status === 429) throw new Error('GitHub is busy. Try again in a few minutes.')
    if (response.status === 404) throw new Error("The library isn't public on GitHub yet.")
    if (!response.ok) throw new Error(`GitHub had a problem (${response.status}). Try again later.`)
    return response.json()
  }

  // The same file can be wanted twice at once, so share the download.
  download(commit, path, hash) {
    if (existsSync(this.filePath(hash))) return Promise.resolve()
    if (!this.downloads.has(hash))
      this.downloads.set(hash, this.fetchFile(commit, path, hash).finally(() => this.downloads.delete(hash)))
    return this.downloads.get(hash)
  }

  async fetchFile(commit, path, hash) {
    const response = await fetch(`${this.raw}/${this.repo}/${commit}/${encodePath(path)}`, { signal: AbortSignal.timeout(300_000) })
    if (!response.ok) throw new Error(`Couldn't download ${path} (${response.status}).`)
    const data = Buffer.from(await response.arrayBuffer())
    if (gitHash(data) !== hash) throw new Error(`${path} was damaged on the way. Try again.`)
    const target = this.filePath(hash)
    await writeFile(`${target}.new`, data)
    await rename(`${target}.new`, target)
  }

  async refresh() {
    const [commit, pulls] = await Promise.all([this.ask('commits/main'), this.ask('pulls?state=all&sort=updated&direction=desc&per_page=50')])
    if (commit.sha !== this.state.commit) await this.readGames(commit.sha)
    this.state.news = pulls
      .filter((pull) => pull.merged_at || (pull.state === 'open' && !pull.draft))
      .map(readPost)
      .sort((a, b) => b.when.localeCompare(a.when))
    await this.save()
  }

  async readGames(commit) {
    const { tree, truncated } = await this.ask(`git/trees/${commit}?recursive=1`)
    if (truncated) throw new Error('The library has grown too big to read in one go.')
    const folders = {}
    const people = {}
    for (const { path, type, mode, sha, size } of tree) {
      const [, login] = path.match(/^people\/([A-Za-z0-9-]+)\.json$/) ?? []
      if (login && type === 'blob' && mode !== '120000') {
        await this.download(commit, path, sha)
        const profile = readProfile(await readFile(this.filePath(sha), 'utf8'))
        if (profile) people[login.toLowerCase()] = { login, ...profile }
      }
      const [, slug, file] = path.match(/^games\/([a-z0-9-]+)\/(.+)$/) ?? []
      if (slug && type === 'blob' && mode !== '120000') (folders[slug] ??= {})[file] = { hash: sha, size }
    }
    const games = {}
    for (const [slug, files] of Object.entries(folders)) {
      if (!files['game.json']) continue
      await this.download(commit, `games/${slug}/game.json`, files['game.json'].hash)
      const card = readCard(await readFile(this.filePath(files['game.json'].hash), 'utf8'), files)
      if (!card) continue
      await this.download(commit, `games/${slug}/${card.cover}`, files[card.cover].hash)
      games[slug] = { ...card, commit, files }
    }
    this.state.games = games
    this.state.people = people
    this.state.commit = commit
  }

  // Makes the newest version ready to play. Offline, the last version that finished downloading still works.
  async prepare(slug, onProgress = () => {}) {
    const game = this.state.games[slug]
    if (!game) throw new Error("That game isn't in the library any more.")
    if (game.url) return game
    const files = Object.entries(game.files)
    const total = files.reduce((sum, [, file]) => sum + file.size, 0)
    let done = 0
    const queue = [...files]
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [path, { hash, size }] = next
        await this.download(game.commit, `games/${slug}/${path}`, hash)
        done += size
        onProgress(total ? done / total : 1)
      }
    }
    const results = await Promise.allSettled(Array.from({ length: DOWNLOADS_AT_ONCE }, worker))
    const failed = results.find((result) => result.status === 'rejected')
    if (failed) {
      if (this.state.ready[slug]) return this.state.ready[slug]
      throw failed.reason
    }
    this.state.ready[slug] = game
    await this.save()
    return game
  }
}
