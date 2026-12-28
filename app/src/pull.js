// Gathers what the app shows on a pull request's page.
import { INVITED, plain } from './library.js'

const same = (a, b) => a.toLowerCase() === b.toLowerCase()
export const gameOf = (path) => path.match(/^games\/([a-z0-9-]+)\/./)?.[1] ?? null

export async function readPull(library, number, repo = library.repo) {
  const ask = (path) => library.ask(path, repo)
  const pull = await ask(`pulls/${number}`)
  const [files, comments, reviews, { check_runs: runs }] = await Promise.all([
    ask(`pulls/${number}/files?per_page=100`),
    ask(`issues/${number}/comments?per_page=100`),
    ask(`pulls/${number}/reviews?per_page=100`),
    ask(`commits/${pull.head.sha}/check-runs?per_page=100`),
  ])
  const paths = files.flatMap((file) => [file.filename, file.previous_filename]).filter(Boolean)
  const { games } = library.state
  // A game with its own repo owns everything in there.
  const slugs = repo === library.repo ? [...new Set(paths.map(gameOf))] : Object.keys(games).filter((slug) => games[slug].code?.repo === repo)
  const [libraryOwner] = repo.split('/')
  // The same people .github/CODEOWNERS asks: each game's owner, and the library's owner for everything else.
  // Nobody can approve their own pull request, so the library's owner looks at those.
  const reviewer = (slug) => (games[slug] && !same(games[slug].owner, pull.user.login) ? games[slug].owner : libraryOwner)
  const owners = [...new Map(slugs.map(reviewer).map((login) => [login.toLowerCase(), login])).values()]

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
    repo,
    number,
    sha: pull.head.sha,
    author: pull.user.login,
    open: pull.state === 'open',
    owners,
    libraryOwner,
    ownGame: slugs.some((slug) => games[slug] && same(games[slug].owner, pull.user.login)),
    approved: said('APPROVED'),
    wantsChanges: said('CHANGES_REQUESTED'),
    checks: !finished ? 'running' : good ? 'passed' : 'failed',
    conflict: pull.mergeable === false,
    // Only branches in this repo, because only invited people can make those.
    games: pull.head.repo?.full_name === repo ? slugs.filter(Boolean).map((slug) => ({ slug, title: games[slug]?.title ?? slug })) : [],
    files: files.map((file) => ({ path: file.filename, did: { added: 'new', removed: 'deleted' }[file.status] ?? 'changed' })),
    more: pull.changed_files > files.length ? pull.changed_files - files.length : 0,
    chat,
  }
}

// The owner approves, and then either of them can merge. GitHub enforces this too.
// When someone changes their own game, GitHub only lets the library's owner merge it.
export function whatICanDo(pull, login) {
  if (!login || !pull.open) return { talk: Boolean(login), review: false, merge: false }
  const mine = same(pull.author, login)
  const isOwner = pull.owners.some((owner) => same(owner, login))
  const approved = pull.approved.length === pull.owners.length
  const isLibraryOwner = same(pull.libraryOwner, login)
  const ownLibrary = mine && isLibraryOwner
  return { talk: true, review: !mine, merge: pull.checks === 'passed' && !pull.conflict && ((approved && (pull.ownGame ? isLibraryOwner : mine || isOwner)) || ownLibrary) }
}
