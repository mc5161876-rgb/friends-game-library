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
