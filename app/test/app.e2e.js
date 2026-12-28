// Opens the real app against a pretend GitHub that serves this repo. Run with: node test/app.e2e.js [folder for screenshots]
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString()
const picture = '![After](https://github.com/mc5161876-rgb/friends-game-library/blob/test/picture.webp?raw=true)'
const pull = (number, login, merged, hours, headline) => ({
  number, author_association: 'COLLABORATOR', title: headline, user: { login }, state: merged ? 'closed' : 'open', created_at: ago(hours), pull_request: { merged_at: merged ? ago(hours) : null }, html_url: `https://github.com/x/y/pull/${number}`,
  body: `## In one sentence\n${headline}\n## What changed\n- One thing\n- Another thing\n## Pictures\n${number % 2 ? picture : ''}\n## Proof it works\nPlayed three rounds.`,
})
// Pretend friends, so the pictures show names without using anyone's real one.
const profile = (number, login, body) => ({ number, title: 'My profile', user: { login }, state: 'open', author_association: 'COLLABORATOR', body })
const activity = [
  profile(11, 'example-ana', 'Name: Ana\nColor: plum'),
  profile(12, 'example-sam', 'Name: Sam\nColor: cobalt'),
  profile(13, 'example-lee', 'Name: Lee\nColor: tangerine'),
  pull(4, 'example-ana', false, 1, 'Fox Two gets a snowstorm.'),
  pull(3, 'example-sam', true, 20, 'Fox Two loads in 4 seconds instead of 9.'),
  pull(2, 'example-lee', true, 50, 'Frogs can double jump.'),
  pull(1, 'mc5161876-rgb', true, 80, 'The library has its first two games.'),
]
// Pull request 4 is really this version of the library again, with room for a review.
const chat = [{ user: { login: 'example-lee' }, author_association: 'COLLABORATOR', created_at: ago(0.5), body: 'The snow looks so good. Can you see footprints?' }]
const reviews = []
const page4 = {
  'pulls/4': () => ({ state: 'open', head: { sha: commit, repo: { full_name: 'mc5161876-rgb/friends-game-library' } }, user: { login: 'example-ana' }, mergeable: true, changed_files: 2 }),
  'pulls/4/files': () => [{ filename: 'games/fox-two/index.html', status: 'modified' }, { filename: 'games/fox-two/snow.js', status: 'added' }],
  'issues/4/comments': () => chat,
  'pulls/4/reviews': () => reviews,
  [`commits/${commit}/check-runs`]: () => ({ check_runs: [{ status: 'completed', conclusion: 'success' }] }),
}
const me = 'mc5161876-rgb'
const sent = {
  'POST issues': (body) => activity.unshift(profile(14, me, body.body)),
  'POST issues/4/comments': (body) => chat.push({ user: { login: me }, author_association: 'OWNER', created_at: ago(0), body: body.body }),
  'POST pulls/4/reviews': (body) => reviews.push({ user: { login: me }, author_association: 'OWNER', submitted_at: ago(0), body: body.body, commit_id: body.commit_id, state: { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED' }[body.event] }),
  'PUT pulls/4/merge': (body) => { assert.equal(body.sha, commit); Object.assign(activity.find((item) => item.number === 4), { state: 'closed', pull_request: { merged_at: ago(0) } }) },
}
// Sending a change: GitHub hands back a made-up name for everything it stores.
let sentPull = null
for (const part of ['git/blobs', 'git/trees', 'git/commits', 'git/refs']) sent[`POST ${part}`] = () => {}
sent['PATCH git/refs/heads/proof'] = () => {}
sent['POST pulls'] = (body) => (sentPull = body)
page4['contents/.github/CODEOWNERS'] = () => ({ content: Buffer.from('* @mc5161876-rgb\n').toString('base64') })
page4['git/ref/heads/proof'] = () => ({ object: { sha: 'a'.repeat(40) } })
page4['pulls/12'] = () => ({ state: 'open' })
const mine = mkdtempSync(join(tmpdir(), 'library-changes-'))
// Breakline lives in its own repo and needs a server. This is a tiny stand-in for it.
const hash = (text) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex')
const breakline = {
  'server.js': `const { createServer } = require('node:http')
createServer((_, response) => response.writeHead(200, { 'content-type': 'text/html' }).end('<title>x</title><h1>Tiny Breakline</h1>')).listen(process.env.PORT, '127.0.0.1')`,
  'README.md': 'Tiny',
}
const breaklineSha = 'd'.repeat(40)
const breaklinePull = { ...pull(1, 'example-lee', false, 2, 'Breakline has a bigger scoreboard.'), html_url: 'https://github.com/mc5161876-rgb/breakline/pull/1' }
const breaklineApi = {
  '/commits/HEAD': () => ({ sha: breaklineSha }),
  [`/git/trees/${breaklineSha}`]: () => ({ tree: Object.entries(breakline).map(([path, text]) => ({ path, type: 'blob', mode: '100644', sha: hash(text), size: text.length })) }),
  '/issues': () => [breaklinePull],
  '/pulls/1': () => ({ state: 'open', head: { sha: breaklineSha, repo: { full_name: 'mc5161876-rgb/breakline' } }, user: { login: 'example-lee' }, mergeable: true, changed_files: 1 }),
  '/pulls/1/files': () => [{ filename: 'server.js', status: 'modified' }],
  '/issues/1/comments': () => [], '/pulls/1/reviews': () => [], [`/commits/${breaklineSha}/check-runs`]: () => ({ check_runs: [] }),
}
let typedCode = false
const server = createServer(async (request, response) => {
  const path = decodeURIComponent(request.url)
  const part = path.split('?')[0].split('/').slice(4).join('/')
  if (request.method !== 'GET') {
    let body = ''
    for await (const piece of request) body += piece
    if (path === '/login/device/code') return response.end(JSON.stringify({ device_code: 'd', user_code: 'WDJB-MJHT', verification_uri: 'https://github.com/login/device', interval: 0.2 }))
    if (path === '/login/oauth/access_token') return response.end(JSON.stringify(typedCode ? { access_token: 'token', refresh_token: 'r', expires_in: 28800 } : { error: 'authorization_pending' }))
    assert.equal(request.headers.authorization, 'Bearer token')
    sent[`${request.method} ${part}`](JSON.parse(body))
    return response.end(JSON.stringify({ sha: 'b'.repeat(40), number: 12 }))
  }
  if (part.startsWith('git/commits/')) return response.end(JSON.stringify({ tree: { sha: 'c'.repeat(40) } }))
  const inBreakline = path.split('?')[0].match(/^(\/repos)?\/mc5161876-rgb\/breakline(\/.*)$/)
  if (inBreakline) return response.end(inBreakline[1] ? JSON.stringify(breaklineApi[inBreakline[2]]()) : breakline[inBreakline[2].split('/').slice(2).join('/')])
  if (path === '/user') return response.end(JSON.stringify({ login: me, id: 1 }))
  if (page4[part]) return response.end(JSON.stringify(page4[part]()))
  if (part.startsWith('pulls/')) return response.writeHead(404).end('{}')
  const json = path.endsWith('/commits/main') ? { sha: commit } : path.includes('/issues?') ? activity : path.includes('/git/trees/') ? { tree } : null
  if (json) return response.end(JSON.stringify(json))
  const file = path.split('/').slice(4).join('/')
  response.end(git('show', `${commit}:${file}`))
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}`
// Test computers have no graphics card, so draw in software. Macs can't do that here: newer ones have a pretend card, and Intel ones can't draw 3D at all.
const no3D = process.platform === 'darwin' && process.arch === 'x64'
const drawing = process.platform === 'darwin' ? [] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
const electron = await _electron.launch({
  executablePath: require('electron'),
  args: ['--no-sandbox', ...drawing, app],
  env: { ...process.env, LIBRARY_FOLDER: mkdtempSync(join(tmpdir(), 'library-app-')), LIBRARY_API: base, LIBRARY_RAW: base, LIBRARY_ARCHIVES: base, LIBRARY_WEB: base, LIBRARY_CLIENT_ID: 'test', LIBRARY_CHANGES: mine },
})
try {
  await electron.context().route('https://github.com/**', (route) => route.fulfill({ path: join(app, '../games/fox-two/cover.webp') }))
  const page = await electron.firstWindow()
  await page.reload() // The first pictures may have been asked for before the pretend GitHub was ready.
  page.on('pageerror', (error) => { throw error })
  await electron.evaluate(({ shell }) => { shell.openExternal = async (url) => { globalThis.opened = url } })
  await page.waitForSelector('.game')
  // The first time, the app asks for a name and shares it through GitHub.
  await page.locator('#name').fill('Mia')
  await page.locator('#colors input[value=leaf]').check({ force: true })
  if (shots) await page.screenshot({ path: join(shots, 'welcome.png') })
  await page.getByRole('button', { name: 'Share my name' }).click()
  await page.getByText('WDJB-MJHT').waitFor()
  if (shots) await page.screenshot({ path: join(shots, 'sign-in.png') })
  await page.getByRole('button', { name: 'Copy the code and open GitHub' }).click()
  await page.waitForTimeout(300)
  assert.equal(await electron.evaluate(() => globalThis.opened), 'https://github.com/login/device')
  assert.equal(await electron.evaluate(({ clipboard }) => clipboard.readText()), 'WDJB-MJHT')
  typedCode = true
  await page.getByText("You're in, Mia").waitFor()
  await page.getByRole('button', { name: 'Done' }).click()
  assert.deepEqual(await page.locator('.game h3').allTextContents(), ['Breakline', 'Fox Two'])
  assert.equal(await page.locator('.post').count(), 5)
  await page.waitForFunction(() => [...document.images].every((image) => image.complete && image.naturalWidth))
  if (shots) await page.screenshot({ path: join(shots, 'home.png'), fullPage: true })
  await page.locator('.post', { hasText: 'loads in 4 seconds' }).click()
  assert.match(await page.locator('#post').innerText(), /Played three rounds/)
  if (shots) await page.screenshot({ path: join(shots, 'post.png') })
  await page.locator('#post .close').click()

  // Review a friend's pull request: play it, talk about it, approve it, merge it.
  const card = page.locator('.post', { hasText: 'Fox Two gets a snowstorm' })
  await card.click()
  await page.getByText('Waiting for you to approve.').waitFor()
  if (shots) await page.locator('#pull').scrollIntoViewIfNeeded()
  if (shots) await page.screenshot({ path: join(shots, 'review.png') })
  const trying = electron.waitForEvent('window')
  await page.getByRole('button', { name: 'Play this version' }).click()
  const version = await trying
  await version.waitForSelector('h1', { timeout: 90_000 })
  await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith('game:')).destroy())
  await page.locator('#pull-words').fill('Yes! Footprints would be great.')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await page.locator('#pull-chat').getByText('Footprints would be great').waitFor()
  assert.equal(await page.locator('#pull-words').inputValue(), '')
  await page.getByRole('button', { name: 'Ask for changes' }).click()
  await page.getByText('Say what you want changed first.').waitFor()
  await page.getByRole('button', { name: 'Approve', exact: true }).click()
  await page.getByText('Approved by you. Ready to merge.').waitFor()
  await page.getByRole('button', { name: 'Merge', exact: true }).click()
  if (shots) await page.screenshot({ path: join(shots, 'merge.png') })
  await page.getByRole('button', { name: 'Yes, merge it' }).click()
  await page.locator('.post', { hasText: 'snowstorm' }).locator('.stamp').waitFor({ state: 'detached' })
  await page.locator('#post .close').click()

  await page.getByRole('button', { name: 'Sam', exact: true }).click()
  assert.match(await page.locator('#person').innerText(), /example-sam on GitHub[\s\S]*Fox Two loads in 4 seconds/)
  if (shots) await page.screenshot({ path: join(shots, 'person.png') })
  await page.locator('#person .close').click()

  // A game whose server is off says so in the library, and doesn't leave a blank window open.
  await electron.evaluate(({ session }) => session.fromPartition('persist:game-breakline').protocol.handle('https', () => new Response('This service has been suspended by its owner.', { status: 503, headers: { 'content-type': 'text/html' } })))
  await page.locator('[data-slug="breakline"]').click()
  await page.getByText("Breakline's server is offline").waitFor()
  assert.equal(await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
  if (shots) await page.screenshot({ path: join(shots, 'offline.png') })

  // It still runs on this computer, with its own little server, and so does a friend's version of it.
  const runs = async (button) => {
    const opening = electron.waitForEvent('window')
    await button.click()
    const window = await opening
    await window.getByText('Tiny Breakline').waitFor()
    assert.equal(new URL(window.url()).hostname, '127.0.0.1')
    const { href } = new URL(window.url())
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith('http://127.0.0.1')).close())
    await assert.doesNotReject(async () => { for (let tries = 0; tries < 50; tries++) { if (!(await fetch(href).catch(() => null))) return; await new Promise((done) => setTimeout(done, 100)) } throw new Error('The server is still running') })
  }
  await runs(page.getByRole('button', { name: 'Play by yourself' }))
  await page.locator('.post', { hasText: 'bigger scoreboard' }).click()
  await page.getByText('Waiting for you to approve.').waitFor()
  await runs(page.getByRole('button', { name: 'Play this version' }))
  await page.locator('#post .close').click()

  const opened = electron.waitForEvent('window')
  await page.locator('[data-slug="fox-two"]').click()
  const game = await opened
  game.on('console', (message) => message.type() === 'error' && console.log('Game:', message.text()))
  game.on('pageerror', (error) => console.log('Game:', error.message))
  if (no3D) await game.getByText('This game needs WebGL 2').waitFor({ timeout: 90_000 }) // The game's files all arrived, and it says why it can't go on.
  else await game.waitForFunction(() => document.body.dataset.state === 'menu', null, { timeout: 90_000 }).catch(async (error) => {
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

  // A game's window stays hidden until the game has loaded, and playing counts from there.
  const shown = () => electron.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith('game:'))
    if (!window.isVisible()) await new Promise((done) => window.once('show', done))
  })

  // Change a game: Claude opens on a copy, the app shows what's different, and it all becomes a pull request.
  await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith('game:')).destroy())
  await page.locator('[data-slug="change-fox-two"]').click()
  await page.getByText('Nothing yet. When Claude is done').waitFor()
  await page.locator('#wish').fill('Make the menu title say Fox Three')
  await page.getByRole('button', { name: 'Open Claude' }).click()
  await page.waitForFunction(() => !document.querySelector('#change[aria-busy]'))
  const claude = new URL(await electron.evaluate(() => globalThis.opened))
  assert.equal(claude.href.split('?')[0], 'claude://code/new')
  const folder = claude.searchParams.get('folder')
  assert.equal(folder, join(mine, 'fox-two'))
  const start = join(folder, 'game/index.html')
  writeFileSync(start, readFileSync(start, 'utf8').replace(/<h1([^>]*)>[^<]*/, '<h1$1>Fox Three'))
  writeFileSync(join(folder, 'pull-request.md'), '## In one sentence\nThe menu says Fox Three.\n\n## What changed\n- A new title on the menu\n')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.locator('#change-count').getByText('1 file.').waitFor()
  assert.equal(await page.locator('#change-files span').textContent(), 'index.html (changed)')
  await page.getByRole('button', { name: 'Send PR' }).click()
  await page.getByText('Fill in all three boxes first').waitFor()
  assert.equal(await page.locator('#pr-sentence').inputValue(), 'The menu says Fox Three.')
  const testing = electron.waitForEvent('window')
  await page.getByRole('button', { name: 'Play your version' }).click()
  const edited = await testing
  await edited.waitForSelector('h1')
  assert.match(await edited.locator('h1').first().textContent(), /Fox Three/)
  await shown()
  await electron.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith('game:'))
    webContents.sendInputEvent({ type: 'keyDown', keyCode: 'P', modifiers: [process.platform === 'darwin' ? 'meta' : 'control'] })
  })
  await page.locator('#change-pictures img').waitFor()
  assert.ok(existsSync(join(folder, 'pictures/after.jpg')))
  await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith('game:')).destroy())
  if (shots) {
    await page.locator('#change').evaluate((dialog) => (dialog.scrollTop = 0))
    await page.screenshot({ path: join(shots, 'change.png') })
  }
  await page.waitForFunction(() => /^I played this version in the app for (less than|about) a minute\.$|for about \d+ minutes\.$/.test(document.getElementById('pr-proof').value)).catch(async (error) => {
    console.log('The app said:', await page.locator('#change').innerText(), await page.locator('#pr-proof').inputValue())
    throw error
  })
  if (shots) {
    await page.locator('#change').evaluate((dialog) => (dialog.scrollTop = dialog.scrollHeight))
    await page.screenshot({ path: join(shots, 'send.png') })
  }
  await page.getByRole('button', { name: 'Send PR' }).click()
  await page.getByRole('button', { name: 'Update pull request 12' }).waitFor()
  assert.equal(sentPull.title, 'The menu says Fox Three')
  // The repo's own check has to like the description the app wrote.
  execFileSync(process.execPath, [join(app, '../scripts/check-pr.mjs')], { env: { ...process.env, PR_BODY: sentPull.body, CHANGED_FILES: 'games/fox-two/index.html' } })
  await page.locator('#change .close').click()
  await page.getByRole('button', { name: 'Keep changing it' }).waitFor()

  // Add a new game: Claude fills the folder, the app does the rest.
  await page.getByRole('button', { name: 'Add a game' }).click()
  await page.locator('#new-name').fill('Space Frogs')
  await page.locator('#new-wish').fill("It's in my Downloads in a folder called frogs")
  if (shots) await page.screenshot({ path: join(shots, 'add.png') })
  await page.locator('#new-go').click()
  await page.getByText('Not yet. When Claude is done').waitFor()
  assert.equal(new URL(await electron.evaluate(() => globalThis.opened)).searchParams.get('folder'), join(mine, 'space-frogs'))
  const card2 = join(mine, 'space-frogs/game/game.json')
  writeFileSync(card2, JSON.stringify({ ...JSON.parse(readFileSync(card2, 'utf8')), description: 'Frogs race through asteroids.' }))
  writeFileSync(join(mine, 'space-frogs/game/index.html'), '<title>Frogs</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:#14342b;font-size:22vh">🐸🚀')
  writeFileSync(join(mine, 'space-frogs/pull-request.md'), '## In one sentence\nSpace Frogs is a new racing game.\n\n## What changed\n- Race a frog through asteroids\n')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.getByText('Yes, it has 2 files').waitFor()
  const frogs = electron.waitForEvent('window')
  await page.getByRole('button', { name: 'Play your game' }).click()
  await (await frogs).getByText('🐸').waitFor()
  await shown()
  await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith('game:')).webContents.sendInputEvent({ type: 'keyDown', keyCode: 'P', modifiers: [process.platform === 'darwin' ? 'meta' : 'control'] }))
  await page.locator('#change-pictures img').waitFor()
  await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith('game:')).destroy())
  await page.waitForFunction(() => document.getElementById('pr-proof').value)
  if (shots) {
    await page.locator('#change').evaluate((dialog) => (dialog.scrollTop = 0))
    await page.screenshot({ path: join(shots, 'add-ready.png') })
  }
  await page.getByRole('button', { name: 'Send PR' }).click()
  await page.getByRole('button', { name: 'Update pull request 12' }).waitFor()
  assert.equal(sentPull.title, 'Space Frogs is a new racing game')
  execFileSync(process.execPath, [join(app, '../scripts/check-pr.mjs')], { env: { ...process.env, PR_BODY: sentPull.body, CHANGED_FILES: 'games/space-frogs/index.html' } })
  await page.locator('#change .close').click()
  await page.getByRole('button', { name: 'Space Frogs (waiting for approval)' }).waitFor()
  // The repo's own check has to like the card the app finished.
  const added = join(mkdtempSync(join(tmpdir(), 'library-check-')), 'games')
  cpSync(join(mine, 'space-frogs/game'), join(added, 'space-frogs'), { recursive: true })
  execFileSync(process.execPath, [join(app, '../scripts/check-games.mjs'), added])
  if (shots) {
    await page.setViewportSize({ width: 520, height: 900 })
    await page.screenshot({ path: join(shots, 'narrow.png') })
  }
  console.log('The app works.')
} finally {
  await electron.close()
  server.close()
}
