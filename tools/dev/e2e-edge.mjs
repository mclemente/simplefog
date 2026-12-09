#!/usr/bin/env node
// dev:edge: the edge of revealed fog, read from a player's screen. With a white fog over a white map (as a Scene
// drawn on paper is set up), the edge between them should not show: wherever the fog is partly see-through (its
// blurred edge), the colour on screen lies between the map's and the fog's, never darker than both. Read along a
// line across the left edge of a revealed box, with the fog's blur on, then off.
// (A grey band seen at a paper map's edge turned out not to be this: it was core's padding shade and Scene
// outline, uncovered where the brush went past the map's edge. This guards the blur against darkening a light
// fog's edge.)
import { PROBE_TAG, probe, probeScene, scaled, screenAt, screenPixel, sweep, until, viewScene } from "./lib.mjs";

const PLAYER = `${PROBE_TAG} Player`;
const p = probe("dev:edge", { watchdogMs: 300000 });

/** Brightness (mean of r, g, b) along a horizontal line through `y`, from x0 to x1, every `step` px. */
async function profile(page, y, x0, x1, step) {
	await screenAt(page, { x: (x0 + x1) / 2, y });
	await page.waitForTimeout(scaled(500));
	const out = [];
	for (let x = x0; x <= x1; x += step) {
		const px = await screenPixel(page, { x, y });
		out.push([x, Math.round((px[0] + px[1] + px[2]) / 3)]);
	}
	return out;
}

/** The darkest point of the band against the darker of the two sides it joins. */
function band(prof, edge, reach) {
	const inside = prof.filter(([x]) => x >= edge + reach).map(([, v]) => v);
	const outside = prof.filter(([x]) => x <= edge - reach).map(([, v]) => v);
	const sides = Math.min(Math.min(...inside), Math.min(...outside));
	const darkest = prof.reduce((m, s) => (s[1] < m[1] ? s : m), prof[0]);
	return { map: Math.min(...inside), fog: Math.min(...outside), darkest, dip: sides - darkest[1] };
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

	const sceneId = await probeScene(p, gm, "edge");
	await gm.evaluate(async () => {
		await canvas.scene.firstLevel.update({ "background.color": "#ffffff" });
		await canvas.scene.update({ tokenVision: false, "flags.simplefog.playerColorTint": "#ffffff" });
	});
	await until(gm, () => canvas.ready && canvas.scene.tokenVision === false, null, { timeout: 20000 });
	await gm.waitForTimeout(scaled(1500));
	// Revealed: x 800-1400, y 500-1000 of the 2000 x 1500 Scene. The line runs at y 750 across the edge at x 800.
	const reveal = await gm.evaluate(() => game.modules.get("simplefog").api.revealArea({ shape: "rectangle", x: 800, y: 500, width: 600, height: 500 }));
	p.check(reveal?.status === "committed", "a box is revealed", reveal);

	await viewScene(pl, sceneId);
	const setup = await pl.evaluate(() => ({
		tint: new PIXI.Color(canvas.simplefog.fogColorLayer.tint).toNumber(), alpha: canvas.simplefog.fogColorLayer.alpha,
		blur: canvas.simplefog.getSetting("blurEnable"), filters: canvas.simplefog.fogColorLayer.filters?.length ?? 0
	}));
	p.check(setup.tint === 0xffffff && setup.alpha === 1 && setup.blur === true && setup.filters === 1, "the player's fog is opaque white, blurred", setup);

	const on = band(await profile(pl, 750, 740, 860, 2), 800, 40);
	console.log(`  note  blur on:  map ${on.map}, fog ${on.fog}, darkest ${on.darkest[1]} at x ${on.darkest[0]}`);
	p.check(on.dip <= 3, "with the blur on, the edge is never darker than the map or the fog beside it", on);

	await gm.evaluate(() => canvas.scene.setFlag("simplefog", "blurEnable", false));
	await until(pl, () => canvas.ready && canvas.simplefog?.getSetting("blurEnable") === false && canvas.simplefog.fogColorLayer, null, { timeout: 20000 });
	await pl.waitForTimeout(scaled(1500));
	const off = band(await profile(pl, 750, 740, 860, 2), 800, 40);
	console.log(`  note  blur off: map ${off.map}, fog ${off.fog}, darkest ${off.darkest[1]} at x ${off.darkest[0]}`);
	p.check(off.dip <= 3, "with the blur off, the edge is never darker than the map or the fog beside it", off);
} catch(err) {
	await p.threw(err);
}
await p.finish();
