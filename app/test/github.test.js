import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import { GitHub } from '../src/github.js'
import { readPull, whatICanDo } from '../src/pull.js'

let server, base, answers, requests
before(async () => {
  server = createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    requests.push({ call: `${request.method} ${request.url}`, body, token: request.headers.authorization ?? null })
    const answer = answers[`${request.method} ${request.url.split('?')[0]}`]
    const [status, data] = Array.isArray(answer) ? answer.shift() : [answer ? 200 : 404, answer ?? {}]
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data))
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())
beforeEach(() => { answers = {}; requests = [] })

const open = async (saved, stored = []) => {
  const github = new GitHub({ api: base, web: base, repo: 'me/lib', clientId: 'app', load: async () => saved, store: async (value) => void stored.push(value) })
  await github.open()
  return github
}
const code = { device_code: 'd', user_code: 'WDJB-MJHT', verification_uri: 'https://github.com/login/device', interval: 0, expires_in: 900 }

test('signs in with a code, and remembers it', async () => {
  const stored = []
  const github = await open(null, stored)
  answers = {
    'POST /login/device/code': code,
    'POST /login/oauth/access_token': [[200, { error: 'authorization_pending' }], [200, { error: 'slow_down', interval: 0 }], [200, { access_token: 't1', refresh_token: 'r1', expires_in: 28800 }]],
    'GET /user': { login: 'sam', id: 7 },
  }
  const shown = []
  assert.equal(await github.signIn((attempt) => shown.push(attempt.code)), true)
  assert.deepEqual(shown, ['WDJB-MJHT'])
  assert.equal(github.login, 'sam')
  assert.equal(stored[0].refresh, 'r1')
  await github.signOut()
  assert.equal(stored.at(-1), null)
})

test('stops waiting when someone cancels, on GitHub or here', async () => {
  const github = await open(null)
  answers = { 'POST /login/device/code': code, 'POST /login/oauth/access_token': [[200, { error: 'access_denied' }]] }
  await assert.rejects(github.signIn(() => {}), /Cancel/)
  assert.equal(await github.signIn(() => github.cancelSignIn()), false)
  assert.equal(github.login, null)
})

test('renews an old sign-in once, even when two things need it', async () => {
  const github = await open({ login: 'sam', id: 7, token: 'old', refresh: 'r1', expires: Date.now() - 1 })
  answers = { 'POST /login/oauth/access_token': [[200, { access_token: 'new', refresh_token: 'r2', expires_in: 28800 }]], 'GET /repos/me/lib/a': { ok: 1 }, 'POST /repos/me/lib/b': { ok: 1 } }
  await Promise.all([github.read('a'), github.write('POST', 'b', { x: 1 })])
  assert.equal(requests.filter(({ call }) => call.includes('oauth')).length, 1)
  assert.ok(requests.filter(({ call }) => call.includes('/repos/')).every(({ token }) => token === 'Bearer new'))
})

test('keeps reading when a sign-in was taken back, and asks to sign in before sending', async () => {
  const github = await open({ login: 'sam', id: 7, token: 'gone', refresh: null, expires: null })
  answers = { 'GET /repos/me/lib/a': [[401, {}], [200, { ok: 1 }]] }
  assert.deepEqual(await github.read('a'), { ok: 1 })
  assert.equal(github.login, null)
  await assert.rejects(github.write('POST', 'b', {}), /Sign in/)
})

const library = (extra = {}) => {
  const pull = { state: 'open', head: { sha: 'new', repo: { full_name: 'me/lib' } }, user: { login: 'ana' }, mergeable: true, changed_files: 1, ...extra.pull }
  const data = { 'pulls/4': pull, 'pulls/4/files': extra.files ?? [{ filename: 'games/frogs/main.js', status: 'modified' }], 'issues/4/comments': extra.comments ?? [], 'pulls/4/reviews': extra.reviews ?? [], 'commits/new/check-runs': { check_runs: extra.runs ?? [{ status: 'completed', conclusion: 'success' }] } }
  return { repo: 'me/lib', state: { games: { frogs: { title: 'Frogs', owner: 'Sam' } } }, ask: async (path) => data[path.split('?')[0]] }
}
const review = (login, state, commit = 'new', extra) => ({ user: { login }, state, commit_id: commit, submitted_at: '2026-01-02', author_association: 'COLLABORATOR', body: '', ...extra })
const can = async (extra, login) => whatICanDo(await readPull(library(extra), 4), login)

test('only the owner can approve something into the game', async () => {
  assert.deepEqual(await can({}, 'sam'), { talk: true, review: true, merge: false })
  assert.equal((await can({ reviews: [review('sam', 'APPROVED')] }, 'ana')).merge, true)
  assert.equal((await can({ reviews: [review('lee', 'APPROVED')] }, 'ana')).merge, false)
  assert.equal((await can({ reviews: [review('sam', 'APPROVED')] }, 'lee')).merge, false)
  assert.equal((await can({ reviews: [review('sam', 'APPROVED', 'old')] }, 'ana')).merge, false)
  assert.equal((await can({ reviews: [review('sam', 'APPROVED'), review('sam', 'CHANGES_REQUESTED')] }, 'ana')).merge, false)
  assert.equal((await can({ reviews: [review('sam', 'APPROVED')], runs: [{ status: 'completed', conclusion: 'failure' }] }, 'ana')).merge, false)
  assert.equal((await can({ files: [{ filename: 'games/frogs/a.js' }, { filename: 'README.md' }], reviews: [review('sam', 'APPROVED')] }, 'ana')).merge, false)
  assert.deepEqual(await can({}, null), { talk: false, review: false, merge: false })
  assert.equal((await can({ pull: { user: { login: 'me' } } }, 'me')).merge, true)
  // Sam changes Sam's own game, so the library's owner looks at it and merges it.
  const own = { pull: { user: { login: 'sam' } }, reviews: [review('me', 'APPROVED')] }
  assert.deepEqual([(await can(own, 'me')).merge, (await can(own, 'sam')).merge], [true, false])
})

test('shows what friends said, but not strangers, and never plays code from strangers', async () => {
  const said = (login, association, when) => ({ user: { login }, author_association: association, created_at: when, body: `Hi from ${login}` })
  const pull = await readPull(library({ comments: [said('lee', 'COLLABORATOR', '2026-01-03'), said('spam', 'NONE', '2026-01-01')], reviews: [review('sam', 'APPROVED')] }), 4)
  assert.deepEqual(pull.chat.map(({ author, did }) => [author, did]), [['sam', 'approved'], ['lee', null]])
  assert.deepEqual(pull.games, [{ slug: 'frogs', title: 'Frogs' }])
  const fork = await readPull(library({ pull: { head: { sha: 'new', repo: { full_name: 'spam/lib' } } } }), 4)
  assert.deepEqual(fork.games, [])
})
