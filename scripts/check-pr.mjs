// Checks that a pull request explains itself. The description arrives in PR_BODY, the changed files in CHANGED_FILES.
const body = (process.env.PR_BODY ?? '').replace(/<!--[\s\S]*?-->/g, '').replace(/\r/g, '')
const changesGame = (process.env.CHANGED_FILES ?? '').split('\n').some((file) => file.startsWith('games/'))

const sections = new Map()
let current = null
for (const line of body.split('\n')) {
  const heading = line.match(/^##\s+(.+?)\s*$/)
  if (heading) sections.set((current = heading[1].toLowerCase()), '')
  else if (current) sections.set(current, sections.get(current) + line + '\n')
}

const problems = []
for (const title of ['In one sentence', 'What changed', 'Proof it works'])
  if (!sections.get(title.toLowerCase())?.trim()) problems.push(`Fill in "## ${title}"`)

const pictures = sections.get('pictures') ?? ''
const hasPicture = /!\[[^\]]*\]\(https:\/\/[^)\s]+\)|<(img|video)\b[^>]*\bsrc=|https:\/\/github\.com\/user-attachments\/assets\//i.test(pictures)
if (changesGame && !hasPicture) problems.push('Add a screenshot or clip under "## Pictures", because this changes a game')

if (problems.length) {
  console.error(`This pull request needs a bit more:\n\n${problems.map((p) => `- ${p}`).join('\n')}\n\nEdit the description and this check runs again.`)
  process.exit(1)
}
console.log('This pull request explains itself. Nice.')
