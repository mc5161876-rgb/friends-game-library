# For AI agents working in this repo

The people here are friends making games for fun. Most have never coded or used GitHub. Explain everything in plain words, and use the GitHub words from CONTRIBUTING.md so they learn them.

## Making a change

1. Work on a new branch. Never push to `main`.
2. Change one thing per pull request, inside one game's folder.
3. Play the game before and after, and take a screenshot of each. Use a short clip if the change is about movement.
4. Run `node scripts/check-games.mjs`.
5. Open a pull request using `.github/pull_request_template.md`. Keep all of its headings.

## Writing the pull request

The reader wants to know what they will notice when they play.

- Title: what changed for the player, such as "Frogs can double jump". Leave out file and function names.
- "In one sentence" and "What changed": plain words, no jargon. The app shows the one sentence in its news feed.
- "Pictures": before and after, labelled. For something new, one picture is enough.
- "Proof it works": what you played and what happened. Give numbers such as "loads twice as fast" only if you measured them, and show the before number, the after number and how you measured. If you didn't test something, say so.

Pictures don't belong in a game's folder unless the game uses them. Commit them to the `proof` branch in a folder named after your branch, then link them as `![After](https://github.com/OWNER/REPO/blob/proof/YOUR-BRANCH/after.webp?raw=true)`. A person can drag pictures into the description on GitHub instead.

## Explaining someone else's pull request

Say what it does for players, what could go wrong, and what to try while playing. Read the actual changes, and point out anything the description claims that the changes don't show. The game's owner decides whether to approve it. Never approve or merge for them.

## Adding a game

Follow "Add your game" in CONTRIBUTING.md, and add a line for its owner in `.github/CODEOWNERS`.
