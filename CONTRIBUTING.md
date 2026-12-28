# How to add or change a game

Nothing you do here can break someone's game. Every change waits for the game's owner to approve it.

## The words you'll see

| Word | What it means |
|---|---|
| **Repo** | The shared folder on GitHub that holds all the games. |
| **Main** | The official version, the one everyone plays. |
| **Branch** | Your own copy of the repo, where you can try things safely. |
| **Commit** | A saved step on your branch, with a short note about what you changed. |
| **Pull request (PR)** | You asking, "Can you add my changes to main?" |
| **Review** | The owner looks at your PR, then approves it or asks for changes. |
| **Merge** | Your changes become part of main, and everyone gets them. |

The order is always the same: make a **branch**, **commit** your changes, open a **pull request**, get a **review**, then **merge**.

## Add your name

The app asks for your first name or a nickname the first time you open it. It opens a GitHub page with everything filled in, and you press **Create**. Your name is public there. To change it, click your name at the top of the app.

## Add your game

In the app, press **Add a game**. Say what it's called and where it is, or what it should be, and Claude gets it ready. Play it, then press **Send PR**. The app makes the cover, the card and the pull request for you.

To do it without the app:

1. Make a new folder inside `games`. Use lowercase letters and dashes, like `space-frogs`.
2. Put your game's files in it. It has to be a game that runs in a web browser.
3. Add a picture of the game, such as `cover.webp` or `cover.png`.
4. Add a file called `game.json`:

```json
{
  "title": "Space Frogs",
  "owner": "your-github-name",
  "description": "One or two sentences about the game.",
  "cover": "cover.webp",
  "start": "index.html"
}
```

5. Open a pull request.

If your game is already online, use `"url": "https://..."` in place of `"start"`. You can also add `"source"` with a link to its code on GitHub. If the code has its own server, add `"run": "server.js"` with the file that starts it. Then friends can change it from the app and play it on their own computer. The server has to use the port in the `PORT` setting and open nothing by itself.

## Change someone's game

In the app:

1. Press **Change this game**. You get your own copy of the newest version, so you can't break the real one.
2. Say what you want to change, and press **Open Claude**. Pick one small thing, so it's easy to review.
3. Come back to the app when Claude is done. If it changed more than you asked for, open **See the files** and press **Put back**.
4. Press **Play your version**. The app takes the picture for your pull request while you play.
5. Press **Send PR**. The app fills in the words, and makes the branch, the commit and the pull request for you.

Without the app, make a branch, change the files in that game's folder, play it to make sure it works, and open a pull request.

Breakline's code is in [its own repo](https://github.com/mc5161876-rgb/breakline). The app sends your pull request there for you.

## Show what you did

Every pull request says what players will notice, and shows it with pictures. The form asks for:

- one sentence about the change
- before and after screenshots, or a short clip
- what you played to make sure it works

If you use an AI agent such as Claude, ask it to write this part. [AGENTS.md](AGENTS.md) tells it how. Read it before you send it, to make sure it's true.

## After you open a pull request

- Two checks run by themselves. **check-games** looks at the game's files, and **check-pr** looks at your description. If one shows a red ✗, open it to read what to fix.
- Talk about the change in the PR's comments. Questions are welcome.
- The owner reviews your PR. If they ask for changes, commit the fixes to the same branch and the PR updates itself.
- Once it's approved, it can be merged.

## Before you share

This repo is meant to be public, so don't add passwords, API keys, private information, or art and music you don't have permission to share.
