#!/usr/bin/env node
// dev:view: what each role is shown, read from the screen itself (1x1 screenshots of what is composited:
// the map, core's lighting, Simple Fog's layer), and how a change reaches another screen. On a plain Scene
// (the Level's default background, token vision off so a player sees the map), part of it revealed:
// - where the fog is revealed, the Gamemaster and a player see the map exactly as with Simple Fog's layer
//   hidden, and exactly as with the module switched off in the world (upstream issue #27, "Module darkens
//   the map");
// - where it is not, a player sees the fog colour (black) and the Gamemaster the map darkened by the GM
//   opacity, which also shows the reading can tell fog from no fog;
// - an Assistant GM sees the fog at the Assistant GM opacity when one is set, else at the GM opacity
//   (upstream issue #59);
// - with a fade time set, a change the Gamemaster makes fades in on the player's screen, while the
//   Gamemaster sees it at once; with none, it shows at once (upstream issue #16).
import { CLEAR, FOG, PROBE_TAG, at, fogState, maskAt, probe, probeScene, reload, scaled, screenAt, screenPixel, sweep, until, viewScene } from "./lib.mjs";

const PLAYER = `${PROBE_TAG} Player`;
const ASSISTANT = `${PROBE_TAG} Assistant`;
const p = probe("dev:view", { watchdogMs: 420000 });

const close = (a, b, tol) => Array.isArray(a) && Array.isArray(b) && a.every((x, i) => Math.abs(x - b[i]) <= tol);

/** The colours at canvas points, with the view centred on `centre` at scale 1. */
async function pixels(page, centre, points) {
	await screenAt(page, centre);
	await page.waitForTimeout(scaled(400));
	const out = [];
	for (const pt of points) out.push(await screenPixel(page, pt));
	return out;
}

/** The colours at canvas points with Simple Fog's layer shown, then hidden (on this client only). */
async function shownAndBare(page, centre, points) {
	const shown = await pixels(page, centre, points);
	await page.evaluate(() => canvas.simplefog.visible = false);
	await page.waitForTimeout(scaled(400));
	const bare = await pixels(page, centre, points);
	await page.evaluate(() => canvas.simplefog.visible = true);
	await page.waitForTimeout(scaled(200));
	return { shown, bare };
}

/** Switch Simple Fog on or off in the world's module configuration (pages take it on their next load). */
const setModule = (page, on) => page.evaluate(async (on) => {
	const key = foundry.applications.sidebar.apps.ModuleManagement?.SETTING ?? "moduleConfiguration";
	const config = { ...game.settings.get("core", key), simplefog: on };
	await game.settings.set("core", key, config);
}, on);

/** Reveal a rectangle given as fractions of the Scene, through the module's API. */
const revealFrac = (page, fx, fy, fw, fh) => page.evaluate(async ({ fx, fy, fw, fh }) => {
	const r = canvas.dimensions.sceneRect;
	return game.modules.get("simplefog").api.revealArea({
		shape: "rectangle", x: r.x + (r.width * fx), y: r.y + (r.height * fy), width: r.width * fw, height: r.height * fh
	});
}, { fx, fy, fw, fh });

/**
 * From the next Simple Fog change this page receives, read its mask at a point: once in the updateScene hook
 * (after the module's own, registered first), then every frame for 2 s. Read back with fadeSamples().
 */
const armSampler = (page, pt) => page.evaluate((pt) => {
	globalThis.__sfSamples = null;
	const id = Hooks.on("updateScene", (scene, changed) => {
		if (!foundry.utils.hasProperty(changed, "flags.simplefog")) return;
		Hooks.off("updateScene", id);
		const samples = globalThis.__sfSamples = [];
		const t0 = performance.now();
		const read = () => canvas.app.renderer.extract.pixels(canvas.simplefog.maskTexture, new PIXI.Rectangle(pt.x, pt.y, 1, 1))[0];
		samples.push([0, read()]);
		const tick = () => {
			const t = performance.now() - t0;
			samples.push([Math.round(t), read()]);
			if (t < 2000) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
}, pt);
const fadeSamples = (page) => page.evaluate(() => globalThis.__sfSamples);

try {
	const gm = await p.gmPage();
	await sweep(gm);
	await gm.evaluate(async ({ PLAYER, ASSISTANT }) => {
		await foundry.documents.User.create([{ name: PLAYER, role: 1 }, { name: ASSISTANT, role: 3 }]);
	}, { PLAYER, ASSISTANT });
	p.cleanup(() => gm.evaluate(async (names) => {
		for (const n of names) await game.users.getName(n)?.delete();
	}, [PLAYER, ASSISTANT]));
	const pl = await p.pageAs(PLAYER);

	const sceneId = await probeScene(p, gm, "view");
	await gm.evaluate(() => canvas.scene.update({ tokenVision: false }));
	await until(gm, () => canvas.ready && canvas.scene.tokenVision === false, null, { timeout: 20000 });
	await gm.waitForTimeout(scaled(800));

	// Revealed: x 10%-50%, y 20%-80% of the Scene. R is inside it, F outside, each 200px from its edge.
	const reveal = await revealFrac(gm, 0.1, 0.2, 0.4, 0.6);
	p.check(reveal?.status === "committed", "a part of the Scene is revealed (through the module's API)", reveal);
	const R = await at(gm, 0.4, 0.5);
	const F = await at(gm, 0.6, 0.5);
	const C = await at(gm, 0.5, 0.5);

	await viewScene(pl, sceneId);
	const reached = await until(pl, (pt) => {
		const tex = canvas.simplefog?.maskTexture;
		return tex && canvas.app.renderer.extract.pixels(tex, new PIXI.Rectangle(pt.x, pt.y, 1, 1))[0] === 0;
	}, R, { timeout: 20000 });
	p.check(Boolean(reached), "the reveal reaches the player");
	const state = async (page) => ({ mask: await maskAt(page, [R, F]), ...(await fogState(page)) });
	const before = { gm: await state(gm), player: await state(pl) };
	p.check(before.gm.mask?.join() === `${CLEAR},${FOG}` && before.player.mask?.join() === `${CLEAR},${FOG}`,
		"both masks: R revealed, F fogged", before);

	// #27: revealed fog against the layer hidden.
	const alpha = await gm.evaluate(() => canvas.simplefog.getSetting("gmColorAlpha") / 100);
	const g = await shownAndBare(gm, C, [R, F]);
	const q = await shownAndBare(pl, C, [R, F]);
	console.log(`  note  Gamemaster: revealed ${g.shown[0]} (layer hidden ${g.bare[0]}), fogged ${g.shown[1]} (layer hidden ${g.bare[1]}), GM opacity ${alpha}`);
	console.log(`  note  player:     revealed ${q.shown[0]} (layer hidden ${q.bare[0]}), fogged ${q.shown[1]} (layer hidden ${q.bare[1]})`);
	const lit = (px) => Array.isArray(px) && px.every((x) => x > 40);
	p.check(lit(g.bare[0]) && lit(g.bare[1]) && lit(q.bare[0]) && lit(q.bare[1]), "with Simple Fog's layer hidden, both see the map (not black)", { gm: g.bare, player: q.bare });
	p.check(close(g.shown[0], g.bare[0], 3), "where the fog is revealed, the Gamemaster sees the map as with the layer hidden", { shown: g.shown[0], hidden: g.bare[0] });
	p.check(close(q.shown[0], q.bare[0], 3), "where the fog is revealed, a player sees the map as with the layer hidden", { shown: q.shown[0], hidden: q.bare[0] });
	const dimmed = g.bare[1].map((x) => Math.round(x * (1 - alpha)));
	p.check(close(g.shown[1], dimmed, 8), "where it is not, the Gamemaster sees the map darkened by the GM opacity", { shown: g.shown[1], expected: dimmed });
	p.check(close(q.shown[1], [0, 0, 0], 12), "where it is not, a player sees the fog colour (black)", q.shown[1]);

	// #27: the same points with the module switched off in the world, both pages reloaded.
	p.cleanup(() => setModule(gm, true));
	await setModule(gm, false);
	for (const page of [gm, pl]) {
		await reload(page);
		await viewScene(page, sceneId);
	}
	const off = await gm.evaluate(() => ({ active: game.modules.get("simplefog")?.active, layer: Boolean(canvas.simplefog) }));
	p.check(off.active === false && off.layer === false, "Simple Fog switched off in the world: no module, no layer", off);
	const gOff = await pixels(gm, C, [R, F]);
	const qOff = await pixels(pl, C, [R, F]);
	await setModule(gm, true);
	for (const page of [gm, pl]) {
		await reload(page);
		await viewScene(page, sceneId);
	}
	const on = await gm.evaluate(() => ({ active: game.modules.get("simplefog")?.active, layer: Boolean(canvas.simplefog?.maskTexture) }));
	p.check(on.active === true && on.layer === true, "switched on again, the module and its layer are back", on);
	// On against off, each read the same way: on pages just reloaded, the Scene just viewed.
	const g2 = await shownAndBare(gm, C, [R, F]);
	const q2 = await shownAndBare(pl, C, [R, F]);
	console.log(`  note  module off:          Gamemaster ${gOff[0]} / ${gOff[1]}, player ${qOff[0]} / ${qOff[1]}`);
	console.log(`  note  module on, reloaded: Gamemaster ${g2.shown[0]} (layer hidden ${g2.bare[0]}) / ${g2.bare[1]}, player ${q2.shown[0]} (layer hidden ${q2.bare[0]}) / ${q2.bare[1]}`);
	p.check(close(g2.shown[0], gOff[0], 3) && close(q2.shown[0], qOff[0], 3),
		"where the fog is revealed, both see the map as with the module switched off", { gm: [g2.shown[0], gOff[0]], player: [q2.shown[0], qOff[0]] });
	p.check(close(g2.bare[1], gOff[1], 3) && close(q2.bare[1], qOff[1], 3),
		"with only the layer hidden, the map is as with the module switched off", { gm: [g2.bare[1], gOff[1]], player: [q2.bare[1], qOff[1]] });

	// #59: an Assistant GM's opacity, set on this Scene before the Assistant GM views it.
	await gm.evaluate(() => canvas.scene.setFlag("simplefog", "assistantColorAlpha", 25));
	await gm.waitForTimeout(scaled(1500));
	const as = await p.pageAs(ASSISTANT);
	await viewScene(as, sceneId);
	const alphas = async () => ({
		gm: await gm.evaluate(() => canvas.simplefog.fogColorLayer?.alpha),
		assistant: await as.evaluate(() => canvas.simplefog.fogColorLayer?.alpha)
	});
	let a = await alphas();
	p.check(Math.abs(a.assistant - 0.25) < 0.01 && Math.abs(a.gm - alpha) < 0.01, "an Assistant GM sees the fog at the Assistant GM opacity, the Gamemaster at the GM opacity", a);
	const s = await shownAndBare(as, C, [R, F]);
	const dimmedA = s.bare[1].map((x) => Math.round(x * 0.75));
	console.log(`  note  Assistant GM: revealed ${s.shown[0]} (layer hidden ${s.bare[0]}), fogged ${s.shown[1]} (layer hidden ${s.bare[1]})`);
	p.check(close(s.shown[1], dimmedA, 8) && close(s.shown[0], s.bare[0], 3), "on the Assistant GM's screen the fog darkens the map by 25%, and revealed fog not at all", { shown: s.shown, expected: [s.bare[0], dimmedA] });
	await gm.evaluate(() => canvas.scene.unsetFlag("simplefog", "assistantColorAlpha"));
	const back = await until(as, (want) => canvas.ready && Math.abs((canvas.simplefog.fogColorLayer?.alpha ?? 0) - want) < 0.01, alpha, { timeout: 20000 });
	a = await alphas();
	p.check(Boolean(back), "with no Assistant GM opacity set, an Assistant GM sees the fog at the GM opacity", a);

	// #16: a fade time set for the world, then none.
	const prevFade = await gm.evaluate(() => game.settings.get("simplefog", "fadeDuration"));
	p.cleanup(() => gm.evaluate((v) => game.settings.set("simplefog", "fadeDuration", v), prevFade));
	await gm.evaluate(() => game.settings.set("simplefog", "fadeDuration", 800));
	await until(pl, () => game.settings.get("simplefog", "fadeDuration") === 800, null, { timeout: 10000 });
	const Q = await at(gm, 0.7, 0.5);
	await armSampler(pl, Q);
	const r2 = await revealFrac(gm, 0.6, 0.3, 0.2, 0.4);
	const gmAtOnce = (await maskAt(gm, [Q]))?.[0];
	await pl.waitForTimeout(scaled(2600));
	const fade = await fadeSamples(pl) ?? [];
	const firstClear = fade.find(([, v]) => v === 0)?.[0] ?? null;
	const between = fade.filter(([, v]) => v > 25 && v < 230).length;
	const steady = fade.every(([, v], i) => i === 0 || v <= fade[i - 1][1] + 3);
	console.log(`  note  the player's mask at Q while it fades: ${fade.filter((_, i) => i % 6 === 0).map(([t, v]) => `${t}ms:${v}`).join(" ")}`);
	p.check(r2?.status === "committed" && gmAtOnce === CLEAR, "the Gamemaster who reveals it sees it at once", { r2, gmAtOnce });
	p.check(fade.length > 0 && fade[0][1] >= 230, "on the player's screen the change begins from fog", fade.slice(0, 3));
	p.check(between >= 5 && steady, "and fades through the values in between, never back towards fog", { between, steady });
	p.check(fade.at(-1)?.[1] === 0 && firstClear !== null && firstClear >= 500 && firstClear <= 1600, "and is revealed fully about 800 ms on", { firstClear, last: fade.at(-1) });
	const ptr = await pl.evaluate(() => canvas.simplefog.pointer);
	p.check(ptr === 2, "the player's history pointer counts the two reveals", ptr);

	await gm.evaluate(() => game.settings.set("simplefog", "fadeDuration", 0));
	await until(pl, () => game.settings.get("simplefog", "fadeDuration") === 0, null, { timeout: 10000 });
	const Q2 = await at(gm, 0.7, 0.85);
	await armSampler(pl, Q2);
	await revealFrac(gm, 0.6, 0.75, 0.2, 0.15);
	await pl.waitForTimeout(scaled(1000));
	const instant = await fadeSamples(pl) ?? [];
	p.check(instant.length > 0 && instant[0][1] === 0, "with the fade time at 0, a change shows on the player's screen at once", instant.slice(0, 3));
} catch(err) {
	await p.threw(err);
}
await p.finish();
