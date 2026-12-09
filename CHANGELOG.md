# Changelog

This fork of [Simple Fog](https://github.com/mclemente/simplefog) keeps the module id `simplefog`,
so it installs over the original and every scene keeps its fog. Its releases are tagged `vX.Y.Z`.

When a release is cut, its `## Unreleased` heading becomes `## X.Y.Z`: `npm run release X.Y.Z`
takes that section as the release notes.

## 1.6.0

The fork's first release. Changes since Simple Fog 1.5.10.

### Fixed
- Undo (Ctrl+Z) moved the history back but left the fog as it was: the mask now follows.
- A player connected while the GM made a Scene got a "lacks permission to update Scene" error:
  only the client creating the Scene switches its fog on now, as part of creating it.
- The world's fog defaults window showed the viewed Scene's settings, and saving it copied them
  into the world defaults. It shows the world's own values now.
- The brush forgot Hide after a reload and always started on Reveal. It starts on the saved
  setting now.
- The brush palette's close button did nothing and left its toggle on.
- The Scene's fog settings window saved each setting as its own Scene update (up to eight, each
  a canvas redraw for every player). Save and Reset are one update each now.
- The deprecated global `KeyboardManager` is no longer read (it goes away in Foundry v15).

### From upstream pull request #63 (by CozKun)
- A GM fog API at `game.modules.get("simplefog").api`: reveal or apply fog from a point, on both
  sides of a door, or over an explicit area. See [docs/api.md](docs/api.md).
- Fog history is saved in one write instead of being deleted and written again, so a failed
  save no longer loses a Scene's history.
- Strokes drawn while a save is still running are kept for the next save; a new click, undo,
  Reset or Blank does nothing until the save has finished.
