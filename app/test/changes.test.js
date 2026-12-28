import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Changes, inside } from '../src/changes.js'
import { gitHash, Library } from '../src/library.js'

const files = { 'game.json': JSON.stringify({ title: 'Frogs', owner: 'sam', description: 'Hop.', cover: 'cover.png', start: 'index.html' }), 'cover.png': 'pic', 'index.html': '<h1>v1</h1>', 'js/hop.js': 'hop(1)', '.nojekyll': '' }

// A library with one game already downloaded, and a GitHub that writes down what it's told.
async function setUp() {
  const root = await mkdtemp(join(tmpdir(), 'changes-'))
  const calls = []
  const github = {
    login: 'ana', saved: { id: 7 }, failures: {},
    async read(path) {
      if (path === 'git/ref/heads/proof') return { object: { sha: 'proof-tip' } }
      if (path === 'commits/main') return { sha: 'newest' }
      if (path.startsWith('contents/.github/CODEOWNERS')) return { content: Buffer.from('* @me\n').toString('base64') }
      if (path.startsWith('git/commits/')) return { tree: { sha: `tree-of-${path.split('/')[2]}` } }
      if (path.startsWith('pulls/')) return { state: 'open' }
      throw new Error('offline')
    },
    async write(method, path, body) {
      calls.push([`${method} ${path}`, body])
      const failure = this.failures[`${method} ${path}`]?.shift()
      if (failure) throw Object.assign(new Error('GitHub said no'), { status: failure })
      if (path === 'git/blobs') return { sha: gitHash(Buffer.from(body.content, 'base64')) }
      return { sha: `sha-${calls.length}`, number: 12 }
    },
  }
  const library = new Library({ folder: join(root, 'library'), repo: 'me/lib', github })
  await library.open()
  const game = { title: 'Frogs', owner: 'sam', description: 'Hop.', cover: 'cover.png', start: 'index.html', commit: 'base', files: {} }
  for (const [path, text] of Object.entries(files)) {
    const hash = gitHash(Buffer.from(text))
    game.files[path] = { hash, size: text.length }
    await writeFile(library.filePath(hash), text)
  }
  library.state.games.frogs = game
  const changes = new Changes({ library, folder: join(root, 'mine'), trash: (path) => rm(path, { recursive: true }) })
  await changes.start('frogs')
  const at = (path) => join(changes.get('frogs').dir, path)
  return { changes, library, github, calls, at }
}
const form = { sentence: 'Frogs can\ndouble jump.', changed: '- Jump twice', proof: 'Played three rounds.' }

test('starts with an exact copy and rules for the agent', async () => {
  const { changes, at } = await setUp()
  assert.equal(await readFile(at('game/js/hop.js'), 'utf8'), 'hop(1)')
  assert.match(await readFile(at('AGENTS.md'), 'utf8'), /Do the one thing/)
  assert.deepEqual(await changes.different('frogs'), [])
  const link = new URL(changes.claudeLink('frogs', 'Bigger hops & 100% more fun'))
  assert.equal(link.searchParams.get('folder'), changes.get('frogs').dir)
  assert.match(link.searchParams.get('q'), /^Bigger hops & 100% more fun\n/)
})

test('shows only what is different, and puts files back', async () => {
  const { changes, at } = await setUp()
  await writeFile(at('game/js/hop.js'), 'hop(2)')
  await writeFile(at('game/new.js'), 'x')
  await writeFile(at('game/.DS_Store'), 'x')
  await mkdir(at('game/node_modules'))
  await writeFile(at('game/node_modules/big.js'), 'x')
  await rm(at('game/index.html'))
  assert.deepEqual((await changes.different('frogs')).map(({ path, did }) => `${path} ${did}`), ['index.html deleted', 'js/hop.js changed', 'new.js new'])
  for (const path of ['index.html', 'js/hop.js', 'new.js', '../AGENTS.md']) await changes.putBack('frogs', path)
  assert.deepEqual(await changes.different('frogs'), [])
  assert.ok(existsSync(at('AGENTS.md')))
})

test('sends a pull request with only the changed files, then updates it', async () => {
  const { changes, calls, at } = await setUp()
  await assert.rejects(changes.send('frogs', form), /Nothing in the game has changed/)
  await writeFile(at('game/js/hop.js'), 'hop(2)')
  await rm(at('game/.nojekyll'))
  await assert.rejects(changes.send('frogs', form), /picture/)
  await changes.keepPicture('frogs', 'after', 'after', { version: await changes.version('frogs'), chosen: false })
  assert.equal(calls.length, 0)
  assert.equal(await changes.send('frogs', form), 12)

  const sent = (name) => calls.filter(([call]) => call === name).map(([, body]) => body)
  const { branch } = changes.get('frogs')
  assert.match(branch, /^ana\/frogs-[0-9a-f]{6}$/)
  assert.deepEqual(sent('POST git/trees')[0], { base_tree: 'tree-of-base', tree: [
    { path: 'games/frogs/.nojekyll', mode: '100644', type: 'blob', sha: null },
    { path: 'games/frogs/js/hop.js', mode: '100644', type: 'blob', sha: gitHash(Buffer.from('hop(2)')) },
  ] })
  const [commit] = sent('POST git/commits')
  assert.deepEqual([commit.message, commit.parents, commit.author.email], ['Frogs can double jump', ['base'], '7+ana@users.noreply.github.com'])
  const [pull] = sent('POST pulls')
  assert.deepEqual([pull.title, pull.head, pull.base], ['Frogs can double jump', branch, 'main'])
  assert.match(pull.body, new RegExp(`!\\[After\\]\\(https://github.com/me/lib/blob/proof/${branch}/after-\\w{8}.jpg\\?raw=true\\)`))

  await writeFile(at('game/js/hop.js'), 'hop(3)')
  await assert.rejects(changes.send('frogs', form), /Play your version/) // The old picture doesn't show these files.
  await writeFile(at('game/js/hop.js'), 'hop(2)')
  const first = changes.get('frogs').head
  await changes.send('frogs', form)
  assert.equal(sent('POST pulls').length, 1)
  assert.equal(sent('PATCH pulls/12').length, 1)
  assert.deepEqual(sent('POST git/commits').at(-2).parents, [first])
})

test('picks up where it stopped when sending fails halfway', async () => {
  const { changes, github, calls, at } = await setUp()
  await writeFile(at('game/js/hop.js'), 'hop(2)')
  await changes.keepPicture('frogs', 'after', 'after', { version: await changes.version('frogs'), chosen: false })
  github.failures = { 'POST pulls': [500], 'PATCH git/refs/heads/proof': [422] }
  await assert.rejects(changes.send('frogs', form), /GitHub said no/)
  assert.equal(await changes.send('frogs', form), 12)
  assert.equal(calls.filter(([call]) => call === 'POST git/refs').length, 1)
})

test('reads the draft Claude wrote, and forgets a change that was thrown away', async () => {
  const { changes, library, at } = await setUp()
  await writeFile(at('pull-request.md'), '## In one sentence\nFrogs hop **twice**.\n\n## What changed\n- Hops\n')
  assert.deepEqual((await changes.look('frogs')).draft, { sentence: 'Frogs hop twice.', changed: '- Hops', proof: '' })
  const dir = at('')
  await changes.throwAway('frogs')
  assert.equal(existsSync(dir), false)
  assert.deepEqual(library.state.changes, {})
})

test('keeps the picture someone chose, and says how long they really played', async () => {
  const { changes, at } = await setUp()
  await writeFile(at('game/js/hop.js'), 'hop(2)')
  const version = await changes.version('frogs')
  assert.equal(await changes.keepPicture('frogs', 'after', 'mine', { version, chosen: true }), true)
  assert.equal(await changes.keepPicture('frogs', 'after', 'auto', { version, chosen: false }), false)
  assert.equal(await readFile(at('pictures/after.jpg'), 'utf8'), 'mine')
  await changes.countPlay('frogs', version, 70)
  await changes.countPlay('frogs', version, 100)
  assert.equal((await changes.look('frogs')).draft.proof, 'I played this version in the app for about 3 minutes.')
  await writeFile(at('game/js/hop.js'), 'hop(3)')
  const now = await changes.look('frogs')
  assert.deepEqual([now.draft.proof, now.pictures], ['', {}])
})

test('adds a new game: fills in the owner and cover, and puts it on the newest version', async () => {
  const { changes, calls } = await setUp()
  assert.equal(await changes.add('Frögs!'), 'frogs-2') // "frogs" is taken.
  const slug = await changes.add('  Space  Frogs ')
  assert.equal(slug, 'space-frogs')
  assert.deepEqual(changes.adding().map(({ title }) => title), ['Frögs!', 'Space Frogs'])
  const at = (path) => join(changes.get(slug).dir, path)
  assert.equal((await changes.look(slug)).ready, false)
  await writeFile(at('game/index.html'), '<h1>Frogs</h1>')
  const look = await changes.look(slug)
  assert.deepEqual([look.ready, look.many, look.adding], [true, false, true])
  await assert.rejects(changes.send(slug, form), /Play your game first/)
  const play = async () => {
    const version = await changes.version(slug)
    await changes.keepPicture(slug, 'after', 'picture', { version, chosen: false })
    await changes.countPlay(slug, version, 100)
  }
  await play()
  await assert.rejects(changes.send(slug, form), /short description/)
  await writeFile(at('game/game.json'), JSON.stringify({ title: 'Space Frogs', owner: 'someone-else', description: 'Race.', cover: 'cover.jpg', start: 'index.html' }))
  await play()
  assert.equal(await changes.send(slug, form), 12)
  const card = JSON.parse(await readFile(at('game/game.json'), 'utf8'))
  assert.deepEqual([card.owner, card.cover], ['ana', 'cover.jpg'])
  assert.equal(await readFile(at('game/cover.jpg'), 'utf8'), 'picture')
  const [tree] = calls.filter(([call]) => call === 'POST git/trees').map(([, body]) => body)
  assert.deepEqual(tree.tree.map(({ path }) => path), ['games/space-frogs/cover.jpg', 'games/space-frogs/game.json', 'games/space-frogs/index.html', '.github/CODEOWNERS'])
  assert.equal(tree.tree.at(-1).sha, gitHash(Buffer.from('* @me\n/games/space-frogs/ @ana\n')))
  const commits = () => calls.filter(([call, body]) => call === 'POST git/commits' && !body.message.startsWith('Pictures')).map(([, body]) => body.parents)
  const { head } = changes.get(slug)
  await changes.send(slug, form) // The finished card doesn't ask for another round of playing.
  assert.deepEqual(commits(), [['newest'], [head, 'newest']])
})

test("changes a game in its own repo, and leaves out what the game's .gitignore says", async () => {
  const { changes, library, calls } = await setUp()
  const source = { 'server.js': 'start()', '.gitignore': 'results/\n*.log\n' }
  const tree = Object.entries(source).map(([path, text]) => ({ path, type: 'blob', mode: '100644', sha: gitHash(Buffer.from(text)), size: text.length }))
  for (const text of Object.values(source)) await library.keepFile(gitHash(Buffer.from(text)), text)
  library.state.games.duel = { title: 'Duel', owner: 'sam', cover: 'c', url: 'https://duel.example/', code: { repo: 'sam/duel', run: 'server.js' } }
  const asked = []
  const { read } = library.github
  library.github.read = async (path, repo) => {
    asked.push([repo, path])
    if (path === 'commits/main') throw new Error('offline')
    if (path === 'commits/HEAD') return { sha: 'tip' }
    if (path.startsWith('git/trees/')) return { tree }
    if (path === '') return { default_branch: 'trunk' }
    return read(path)
  }
  const repos = []
  const { write } = library.github
  library.github.write = async function (method, path, body, repo) { repos.push([`${method} ${path}`, repo]); return write.call(this, method, path, body) }
  await changes.start('duel')
  const at = (path) => join(changes.get('duel').dir, 'game', path)
  await writeFile(at('server.js'), 'start(2)')
  await writeFile(at('debug.log'), 'x')
  await mkdir(at('results'))
  await writeFile(at('results/shot.png'), 'x')
  assert.deepEqual((await changes.different('duel')).map(({ path }) => path), ['server.js'])
  assert.deepEqual(await changes.playable('duel'), { title: 'Duel', run: 'server.js', folder: join(changes.get('duel').dir, 'game') })
  await changes.keepPicture('duel', 'after', 'picture', { version: await changes.version('duel'), chosen: false })
  await changes.send('duel', form)
  assert.deepEqual(calls.find(([call]) => call === 'POST git/trees')[1].tree.map(({ path }) => path), ['server.js'])
  assert.equal(calls.find(([call]) => call === 'POST pulls')[1].base, 'trunk')
  // The change goes to the game's repo, and the pictures to the library.
  assert.deepEqual(repos.map(([call, repo]) => [call, repo ?? 'me/lib']), [
    ['POST git/blobs', 'sam/duel'], ['POST git/trees', 'sam/duel'], ['POST git/commits', 'sam/duel'], ['POST git/refs', 'sam/duel'],
    ['POST git/blobs', 'me/lib'], ['POST git/trees', 'me/lib'], ['POST git/commits', 'me/lib'], ['PATCH git/refs/heads/proof', 'me/lib'],
    ['POST pulls', 'sam/duel'],
  ])
  assert.ok(asked.some(([repo, path]) => repo === 'sam/duel' && path === 'git/commits/tip'))
})

test('never writes outside the folder', () => {
  for (const path of ['../a', 'a/../../b', '..\\a', 'C:\\a']) assert.throws(() => inside(join(tmpdir(), 'x'), path), /safe/)
})
