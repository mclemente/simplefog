# Changelog

This fork of [Simple Fog](https://github.com/mclemente/simplefog) keeps the module id `simplefog`,
so it installs over the original and every scene keeps its fog. Its releases are tagged `vX.Y.Z`.

When a release is cut, its `## Unreleased` heading becomes `## X.Y.Z`: `npm run release X.Y.Z`
takes that section as the release notes.

## 1.8.0

Changes since 1.7.0: the whole module reviewed against Foundry's documentation, and everything the
review found fixed, with the padding fix and one more bug found while testing those fixes.
**Before updating, read the first item under Changed:** a Scene's fog is now saved in a new form,
and going back to 1.7.0 or older afterwards loses what was revealed after the update.

### Changed
- **How a Scene's fog is saved.** Each change (a stroke, a shape, a reveal, a door) is saved on its
  own, beside the others, instead of the Scene's whole fog history being rewritten every time. A
  change now sends only itself to the other players however long the history grows, and two GMs
  drawing at once keep both their changes. A brush stroke saves far fewer points (one every half
  brush width), and a Scene's fog draws in batches when it loads. Fog saved by earlier versions shows
  as before and Undo steps back through it.
  **Going back** to 1.7.0 or the original module afterwards shows the newer reveals on Scenes changed
  since the update as fog. The README says how to stop Foundry's Update from swapping in the original.
- **Brush opacity is each GM's own**, kept in their browser, not one setting for the whole world: one
  GM's Hide no longer changes another's brush, and an Assistant GM can use the slider. The palette,
  the eraser button and the T key always agree with what the brush paints.
- Force Snap snaps to the nearest grid vertex, as Foundry's own tools do (a hexagon's corners on hex
  grids), at both corners of a box or ellipse.
- The Reset dialog's default button is Cancel: Enter no longer resets the fog.
- The scene fog window opens once per Scene, titled with the Scene's name; the world defaults window
  is a window of its own.
- The Simple Fog control sits after Foundry's own controls.
- Keybinding names, the Reset dialog's buttons, the Save button and the control's tooltip can be
  translated. The Spanish, Italian and Japanese files drop strings the module no longer uses.
- The module ships its licence, and its manifest links the readme and changelog. The description no
  longer promises token hiding, which the module no longer has.

### Fixed
- A player's fog now always covers the Scene's padding, the margin around the map. A reveal that
  ran past the map's edge (a brush stroke, a box) uncovered Foundry's padding shade and the line it
  draws around the map, which on a paper map with white fog showed as a grey line with a soft
  shadow. Fog already revealed there is covered too; nothing needs repainting. The GM's view is
  unchanged.
- Every canvas draw (changing Scene, saving a fog setting) left the old fog mask in GPU memory, so a
  long session used more and more of it.
- The Z-Index setting: a player who joined with no Scene in view had the fog under token bars, notes
  and door icons all session, and a change to it was lost the next time the GM opened the layer.
  The layer now follows the setting at once, everywhere.
- On a Scene with Levels, painting on one level reloaded the canvas of every player on another level,
  once per stroke.
- A brush stroke released off the canvas (over the sidebar or the controls) kept painting when the
  pointer came back. It now ends where it was released. Leaving the layer or the Scene mid-stroke
  saves the stroke on the Scene it was drawn on.
- Large Scenes could show no fog at all on tablets and older graphics cards (a small texture limit).
- Fog saved before Foundry's Levels (Simple Fog 1.4 and earlier, on Foundry 13) showed as fog
  everywhere on Foundry 14. It shows again, and moves to the level's own record at the next change.
- A GM in the middle of a brush stroke while another GM (or a door) revealed something did not see
  that reveal until the next canvas draw, and their next Undo took back the wrong change.
- Reveal Rooms When a Door Opens skipped a door opened while the GM was drawing. It now waits until
  the GM is done.
- A double-click with the brush logged errors and lost the second dab; with the box or room tool it
  left a preview on screen.
- The world fog defaults window could not be saved unless an overlay image was chosen: Foundry
  refused the blank image path. Once saved, its changes (colour, opacity, blur, overlay) showed
  nothing until a reload.
- The scene fog window, saved after moving to another Scene, switched the canvas back to its own
  Scene. It now saves to its Scene and redraws only when that Scene is in view and something changed.
  The Reset dialog likewise acts only on the Scene it was opened on.
- The palette closed at every canvas draw. It now stays open, closes when the fog is switched off,
  and opens again when it is switched back on. Its button, left showing with the fog off, threw when
  clicked; it now hides with the other tools.
- Answering No to the eye's confirmation left its button showing the fog off.
- A Scene duplicated or imported with its fog switched off came in with it switched on.
- Switching the fog on a new Scene made every client redraw twice and saved a flag nothing read.
- With Disable Game Canvas on, the brush slider, the world defaults, the Z-Index setting and the swap
  key threw errors; so did selecting a token whose actor had been deleted.
- Every fog change made every client recompute Foundry's lighting and vision, which the fog does not
  use.
- The grid tool painted hexagons too small on hex Scenes made before Foundry 10 (legacy hex).
- Each switch to the layer left five hidden preview shapes behind until the next canvas draw.
- Moving a palette slider saved and redrew twice; the scene fog window's labels were not tied to
  their fields.

### Docs
- `docs/api.md` describes the door-open reveal setting, which a script revealing doors itself should
  check, and what happens when two writers change the fog at once.
- The README says why Foundry's Update could install the original module over this one, and how to
  stop it; the bug report template and the build steps match what exists.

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
