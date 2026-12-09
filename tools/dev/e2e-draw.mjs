#!/usr/bin/env node
// dev:draw: the Gamemaster's tools, with the mouse, on a gridless Scene of the probe's own. Each tool's
// stroke must be saved as one history event of the right shape and change the mask where it was drawn
// and nowhere else:
// - box, ellipse, brush and polygon reveal (the brush starts on reveal);
// - the eraser toggle turns them to hiding, and a box hides again inside a revealed area;
// - a reload replays the same mask from the saved history;
// - Ctrl+Z steps the history back one event, and the mask follows;
// - Reset puts fog everywhere with an empty history, Blank reveals the whole Scene;
// - the eye toggle switches the fog off (after its confirmation) and on again.
import { CLEAR, FOG, at, clickAt, clickTool, dragThrough, fogControl, fogState, maskAt, probe, probeScene, reload, sweep, untilEvents, viewScene } from "./lib.mjs";

const p = probe("dev:draw", { watchdogMs: 360000 });
/** Click a button in the newest dialog window (DialogV2), by its data-action. */
const dialogButton = async (page, action) => {
	const button = page.locator(`.application.dialog button[data-action="${action}"]`).last();
	await button.waitFor({ state: "visible", timeout: 10000 });
	await button.click();
	await page.waitForTimeout(600);
};

try {
	const page = await p.gmPage();
	await sweep(page);
	const sceneId = await probeScene(p, page, "draw");
	const P = async (fx, fy) => at(page, fx, fy);

	// Box: reveal a rectangle.
	await fogControl(page, "box");
	await dragThrough(page, [await P(0.1, 0.1), await P(0.3, 0.3)]);
	let s = await untilEvents(page, 1);
	p.check(s.events === 1 && s.pointer === 1, "a box drag saves one history event", s);
	p.check(JSON.stringify(s.lastShapes) === "[1]" && JSON.stringify(s.lastFills) === "[\"0x000000\"]", "the event is one BOX (shape 1) that reveals (0x000000)", s);
	let m = await maskAt(page, [await P(0.2, 0.2), await P(0.5, 0.5), await P(0.35, 0.2)]);
	p.check(m?.[0] === CLEAR && m?.[1] === FOG && m?.[2] === FOG, "the box is revealed in the mask, and only the box", m);

	// Ellipse: dragged from its centre out to its radii.
	await fogControl(page, "ellipse");
	await dragThrough(page, [await P(0.5, 0.2), await P(0.58, 0.28)]);
	s = await untilEvents(page, 2);
	p.check(s.events === 2 && JSON.stringify(s.lastShapes) === "[0]", "an ellipse drag saves a second event, an ELLIPSE (shape 0)", s);
	m = await maskAt(page, [await P(0.5, 0.2), await P(0.54, 0.24), await P(0.75, 0.2)]);
	p.check(m?.[0] === CLEAR && m?.[1] === CLEAR && m?.[2] === FOG, "the ellipse is revealed around its centre, and not beyond its radius", m);

	// Brush: a stroke is many small ellipses, saved as one event.
	await fogControl(page, "brush");
	await dragThrough(page, [await P(0.1, 0.6), await P(0.2, 0.6), await P(0.3, 0.6)]);
	s = await untilEvents(page, 3);
	p.check(s.events === 3 && JSON.stringify(s.lastShapes) === "[0]" && s.lastOps >= 3, "a brush stroke saves one event of several ellipses", s);
	m = await maskAt(page, [await P(0.15, 0.6), await P(0.25, 0.6), await P(0.2, 0.85)]);
	p.check(m?.[0] === CLEAR && m?.[1] === CLEAR && m?.[2] === FOG, "the stroke is revealed along its path, and not far beside it", m);

	// Polygon: three corners, closed by clicking the first again.
	await fogControl(page, "polygon");
	for (const [fx, fy] of [[0.5, 0.55], [0.7, 0.55], [0.6, 0.8], [0.5, 0.55]]) await clickAt(page, await P(fx, fy));
	s = await untilEvents(page, 4);
	p.check(s.events === 4 && JSON.stringify(s.lastShapes) === "[3]", "a closed polygon saves a fourth event, a POLYGON (shape 3)", s);
	m = await maskAt(page, [await P(0.6, 0.63), await P(0.8, 0.63)]);
	p.check(m?.[0] === CLEAR && m?.[1] === FOG, "the polygon is revealed inside, and not outside", m);

	// The eraser toggle turns the tools to hiding; a box then hides inside the first box.
	await clickTool(page, "eraser");
	const opacity = await page.evaluate(() => canvas.simplefog.brushOpacity);
	p.check(opacity === "0xffffff", "the eraser toggle switches the tools to hiding (0xffffff)", opacity);
	await fogControl(page, "box");
	await dragThrough(page, [await P(0.15, 0.15), await P(0.25, 0.25)]);
	s = await untilEvents(page, 5);
	p.check(s.events === 5 && JSON.stringify(s.lastFills) === "[\"0xffffff\"]", "the hiding box saves a fifth event that hides (0xffffff)", s);
	m = await maskAt(page, [await P(0.2, 0.2), await P(0.12, 0.12)]);
	p.check(m?.[0] === FOG && m?.[1] === CLEAR, "the hidden box is fog again, the rest of the first box still revealed", m);
	await clickTool(page, "eraser");
	p.check(await page.evaluate(() => canvas.simplefog.brushOpacity) === "0x000000", "the eraser toggle switches back to revealing");

	// A reload replays the saved history into the same mask.
	const samples = [[0.2, 0.2], [0.12, 0.12], [0.5, 0.2], [0.2, 0.6], [0.6, 0.63], [0.85, 0.85]];
	const pts = [];
	for (const [fx, fy] of samples) pts.push(await P(fx, fy));
	const before = await maskAt(page, pts);
	await reload(page);
	await viewScene(page, sceneId);
	s = await fogState(page);
	const afterReload = await maskAt(page, pts);
	p.check(s.events === 5 && s.pointer === 5 && s.localPointer === 5, "after a reload the five events are there and applied", s);
	p.check(JSON.stringify(afterReload) === JSON.stringify(before) && JSON.stringify(before) === JSON.stringify([FOG, CLEAR, CLEAR, CLEAR, CLEAR, FOG]),
		"after a reload the mask is the same as before it", { before, afterReload });

	// Ctrl+Z steps the history back one event: the hiding box goes.
	await fogControl(page);
	await page.mouse.move(800, 500);
	await page.keyboard.press("Control+z");
	s = await untilEvents(page, 4);
	p.check(s.events === 4 && s.stored === 4, "Ctrl+Z takes the fifth event back: four in force, the fifth deleted", s);
	m = await maskAt(page, [await P(0.2, 0.2)]);
	p.check(m?.[0] === CLEAR, "after the undo the hidden box is revealed again", m);

	// Reset: fog everywhere, an empty history.
	await clickTool(page, "reset");
	await dialogButton(page, "reset");
	s = await untilEvents(page, 0);
	p.check(s.events === 0 && s.pointer === 0, "Reset empties the history", s);
	m = await maskAt(page, pts);
	p.check(m?.every((v) => v === FOG), "after Reset the mask is fog everywhere", m);

	// Blank: the whole Scene revealed, as one event.
	await clickTool(page, "reset");
	await dialogButton(page, "blank");
	s = await untilEvents(page, 1);
	p.check(s.events === 1 && JSON.stringify(s.lastShapes) === "[1]", "Blank saves one event, a BOX over the Scene", s);
	m = await maskAt(page, [await P(0.02, 0.02), await P(0.5, 0.5), await P(0.98, 0.98)]);
	p.check(m?.every((v) => v === CLEAR), "after Blank the whole Scene is revealed", m);

	// The eye: off, after confirming; on again without a question.
	await clickTool(page, "simplefogtoggle");
	await dialogButton(page, "yes");
	s = await fogState(page);
	p.check(s.flagVisible === false && s.layerVisible === false, "the eye toggle, confirmed, switches the fog off", s);
	await clickTool(page, "simplefogtoggle");
	s = await fogState(page);
	p.check(s.flagVisible === true && s.layerVisible === true, "the eye toggle switches the fog on again", s);
	p.check(s.events === 1, "switching the fog off and on keeps the history", s);
} catch(err) {
	await p.threw(err);
}
await p.finish();
