const $ = (id) => document.getElementById(id)
const make = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}
const playing = new Map() // game folder name -> what its button says while it opens
const failed = new Map() // game folder name -> what went wrong
let view = null

// People are shown by first name when they have a profile, and by GitHub name when they don't.
const profileOf = (login) => view.people[login.toLowerCase()]
const nameOf = (login) => profileOf(login)?.name ?? login

// Everyone keeps the same magnet colour, so you can spot who did what.
const MAGNETS = ['tomato', 'yolk', 'cobalt', 'plum', 'leaf', 'tangerine']
function magnet(login) {
  let sum = 0
  for (const letter of login.toLowerCase()) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0
  const color = profileOf(login)?.color ?? MAGNETS[sum % MAGNETS.length]
  const node = make('span', `magnet ${color}`, [...nameOf(login)][0].toUpperCase())
  node.setAttribute('aria-hidden', 'true')
  return node
}

async function play(game, here) {
  if (playing.has(game.slug)) return
  failed.delete(game.slug)
  playing.set(game.slug, game.online && !here ? 'Waking up' : 'Opening')
  draw()
  const problem = await (here ? window.library.playHere(game.slug) : window.library.play(game.slug))
  playing.delete(game.slug)
  if (problem) failed.set(game.slug, problem)
  draw()
}

function gameNote(game) {
  if (failed.has(game.slug)) return failed.get(game.slug)
  if (game.online) return playing.has(game.slug) ? 'This can take a minute if nobody has played lately.' : 'Plays online'
  return game.downloaded ? '' : `Downloads ${Math.max(1, Math.round(game.size / 1024 / 1024))} MB the first time`
}

function gameCard(game) {
  const card = make('article', 'game')
  const cover = make('img')
  cover.src = game.cover
  cover.alt = ''
  const text = make('div')
  const button = make('button', 'play', playing.get(game.slug) ?? 'Play')
  button.dataset.slug = game.slug
  button.setAttribute('aria-describedby', `title-${game.slug}`)
  button.setAttribute('aria-disabled', String(playing.has(game.slug)))
  button.onclick = () => play(game)
  const title = make('h3', '', game.title)
  title.id = `title-${game.slug}`
  const buttons = make('div', 'game-buttons')
  buttons.append(button)
  if (!game.online || game.runs) {
    const change = make('button', 'change', playing.get(`change-${game.slug}`) ?? (game.changing ? 'Keep changing it' : 'Change this game'))
    change.dataset.slug = `change-${game.slug}`
    change.setAttribute('aria-describedby', `title-${game.slug}`)
    change.onclick = () => openChange(game)
    buttons.append(change)
  }
  text.append(title, make('p', 'by', `Made by ${nameOf(game.owner)}`), make('p', '', game.description), buttons)
  const note = gameNote(game)
  if (note) text.append(make('p', failed.has(game.slug) ? 'note wrong' : 'note', note))
  if (failed.has(game.slug) && game.runs) {
    const here = make('button', 'change here', 'Play by yourself')
    here.dataset.slug = `here-${game.slug}`
    here.onclick = () => play(game, true)
    text.append(here, make('p', 'note', 'The first time downloads the whole game, so it can take a few minutes.'))
  }
  card.append(cover, text)
  return card
}

function newsPost(post) {
  const item = make('button', 'post')
  const who = make('span', 'who')
  who.append(magnet(post.author), make('span', '', `${friendlyTime(post.when)}, ${nameOf(post.author)} ${post.merged ? 'merged' : 'sent'} a pull request`))
  item.append(who)
  const picture = post.pictures.at(-1) // The last picture is usually the "after".
  if (picture) {
    const image = make('img')
    image.src = picture.src
    image.alt = picture.label
    image.onerror = () => image.remove()
    item.append(image)
  }
  item.append(make('span', 'headline', post.headline))
  if (!post.merged) item.append(make('span', 'stamp', 'Waiting for a review'))
  item.onclick = () => openPost(post)
  return item
}

function paragraphs(text) {
  const nodes = []
  let list = null
  for (const line of text.split('\n')) {
    const bullet = line.match(/^\s*[-*]\s+(.*)$/)
    if (bullet) {
      if (!list) nodes.push((list = make('ul')))
      list.append(make('li', '', bullet[1]))
    } else {
      list = null
      if (line.trim()) nodes.push(make('p', '', line.trim()))
    }
  }
  return nodes
}

function openPost(post) {
  $('post-who').replaceChildren(magnet(post.author), `${friendlyTime(post.when)}, ${nameOf(post.author)} ${post.merged ? 'merged' : 'sent'} pull request ${post.number}`)
  $('post-title').textContent = post.headline
  $('post-pictures').replaceChildren(
    ...post.pictures.map((picture) => {
      const figure = make('figure')
      const image = make('img')
      image.src = picture.src
      image.alt = picture.label
      image.onerror = () => figure.remove()
      figure.append(image)
      if (picture.label) figure.append(make('figcaption', '', picture.label))
      return figure
    }),
  )
  const text = []
  if (post.changed) text.push(make('h3', '', 'What changed'), ...paragraphs(post.changed))
  if (post.proof) text.push(make('h3', '', 'Proof it works'), ...paragraphs(post.proof))
  $('post-text').replaceChildren(...text)
  $('post-link').onclick = () => window.library.openLink(post.link)
  $('pull-words').value = ''
  drawPull((pull = { number: post.number, repo: post.repo, loading: true }))
  loadPull()
  $('post').showModal()
}

// The review part of a pull request's page. It loads after the page opens, because it asks GitHub.
let pull = null
let busy = false
const isMe = (login) => login.toLowerCase() === view.account.login?.toLowerCase()
const list = (logins) => new Intl.ListFormat('en').format(logins.map((login) => (isMe(login) ? 'you' : nameOf(login))))

const samePull = ({ number, repo }) => pull?.number === number && pull.repo === repo

async function loadPull(problem) {
  const from = pull
  const { number, repo } = from
  const next = await window.library.pull(from)
  if (!samePull(from)) return
  pull = { ...next, number, repo, problem: problem ?? next.problem }
  drawPull()
}

function pullStatus() {
  if (pull.loading) return 'Getting the chat.'
  if (!pull.sha) return ''
  if (!pull.open) return 'This pull request is finished.'
  if (pull.conflict) return "Someone else changed the same part since then, so this can't be merged yet. The author needs to redo it on the newest version."
  if (pull.checks === 'failed') return "A check found something to fix, so this can't be merged yet. Open it on GitHub to read what."
  const checks = pull.checks === 'running' ? ' The checks are still running.' : ''
  if (pull.wantsChanges.length) return `${list(pull.wantsChanges).replace(/^you/, 'You')} asked for changes.${checks}`
  const waiting = pull.owners.filter((login) => !pull.approved.includes(login))
  return (waiting.length ? `Waiting for ${list(waiting)} to approve.` : `Approved by ${list(pull.approved)}. Ready to merge.`) + checks
}

function drawPull() {
  const { games = [], files = [], more = 0, chat = [], can = {} } = pull
  $('pull-play').replaceChildren(...games.filter(() => pull.open).map(({ slug, title }) => {
    const key = `pull-${pull.number}-${slug}`
    const button = make('button', 'go', playing.get(key) ?? (games.length > 1 ? `Play this version of ${title}` : 'Play this version'))
    button.dataset.slug = key
    button.onclick = async () => {
      if (playing.has(key)) return
      playing.set(key, 'Opening')
      drawPull()
      const from = pull
      const problem = await window.library.playPull(from, slug)
      playing.delete(key)
      if (!samePull(from)) return
      pull.problem = problem
      drawPull()
    }
    return button
  }))
  $('pull-status').textContent = pullStatus()
  $('pull-files').hidden = !files.length
  $('pull-files').firstElementChild.textContent = `${files.length + more} ${files.length + more === 1 ? 'file' : 'files'} changed`
  $('pull-files').lastElementChild.replaceChildren(...files.map((file) => make('li', '', `${file.path} (${file.did})`)), ...(more ? [make('li', '', `and ${more} more`)] : []))
  $('pull-chat').replaceChildren(...chat.map((item) => {
    const row = make('li')
    const said = make('div')
    said.append(make('p', 'said-by', `${nameOf(item.author)} ${item.did ?? 'said'} (${friendlyTime(item.when)})`), ...paragraphs(item.text))
    row.append(magnet(item.author), said)
    return row
  }))
  $('pull-form').hidden = !can.talk
  $('pull-changes').hidden = !can.review
  $('pull-approve').hidden = !can.review || pull.approved.some(isMe)
  $('pull-sign-in').hidden = !pull.sha || !pull.open || Boolean(view.account.login) || !view.account.ready
  $('pull-problem').hidden = !pull.problem
  $('pull-problem').textContent = pull.problem ?? ''
  const merge = make('button', 'go', 'Merge')
  merge.onclick = () => {
    const yes = make('button', 'go', 'Yes, merge it')
    const no = make('button', 'quiet', 'Not yet')
    yes.onclick = () => act(() => window.library.merge(pull))
    no.onclick = drawPull
    $('pull-merge').replaceChildren(make('p', '', 'This becomes the version everyone plays.'), yes, no)
    yes.focus()
  }
  $('pull-merge').replaceChildren(...(can.merge ? [merge] : []))
}

// Does one thing on GitHub, then shows how the pull request looks now. What someone typed stays if it didn't work.
async function act(work) {
  if (busy) return
  busy = true
  $('pull').setAttribute('aria-busy', 'true')
  const from = pull
  const problem = await work()
  if (samePull(from)) {
    if (!problem) $('pull-words').value = ''
    await loadPull(problem)
  }
  busy = false
  $('pull').removeAttribute('aria-busy')
}

// "Change this game": Claude edits a copy, and this page shows what's different, takes pictures and sends the PR.
let change = null
const FIELDS = { sentence: 'pr-sentence', changed: 'pr-changed', proof: 'pr-proof' }

async function addGame() {
  if (busy) return
  busy = true
  const { slug, problem } = await window.library.change.add($('new-name').value, $('new-wish').value)
  busy = false
  $('new-problem').hidden = !problem || Boolean(slug)
  $('new-problem').textContent = problem ?? ''
  if (!slug) return
  const title = $('new-name').value.trim()
  $('new-game').close()
  $('new-name').value = $('new-wish').value = ''
  await openChange({ slug, title, changing: true, adding: true })
  if (problem && change?.slug === slug) lookAtChange(problem)
}

async function openChange(game) {
  const key = `change-${game.slug}`
  if (playing.has(key)) return
  if (!game.changing) {
    failed.delete(game.slug)
    playing.set(key, 'Getting a copy')
    draw()
    const problem = await window.library.change.start(game.slug)
    playing.delete(key)
    if (problem) failed.set(game.slug, problem)
    draw()
    if (problem) return
  }
  $('change-details').open = false
  change = { slug: game.slug, title: game.title, adding: game.adding, files: [], pictures: {}, loading: true }
  $('wish').value = ''
  for (const id of Object.values(FIELDS)) {
    $(id).value = ''
    delete $(id).dataset.typed
  }
  drawChange()
  $('change').showModal()
  lookAtChange()
}

async function lookAtChange(problem) {
  const { slug, title } = change
  const next = await window.library.change.look(slug)
  if (change?.slug !== slug) return
  change = { files: [], pictures: {}, ...next, slug, title, problem: problem ?? next.problem }
  // Claude writes a first draft. It never replaces what the person typed.
  for (const [field, id] of Object.entries(FIELDS)) if (next.draft?.[field] && !$(id).dataset.typed) $(id).value = next.draft[field]
  drawChange()
}

async function doChange(work) {
  if (busy) return
  busy = true
  $('change').setAttribute('aria-busy', 'true')
  const { slug } = change
  const problem = await work(slug)
  busy = false
  $('change').removeAttribute('aria-busy')
  if (change?.slug === slug) await lookAtChange(problem)
  return !problem
}

function drawChange() {
  const { title, files, pictures, many, number, finished, loading, problem, adding, ready: playable } = change
  const count = `${files.length} ${files.length === 1 ? 'file' : 'files'}`
  $('change-title').textContent = adding ? `Add ${title}` : `Change ${title}`
  $('wish-label').textContent = adding ? 'Tell Claude where the game is, or what to fix.' : 'What do you want to change? Pick one small thing.'
  $('wish').placeholder = adding ? "It's in my Downloads in a folder called frog racer" : 'Make the missiles leave a longer smoke trail'
  $('wish-hint').textContent = adding ? "Press send in Claude, and it gets the game ready in its own folder. Come back when it's done." : "Press send in Claude, and it does the work on its own copy of the game. Nothing here can break the real one. Come back when it's done."
  $('change-count-title').textContent = adding ? 'Is it ready?' : "What's different so far"
  $('change-steps').hidden = Boolean(finished)
  $('change-finished').hidden = !finished
  $('change-finished').textContent = finished === 'merged' ? `Pull request ${number} was merged. ${adding ? `Everyone can play ${title} now.` : 'Everyone plays your change now.'}` : `Pull request ${number} was closed without merging.`
  $('change-count').className = many ? 'warning' : ''
  $('change-count').textContent = loading ? 'Looking' : adding ? (playable ? `Yes, it has ${count}. Play it to check.` : 'Not yet. When Claude is done, come back here.') : !files.length ? 'Nothing yet. When Claude is done, come back here.' : many ? `${count}. That's a lot for one small change. Ask Claude to put back everything you didn't ask for.` : `${count}. Everything else in the game is untouched.`
  if (many) $('change-details').open = true
  $('change-files').replaceChildren(...files.map((file) => {
    const row = make('li')
    const back = make('button', 'quiet', 'Put back')
    back.setAttribute('aria-label', `Put back ${file.path}`)
    back.onclick = () => doChange((slug) => window.library.change.putBack(slug, file.path))
    row.append(make('span', '', `${file.path} (${file.did})`), ...(adding ? [] : [back]))
    return row
  }))
  $('picture-hint').textContent = `While you play, the app takes a picture for your PR. Press ${navigator.platform.startsWith('Mac') ? '⌘P' : 'Ctrl+P'} to pick the moment yourself. ${adding ? 'The picture also becomes the cover.' : 'The old version is only for comparing, so you can skip it.'}`
  $('change-pictures').replaceChildren(...[['after', 'Play your version', 'After'], ['before', 'Play the old version', 'Before']].filter(([which]) => which === 'after' || !adding).map(([which, words, label]) => {
    const figure = make('figure')
    if (pictures[which]) {
      const image = make('img')
      image.src = pictures[which]
      image.alt = label
      figure.append(image)
    } else figure.append(make('p', 'no-picture', which === 'after' ? 'Play your version to get a picture' : 'No picture of the old version yet'))
    const button = make('button', which === 'after' && (adding ? playable : files.length) ? 'go' : 'quiet', adding ? 'Play your game' : words)
    button.onclick = () => doChange((slug) => window.library.change.play(slug, which))
    figure.append(...(adding ? [] : [make('figcaption', '', label)]), button)
    return figure
  }))
  const { ready, login } = view.account
  $('change-send').textContent = !login && ready ? 'Sign in with GitHub to send it' : number ? `Update pull request ${number}` : 'Send PR'
  $('change-send').disabled = !ready
  $('change-send-hint').textContent = !ready ? "Sending from the app isn't switched on yet. The library's owner has to set up signing in first." : number ? "It's sent. Friends can play it and talk about it in the news." : 'Nothing changes for anyone until the owner approves it.'
  $('change-problem').hidden = !problem
  $('change-problem').textContent = problem ?? ''
  const drop = make('button', 'quiet', finished ? (adding ? 'Clean up the copy' : 'Clean up, so you can start a new change') : adding ? "Don't add it" : 'Throw this change away')
  const really = async () => {
    const { slug } = change
    if (await doChange(() => window.library.change.throwAway(slug))) $('change').close()
  }
  drop.onclick = () => {
    if (finished) return really()
    const yes = make('button', 'quiet', 'Yes, move it to the trash')
    const no = make('button', 'go', 'Keep it')
    yes.onclick = really
    no.onclick = drawChange
    $('change-throw').replaceChildren(yes, no)
    no.focus()
  }
  $('change-throw').replaceChildren(drop)
}

// Signing in shows a short code to type on GitHub. The code arrives with the view.
async function openSignIn() {
  if (!$('sign-in').open) $('sign-in').showModal()
  const problem = await window.library.signIn()
  if (!$('sign-in').open || problem || !view.account.login) return drawSignIn()
  $('sign-in').close()
  if ($('post').open) loadPull()
  if ($('change').open) drawChange()
}

function drawSignIn() {
  const { code, problem } = view.account
  $('sign-in-code').textContent = code ?? (problem ? '' : 'Getting a code')
  $('sign-in-problem').hidden = !problem
  $('sign-in-problem').textContent = problem ?? ''
  $('sign-in-go').textContent = problem ? 'Try again' : 'Copy the code and open GitHub'
  $('sign-in-go').disabled = !code && !problem
}

function personButton(person) {
  const button = make('button', 'person')
  button.append(magnet(person.login), make('span', '', person.name))
  button.onclick = () => openPerson(person)
  return button
}

function openPerson(person) {
  const same = (login) => login.toLowerCase() === person.login.toLowerCase()
  $('person-name').replaceChildren(magnet(person.login), person.name)
  $('person-login').textContent = `${person.login} on GitHub`
  const stuff = []
  const add = (title, items) => {
    if (!items.length) return
    const list = make('ul')
    list.append(...items.map((text) => make('li', '', text)))
    stuff.push(make('h3', '', title), list)
  }
  add('Games', view.games.filter((game) => same(game.owner)).map((game) => game.title))
  add('Lately', view.news.filter((post) => same(post.author)).slice(0, 8).map((post) => `${friendlyTime(post.when)}: ${post.headline}`))
  if (!stuff.length) stuff.push(make('p', 'empty', `${person.name} hasn't added anything yet.`))
  $('person-stuff').replaceChildren(...stuff)
  $('person').showModal()
}

// The welcome screen asks for a name once, then follows along while it's shared on GitHub.
let typing = false
let greeted = false
function openWelcome(form) {
  typing = form
  if (form) {
    const { name = '', color = MAGNETS[Math.floor(Math.random() * MAGNETS.length)] } = view.me
    $('name').value = name
    $('welcome-problem').hidden = true
    $('colors').replaceChildren(...MAGNETS.map((each) => {
      const label = make('label', `magnet ${each}`)
      const radio = make('input')
      Object.assign(radio, { type: 'radio', name: 'color', value: each, checked: each === color })
      radio.setAttribute('aria-label', each)
      label.append(radio, make('span', 'letter'))
      return label
    }))
    drawLetters()
  }
  drawWelcome()
  if (!$('welcome').open) $('welcome').showModal()
  if (form) $('name').focus()
}

function drawLetters() {
  const letter = [...$('name').value.trim()][0]?.toUpperCase() ?? '?'
  for (const node of document.querySelectorAll('#colors .letter')) node.textContent = letter
}

function drawWelcome() {
  const { status, name } = view.me
  $('welcome-form').hidden = !typing
  $('welcome-sent').hidden = typing
  if (typing) return
  const [title, text] = {
    unsent: view.account.login ? ['Sharing your name', 'This takes a few seconds.'] : view.account.ready ? ['Sign in to share it', 'Your name goes on the library with your GitHub account, so friends know it is really you.'] : ['One more click', 'GitHub just opened in your browser. Sign in, or make a free account, then press Create. Come back here when you\'re done.'],
    waiting: [`Got it, ${name}`, 'Your name shows up for everyone once the owner of this library invites you on GitHub. Send them your GitHub name.'],
    shared: [`You're in, ${name}`, 'Everyone sees your name on your games and pull requests now.'],
  }[status] ?? ['', '']
  $('sent-title').textContent = title
  $('sent-text').textContent = text
  $('sent-close').textContent = status === 'unsent' ? 'Finish later' : 'Done'
  $('sent-close').className = status === 'unsent' ? 'quiet' : 'go'
  $('sent-again').hidden = status !== 'unsent'
  $('sent-again').textContent = view.account.login ? 'Try again' : view.account.ready ? 'Sign in with GitHub' : 'Open GitHub again'
  $('sign-out').hidden = !view.account.login
}

function drawMe() {
  const { status, name, color } = view.me
  const known = status !== 'new' && status !== 'skipped'
  $('me').hidden = false
  $('me').className = known ? 'person' : 'quiet'
  if (known) {
    const face = make('span', `magnet ${color}`, [...name][0].toUpperCase())
    face.setAttribute('aria-hidden', 'true')
    $('me').replaceChildren(face, make('span', '', status === 'unsent' ? `${name} (not shared yet)` : name))
  } else $('me').textContent = 'Add your name'
}

function draw() {
  if (!view) return
  const { games, people, news, problem, loading, update } = view
  const focused = document.activeElement?.dataset?.slug
  $('games').replaceChildren(...games.map(gameCard))
  if (!games.length) $('games').append(make('p', 'empty', loading ? 'Getting the games' : 'No games yet.'))
  $('adding').hidden = !view.adding.length
  $('adding').replaceChildren(...view.adding.map(({ slug, title, number }) => {
    const button = make('button', 'quiet', number ? `${title} (waiting for approval)` : `${title} (not sent yet)`)
    button.dataset.slug = `change-${slug}`
    button.onclick = () => openChange({ slug, title, changing: true, adding: true })
    return button
  }))
  if (focused) document.querySelector(`[data-slug="${focused}"]`)?.focus()
  const newsKey = JSON.stringify([news, people, new Date().getHours()])
  if ($('news').dataset.key !== newsKey) {
    $('news').dataset.key = newsKey
    $('news').replaceChildren(...news.map(newsPost))
    const everyone = Object.values(people).sort((a, b) => a.name.localeCompare(b.name))
    $('people').replaceChildren(...everyone.map(personButton))
    $('people-section').hidden = !everyone.length
    if (!news.length) $('news').append(make('p', 'empty', 'Nothing here yet. When someone changes a game, it shows up here with pictures.'))
  }
  drawMe()
  if ($('welcome').open) drawWelcome()
  else if (view.me.status === 'new' && !greeted) {
    greeted = true
    openWelcome(true)
  }
  if ($('sign-in').open) drawSignIn()
  $('status').hidden = !problem
  $('status').textContent = problem ? `${problem}${games.length ? ' Showing what you already have.' : ''}` : ''
  $('refresh').textContent = loading ? 'Checking' : 'Check for new stuff'
  $('refresh').setAttribute('aria-disabled', String(loading))
  $('update').hidden = !update
  $('update').textContent = update === 'install' ? 'Restart to update the app' : 'Get the new version of the app'
}

$('refresh').onclick = () => window.library.refresh()
$('update').onclick = () => window.library.update()
$('me').onclick = () => openWelcome(['new', 'skipped'].includes(view.me.status))
$('name').oninput = drawLetters
$('welcome-form').onsubmit = async (event) => {
  event.preventDefault()
  const problem = await window.library.shareName($('name').value, new FormData($('welcome-form')).get('color'))
  $('welcome-problem').hidden = !problem
  $('welcome-problem').textContent = problem ?? ''
  if (problem) return
  openWelcome(false)
  if (view.account.ready && !view.account.login) openSignIn()
}
$('skip').onclick = () => $('welcome').close()
$('sent-close').onclick = () => $('welcome').close()
$('sent-again').onclick = () => (view.account.ready && !view.account.login ? openSignIn() : window.library.shareName())
$('sign-out').onclick = () => window.library.signOut()
$('sent-change').onclick = () => openWelcome(true)
// Closing with "Not now" or Escape means don't ask again. The "Add your name" button stays at the top.
$('welcome').onclose = () => view.me.status === 'new' && window.library.skipName()
$('sign-in-go').onclick = () => (view.account.problem ? openSignIn() : window.library.signInPage())
$('sign-in-cancel').onclick = () => $('sign-in').close()
$('sign-in').onclose = () => !view.account.login && window.library.cancelSignIn()
$('pull-send').onclick = () => {
  if ($('pull-words').value.trim()) act(() => window.library.comment(pull, $('pull-words').value))
}
$('pull-approve').onclick = () => act(() => window.library.review(pull, true, $('pull-words').value))
$('pull-changes').onclick = () => act(() => window.library.review(pull, false, $('pull-words').value))
$('pull-sign-in').onclick = openSignIn
$('add').onclick = () => {
  $('new-problem').hidden = true
  $('new-game').showModal()
  $('new-name').focus()
}
$('new-go').onclick = addGame
$('change-claude').onclick = () => doChange((slug) => window.library.change.claude(slug, $('wish').value))
$('change-folder').onclick = () => doChange((slug) => window.library.change.folder(slug))
$('change-send').onclick = () => (view.account.login ? doChange((slug) => window.library.change.send(slug, Object.fromEntries(Object.entries(FIELDS).map(([field, id]) => [field, $(id).value])))) : openSignIn())
for (const id of Object.values(FIELDS)) $(id).oninput = () => ($(id).dataset.typed = 'yes')
$('change').onclose = () => (change = null)
// Coming back from Claude or from the game: show what's different now.
window.onfocus = () => change && !busy && lookAtChange(change.problem)
window.library.change.onPicture((slug) => change?.slug === slug && lookAtChange())
$('post').onclose = () => (pull = null)
for (const dialog of document.querySelectorAll('#post, #person, #change, #new-game'))
  dialog.onclick = (event) => (event.target === dialog || event.target.matches('.close')) && dialog.close()
window.library.onView((next) => {
  view = next
  draw()
})
window.library.onProgress((slug, progress) => {
  if (!playing.has(slug)) return
  playing.set(slug, progress < 1 ? `Getting ${Math.floor(progress * 100)}%` : slug.startsWith('change-') ? 'Getting a copy' : 'Opening')
  const button = document.querySelector(`[data-slug="${slug}"]`)
  if (button) button.textContent = playing.get(slug)
})
window.library.view().then((first) => {
  view ??= first
  draw()
})
