import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { create } from 'tar'
import { getPackages, runGame } from '../src/run.js'

let server, registry, archive
before(async () => {
  const folder = await mkdtemp(join(tmpdir(), 'package-'))
  await mkdir(join(folder, 'package'))
  await writeFile(join(folder, 'package/package.json'), '{ "name": "greet", "main": "index.js", "type": "module" }')
  await writeFile(join(folder, 'package/index.js'), "export default 'hello'")
  await create({ cwd: folder, file: join(folder, 'greet.tgz'), gzip: true }, ['package'])
  archive = await readFile(join(folder, 'greet.tgz'))
  server = createServer((_request, response) => response.end(archive))
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  registry = `http://127.0.0.1:${server.address().port}/`
})
after(() => server.close())

const lock = (integrity) => JSON.stringify({ packages: { '': {}, 'node_modules/greet': { resolved: 'https://registry.npmjs.org/greet/-/greet-1.0.0.tgz', integrity }, 'node_modules/tool': { dev: true }, 'node_modules/extra': { optional: true } } })
const integrity = () => `sha512-${createHash('sha512').update(archive).digest('base64')}`
async function makeGame(code, integrityText = integrity()) {
  const game = realpathSync(await mkdtemp(join(tmpdir(), 'game-')))
  await writeFile(join(game, 'package.json'), '{ "type": "module" }')
  await writeFile(join(game, 'package-lock.json'), lock(integrityText))
  await writeFile(join(game, 'server.js'), code)
  return game
}
const folder = () => mkdtemp(join(tmpdir(), 'packages-'))

test("runs a game's server, which can't reach anything else on the computer", async () => {
  const secret = join(await mkdtemp(join(tmpdir(), 'secret-')), 'secret.txt')
  await writeFile(secret, 'private')
  const game = await makeGame(`
    import greet from 'greet'
    import { createServer } from 'node:http'
    import { execSync } from 'node:child_process'
    import { readFileSync, writeFileSync } from 'node:fs'
    const can = (work) => { try { work(); return true } catch { return false } }
    const tries = {
      greet, own: can(() => readFileSync('server.js')), secret: can(() => readFileSync(${JSON.stringify(secret)})),
      write: can(() => writeFileSync('note.txt', 'x')), run: can(() => execSync('node -v')), env: Object.keys(process.env).includes('HOME'),
    }
    createServer((_, response) => response.end(JSON.stringify(tries))).listen(process.env.PORT, '127.0.0.1')`)
  const packages = await getPackages(game, await folder(), registry)
  const running = await runGame({ name: 'test', game, run: 'server.js', packages })
  try {
    assert.deepEqual(await (await fetch(running.url)).json(), { greet: 'hello', own: true, secret: false, write: false, run: false, env: false })
  } finally {
    running.stop()
  }
})

test('says why when the server is broken', async () => {
  const game = await makeGame("throw new Error('No frogs')")
  await assert.rejects(runGame({ name: 'test', game, run: 'server.js', packages: null }), /didn't start.*No frogs/)
})

test('refuses packages that are damaged or from somewhere else', async () => {
  const to = await folder()
  await assert.rejects(getPackages(await makeGame('', 'sha512-wrong'), to, registry), /damaged/)
  const game = await makeGame('')
  await writeFile(join(game, 'package-lock.json'), lock(integrity()).replace('registry.npmjs.org', 'example.com'))
  await assert.rejects(getPackages(game, to, registry), /can't check/)
  await writeFile(join(game, 'package-lock.json'), '{}')
  await assert.rejects(getPackages(game, to, registry), /broken/)
  assert.equal(await getPackages(await mkdtemp(join(tmpdir(), 'game-')), to), null)
  assert.equal(existsSync(join(to, 'greet')), false)
})
