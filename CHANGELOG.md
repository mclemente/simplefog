# Changelog

This fork of [Simple Fog](https://github.com/mclemente/simplefog) keeps the module id `simplefog`,
so it installs over the original and every scene keeps its fog. Its releases are tagged `vX.Y.Z`.

When a release is cut, its `## Unreleased` heading becomes `## X.Y.Z`: `npm run release X.Y.Z`
takes that section as the release notes.

## Unreleased

### Fixed
- A player's fog now always covers the Scene's padding, the margin around the map. A reveal that
  ran past the map's edge (a brush stroke, a box) uncovered Foundry's padding shade and the line it
  draws around the map, which on a paper map with white fog showed as a grey line with a soft
  shadow. Fog already revealed there is covered too; nothing needs repainting. The GM's view is
  unchanged.

## 1.7.0

Changes since 1.6.0: upstream's five open issues, each fixed, added or measured.

### Added
- **Fade Fog Changes (ms)**, a module setting, 0 (off) by default: fog a GM reveals or hides fades
  in over that time on everyone else's screen. The GM making the change sees it at once.
  Upstream issue mclemente/simplefog#16.
- **Reveal Rooms When a Door Opens**, a module setting, off by default: when a door opens on the
  Scene the active GM is viewing, the room on each side of it is revealed, as the Room Tool would
  reveal it. One step for Undo. For play without tokens. Upstream issue mclemente/simplefog#30.
- **Assistant GM Background Opacity** in the fog configuration (world defaults and each Scene's):
  how opaque the fog is for Assistant GMs. Left blank, they keep the GM opacity, as before.
  Upstream issue mclemente/simplefog#59.

### Fixed
- Drawing on a touch screen (Chrome on Android, large touch tables): a tap landed where the last
  touch ended, strokes streaked from there, and boxes and polygons started there. Every tool now
  draws where the finger is. Upstream issue mclemente/simplefog#17.
- Holding the snap key on a gridless Scene made the box, ellipse and polygon tools throw.

### Checked
- Upstream issue mclemente/simplefog#27, "Module darkens the map": measured on screen, revealed fog looks exactly as
  the map does with Simple Fog switched off, for GMs and players alike. What darkens a GM's map is
  the GM opacity over fog not yet revealed (a new Scene starts fogged everywhere). The GM opacity
  setting now says so.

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
