import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { create } from 'tar'
import { GitHub } from '../src/github.js'
import { Library, readPost, readProfile } from '../src/library.js'
import { sendGameFile } from '../src/serve.js'

const hash = (text) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex')
const card = (extra) => JSON.stringify({ title: 'Frogs', owner: 'sam', description: 'Hop.', cover: 'cover.png', start: 'index.html', ...extra })

let server, base, repo, offline, requests, issues, archive
const setRepo = (commit, files) => (repo = { commit, files })

before(async () => {
  server = createServer((request, response) => {
    requests.push(request.url)
    if (offline) return request.socket.destroy()
    const send = (data) => response.end(typeof data === 'string' ? data : JSON.stringify(data))
    if (request.url.startsWith('/me/lib/tar.gz/')) return response.end(archive)
    if (request.url === '/repos/me/lib/commits/main' || request.url === '/repos/me/lib/commits/HEAD') return send({ sha: repo.commit })
    if (request.url.startsWith('/repos/me/lib/issues')) return send(issues)
    if (request.url.startsWith('/repos/me/lib/git/trees/'))
      return send({ tree: Object.entries(repo.files).map(([path, text]) => ({ path, type: 'blob', mode: '100644', sha: hash(text), size: text.length })) })
    const path = decodeURIComponent(request.url).split('/').slice(4).join('/')
    if (path in repo.files) return send(repo.corrupt ? 'broken' : repo.files[path])
    response.statusCode = 404
    response.end()
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())

async function openLibrary(folder) {
  requests = []
  issues = []
  offline = false
  const library = new Library({ folder: folder ?? (await mkdtemp(join(tmpdir(), 'library-'))), raw: base, archives: base, repo: 'me/lib', github: new GitHub({ api: base, repo: 'me/lib' }) })
  await library.open()
  return library
}
const frogs = { 'games/frogs/game.json': card(), 'games/frogs/cover.png': 'pic', 'games/frogs/index.html': '<h1>v1</h1>', 'games/frogs/my sound#1.mp3': '0123456789' }
const read = async (library, path, headers) => sendGameFile(library, 'frogs', library.state.ready.frogs, new Request(`game://frogs/${path}`, { headers }))

test('lists games and skips broken cards', async () => {
  const library = await openLibrary()
  setRepo('a1', { ...frogs, 'games/bad/game.json': '{', 'games/nocover/game.json': card(), 'README.md': 'x', 'games/web/game.json': card({ start: undefined, url: 'https://example.com/' }), 'games/web/cover.png': 'pic', 'games/js/game.json': card({ start: undefined, url: 'javascript:alert(1)' }), 'games/js/cover.png': 'pic' })
  await library.refresh()
  assert.deepEqual(Object.keys(library.state.games), ['frogs', 'web'])
})

test('plays a downloaded game, then picks up only what changed', async () => {
  const library = await openLibrary()
  setRepo('a1', frogs)
  await library.refresh()
  await library.prepare('frogs')
  assert.equal(await (await read(library, '')).text(), '<h1>v1</h1>')
  requests = []
  setRepo('a2', { ...frogs, 'games/frogs/index.html': '<h1>v2</h1>' })
  await library.refresh()
  await library.prepare('frogs')
  assert.equal(await (await read(library, 'index.html?x=1')).text(), '<h1>v2</h1>')
  assert.deepEqual(requests.filter((url) => url.startsWith('/me/lib/')), ['/me/lib/a2/games/frogs/index.html'])
})

test('still plays offline, even when an update is only half known', async () => {
  const library = await openLibrary()
  setRepo('a1', frogs)
  await library.refresh()
  await library.prepare('frogs')
  setRepo('a2', { ...frogs, 'games/frogs/index.html': '<h1>v2</h1>' })
  await library.refresh()
  offline = true
  await library.prepare('frogs')
  assert.equal(await (await read(library, '')).text(), '<h1>v1</h1>')
  const again = await openLibrary(library.folder)
  offline = true
  await assert.rejects(again.refresh())
  assert.equal(again.state.games.frogs.title, 'Frogs')
})

const profile = (number, login, name, extra) => ({ number, title: 'My profile', state: 'open', user: { login }, author_association: 'COLLABORATOR', body: `Name: ${name}\r\nColor: plum\r\nApp code: c${number}\r\n`, ...extra })

test('shows only names that invited people gave themselves', async () => {
  const library = await openLibrary()
  setRepo('a1', frogs)
  issues = [
    profile(9, 'Sam-1', 'Sammy'), profile(4, 'sam-1', 'Old name'), profile(5, 'stranger', 'Hi', { author_association: 'NONE' }), profile(6, 'gone', 'Bye', { state: 'closed' }),
    profile(7, 'chatty', 'Chatty', { title: 'A bug' }), profile(8, 'long', 'a'.repeat(21)), profile(3, 'pr', 'Pr', { pull_request: {}, created_at: '2026-01-01T00:00:00Z' }),
  ]
  await library.refresh()
  assert.deepEqual(Object.values(library.people()).map(({ login, name, color }) => [login, name, color]), [['Sam-1', 'Sammy', 'plum']])
  assert.equal(readProfile(profile(1, 'x', 'X', { body: null })), null)
})

test('follows a name from typing it to everyone seeing it', async () => {
  const library = await openLibrary()
  setRepo('a1', frogs)
  assert.equal(library.me().status, 'new')
  await assert.rejects(library.setName('  ', 'plum'), /name/)
  const page = new URL(await library.setName(' Zoë  B&=\n', 'plum'))
  const body = page.searchParams.get('body')
  assert.match(body, /^Name: Zoë B&=\nColor: plum\n/)
  await library.refresh()
  assert.equal(library.me().status, 'unsent')
  issues = [profile(1, 'zoe', '', { body, author_association: 'NONE' })]
  await library.readActivity()
  assert.equal(library.me().status, 'waiting')
  issues = [profile(1, 'zoe', '', { body })]
  await library.readActivity()
  assert.deepEqual(library.me(), { status: 'shared', name: 'Zoë B&=', color: 'plum', login: 'zoe' })
  assert.equal((await openLibrary(library.folder)).me().name, 'Zoë B&=')
})

test('gets the code of a big game in one download, and only what is missing after that', async () => {
  const library = await openLibrary()
  const files = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`src/part-${index}.js`, `part ${index}`]))
  const folder = await mkdtemp(join(tmpdir(), 'archive-'))
  await mkdir(join(folder, 'duel-tip/src'), { recursive: true })
  for (const [path, text] of Object.entries(files)) await writeFile(join(folder, 'duel-tip', path), path === 'src/part-3.js' ? 'something else' : text)
  await create({ cwd: folder, file: join(folder, 'all.tgz'), gzip: true }, ['duel-tip'])
  archive = await readFile(join(folder, 'all.tgz'))
  setRepo('a1', { ...frogs, 'games/duel/game.json': card({ start: undefined, url: 'https://duel.example/', source: 'https://github.com/me/lib', run: 'server.js' }), 'games/duel/cover.png': 'pic' })
  await library.refresh()
  assert.deepEqual(library.state.games.duel.code, { repo: 'me/lib', run: 'server.js' })
  setRepo('tip', files)
  const progress = []
  const game = await library.prepareCode('duel', null, (part) => progress.push(part))
  assert.equal(await readFile(library.filePath(game.files['src/part-9.js'].hash), 'utf8'), 'part 9')
  assert.deepEqual(requests.filter((url) => url.startsWith('/me/lib/tip/')), ['/me/lib/tip/src/part-3.js']) // It didn't match in the archive.
  assert.equal(progress.at(-1), 1)
  offline = true
  assert.equal((await library.prepareCode('duel', null)).commit, 'tip')
})

test('refuses damaged downloads', async () => {
  const library = await openLibrary()
  setRepo('a1', frogs)
  await library.refresh()
  repo.corrupt = true
  await assert.rejects(library.prepare('frogs'), /damaged/)
})

test('serves odd names, parts of files, and nothing outside the game', async () => {
  const library = await openLibrary()
  setRepo('a1', frogs)
  await library.refresh()
  await library.prepare('frogs')
  const part = await read(library, 'my%20sound%231.mp3', { range: 'bytes=2-4' })
  assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, 'bytes 2-4/10', '234'])
  assert.equal(await (await read(library, 'my%20sound%231.mp3', { range: 'bytes=-3' })).text(), '789')
  assert.equal((await read(library, 'my%20sound%231.mp3', { range: 'bytes=99-' })).status, 416)
  for (const path of ['..%2f..%2flibrary.json', 'constructor', 'nope.html', '%']) assert.ok((await read(library, path)).status >= 400, path)
})

test('turns a pull request into a news post', () => {
  const post = readPost({
    number: 7, user: { login: 'sam' }, title: 'Title', pull_request: { merged_at: '2026-01-02T00:00:00Z' }, created_at: '2026-01-01T00:00:00Z', html_url: 'https://github.com/x',
    body: '<!-- hidden -->\r\n## In one sentence\r\n\r\nFrogs can **double jump**.\r\n\r\n## What changed\r\n- New `jump`\r\n## Pictures\r\n![After](https://github.com/a.webp?raw=true)\r\n<img width="3" src="https://github.com/user-attachments/assets/1" />\r\n## Proof it works\r\nPlayed it.\n\n🤖 Generated with [Claude](https://claude.com)',
  })
  assert.equal(post.headline, 'Frogs can double jump.')
  assert.equal(post.changed, '- New jump')
  assert.equal(post.proof, 'Played it.')
  assert.deepEqual(post.pictures.map((p) => p.src), ['https://github.com/a.webp?raw=true', 'https://github.com/user-attachments/assets/1'])
  assert.equal(readPost({ number: 1, title: 'Just a title', body: null, created_at: 'x' }).headline, 'Just a title')
})
