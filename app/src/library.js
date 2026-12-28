// Reads games and news from the library repo, and keeps a copy on this computer.
// Files are stored by their Git hash, so an update only downloads what changed and a half-finished download can't break a game.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { entries } from 'tar'
import { GitHub } from './github.js'

export const REPO = 'mc5161876-rgb/friends-game-library'
const CARDS = 2 // Goes up when readCard learns something new, so saved games are read again.
const DOWNLOADS_AT_ONCE = 6
const PROFILE_TITLE = 'My profile'
const MOST_PAGES = 10
const MOST_NEWS = 60
const MANY_FILES = 60 // From here on, one big download is quicker than lots of small ones.
// How GitHub describes people who can add to this repo.
export const INVITED = ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR']
const COLORS = ['tomato', 'yolk', 'cobalt', 'plum', 'leaf', 'tangerine']

export const gitHash = (data) => createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex')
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
  const [, repo] = isHttps(card.source) ? (card.source.match(/^https:\/\/github\.com\/([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/) ?? []) : []
  // An online game whose code the app knows how to run on this computer.
  const code = !local && repo && typeof card.run === 'string' && /^[\w-]+(\/[\w-]+)*\.m?js$/.test(card.run) ? { repo, run: card.run } : null
  return { title, owner, description, cover, ...(local ? { start: card.start } : { url: card.url }), ...(code && { code }) }
}

// A profile is an issue called "My profile" on the library. GitHub shows who opened it, so a stranger can't name someone else.
// Only people the owner has let in count, and closing the issue takes the name down.
export function readProfile(issue) {
  if (issue.pull_request || issue.title?.trim() !== PROFILE_TITLE || !issue.user) return null
  const line = (label) => issue.body?.match(new RegExp(`^${label}:[ \\t]*(.+?)[ \\t]*\\r?$`, 'm'))?.[1] ?? ''
  const name = cleanName(line('Name'))
  if (!name) return null
  const color = COLORS.includes(line('Color')) ? line('Color') : null
  const invited = INVITED.includes(issue.author_association)
  return { login: issue.user.login, name, color, number: issue.number, code: line('App code'), open: issue.state === 'open', invited }
}

export function cleanName(name) {
  const clean = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : ''
  return clean && [...clean].length <= 20 ? clean : null
}

// Splits a pull request's description at its headings.
export function readSections(text) {
  const body = (text ?? '').replace(/<!--[\s\S]*?-->/g, '').replace(/\r/g, '')
  const sections = {}
  let current = null
  for (const line of body.split('\n')) {
    const heading = line.match(/^##\s+(.+?)\s*$/)
    if (heading) sections[(current = heading[1].toLowerCase())] = ''
    else if (current) sections[current] += line + '\n'
  }
  return sections
}

// Turns a pull request into a news post, using the headings from the PR template.
export function readPost(pull, repo = REPO) {
  const sections = readSections(pull.body)
  const section = (name) => plain(sections[name] ?? '')
  const pictures = [...(sections.pictures ?? '').matchAll(/!\[([^\]]*)\]\((https:\/\/[^)\s]+)\)|<img\b[^>]*\bsrc="(https:\/\/[^"]+)"/g)]
  return {
    repo,
    number: pull.number,
    author: pull.user?.login ?? 'someone',
    merged: Boolean(pull.pull_request?.merged_at),
    when: pull.pull_request?.merged_at ?? pull.created_at,
    headline: section('in one sentence') || pull.title,
    changed: section('what changed'),
    proof: section('proof it works'),
    pictures: pictures.map(([, label, link, src]) => ({ label: label ?? '', src: link ?? src })),
    link: pull.html_url,
  }
}

export function plain(markdown) {
  return markdown
    .split(/\n🤖 Generated with /)[0]
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[*`]{1,3}([^*`\n]+)[*`]{1,3}/g, '$1')
    .trim()
}

export class Library {
  constructor({ folder, raw = 'https://raw.githubusercontent.com', archives = 'https://codeload.github.com', repo = REPO, github = new GitHub({ repo }) }) {
    Object.assign(this, { folder, raw, archives, repo, github })
    this.stateFile = join(folder, 'library.json')
    this.state = { commit: null, games: {}, profiles: {}, me: null, ready: {}, readyCode: {}, news: [] }
    this.downloads = new Map()
    this.readEverything = true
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

  ask(path, repo = this.repo) {
    return this.github.read(path, repo)
  }

  // The library, and every game that keeps its code somewhere else.
  repos() {
    return [...new Set([this.repo, ...Object.values(this.state.games).flatMap((game) => game.code?.repo ?? [])])]
  }

  // The same file can be wanted twice at once, so share the download.
  download(commit, path, hash, repo = this.repo) {
    if (existsSync(this.filePath(hash))) return Promise.resolve()
    if (!this.downloads.has(hash))
      this.downloads.set(hash, this.fetchFile(commit, path, hash, repo).finally(() => this.downloads.delete(hash)))
    return this.downloads.get(hash)
  }

  async fetchFile(commit, path, hash, repo) {
    const response = await fetch(`${this.raw}/${repo}/${commit}/${encodePath(path)}`, { signal: AbortSignal.timeout(300_000) })
    if (!response.ok) throw new Error(`Couldn't download ${path} (${response.status}).`)
    const data = Buffer.from(await response.arrayBuffer())
    if (gitHash(data) !== hash) throw new Error(`${path} was damaged on the way. Try again.`)
    await this.keepFile(hash, data)
  }

  async keepFile(hash, data) {
    const target = this.filePath(hash)
    await writeFile(`${target}.new`, data)
    await rename(`${target}.new`, target)
  }

  // Gets a whole repo in one go. Anything that doesn't match its hash is left out, and comes one by one afterwards.
  async fetchArchive({ repo, commit, files }, onProgress) {
    const wanted = new Map(Object.values(files).map(({ hash, size }) => [hash, size]))
    const total = [...wanted.values()].reduce((sum, size) => sum + size, 0)
    const response = await fetch(`${this.archives}/${repo}/tar.gz/${commit}`, { signal: AbortSignal.timeout(900_000) })
    if (!response.ok) return
    let done = 0
    for await (const entry of entries(response.body)) {
      if (entry.type !== 'File') continue
      const data = Buffer.from(await entry.bytes())
      const hash = gitHash(data)
      if (!wanted.has(hash)) continue
      if (!existsSync(this.filePath(hash))) await this.keepFile(hash, data)
      done += data.length
      onProgress(Math.min(0.99, done / total))
    }
  }

  async refresh() {
    const commit = await this.ask('commits/main')
    if (commit.sha !== this.state.commit || this.state.cards !== CARDS) Object.assign(this.state, { games: await this.readGames(commit.sha), commit: commit.sha, cards: CARDS })
    await this.readActivity() // After the games, because they say which other repos to look at.
    await this.save()
  }

  // GitHub lists pull requests and issues together, newest change first. That covers both the news and the profiles.
  // The first look goes through all of them, and later ones only need the newest page.
  async readActivity() {
    const profiles = this.readEverything ? {} : { ...this.state.profiles }
    // One repo having trouble shouldn't hide the rest of the news.
    const others = Promise.all(this.repos().filter((repo) => repo !== this.repo).map((repo) => this.ask('issues?state=all&sort=updated&direction=desc&per_page=50', repo).then((items) => this.readNews(items, repo), () => this.state.news.filter((post) => post.repo === repo))))
    let news = null
    for (let page = 1; page <= (this.readEverything ? MOST_PAGES : 1); page++) {
      const items = await this.ask(`issues?state=all&sort=updated&direction=desc&per_page=100&page=${page}`)
      news ??= this.readNews(items, this.repo)
      for (const profile of items.map(readProfile)) {
        const key = profile?.login.toLowerCase()
        if (key && profile.number >= (profiles[key]?.number ?? 0)) profiles[key] = profile
      }
      if (items.length < 100) break
    }
    this.readEverything = false
    this.state.news = [...news, ...(await others).flat()].sort((a, b) => b.when.localeCompare(a.when)).slice(0, MOST_NEWS)
    this.state.profiles = profiles
  }

  readNews(items, repo) {
    return items
      .filter((item) => item.pull_request?.merged_at || (item.pull_request && item.state === 'open' && !item.draft && INVITED.includes(item.author_association)))
      .map((item) => readPost(item, repo))
  }

  people() {
    return Object.fromEntries(Object.entries(this.state.profiles).filter(([, profile]) => profile.open && profile.invited))
  }

  // Who is using this copy of the app. The code in the issue shows which profile was sent from here.
  me() {
    const { me } = this.state
    if (!me?.code) return me ? { status: 'skipped' } : { status: 'new' }
    const sent = Object.values(this.state.profiles).find((profile) => profile.code === me.code && profile.open)
    const status = !sent ? 'unsent' : sent.invited ? 'shared' : 'waiting'
    return { status, name: sent?.name ?? me.name, color: sent?.color ?? me.color, login: sent?.login ?? null }
  }

  async skipName() {
    this.state.me ??= {}
    await this.save()
  }

  // Remembers the name here, and returns the GitHub page that shares it. The person presses Create there, as themselves.
  async setName(name, color) {
    const clean = cleanName(name)
    if (!clean || !COLORS.includes(color)) throw new Error('Pick a name of up to 20 letters.')
    const code = randomUUID().slice(0, 8)
    this.state.me = { name: clean, color, code }
    await this.save()
    return this.sharePage()
  }

  // The same thing for someone who is signed in, without the trip to GitHub.
  async sendName() {
    await this.github.write('POST', 'issues', this.profileIssue())
  }

  sharePage() {
    return `https://github.com/${this.repo}/issues/new?${new URLSearchParams(this.profileIssue())}`
  }

  profileIssue() {
    const { name, color, code } = this.state.me
    const body = `Name: ${name}\nColor: ${color}\nApp code: ${code}\n\nThis shows my name in the Friends Game Library app. Anyone can see it here. Closing this issue takes my name out of the app.`
    return { title: PROFILE_TITLE, body }
  }

  async readGames(commit) {
    const { tree, truncated } = await this.ask(`git/trees/${commit}?recursive=1`)
    if (truncated) throw new Error('The library has grown too big to read in one go.')
    const folders = {}
    for (const { path, type, mode, sha, size } of tree) {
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
    return games
  }

  // Makes the newest version ready to play. Offline, the last version that finished downloading still works.
  async prepare(slug, onProgress = () => {}) {
    const game = this.state.games[slug]
    if (!game) throw new Error("That game isn't in the library any more.")
    try {
      await this.fetchGame(slug, game, onProgress)
    } catch (error) {
      if (this.state.ready[slug]) return this.state.ready[slug]
      throw error
    }
    if (!game.url) {
      this.state.ready[slug] = game
      await this.save()
    }
    return game
  }

  // Gets the version of a game from a pull request.
  async prepareFrom(commit, slug, onProgress) {
    const game = (await this.readGames(commit))[slug]
    if (!game) throw new Error("This version of the game can't be played. Its game.json may be broken, or the game was deleted.")
    await this.fetchGame(slug, game, onProgress)
    return game
  }

  // The code of a game that lives in its own repo: the newest, or one commit.
  async readCode(slug, commit) {
    const game = this.state.games[slug]
    if (!game?.code) throw new Error("The app doesn't know how to run this game.")
    const { repo, run } = game.code
    commit ??= (await this.ask('commits/HEAD', repo)).sha
    const { tree, truncated } = await this.ask(`git/trees/${commit}?recursive=1`, repo)
    if (truncated) throw new Error('This game is too big to read in one go.')
    const files = Object.fromEntries(tree.filter(({ type, mode }) => type === 'blob' && mode !== '120000').map(({ path, sha, size }) => [path, { hash: sha, size }]))
    const { title, owner, description, cover } = game
    return { title, owner, description, cover, repo, run, commit, files }
  }

  // Gets that code ready to run. Offline, the last one that finished downloading still works.
  async prepareCode(slug, commit, onProgress) {
    try {
      const game = await this.readCode(slug, commit)
      await this.fetchGame(slug, game, onProgress)
      if (!commit) {
        this.state.readyCode[slug] = game
        await this.save()
      }
      return game
    } catch (error) {
      if (!commit && this.state.readyCode[slug]) return this.state.readyCode[slug]
      throw error
    }
  }

  async fetchGame(slug, game, onProgress = () => {}) {
    if (game.url) return
    const root = game.repo ? '' : `games/${slug}/`
    const missing = Object.values(game.files).filter(({ hash }) => !existsSync(this.filePath(hash)))
    if (game.repo && missing.length > MANY_FILES) await this.fetchArchive(game, onProgress).catch(() => {})
    const files = Object.entries(game.files)
    const total = files.reduce((sum, [, file]) => sum + file.size, 0)
    let done = 0
    const queue = [...files]
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [path, { hash, size }] = next
        await this.download(game.commit, root + path, hash, game.repo)
        done += size
        onProgress(total ? done / total : 1)
      }
    }
    const results = await Promise.allSettled(Array.from({ length: DOWNLOADS_AT_ONCE }, worker))
    const failed = results.find((result) => result.status === 'rejected')
    if (failed) throw failed.reason
  }
}
