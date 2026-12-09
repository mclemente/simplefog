![GitHub release](https://img.shields.io/github/release-date/domfortunato/simplefog)
![GitHub release (latest by SemVer and asset)](https://img.shields.io/github/downloads/domfortunato/simplefog/latest/module.zip)

# Simple Fog
A module for [FoundryVTT](https://foundryvtt.com) that lets you draw fog of war manually.

This is a fork of [Matheus Clemente's Simple Fog](https://github.com/mclemente/simplefog), with
fixes of its own and upstream's open pull request #63: see the [changelog](CHANGELOG.md). If you
like the module, support its author: [![ko-fi](https://img.shields.io/badge/ko--fi-Support%20mclemente-red?style=flat-square&logo=ko-fi)](https://ko-fi.com/mclemente)

## Installing this fork

In Foundry's Add-on Modules, choose Install Module and paste this manifest URL:

```
https://github.com/domfortunato/simplefog/releases/latest/download/module.json
```

The module id is still `simplefog`, so the fork installs over the original Simple Fog and every
scene keeps its fog and its settings.

### Updating, and the original's listing

Foundry's Update button follows the manifest a module was installed from, with one exception: it also
looks the id up in Foundry's own package listing, where `simplefog` is the original's. If the listing
ever holds a version above the one installed and above this fork's latest, Update installs the
original's build over the fork. This fork's releases are numbered above the original's to keep that
from happening (`npm run release` refuses a version that is not). On a world where it must never
happen, lock the module in Setup (the padlock beside it under Add-on Modules): a locked package is
not updated.

After 1.7.0, a Scene's fog history is saved in a new form (each change under its own key, so a stroke
saves only itself). Older saves are read as they are. Going back afterwards loses the newer changes:
the original Simple Fog, or this fork up to 1.7.0, shows what was revealed after the update as fog.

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
The source manifest (`src/module.json`) carries the last released version and this fork's
URLs; `npm run release` bumps the version, and the release workflow writes the versioned
download URL into the released copy.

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

### Tests

```bash
npm test
npm run lint
```

The automated API tests run on Node 24 without a running Foundry server. See the
[in-app verification checklist](docs/api.md#verification-before-table-use) before using
the API at the table.

### release

Releases are cut from `master` with one command, after writing the version's notes in
[CHANGELOG.md](CHANGELOG.md) (its `## Unreleased` heading becomes `## X.Y.Z`):

```bash
npm run release 1.6.0 -- --dry-run   # every check and the notes, nothing written
npm run release 1.6.0
```

It bumps `src/module.json`, commits, and pushes an annotated tag `v1.6.0` carrying the notes to
`origin`. `origin` push-mirrors to GitHub, where the Release workflow
(`.github/workflows/release.yml`) lints, tests, builds and publishes `module.json` and
`module.zip`; the script starts that run with `gh` once the mirror has carried the tag. Never
make a tag or a release on GitHub itself: the mirror deletes refs that exist only there.

You don't need `foundryconfig.json` to try a build: copy the contents of `dist` into
`Data/modules/simplefog` of a Foundry installation.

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

Issues, bugs and feature requests for this fork go to its [Issue Tracker](https://github.com/domfortunato/simplefog/issues).

## License

This package is under an [MIT license](LICENSE) and the [Foundry Virtual Tabletop Limited License Agreement for module development](https://foundryvtt.com/article/license/).

## Credit
- Simple Fog is maintained by [Matheus Clemente](https://github.com/mclemente/simplefog); this repository is a fork of it.
- The GM fog API and the single-write history saves are CozKun's (upstream pull request #63).
- Simple Fog is itself a fork of SimpleFog, created by Vance.
