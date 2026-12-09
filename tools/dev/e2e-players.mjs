#!/usr/bin/env node
// dev:players: what a player is shown, and what reaches them live. A player joins first; then:
// - the Gamemaster makes a Scene while the player is connected, and the player's client logs no error
//   (the module's createScene hook runs on every client that sees the new Scene);
// - on that Scene the player has the fog on, drawn opaque in the player colour, fogged everywhere,
//   and no Simple Fog control;
// - a box and a brush stroke the Gamemaster reveals, and a box hidden again, reach the player's mask
//   without a reload, and a reload of the player's page shows the same.
import { CLEAR, FOG, PROBE_TAG, at, dragThrough, fogControl, maskAt, probe, probeScene, reload, scaled, sweep, untilEvents, viewScene } from "./lib.mjs";

const PLAYER = `${PROBE_TAG} Player`;
const p = probe("dev:players", { watchdogMs: 300000 });
const playerErrors = [];

/** Poll the player's mask at one canvas point until it reads `want`; returns what it read last. */
const playerSees = async (pl, point, want) => {
	let v;
	const end = Date.now() + scaled(15000);
	do {
		v = (await maskAt(pl, [point]))?.[0];
		if (v === want) return v;
		await pl.waitForTimeout(250);
	} while (Date.now() < end);
	return v;
};

try {
	const gm = await p.gmPage();
	await sweep(gm);
	await gm.evaluate(async (name) => {
		await foundry.documents.User.create({ name, role: 1 });
	}, PLAYER);
	p.cleanup(() => gm.evaluate(async (name) => {
		await game.users.getName(name)?.delete();
	}, PLAYER));
	const pl = await p.pageAs(PLAYER, { errorsOut: playerErrors });

	// The Scene is made while the player is connected.
	const sceneId = await probeScene(p, gm, "players");
	await gm.waitForTimeout(scaled(2500));
	p.check(playerErrors.length === 0, "a player connected while the Gamemaster makes a Scene logs no error", playerErrors.slice(0, 3));
	const fogFlag = await gm.evaluate(() => canvas.scene.getFlag("simplefog", "visible"));
	p.check(fogFlag === true, "the new Scene has the fog switched on", fogFlag);

	await viewScene(pl, sceneId);
	const P = async (fx, fy) => at(gm, fx, fy);
	const v = await pl.evaluate(() => {
		const L = canvas.simplefog;
		return {
			visible: L.visible,
			alpha: L.fogColorLayer?.alpha,
			tint: L.fogColorLayer?.tint,
			control: ui.controls.controls?.simplefog ? ui.controls.controls.simplefog.visible !== false : false
		};
	});
	p.check(v.visible === true, "the player's Simple Fog layer is visible", v);
	p.check(v.alpha === 1, "the player's fog is drawn opaque (alpha 1)", v);
	p.check(v.control === false, "the player has no Simple Fog control", v);
	const start = await maskAt(pl, [await P(0.2, 0.2), await P(0.5, 0.5), await P(0.9, 0.9)]);
	p.check(start?.every((x) => x === FOG), "the player's mask is fog everywhere to begin with", start);

	// Revealed while the player watches: a box (saved in one update), then a brush stroke.
	await fogControl(gm, "box");
	await dragThrough(gm, [await P(0.1, 0.1), await P(0.3, 0.3)]);
	await untilEvents(gm, 1);
	p.check(await playerSees(pl, await P(0.2, 0.2), CLEAR) === CLEAR, "a box the Gamemaster reveals reaches the player's mask without a reload");
	p.check((await maskAt(pl, [await P(0.5, 0.5)]))?.[0] === FOG, "the rest of the player's Scene stays fogged");

	await fogControl(gm, "brush");
	await dragThrough(gm, [await P(0.5, 0.6), await P(0.6, 0.6), await P(0.7, 0.6)]);
	await untilEvents(gm, 2);
	p.check(await playerSees(pl, await P(0.6, 0.6), CLEAR) === CLEAR, "a brush stroke the Gamemaster reveals reaches the player's mask without a reload");

	// Hidden again inside the box, while the player watches.
	await gm.evaluate(() => canvas.simplefog.toggleEraser(false));
	await fogControl(gm, "box");
	await dragThrough(gm, [await P(0.15, 0.15), await P(0.25, 0.25)]);
	await untilEvents(gm, 3);
	p.check(await playerSees(pl, await P(0.2, 0.2), FOG) === FOG, "a box the Gamemaster hides again reaches the player's mask without a reload");
	await gm.evaluate(() => canvas.simplefog.toggleEraser(true));

	// The player's reload replays the same.
	const pts = [await P(0.2, 0.2), await P(0.12, 0.12), await P(0.6, 0.6), await P(0.9, 0.9)];
	const live = await maskAt(pl, pts);
	await reload(pl);
	await viewScene(pl, sceneId);
	const replayed = await maskAt(pl, pts);
	p.check(JSON.stringify(live) === JSON.stringify([FOG, CLEAR, CLEAR, FOG]) && JSON.stringify(replayed) === JSON.stringify(live),
		"after the player's reload the mask is what it was live", { live, replayed });
	p.check(playerErrors.length === 0, "the player's client logged no errors", playerErrors.slice(0, 5));
} catch(err) {
	await p.threw(err);
}
if (playerErrors.length) {
	console.log("\nthe player's console errors:");
	for (const e of playerErrors.slice(0, 10)) console.log(`  ${e}`);
}
await p.finish();
