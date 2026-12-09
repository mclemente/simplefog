#!/usr/bin/env node
// dev:doors: a door opening reveals the rooms it joins, when the world asks for it (upstream issue #30,
// "Automatically Remove Fog of War When Opening a Door"). On a Scene of three rooms side by side (a wall with a
// door between the left and the middle, a wall with none between the middle and the far right):
// - with "Reveal Rooms When a Door Opens" off (the default), opening the door reveals nothing;
// - with it on, opening the door reveals the left and middle rooms in one undoable event, and the far room
//   stays fogged; closing the door reveals nothing more; Undo takes the reveal back;
// - a door opened while the Gamemaster is drawing is revealed once the drawing is done.
import { CLEAR, FOG, fogState, maskAt, probe, probeScene, scaled, sweep, until, untilEvents } from "./lib.mjs";

const p = probe("dev:doors", { watchdogMs: 240000 });

/** Open or close the Scene's door, as the Gamemaster. */
const setDoor = (page, open) => page.evaluate(async (open) => {
	const door = canvas.scene.walls.find((w) => w.door === CONST.WALL_DOOR_TYPES.DOOR);
	const { OPEN, CLOSED } = CONST.WALL_DOOR_STATES;
	await door.update({ ds: open ? OPEN : CLOSED });
}, open);

try {
	const gm = await p.gmPage();
	await sweep(gm);
	const prev = await gm.evaluate(() => game.settings.get("simplefog", "revealOnDoorOpen"));
	p.cleanup(() => gm.evaluate((v) => game.settings.set("simplefog", "revealOnDoorOpen", v), prev));
	await gm.evaluate(() => game.settings.set("simplefog", "revealOnDoorOpen", false));

	await probeScene(p, gm, "doors");
	// 2000 x 1500: a wall at x 1000 with a door from y 600 to 900, and a wall at x 1500 with none.
	await gm.evaluate(async () => {
		const { DOOR } = CONST.WALL_DOOR_TYPES;
		await canvas.scene.createEmbeddedDocuments("Wall", [
			{ c: [1000, 0, 1000, 600] },
			{ c: [1000, 600, 1000, 900], door: DOOR, ds: CONST.WALL_DOOR_STATES.CLOSED },
			{ c: [1000, 900, 1000, 1500] },
			{ c: [1500, 0, 1500, 1500] }
		]);
	});
	const drawn = await until(gm, () => canvas.walls.placeables.length === 4, null, { timeout: 15000 });
	p.check(Boolean(drawn), "the Scene has its four walls, one a closed door");
	const L = { x: 500, y: 750 };
	const M = { x: 1250, y: 750 };
	const R = { x: 1750, y: 750 };
	let m = await maskAt(gm, [L, M, R]);
	p.check(m?.every((v) => v === FOG), "the whole Scene is fogged to begin with", m);

	// Off: the door opens, nothing is revealed.
	await setDoor(gm, true);
	await gm.waitForTimeout(scaled(2500));
	let s = await fogState(gm);
	m = await maskAt(gm, [L, M, R]);
	p.check(s.events === 0 && m?.every((v) => v === FOG), "with the setting off, opening the door reveals nothing", { events: s.events, m });
	await setDoor(gm, false);
	await gm.waitForTimeout(scaled(800));

	// On: the door opens, the two rooms it joins are revealed in one event.
	await gm.evaluate(() => game.settings.set("simplefog", "revealOnDoorOpen", true));
	await setDoor(gm, true);
	s = await untilEvents(gm, 1);
	m = await maskAt(gm, [L, M, R]);
	p.check(s.events === 1 && s.lastShapes.join() === "3" && s.lastOps === 2, "with it on, opening the door saves one event of two room polygons", s);
	p.check(m?.[0] === CLEAR && m?.[1] === CLEAR, "the rooms on both sides of the door are revealed", m);
	p.check(m?.[2] === FOG, "the room behind the wall with no door stays fogged", m);

	await setDoor(gm, false);
	await gm.waitForTimeout(scaled(2000));
	s = await fogState(gm);
	p.check(s.events === 1, "closing the door reveals nothing more", s.events);

	await gm.evaluate(() => canvas.simplefog._onUndoKey());
	s = await untilEvents(gm, 0);
	m = await maskAt(gm, [L, M]);
	p.check(s.pointer === 0 && m?.every((v) => v === FOG), "Undo takes the door's reveal back", { pointer: s.pointer, m });

	// The Gamemaster is in the middle of drawing when the door opens: the reveal waits until they finish.
	await gm.evaluate(() => {
		canvas.simplefog.op = "box";
	});
	await setDoor(gm, true);
	await gm.waitForTimeout(scaled(1500));
	s = await fogState(gm);
	p.check(s.events === 0, "a door opened while the Gamemaster is drawing reveals nothing yet", s.events);
	await gm.evaluate(() => {
		canvas.simplefog.op = false;
	});
	s = await untilEvents(gm, 1);
	m = await maskAt(gm, [L, M]);
	p.check(s.events === 1 && m?.every((v) => v === CLEAR), "and reveals its rooms once the drawing is done", { events: s.events, m });
} catch(err) {
	await p.threw(err);
}
await p.finish();
