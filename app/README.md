# The app

This is the desktop app that shows the games and plays them. It runs on Windows and Mac.

## Install it

Get the newest version from [Releases](https://github.com/mc5161876-rgb/friends-game-library/releases/latest). The app isn't signed, because signing costs money, so your computer will warn you the first time.

- **Windows:** open `Friends-Game-Library-Setup.exe`. If a blue box says "Windows protected your PC", choose **More info**, then **Run anyway**.
- **Mac:** open `Friends-Game-Library.dmg` and drag the app into Applications. Open it once and close the warning. Then go to **System Settings → Privacy & Security**, scroll down, and choose **Open Anyway**.

Only do this for a file you got from this page.

New games and game updates show up without reinstalling. On Windows the app also updates itself. On a Mac it tells you when to download a new version.

## Work on it

You need [Node.js](https://nodejs.org) 22 or newer. In this folder, run `npm install` once, then `npm start`.

- `npm test` runs the quick checks.
- `node test/app.e2e.js` opens the real app against a pretend GitHub. GitHub also runs it on Windows and Mac for every pull request.
- To release, change `version` in `package.json`, merge it, then push a tag such as `v0.1.0`. GitHub builds both installers into a draft release for you to publish.

## Signing in with GitHub

People sign in through a GitHub App, so each comment, approval and pull request comes from the person who made it. The app shows the sign-in button once `CLIENT_ID` in `src/github.js` is filled in.

To set it up once, the library's owner opens [this page, which is already filled in](https://github.com/settings/apps/new?name=Friends%20Game%20Library&url=https://github.com/mc5161876-rgb/friends-game-library&public=true&webhook_active=false&contents=write&pull_requests=write&issues=write&checks=read), ticks **Enable Device Flow**, creates the app, installs it on this repo and on every repo a game's `source` points to, such as Breakline, and puts its Client ID in `CLIENT_ID`. The Client ID is public. The app needs no secret.
