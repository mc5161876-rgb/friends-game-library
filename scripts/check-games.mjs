// Checks every game card. Run with: node scripts/check-games.mjs
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

const root = resolve(process.argv[2] ?? 'games')
const problems = []
const MAX_MB = 50 // GitHub warns above 50 MB and refuses files above 100 MB

const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : [path]
  })
const isHttps = (value) => typeof value === 'string' && URL.canParse(value) && new URL(value).protocol === 'https:'

const entries = readdirSync(root, { withFileTypes: true })
for (const entry of entries) {
  const say = (text) => problems.push(`games/${entry.name}: ${text}`)
  if (!entry.isDirectory()) {
    say('put this file inside a game folder')
    continue
  }
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(entry.name)) say('use only lowercase letters, numbers and dashes in the folder name')

  const dir = join(root, entry.name)
  for (const file of files(dir)) {
    const mb = statSync(file).size / 1024 / 1024
    if (mb > MAX_MB) say(`${file.slice(dir.length + 1)} is ${Math.round(mb)} MB. Keep each file under ${MAX_MB} MB`)
  }

  const cardPath = join(dir, 'game.json')
  if (!existsSync(cardPath)) {
    say('add a game.json card (copy one from another game)')
    continue
  }
  let card
  try {
    card = JSON.parse(readFileSync(cardPath, 'utf8'))
  } catch (error) {
    say(`game.json has a typo: ${error.message}`)
    continue
  }
  if (card === null || typeof card !== 'object' || Array.isArray(card)) {
    say('game.json should start with { and end with }')
    continue
  }

  for (const key of ['title', 'owner', 'description', 'cover'])
    if (typeof card[key] !== 'string' || !card[key].trim()) say(`game.json needs "${key}"`)

  const needsFile = (key) => {
    if (typeof card[key] !== 'string' || !card[key].trim()) return
    const path = resolve(dir, card[key])
    if (!path.startsWith(dir + sep)) say(`"${key}" must be a file inside this game's folder`)
    else if (!existsSync(path) || !statSync(path).isFile()) say(`"${key}" points to ${card[key]}, which isn't in the folder`)
  }
  needsFile('cover')

  if (('start' in card) === ('url' in card)) say('game.json needs either "start" (a game in this folder) or "url" (a game online), not both')
  else if ('start' in card) {
    if (typeof card.start !== 'string' || !card.start.endsWith('.html')) say('"start" should be the .html file that opens the game')
    else needsFile('start')
  } else if (!isHttps(card.url)) say('"url" should be a link that starts with https://')
  if ('source' in card && !isHttps(card.source)) say('"source" should be a link that starts with https://')
}

// People's profiles. The file name is their GitHub name.
const COLORS = ['tomato', 'yolk', 'cobalt', 'plum', 'leaf', 'tangerine']
const people = join(root, '../people')
for (const file of existsSync(people) ? readdirSync(people) : []) {
  if (file === 'README.md') continue
  const say = (text) => problems.push(`people/${file}: ${text}`)
  if (!/^[A-Za-z0-9-]+\.json$/.test(file)) say('name the file after your GitHub name, like sam123.json')
  let profile
  try {
    profile = JSON.parse(readFileSync(join(people, file), 'utf8'))
  } catch (error) {
    say(`this file has a typo: ${error.message}`)
    continue
  }
  if (typeof profile?.name !== 'string' || !profile.name.trim() || profile.name.length > 20) say('add a "name" of up to 20 letters')
  if (profile?.color !== undefined && !COLORS.includes(profile.color)) say(`"color" can be ${COLORS.join(', ')}`)
}

if (problems.length) {
  console.error(`Found ${problems.length} thing(s) to fix:\n\n${problems.map((p) => `- ${p}`).join('\n')}`)
  process.exit(1)
}
console.log(`All ${entries.length} games look good.`)
