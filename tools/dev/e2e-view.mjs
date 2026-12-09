#!/usr/bin/env node
// dev:view: what each role is shown, read from the screen itself (1x1 screenshots of what is composited:
// the map, core's lighting, Simple Fog's layer). On a plain Scene (the Level's default background, #999999,
// token vision off so a player sees the map), with part of the fog revealed:
// - where the fog is revealed, the Gamemaster and a player see the map exactly as with Simple Fog's layer
//   hidden (upstream issue #27, "Module darkens the map");
// - where it is not, a player sees the fog colour (black) and the Gamemaster the map darkened by the GM
//   opacity (60% by default), which also shows the reading can tell fog from no fog.
import { CLEAR, PROBE_TAG, at, maskAt, probe, probeScene, scaled, screenAt, screenPixel, sweep, until, viewScene } from "./lib.mjs";

const PLAYER = `${PROBE_TAG} Player`;
const p = probe("dev:view", { watchdogMs: 300000 });

const close = (a, b, tol) => Array.isArray(a) && Array.isArray(b) && a.every((x, i) => Math.abs(x - b[i]) <= tol);

/** The colours at canvas points with Simple Fog's layer shown, then hidden (locally), with the view centred on `centre`. */
async function shownAndBare(page, centre, points) {
	await screenAt(page, centre);
	await page.waitForTimeout(scaled(400));
	const shown = [];
	for (const pt of points) shown.push(await screenPixel(page, pt));
	await page.evaluate(() => canvas.simplefog.visible = false);
	await page.waitForTimeout(scaled(400));
	const bare = [];
	for (const pt of points) bare.push(await screenPixel(page, pt));
	await page.evaluate(() => canvas.simplefog.visible = true);
	await page.waitForTimeout(scaled(200));
	return { shown, bare };
}

try {
	const gm = await p.gmPage();
	await sweep(gm);
	await gm.evaluate(async (name) => {
		await foundry.documents.User.create({ name, role: 1 });
	}, PLAYER);
	p.cleanup(() => gm.evaluate(async (name) => {
		await game.users.getName(name)?.delete();
	}, PLAYER));
	const pl = await p.pageAs(PLAYER);

	const sceneId = await probeScene(p, gm, "view");
	await gm.evaluate(() => canvas.scene.update({ tokenVision: false }));
	await until(gm, () => canvas.ready && canvas.scene.tokenVision === false, null, { timeout: 20000 });
	await gm.waitForTimeout(scaled(800));

	// Revealed: x 10%-50%, y 20%-80% of the Scene. R is inside it, F outside, each 200px from its edge.
	const reveal = await gm.evaluate(async () => {
		const r = canvas.dimensions.sceneRect;
		return game.modules.get("simplefog").api.revealArea({
			shape: "rectangle", x: r.x + (r.width * 0.1), y: r.y + (r.height * 0.2), width: r.width * 0.4, height: r.height * 0.6
		});
	});
	p.check(reveal?.status === "committed", "a part of the Scene is revealed (through the module's API)", reveal);
	const R = await at(gm, 0.4, 0.5);
	const F = await at(gm, 0.6, 0.5);
	const C = await at(gm, 0.5, 0.5);

	await viewScene(pl, sceneId);
	const seen = await until(pl, (pt) => {
		const tex = canvas.simplefog?.maskTexture;
		return tex && canvas.app.renderer.extract.pixels(tex, new PIXI.Rectangle(pt.x, pt.y, 1, 1))[0] === 0;
	}, R, { timeout: 20000 });
	p.check(Boolean(seen), "the reveal reaches the player");
	p.check((await maskAt(gm, [R, F]))?.join() === `${CLEAR},255`, "the Gamemaster's mask: R revealed, F fogged");

	const alpha = await gm.evaluate(() => canvas.simplefog.getSetting("gmColorAlpha") / 100);
	const g = await shownAndBare(gm, C, [R, F]);
	const q = await shownAndBare(pl, C, [R, F]);
	console.log(`  note  Gamemaster: revealed ${g.shown[0]} (hidden ${g.bare[0]}), fogged ${g.shown[1]} (hidden ${g.bare[1]}), GM opacity ${alpha}`);
	console.log(`  note  player:     revealed ${q.shown[0]} (hidden ${q.bare[0]}), fogged ${q.shown[1]} (hidden ${q.bare[1]})`);

	const lit = (px) => Array.isArray(px) && px.every((x) => x > 60);
	p.check(lit(g.bare[0]) && lit(g.bare[1]) && lit(q.bare[0]) && lit(q.bare[1]), "with Simple Fog's layer hidden, both see the map (not black)", { gm: g.bare, player: q.bare });
	p.check(close(g.shown[0], g.bare[0], 2), "where the fog is revealed, the Gamemaster sees the map unchanged", { shown: g.shown[0], hidden: g.bare[0] });
	p.check(close(q.shown[0], q.bare[0], 2), "where the fog is revealed, a player sees the map unchanged", { shown: q.shown[0], hidden: q.bare[0] });
	const dimmed = g.bare[1].map((x) => Math.round(x * (1 - alpha)));
	p.check(close(g.shown[1], dimmed, 6), "where it is not, the Gamemaster sees the map darkened by the GM opacity", { shown: g.shown[1], expected: dimmed });
	p.check(close(q.shown[1], [0, 0, 0], 2), "where it is not, a player sees the fog colour (black)", q.shown[1]);
} catch(err) {
	await p.threw(err);
}
await p.finish();
