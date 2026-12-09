#!/usr/bin/env node
// dev:touch: drawing with a finger, the way a touch screen's browser (Chrome on Android) sends it: pointer
// events of pointerType "touch", with no pointer move before a finger comes down (upstream issue #17,
// "Functionality on Android devices"). The Gamemaster's page is a touch screen (Playwright's hasTouch); the
// touches go in through Chrome DevTools' Input.dispatchTouchEvent, as the browser's own input.
// - a tap with the brush, the page's first touch, reveals where the finger tapped;
// - a finger's brush stroke reveals along its path, and nothing between where the last touch ended and
//   where the stroke began;
// - a finger's box runs from where it came down to where it lifted;
// - polygon vertices tapped in turn, closed by tapping the first again, make that polygon.
import { CLEAR, FOG, at, fogControl, maskAt, probe, probeScene, sweep, tapAt, touchThrough, untilEvents } from "./lib.mjs";

const p = probe("dev:touch", { watchdogMs: 300000 });

/** The newest saved event's first operation. */
const lastOp = (page) => page.evaluate(() => {
	const h = canvas.scene.getFlag("simplefog", canvas.simplefog.getHistoryKey());
	return h?.events?.[(h.pointer ?? h.events.length) - 1]?.[0] ?? null;
});
const near = (a, b) => Math.abs(a - b) <= 2;

try {
	const gm = await p.gmPage({ context: { hasTouch: true } });
	await sweep(gm);
	const env = await gm.evaluate(() => {
		const ev = canvas.app.renderer.events;
		return { touch: ev.supportsTouchEvents, pointer: ev.supportsPointerEvents };
	});
	p.check(env.touch === true && env.pointer === true, "the Gamemaster's page is a touch screen with pointer events", env);
	await probeScene(p, gm, "touch");
	const P = (fx, fy) => at(gm, fx, fy);
	await gm.evaluate(() => {
		globalThis.__sfDown = [];
		canvas.app.view.addEventListener("pointerdown", (ev) => globalThis.__sfDown.push(ev.pointerType));
	});

	// The brush: a tap first, while core's mousePosition has never followed a touch.
	await fogControl(gm, "brush");
	const tap = await P(0.25, 0.25);
	await tapAt(gm, tap);
	let s = await untilEvents(gm, 1);
	const kinds = await gm.evaluate(() => globalThis.__sfDown);
	p.check(kinds.length > 0 && kinds.every((k) => k === "touch"), "the tap reached the canvas as a touch pointer event", kinds);
	p.check(s.events === 1, "a tap with the brush is saved as one event", s);
	p.check((await maskAt(gm, [tap]))?.[0] === CLEAR, "a tap with the brush reveals where the finger tapped");

	const a = await P(0.45, 0.25);
	const b = await P(0.65, 0.25);
	await touchThrough(gm, [a, b]);
	s = await untilEvents(gm, 2);
	const stroke = await maskAt(gm, [a, await P(0.55, 0.25), b, await P(0.35, 0.25)]);
	p.check(s.events === 2 && stroke?.slice(0, 3).every((v) => v === CLEAR), "a finger's brush stroke reveals along its path", { events: s.events, stroke });
	p.check(stroke?.[3] === FOG, "and nothing between where the last touch ended and where the stroke began", stroke);

	// The box.
	await fogControl(gm, "box");
	const b0 = await P(0.2, 0.55);
	const b1 = await P(0.4, 0.8);
	await touchThrough(gm, [b0, b1]);
	s = await untilEvents(gm, 3);
	const box = await lastOp(gm);
	p.check(s.events === 3 && box && near(box.x, b0.x) && near(box.y, b0.y) && near(box.x + box.width, b1.x) && near(box.y + box.height, b1.y),
		"a finger's box runs from where it came down to where it lifted", { box, from: b0, to: b1 });
	const boxMask = await maskAt(gm, [await P(0.3, 0.68), await P(0.5, 0.68)]);
	p.check(boxMask?.[0] === CLEAR && boxMask?.[1] === FOG, "the box is revealed, and nothing beside it", boxMask);

	// The polygon: four vertices tapped, then the first again to close it.
	await fogControl(gm, "polygon");
	const v = [await P(0.6, 0.5), await P(0.85, 0.5), await P(0.85, 0.8), await P(0.6, 0.8)];
	for (const point of [...v, v[0]]) await tapAt(gm, point);
	s = await untilEvents(gm, 4);
	const poly = await lastOp(gm);
	// The saved polygon repeats its first vertex at the end, closing the shape (helpers.js hexObjsToArr).
	const verts = poly?.vertices ?? [];
	const matches = verts.length === 10 && [...v, v[0]].every((pt, i) => near(verts[2 * i], pt.x) && near(verts[(2 * i) + 1], pt.y));
	p.check(s.events === 4 && poly?.shape === 3 && matches, "polygon vertices tapped in turn are the polygon's vertices", { events: s.events, shape: poly?.shape, verts, tapped: v });
	const polyMask = await maskAt(gm, [await P(0.72, 0.65), await P(0.95, 0.65)]);
	p.check(polyMask?.[0] === CLEAR && polyMask?.[1] === FOG, "the polygon is revealed, and nothing beside it", polyMask);
} catch(err) {
	await p.threw(err);
}
await p.finish();
