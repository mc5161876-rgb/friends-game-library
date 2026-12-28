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

async function play(game) {
  if (playing.has(game.slug)) return
  failed.delete(game.slug)
  playing.set(game.slug, game.online ? 'Waking up' : 'Opening')
  draw()
  const problem = await window.library.play(game.slug)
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
  text.append(title, make('p', 'by', `Made by ${nameOf(game.owner)}`), make('p', '', game.description), button)
  const note = gameNote(game)
  if (note) text.append(make('p', failed.has(game.slug) ? 'note wrong' : 'note', note))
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
  $('post').showModal()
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

function draw() {
  if (!view) return
  const { games, people, news, problem, loading, update } = view
  const focused = document.activeElement?.dataset?.slug
  $('games').replaceChildren(...games.map(gameCard))
  if (!games.length) $('games').append(make('p', 'empty', loading ? 'Getting the games' : 'No games yet.'))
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
  $('status').hidden = !problem
  $('status').textContent = problem ? `${problem}${games.length ? ' Showing what you already have.' : ''}` : ''
  $('refresh').textContent = loading ? 'Checking' : 'Check for new stuff'
  $('refresh').setAttribute('aria-disabled', String(loading))
  $('update').hidden = !update
  $('update').textContent = update === 'install' ? 'Restart to update the app' : 'Get the new version of the app'
}

$('refresh').onclick = () => window.library.refresh()
$('update').onclick = () => window.library.update()
for (const dialog of document.querySelectorAll('dialog'))
  dialog.onclick = (event) => (event.target === dialog || event.target.matches('.close')) && dialog.close()
window.library.onView((next) => {
  view = next
  draw()
})
window.library.onProgress((slug, progress) => {
  if (!playing.has(slug)) return
  playing.set(slug, progress < 1 ? `Getting ${Math.floor(progress * 100)}%` : 'Opening')
  const button = document.querySelector(`[data-slug="${slug}"]`)
  if (button) button.textContent = playing.get(slug)
})
window.library.view().then((first) => {
  view ??= first
  draw()
})
