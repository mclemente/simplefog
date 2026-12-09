![GitHub release](https://img.shields.io/github/release-date/mclemente/simplefog)
![GitHub release (latest by SemVer and asset)](https://img.shields.io/github/downloads/mclemente/simplefog/latest/module.zip)

[![ko-fi](https://img.shields.io/badge/ko--fi-Support%20Me-red?style=flat-square&logo=ko-fi)](https://ko-fi.com/mclemente)

# Simple Fog
A module for [FoundryVTT](https://foundryvtt.com) that lets you draw fog of war manually.

A Scene's fog history is saved one change at a time (each stroke, shape or reveal under its own key,
so a change saves only itself). Saves from Simple Fog 1.5.10 and earlier are read as they are. Going
back to 1.5.10 or earlier afterwards shows what was revealed since the update as fog.

## Feature Overview Video
Encounter Library did a review of Simple Fog which explains how it works much better than I can, please check it out if you would like an idea how this module works.

[![Feature Overview](https://img.youtube.com/vi/gTt6FDQ7iQA/hqdefault.jpg)](https://www.youtube.com/watch?v=gTt6FDQ7iQA)

## Features

- Simple Fog implements a manual fog of war layer above the core vision layer
  - Enable and disable the Simple Fog layer at any time, per scene
  - This allows you to use both Simple Fog AND the core vision for line of sight, or alternatively use only one or the other, on a scene by scene basis
- Implements a history system so you can easily undo your actions
- Various drawing tools for drawing and erasing fog of war manually
  - Brush tool
    - Hotkeys for quickly changing brush size [ ]
  - Rectangle & Ellipse tool
    - Hold shift to force equal width & height while drawing
  - Polygon Shape tool
    - Click the orange handle to finish your drawing, or right click to cancel
  - Grid tool
    - Reveals any grid square you drag across, works for both Hex and Square grids
  - Room tool
    - Reveals walled rooms. Hold the SHIFT key to take doors into account.
    - This feature doesn't detect an actual "room", it is limited by sight, so it won't reveal fog over corners.
- Add an image to the Simple Fog layer which overlays the selected tint for both GMs and Players.
- Separate fog opacities for the GM and for Assistant GMs (the Assistant GM's, left blank, is the GM's).
- Works on touch screens: every tool draws where the finger is.
- Optional, in the module settings:
  - **Fade Fog Changes**: fog a GM reveals or hides fades in on everyone else's screen.
  - **Reveal Rooms When a Door Opens**: opening a door reveals the room on each side of it, for play
    without tokens.

## Fog API

The module exposes `game.modules.get("simplefog").api` with point, door-side and explicit area reveal/apply methods, including `revealFromPoint()` and
`revealDoorSides()`. These GM-only methods use the existing Room Tool sight geometry
and save each request as one undoable operation. See [the API reference](docs/api.md)
for options, return values, examples, and the required in-app verification.

# Build

## Install all packages

```bash
npm ci
```
## npm build scripts

### build

Builds the code and copies assets into `dist`. It does not install or link the module.
The source manifest's version and URLs are placeholders: the release workflow writes them
from the release tag.

Only if you intend to link a build, create a `foundryconfig.json` with the installation
root containing `Data`:

```json
{
  "dataPath": "~/.local/share/FoundryVTT/"
}
```

`npm run link-project` separately links `dist` into that installation's
`Data/modules/simplefog` directory, if no module already exists there.

```bash
npm run-script build
```

You don't need `foundryconfig.json` to try a build: copy the contents of `dist` into
`Data/modules/simplefog` of a Foundry installation.

### Tests

```bash
npm test
npm run lint
```

The automated API tests run on Node 24 without a running Foundry server. See the
[in-app verification checklist](docs/api.md#verification-before-table-use) before using
the API at the table.

### Browser probes

`tools/dev` holds end-to-end probes that drive a running Foundry world through Playwright, one
`npm run dev:<name>` script each (`setup`, `draw`, `players`, `grid`, `config`, `palette`, `touch`,
`view`, `doors`, `edge`, `lifecycle`):

```bash
npx playwright install chromium
FOUNDRY_URL=http://localhost:30000 npm run dev:draw
```

Point them at a test world with this module enabled
(`FOUNDRY_URL=... node tools/dev/settle-world.mjs` enables it) whose Gamemaster user has no
password: each probe joins as that user, makes its own `[simplefog-probe]` Scene (and, for the
player checks, a temporary user), checks the saved fog and the mask's pixels, and deletes what it
made. Never point them at a world in play.

### build:watch

`build:watch` will build and watch for changes, rebuilding automatically.

```bash
npm run-script build:watch
```

### clean

`clean` will remove all contents in the dist folder.

```bash
npm run-script clean
```

## Issues

Issues, bugs and feature requests go to the [Issue Tracker](https://github.com/mclemente/simplefog/issues).

## License

This package is under an [MIT license](LICENSE) and the [Foundry Virtual Tabletop Limited License Agreement for module development](https://foundryvtt.com/article/license/).

## Credit
- The GM fog API is CozKun's (pull request #63).
- This is a fork of SimpleFog, created by Vance.
