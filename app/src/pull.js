// Gathers what the app shows on a pull request's page.
import { INVITED, plain } from './library.js'

const same = (a, b) => a.toLowerCase() === b.toLowerCase()
export const gameOf = (path) => path.match(/^games\/([a-z0-9-]+)\/./)?.[1] ?? null

export async function readPull(library, number) {
  const pull = await library.ask(`pulls/${number}`)
  const [files, comments, reviews, { check_runs: runs }] = await Promise.all([
    library.ask(`pulls/${number}/files?per_page=100`),
    library.ask(`issues/${number}/comments?per_page=100`),
    library.ask(`pulls/${number}/reviews?per_page=100`),
    library.ask(`commits/${pull.head.sha}/check-runs?per_page=100`),
  ])
  const paths = files.flatMap((file) => [file.filename, file.previous_filename]).filter(Boolean)
  const slugs = [...new Set(paths.map(gameOf))]
  const { games } = library.state
  const [libraryOwner] = library.repo.split('/')
  // The same people .github/CODEOWNERS asks: each game's owner, and the library's owner for everything else.
  const owners = [...new Map(slugs.map((slug) => games[slug]?.owner ?? libraryOwner).map((login) => [login.toLowerCase(), login])).values()]

  // Someone's newest answer counts. A plain comment doesn't change it, and new commits cancel approvals.
  const answers = new Map()
  for (const { user, state, commit_id } of reviews)
    if (user && (state === 'CHANGES_REQUESTED' || state === 'DISMISSED' || state === 'APPROVED')) answers.set(user.login.toLowerCase(), state === 'APPROVED' && commit_id !== pull.head.sha ? 'OLD' : state)
  const said = (state) => owners.filter((login) => answers.get(login.toLowerCase()) === state)

  const known = (item) => item.user && (INVITED.includes(item.author_association) || same(item.user.login, pull.user.login))
  const chat = [
    ...comments.filter(known).map((item) => ({ author: item.user.login, when: item.created_at, text: plain(item.body ?? ''), did: null })),
    ...reviews.filter(known).filter((item) => item.submitted_at).map((item) => ({ author: item.user.login, when: item.submitted_at, text: plain(item.body ?? ''), did: { APPROVED: 'approved', CHANGES_REQUESTED: 'asked for changes' }[item.state] ?? null })),
  ].filter((item) => item.text || item.did).sort((a, b) => a.when.localeCompare(b.when))

  const finished = runs.every((run) => run.status === 'completed')
  const good = runs.every((run) => ['success', 'neutral', 'skipped'].includes(run.conclusion))
  return {
    number,
    sha: pull.head.sha,
    author: pull.user.login,
    open: pull.state === 'open',
    owners,
    libraryOwner,
    approved: said('APPROVED'),
    wantsChanges: said('CHANGES_REQUESTED'),
    checks: !runs.length || !finished ? 'running' : good ? 'passed' : 'failed',
    conflict: pull.mergeable === false,
    // Only branches in this repo, because only invited people can make those.
    games: pull.head.repo?.full_name === library.repo ? slugs.filter(Boolean).map((slug) => ({ slug, title: games[slug]?.title ?? slug })) : [],
    files: files.map((file) => ({ path: file.filename, did: { added: 'new', removed: 'deleted' }[file.status] ?? 'changed' })),
    more: pull.changed_files > files.length ? pull.changed_files - files.length : 0,
    chat,
  }
}

// The owner approves, and then either of them can merge. GitHub enforces this too.
export function whatICanDo(pull, login) {
  if (!login || !pull.open) return { talk: Boolean(login), review: false, merge: false }
  const mine = same(pull.author, login)
  const isOwner = pull.owners.some((owner) => same(owner, login))
  const approved = pull.approved.length === pull.owners.length
  const ownLibrary = mine && same(pull.libraryOwner, login)
  return { talk: true, review: !mine, merge: pull.checks === 'passed' && !pull.conflict && ((approved && (mine || isOwner)) || ownLibrary) }
}
