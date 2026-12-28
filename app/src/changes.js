// "Change this game": a copy of one game in a folder on this computer, and the pull request it turns into.
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import ignore from 'ignore'
import { gitHash, plain, readCard, readSections } from './library.js'

const MAX_MB = 50 // The same limit scripts/check-games.mjs has.
const MANY_FILES = 10
const PICTURES = ['before', 'after']
const NOT_PART = new Set(['node_modules', 'Thumbs.db', 'desktop.ini'])

const OWNERS = '.github/CODEOWNERS'

const NEW_RULES = `# Adding a game to the Friends Game Library

The person tells you where their game is, or what it should be. Put it in the \`game\` folder next to this file. They may have never coded, so do the file work yourself and explain things in plain words.

- If the game is already on this computer, copy it. Never move or change the original.
- It has to run in a web browser by opening the page named in \`game.json\`, without a build step or a server. If the game needs building, put the finished files in \`game\`. If it needs a server and is already online, replace \`"start"\` in \`game.json\` with \`"url": "https://..."\`.
- Use relative links between files. Put libraries and fonts in the folder instead of loading them from other websites.
- Fill in \`"description"\` in \`game.json\`: one or two sentences about the game. Leave \`"owner"\` and \`"cover"\` alone, because the app fills those in.
- Keep each file under 50 MB, and leave out things the game doesn't need, such as \`node_modules\`.
- The game will be public. Don't include passwords, keys, private information, or art and music that isn't theirs to share. Point it out if you find any.

When it's ready, tell them to press "Play your game" in the Friends Game Library app. Then write \`pull-request.md\` next to this file, in plain words and without file names. Only say what is true:

\`\`\`
## In one sentence
What the new game is, such as: Space Frogs is a new game where frogs race through asteroids.

## What changed
- Two to four short points about how it plays.
\`\`\`
`

const RULES = `# Changing a friend's game

The game is in the \`game\` folder. It belongs to someone else, so keep the change small.

- Do the one thing you were asked to do. Leave everything else as it was, even if you see something to improve. Mention that instead.
- Change as few files and lines as you can. Don't reformat, rename, reorganize or upgrade anything.
- Only touch files inside \`game\`. It has to keep starting the same way it does now, without new steps.
- Never put passwords, keys or private information in it. The change will be public.
- The person asking may have never coded. Explain what you did in plain words, and tell them to press "Play your version" in the Friends Game Library app.

When the change is done, write \`pull-request.md\` next to this file, in plain words and without file names. Only say what is true:

\`\`\`
## In one sentence
What players will notice, such as: Frogs can now double jump.

## What changed
- Two to four short points.
\`\`\`
`

export class Changes {
  constructor({ library, folder, trash }) {
    Object.assign(this, { library, folder, trash })
  }

  get all() {
    return (this.library.state.changes ??= {})
  }

  get(slug) {
    const change = Object.hasOwn(this.all, slug) ? this.all[slug] : null
    if (!change) throw new Error("You haven't started changing this game.")
    return change
  }

  // Starts from the newest version, so the change fits on top of what everyone plays now.
  async start(slug, onProgress) {
    if (Object.hasOwn(this.all, slug)) return
    await this.library.refresh().catch(() => {})
    const game = this.library.state.games[slug]?.code ? await this.library.prepareCode(slug, null, onProgress) : await this.library.prepare(slug, onProgress)
    if (game.url) throw new Error("This game's files aren't in the library.")
    let dir = join(this.folder, slug)
    for (let next = 2; existsSync(dir); next++) dir = join(this.folder, `${slug}-${next}`)
    for (const [path, { hash }] of Object.entries(game.files)) {
      const target = inside(join(dir, 'game'), path)
      await mkdir(dirname(target), { recursive: true })
      await copyFile(this.library.filePath(hash), target)
    }
    await mkdir(join(dir, 'pictures'), { recursive: true })
    await writeFile(join(dir, 'AGENTS.md'), RULES)
    await writeFile(join(dir, 'CLAUDE.md'), '@AGENTS.md\n')
    // shots and played remember which version of the files they belong to, so an old picture can't be sent with newer changes.
    this.all[slug] = { dir, game, branch: null, head: null, number: null, shots: {}, played: null }
    await this.library.save()
  }

  // A new game starts as an empty folder with a card. Claude fills it, and it's sent the same way as a change.
  async add(title) {
    const name = title.replace(/\s+/g, ' ').trim()
    const base = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/, '') || 'game'
    let slug = base
    for (let next = 2; Object.hasOwn(this.all, slug) || Object.hasOwn(this.library.state.games, slug) || existsSync(join(this.folder, slug)); next++) slug = `${base}-${next}`
    const dir = join(this.folder, slug)
    await mkdir(join(dir, 'game'), { recursive: true })
    await mkdir(join(dir, 'pictures'))
    await writeFile(join(dir, 'game', 'game.json'), JSON.stringify({ title: name, owner: '', description: '', cover: 'cover.jpg', start: 'index.html' }, null, 2) + '\n')
    await writeFile(join(dir, 'AGENTS.md'), NEW_RULES)
    await writeFile(join(dir, 'CLAUDE.md'), '@AGENTS.md\n')
    this.all[slug] = { dir, adding: true, game: { title: name, files: {} }, branch: null, head: null, number: null, shots: {}, played: null }
    await this.library.save()
    return slug
  }

  // New games that aren't in the library yet.
  adding() {
    return Object.entries(this.all).filter(([slug, change]) => change.adding && !Object.hasOwn(this.library.state.games, slug)).map(([slug, { game, number }]) => ({ slug, title: game.title, number }))
  }

  // The link that opens the Claude app on this folder. The person still presses send there.
  claudeLink(slug, wish) {
    const { dir, adding } = this.get(slug)
    const prompt = adding
      ? `${wish}\n\nRead AGENTS.md in this folder first. Get this game ready in the game folder, so I can add it to my friends' game library.`
      : `${wish}\n\nRead AGENTS.md in this folder first. Make only this change to the game in the game folder, and leave everything else as it is.`
    return `claude://code/new?folder=${encodeURIComponent(dir)}&q=${encodeURIComponent(prompt)}`
  }

  async files(slug) {
    const { dir, game } = this.get(slug)
    const now = new Map()
    const look = async (folder, prefix) => {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const path = prefix + entry.name
        // Computers and tools leave hidden files behind. They only count when the game already had them.
        const extra = entry.name.startsWith('.') || NOT_PART.has(entry.name)
        if (entry.isDirectory()) {
          if (!extra || Object.keys(game.files).some((file) => file.startsWith(`${path}/`))) await look(join(folder, entry.name), `${path}/`)
        } else if (entry.isFile() && (!extra || Object.hasOwn(game.files, path))) now.set(path, join(folder, entry.name))
      }
    }
    await look(join(dir, 'game'), '').catch((error) => {
      if (error.code === 'ENOENT') throw new Error(`The folder for this change is gone. It was at ${dir}.`)
      throw error
    })
    // Leave out what the game itself says to leave out, such as test results.
    if (now.has('.gitignore')) {
      const rules = ignore().add(await readFile(now.get('.gitignore'), 'utf8'))
      for (const path of now.keys()) if (!Object.hasOwn(game.files, path) && rules.ignores(path)) now.delete(path)
    }
    return now
  }

  async different(slug) {
    const { game } = this.get(slug)
    const now = await this.files(slug)
    const found = []
    for (const [path, file] of now) {
      const old = Object.hasOwn(game.files, path) ? game.files[path] : null
      const hash = gitHash(await readFile(file))
      if (hash !== old?.hash) found.push({ path, did: old ? 'changed' : 'new', hash })
    }
    for (const path of Object.keys(game.files)) if (!now.has(path)) found.push({ path, did: 'deleted', hash: null })
    return found.sort((a, b) => a.path.localeCompare(b.path))
  }

  // A short name for exactly these files. It changes with every edit.
  async version(slug, files) {
    return gitHash(Buffer.from(JSON.stringify(files ?? (await this.different(slug)))))
  }

  // The app takes pictures by itself while someone plays. One they took themselves is never replaced by those.
  async keepPicture(slug, which, data, { version, chosen }) {
    const change = this.get(slug)
    const shot = change.shots[which]
    if (!chosen && shot?.chosen && shot.version === version) return false
    await writeFile(this.picture(slug, which), data)
    change.shots[which] = { version, chosen }
    await this.library.save()
    return true
  }

  async countPlay(slug, version, seconds) {
    const change = this.get(slug)
    change.played = { version, seconds: seconds + (change.played?.version === version ? change.played.seconds : 0) }
    await this.library.save()
  }

  // Puts one file back the way it was.
  async putBack(slug, path) {
    const { dir, game } = this.get(slug)
    if (!(await this.different(slug)).some((file) => file.path === path)) return
    const target = inside(join(dir, 'game'), path)
    if (!Object.hasOwn(game.files, path)) return this.trash(target)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(this.library.filePath(game.files[path].hash), target)
  }

  // The changed game, read straight from the folder.
  async playable(slug) {
    const files = Object.fromEntries([...(await this.files(slug))].map(([path, local]) => [path, { local }]))
    const { adding, dir, game } = this.get(slug)
    if (game.run) return { title: game.title, run: game.run, folder: join(dir, 'game') }
    const text = files['game.json'] ? await readFile(files['game.json'].local, 'utf8') : ''
    // A new game gets its cover from the first picture, so it can be missing until then.
    const card = readCard(text, adding ? { ...files, [coverOf(text)]: {} } : files)
    if (!card) throw new Error(adding ? "The game isn't ready to play yet. Ask Claude to finish it, or to fix game.json." : "game.json is broken or gone, so the game can't start. Put it back, or ask Claude to fix it.")
    return { ...card, files }
  }

  picture(slug, which) {
    if (!PICTURES.includes(which)) throw new Error('Unknown picture')
    return join(this.get(slug).dir, 'pictures', `${which}.jpg`)
  }

  // The old version never changes, but a picture of the new one only counts for the files it shows.
  goodPictures(slug, version) {
    const { shots } = this.get(slug)
    return PICTURES.filter((which) => shots[which] && (which === 'before' || shots[which].version === version) && existsSync(this.picture(slug, which)))
  }

  async look(slug) {
    const change = this.get(slug)
    const files = await this.different(slug)
    const draft = readSections(await readFile(join(change.dir, 'pull-request.md'), 'utf8').catch(() => ''))
    const version = await this.version(slug, files)
    const pictures = {}
    for (const which of this.goodPictures(slug, version)) {
      const data = await readFile(this.picture(slug, which)).catch(() => null)
      if (data) pictures[which] = `data:image/jpeg;base64,${data.toString('base64')}`
    }
    const { number } = change
    // Offline, it still says which pull request this was.
    const pull = number ? await this.library.ask(`pulls/${number}`, change.game.repo).catch(() => null) : null
    return {
      files, pictures, number,
      adding: Boolean(change.adding),
      ready: !change.adding || (await this.playable(slug).then(() => true, () => false)),
      many: !change.adding && files.length > MANY_FILES,
      finished: pull && pull.state !== 'open' ? (pull.merged ? 'merged' : 'closed') : null,
      draft: { sentence: plain(draft['in one sentence'] ?? ''), changed: plain(draft['what changed'] ?? ''), proof: change.played?.version === version ? played(change.played.seconds) : '' },
    }
  }

  async throwAway(slug) {
    const { dir } = this.get(slug)
    if (existsSync(dir)) await this.trash(dir)
    delete this.all[slug]
    await this.library.save()
  }

  // Commits the changed files to a new branch and opens the pull request. Sending again updates the same one.
  async send(slug, { sentence, changed, proof }) {
    const change = this.get(slug)
    const { github } = this.library
    if (!github.login) throw new Error('Sign in with GitHub first.')
    let files = await this.different(slug)
    if (!files.length) throw new Error('Nothing in the game has changed yet.')
    if (change.adding) {
      if (!this.goodPictures(slug, await this.version(slug, files)).includes('after')) throw new Error('Play your game first. The app takes a picture while you play.')
      await this.finishCard(slug)
      files = await this.different(slug)
    }
    const now = await this.files(slug)
    for (const { path } of files)
      if (now.has(path) && (await stat(now.get(path))).size > MAX_MB * 1024 * 1024) throw new Error(`${path} is too big. Keep each file under ${MAX_MB} MB.`)
    const pictures = this.goodPictures(slug, await this.version(slug, files))
    if (!pictures.includes('after')) throw new Error('Play your version first. The app takes a picture while you play.')
    await this.playable(slug)

    const headline = sentence.replace(/\s+/g, ' ').replace(/\.$/, '')
    // Most games are a folder in the library. Some, like Breakline, have a whole repo.
    const repo = change.game.repo ?? this.library.repo
    const root = change.game.repo ? '' : `games/${slug}/`
    const items = []
    for (const { path } of files) {
      const sha = now.has(path) ? await this.upload(await readFile(now.get(path)), repo) : null
      items.push({ path: root + path, mode: '100644', type: 'blob', sha })
    }
    // A new game is all theirs, so it always goes on top of the newest version. That way two new games never get in each other's way.
    let from = change.game.commit
    let parents = [change.head ?? from]
    if (change.adding) {
      from = (await this.library.ask('commits/main')).sha
      parents = change.head ? [change.head, from] : [from]
      items.push(await this.ownerLine(slug, from))
    }
    const head = await this.commit(from, parents, items, headline, repo)
    if (change.head) await github.write('PATCH', `git/refs/heads/${change.branch}`, { sha: head }, repo)
    else {
      const branch = `${github.login}/${slug}-${randomUUID().slice(0, 6)}`
      await github.write('POST', 'git/refs', { ref: `refs/heads/${branch}`, sha: head }, repo)
      change.branch = branch
    }
    change.head = head
    await this.library.save()

    const shown = await this.sendPictures(slug, pictures)
    const body = `## In one sentence\n\n${sentence}\n\n## What changed\n\n${changed}\n\n## Pictures\n\n${shown.join('\n\n')}\n\n## Proof it works\n\n${proof}\n`
    if (change.number) await github.write('PATCH', `pulls/${change.number}`, { title: headline, body }, repo)
    else {
      const base = change.game.repo ? (await this.library.ask('', repo)).default_branch : 'main'
      change.number = (await github.write('POST', 'pulls', { title: headline, body, head: change.branch, base }, repo)).number
    }
    await this.library.save()
    return change.number
  }

  // Fills in who made it and the cover, right before sending. The game itself stays the same, so the picture and play time still count.
  async finishCard(slug) {
    const change = this.get(slug)
    const path = join(change.dir, 'game', 'game.json')
    const card = JSON.parse(await readFile(path, 'utf8'))
    if (typeof card.description !== 'string' || !card.description.trim()) throw new Error('The game needs a short description. Ask Claude to add one to game.json.')
    const files = await this.files(slug)
    if (!files.has(card.cover)) {
      card.cover = 'cover.jpg'
      await copyFile(this.picture(slug, 'after'), join(change.dir, 'game', 'cover.jpg'))
    }
    card.owner = this.library.github.login
    await writeFile(path, JSON.stringify(card, null, 2) + '\n')
    const version = await this.version(slug)
    change.shots.after.version = version
    if (change.played) change.played.version = version
    await this.library.save()
  }

  // Makes the person the one who approves changes to their game.
  async ownerLine(slug, commit) {
    const { content } = await this.library.ask(`contents/${OWNERS}?ref=${commit}`)
    const text = Buffer.from(content, 'base64').toString()
    const line = `/games/${slug}/ @${this.library.github.login}`
    const next = text.split('\n').includes(line) ? text : `${text.trimEnd()}\n${line}\n`
    return { path: OWNERS, mode: '100644', type: 'blob', sha: await this.upload(Buffer.from(next)) }
  }

  async upload(data, repo) {
    return (await this.library.github.write('POST', 'git/blobs', { content: data.toString('base64'), encoding: 'base64' }, repo)).sha
  }

  async commit(from, parents, items, message, repo) {
    const { github } = this.library
    const { tree: base } = await this.library.ask(`git/commits/${from}`, repo)
    const tree = await github.write('POST', 'git/trees', { base_tree: base.sha, tree: items }, repo)
    // GitHub's own address for the person, so their real email doesn't end up in public.
    const author = { name: github.login, email: `${github.saved.id}+${github.login}@users.noreply.github.com` }
    return (await github.write('POST', 'git/commits', { message, tree: tree.sha, parents, author }, repo)).sha
  }

  // Pictures go on the library's proof branch, so they don't make the games bigger.
  async sendPictures(slug, pictures) {
    const { branch } = this.get(slug)
    const items = []
    for (const which of pictures) {
      const data = await readFile(this.picture(slug, which))
      items.push({ path: `${branch}/${which}-${gitHash(data).slice(0, 8)}.jpg`, mode: '100644', type: 'blob', sha: await this.upload(data) })
    }
    for (let tries = 1; ; tries++) {
      const { object } = await this.library.ask('git/ref/heads/proof')
      const next = await this.commit(object.sha, [object.sha], items, `Pictures for ${branch}`)
      try {
        await this.library.github.write('PATCH', 'git/refs/heads/proof', { sha: next })
        break
      } catch (error) {
        if (error.status !== 422 || tries === 3) throw error // 422: someone else added a picture just now, so go on top of theirs.
      }
    }
    return items.map(({ path }, index) => `![${pictures[index] === 'before' ? 'Before' : 'After'}](https://github.com/${this.library.repo}/blob/proof/${path}?raw=true)`)
  }
}

function coverOf(text) {
  try {
    return String(JSON.parse(text).cover)
  } catch {
    return ''
  }
}

// Only says what the app measured.
function played(seconds) {
  const minutes = Math.round(seconds / 60)
  return `I played this version in the app for ${minutes < 1 ? 'less than a minute' : minutes === 1 ? 'about a minute' : `about ${minutes} minutes`}.`
}

// Windows reads some names as other places, such as "..\\file". Those never get written.
export function inside(folder, path) {
  const target = join(folder, path)
  if (/[\\:]/.test(path) || !target.startsWith(folder + sep)) throw new Error(`This game has a file with a name that isn't safe: ${path}`)
  return target
}
