import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { Library, readPost, readProfile } from '../src/library.js'
import { sendGameFile } from '../src/serve.js'

const hash = (text) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex')
const card = (extra) => JSON.stringify({ title: 'Frogs', owner: 'sam', description: 'Hop.', cover: 'cover.png', start: 'index.html', ...extra })

let server, base, repo, offline, requests
const setRepo = (commit, files) => (repo = { commit, files })

before(async () => {
  server = createServer((request, response) => {
    requests.push(request.url)
    if (offline) return request.socket.destroy()
    const send = (data) => response.end(typeof data === 'string' ? data : JSON.stringify(data))
    if (request.url === '/repos/me/lib/commits/main') return send({ sha: repo.commit })
    if (request.url.startsWith('/repos/me/lib/pulls')) return send([])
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
  offline = false
  const library = new Library({ folder: folder ?? (await mkdtemp(join(tmpdir(), 'library-'))), api: base, raw: base, repo: 'me/lib' })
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

test('reads profiles and ignores broken ones', async () => {
  const library = await openLibrary()
  setRepo('a1', { ...frogs, 'people/Sam-1.json': '{"name":" Sam ","color":"plum"}', 'people/bad.json': '{', 'people/README.md': 'x', 'people/deep/x.json': '{"name":"No"}' })
  await library.refresh()
  assert.deepEqual(library.state.people, { 'sam-1': { login: 'Sam-1', name: 'Sam', color: 'plum' } })
  assert.deepEqual(readProfile('{"name":"Lee","color":"red;x"}'), { name: 'Lee', color: null })
  for (const bad of ['{"name":""}', '{"name":5}', `{"name":"${'a'.repeat(21)}"}`, 'null']) assert.equal(readProfile(bad), null)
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
    number: 7, user: { login: 'sam' }, title: 'Title', merged_at: '2026-01-02T00:00:00Z', created_at: '2026-01-01T00:00:00Z', html_url: 'https://github.com/x',
    body: '<!-- hidden -->\r\n## In one sentence\r\n\r\nFrogs can **double jump**.\r\n\r\n## What changed\r\n- New `jump`\r\n## Pictures\r\n![After](https://github.com/a.webp?raw=true)\r\n<img width="3" src="https://github.com/user-attachments/assets/1" />\r\n## Proof it works\r\nPlayed it.\n\n🤖 Generated with [Claude](https://claude.com)',
  })
  assert.equal(post.headline, 'Frogs can double jump.')
  assert.equal(post.changed, '- New jump')
  assert.equal(post.proof, 'Played it.')
  assert.deepEqual(post.pictures.map((p) => p.src), ['https://github.com/a.webp?raw=true', 'https://github.com/user-attachments/assets/1'])
  assert.equal(readPost({ number: 1, title: 'Just a title', body: null, created_at: 'x' }).headline, 'Just a title')
})
