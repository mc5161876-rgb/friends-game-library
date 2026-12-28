// Talks to GitHub. Reading works for everyone. Sending needs the person to sign in, and then happens as them.
import { REPO } from './library.js'

// The public id of the GitHub App that people sign in with. It isn't a secret. While it's empty, the app hides signing in.
export const CLIENT_ID = ''
const SOON = 60_000

export class GitHub {
  // load and store keep the sign-in between visits. They get null when there is none.
  constructor({ api = 'https://api.github.com', web = 'https://github.com', repo = REPO, clientId = CLIENT_ID, load = async () => null, store = async () => {} } = {}) {
    Object.assign(this, { api, web, repo, clientId, load, store })
    this.saved = null
    this.signingIn = null // { code, page } while the person types the code on GitHub
    this.renewing = null
  }

  get ready() {
    return Boolean(this.clientId)
  }

  get login() {
    return this.saved?.login ?? null
  }

  async open() {
    this.saved = this.ready ? await this.load().catch(() => null) : null
  }

  async keep(saved) {
    this.saved = saved
    await this.store(saved)
  }

  async form(path, fields) {
    const response = await fetch(`${this.web}${path}`, {
      method: 'POST',
      headers: { accept: 'application/json' },
      body: new URLSearchParams({ client_id: this.clientId, ...fields }),
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok) throw new Error(`GitHub had a problem (${response.status}). Try again later.`)
    return response.json()
  }

  // Shows a short code, then waits until the person has typed it on GitHub. A newer sign-in or cancelSignIn() ends an older one.
  async signIn(onCode) {
    const start = await this.form('/login/device/code', {})
    if (!start.device_code) throw new Error("Signing in isn't set up right. Tell the owner of this library.")
    const attempt = (this.signingIn = { code: start.user_code, page: start.verification_uri })
    onCode(attempt)
    let wait = start.interval ?? 5
    const until = Date.now() + (start.expires_in ?? 900) * 1000
    while (Date.now() < until) {
      await new Promise((done) => setTimeout(done, wait * 1000))
      if (this.signingIn !== attempt) return false
      const answer = await this.form('/login/oauth/access_token', { device_code: start.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }).catch(() => ({ error: 'authorization_pending' }))
      if (this.signingIn !== attempt) return false
      if (answer.access_token) {
        try {
          const response = await this.send('GET', `${this.api}/user`, answer.access_token)
          if (!response.ok) throw new Error('GitHub had a problem signing you in. Try again.')
          const { login, id } = await response.json()
          await this.keep({ login, id, ...tokens(answer) })
        } finally {
          this.signingIn = null
        }
        return true
      }
      if (answer.error === 'slow_down') wait = answer.interval ?? wait + 5
      else if (answer.error !== 'authorization_pending') {
        this.signingIn = null
        throw new Error(answer.error === 'access_denied' ? 'You pressed Cancel on GitHub, so you are not signed in.' : 'That code stopped working. Try again to get a new one.')
      }
    }
    this.signingIn = null
    throw new Error('That code ran out. Try again to get a new one.')
  }

  cancelSignIn() {
    this.signingIn = null
  }

  signOut() {
    return this.keep(null)
  }

  // A sign-in lasts eight hours and then has to be renewed. Each renewal works once, so share it when two things ask.
  async token() {
    if (!this.saved) return null
    if (!this.saved.expires || this.saved.expires > Date.now() + SOON) return this.saved.token
    this.renewing ??= this.renew().finally(() => (this.renewing = null))
    return this.renewing
  }

  async renew() {
    const answer = await this.form('/login/oauth/access_token', { grant_type: 'refresh_token', refresh_token: this.saved.refresh })
    if (!answer.access_token) {
      await this.signOut()
      throw new Error('Your sign-in ran out. Sign in with GitHub again.')
    }
    await this.keep({ ...this.saved, ...tokens(answer) })
    return this.saved.token
  }

  send(method, url, token, body) {
    return fetch(url, {
      method,
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'friends-game-library', ...(token && { authorization: `Bearer ${token}` }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(body ? 120_000 : 20_000),
    })
  }

  async read(path, repo = this.repo) {
    const url = `${this.api}/repos/${repo}${path && `/${path}`}`
    let response = await this.send('GET', url, await this.token())
    if (response.status === 401 && this.saved) {
      await this.signOut()
      response = await this.send('GET', url, null)
    }
    if (response.status === 403 || response.status === 429) throw new Error('GitHub is busy. Try again in a few minutes.')
    if (response.status === 404) throw new Error("GitHub couldn't find that. The library may be private or have moved.")
    if (!response.ok) throw new Error(`GitHub had a problem (${response.status}). Try again later.`)
    return response.json()
  }

  async write(method, path, body, repo = this.repo) {
    const token = await this.token()
    if (!token) throw new Error('Sign in with GitHub first.')
    const response = await this.send(method, `${this.api}/repos/${repo}/${path}`, token, body)
    if (response.ok) return response.status === 204 ? null : response.json()
    const { message = '' } = await response.json().catch(() => ({}))
    if (response.status === 401) {
      await this.signOut()
      throw new Error('Your sign-in ran out. Sign in with GitHub again.')
    }
    if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0') throw new Error('GitHub is busy. Try again in a few minutes.')
    if (response.status === 403 || response.status === 404) throw new Error("You can't do that yet. Ask the library's owner to invite you on GitHub, and accept the invite in your email.")
    throw Object.assign(new Error(message ? `GitHub said: ${message}` : `GitHub had a problem (${response.status}). Try again later.`), { status: response.status })
  }
}

function tokens({ access_token, refresh_token, expires_in }) {
  return { token: access_token, refresh: refresh_token ?? null, expires: expires_in ? Date.now() + expires_in * 1000 : null }
}
