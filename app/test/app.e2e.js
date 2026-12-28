// Opens the real app against a pretend GitHub that serves this repo. Run with: node test/app.e2e.js [folder for screenshots]
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const { _electron } = require('playwright-core')
const app = join(import.meta.dirname, '..') // No slash at the end: Windows can't start the app with one.
const shots = process.argv[2]
if (shots) mkdirSync(shots, { recursive: true })
const git = (...args) => execFileSync('git', args, { cwd: join(app, '..'), maxBuffer: 1e9 })
const commit = git('rev-parse', 'HEAD').toString().trim()
const tree = git('ls-tree', '-r', '-l', commit).toString().trim().split('\n').map((line) => {
  const [, mode, type, sha, size, path] = line.match(/^(\d+) (\w+) (\w+)\s+(\S+)\t(.+)$/)
  return { mode, type, sha, size: Number(size), path }
})
// Pretend friends, so the pictures show names without using anyone's real one.
const profiles = { 'example-ana': '{"name":"Ana","color":"plum"}', 'example-sam': '{"name":"Sam","color":"cobalt"}', 'example-lee': '{"name":"Lee","color":"tangerine"}' }
const blob = (text) => createHash('sha1').update(`blob ${text.length}\0${text}`).digest('hex')
for (const [login, text] of Object.entries(profiles)) tree.push({ mode: '100644', type: 'blob', sha: blob(text), size: text.length, path: `people/${login}.json` })
const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString()
const picture = '![After](https://github.com/mc5161876-rgb/friends-game-library/blob/test/picture.webp?raw=true)'
const pull = (number, login, merged, hours, headline) => ({
  number, title: headline, user: { login }, state: merged ? 'closed' : 'open', created_at: ago(hours), merged_at: merged ? ago(hours) : null, html_url: `https://github.com/x/y/pull/${number}`,
  body: `## In one sentence\n${headline}\n## What changed\n- One thing\n- Another thing\n## Pictures\n${number % 2 ? picture : ''}\n## Proof it works\nPlayed three rounds.`,
})
const pulls = [
  pull(4, 'example-ana', false, 1, 'Breakline gets a snowy map.'),
  pull(3, 'example-sam', true, 20, 'Fox Two loads in 4 seconds instead of 9.'),
  pull(2, 'example-lee', true, 50, 'Frogs can double jump.'),
  pull(1, 'mc5161876-rgb', true, 80, 'The library has its first two games.'),
]
const server = createServer((request, response) => {
  const path = decodeURIComponent(request.url)
  const json = path.endsWith('/commits/main') ? { sha: commit } : path.includes('/pulls?') ? pulls : path.includes('/git/trees/') ? { tree } : null
  if (json) return response.end(JSON.stringify(json))
  const file = path.split('/').slice(4).join('/')
  response.end(profiles[file.match(/^people\/(.+)\.json$/)?.[1]] ?? git('show', `${commit}:${file}`))
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}`
// Test computers have no graphics card, so draw in software. Macs have a pretend one that works better.
const drawing = process.platform === 'darwin' ? [] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
const electron = await _electron.launch({
  executablePath: require('electron'),
  args: ['--no-sandbox', ...drawing, app],
  env: { ...process.env, LIBRARY_FOLDER: mkdtempSync(join(tmpdir(), 'library-app-')), LIBRARY_API: base, LIBRARY_RAW: base },
})
try {
  await electron.context().route('https://github.com/**', (route) => route.fulfill({ path: join(app, '../games/fox-two/cover.webp') }))
  const page = await electron.firstWindow()
  await page.reload() // The first pictures may have been asked for before the pretend GitHub was ready.
  page.on('pageerror', (error) => { throw error })
  await page.waitForSelector('.game')
  assert.deepEqual(await page.locator('.game h3').allTextContents(), ['Breakline', 'Fox Two'])
  assert.equal(await page.locator('.post').count(), 4)
  await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth))
  if (shots) await page.screenshot({ path: join(shots, 'home.png'), fullPage: true })
  await page.locator('.post').nth(1).click()
  assert.match(await page.locator('#post').innerText(), /Played three rounds/)
  if (shots) await page.screenshot({ path: join(shots, 'post.png') })
  await page.locator('#post .close').click()

  await page.getByRole('button', { name: 'Sam', exact: true }).click()
  assert.match(await page.locator('#person').innerText(), /example-sam on GitHub[\s\S]*Fox Two loads in 4 seconds/)
  if (shots) await page.screenshot({ path: join(shots, 'person.png') })
  await page.locator('#person .close').click()

  const opened = electron.waitForEvent('window')
  await page.locator('[data-slug="fox-two"]').click()
  const game = await opened
  game.on('console', (message) => message.type() === 'error' && console.log('Game:', message.text()))
  game.on('pageerror', (error) => console.log('Game:', error.message))
  await game.waitForFunction(() => document.body.dataset.state === 'menu', null, { timeout: 90_000 }).catch(async (error) => {
    console.log('Game stuck at:', await game.locator('#step').textContent())
    throw error
  })
  assert.equal(new URL(game.url()).protocol, 'game:')
  assert.deepEqual(await game.evaluate(() => [typeof window.library, typeof window.require, typeof process]), ['undefined', 'undefined', 'undefined'])
  // A game can't send its window somewhere else.
  await game.evaluate(() => { location.href = 'game://breakline/game.json' })
  await game.waitForTimeout(500)
  assert.equal(new URL(game.url()).host, 'fox-two')
  if (shots) await game.screenshot({ path: join(shots, 'game.png') })
  await page.waitForFunction(() => document.querySelector('[data-slug="fox-two"]').textContent === 'Play')
  // Closing works even when a game asks "are you sure?", and the game opens again afterwards.
  await game.evaluate(() => addEventListener('beforeunload', (event) => event.preventDefault()))
  await game.mouse.click(5, 5)
  const closed = game.waitForEvent('close')
  await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith('game:')).close())
  await closed
  const again = electron.waitForEvent('window')
  await page.locator('[data-slug="fox-two"]').click()
  await (await again).waitForSelector('h1')
  if (shots) {
    await page.setViewportSize({ width: 520, height: 900 })
    await page.screenshot({ path: join(shots, 'narrow.png') })
  }
  console.log('The app works.')
} finally {
  await electron.close()
  server.close()
}
