#!/usr/bin/env node
// dev:edge: the edge of revealed fog, read from a player's screen. With a white fog over a white map (as a Scene
// drawn on paper is set up), the edge between them should not show: wherever the fog is partly see-through (its
// blurred edge), the colour on screen lies between the map's and the fog's, never darker than both. Read along a
// line across the left edge of a revealed box, with the fog's blur on, then off.
// And on a Scene with padding (the margin core adds around the map, which core shades 2.5% black and outlines with
// a 25%-black line at the map's edge): a reveal that runs past the map's edge leaves a player's padding fogged, so
// a player sees neither the shade nor the line; the Gamemaster's fog covers only the map, as before.
import { PROBE_TAG, maskAt, probe, probeScene, scaled, screenAt, screenPixel, sweep, until, viewScene } from "./lib.mjs";

const PLAYER = `${PROBE_TAG} Player`;
const p = probe("dev:edge", { watchdogMs: 300000 });

/** Brightness (mean of r, g, b) along a horizontal line through `y`, from x0 to x1, every `step` px. The line is
 * centred on screen, where core's Game Paused banner (`#pause`, a spinning emblem over a dark band) would sit across
 * it: the banner is hidden on this page first, so the readings are the canvas's own. */
async function profile(page, y, x0, x1, step) {
	await page.evaluate(() => {
		if (document.getElementById("probe-no-pause")) return;
		const style = document.createElement("style");
		style.id = "probe-no-pause";
		style.textContent = "#pause { display: none !important; }";
		document.head.append(style);
	});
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

/** Make the viewed Scene paper: a white map, white fog for players, no token vision (a player sees the map). */
async function paper(page) {
	await page.evaluate(async () => {
		await canvas.scene.firstLevel.update({ "background.color": "#ffffff" });
		await canvas.scene.update({ tokenVision: false, "flags.simplefog.playerColorTint": "#ffffff" });
	});
	await until(page, () => canvas.ready && canvas.scene.tokenVision === false, null, { timeout: 20000 });
	await page.waitForTimeout(scaled(1500));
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
	await paper(gm);
	// Revealed: x 800-1400, y 500-1000 of the 2000 x 1500 Scene. The line runs at y 750 across the edge at x 800.
	const reveal = await gm.evaluate(() => game.modules.get("simplefog").api.revealArea({ shape: "rectangle", x: 800, y: 500, width: 600, height: 500 }));
	p.check(reveal?.status === "committed", "a box is revealed", reveal);

	await viewScene(pl, sceneId);
	const setup = await pl.evaluate(() => ({
		tint: new PIXI.Color(canvas.simplefog.fogColorLayer.tint).toNumber(), alpha: canvas.simplefog.fogColorLayer.alpha,
		blur: canvas.simplefog.getSetting("blurEnable"), filters: canvas.simplefog.fogColorLayer.filters?.length ?? 0
	}));
	p.check(setup.tint === 0xffffff && setup.alpha === 1 && setup.blur === true && setup.filters === 1, "the player's fog is opaque white, blurred", setup);

	const lineOn = await profile(pl, 750, 740, 860, 2);
	const on = band(lineOn, 800, 40);
	console.log(`  note  blur on:  ${lineOn.filter((_, i) => i % 3 === 0).map(([x, v]) => `${x}:${v}`).join(" ")}`);
	console.log(`  note  the player's mask at x 760, 840 (y 750): ${await maskAt(pl, [{ x: 760, y: 750 }, { x: 840, y: 750 }])}`);
	await p.shot(pl, "blur-on");
	p.check(on.dip <= 3, "with the blur on, the edge is never darker than the map or the fog beside it", on);

	await gm.evaluate(() => canvas.scene.setFlag("simplefog", "blurEnable", false));
	await until(pl, () => canvas.ready && canvas.simplefog?.getSetting("blurEnable") === false && canvas.simplefog.fogColorLayer, null, { timeout: 20000 });
	await pl.waitForTimeout(scaled(1500));
	const off = band(await profile(pl, 750, 740, 860, 2), 800, 40);
	console.log(`  note  blur off: map ${off.map}, fog ${off.fog}, darkest ${off.darkest[1]} at x ${off.darkest[0]}`);
	p.check(off.dip <= 3, "with the blur off, the edge is never darker than the map or the fog beside it", off);

	// Padding: a box revealed from 200px outside the map's left edge to 400px inside it.
	const padId = await probeScene(p, gm, "edge padding", { padding: 0.25 });
	await paper(gm);
	const r = await gm.evaluate(() => {
		const { sceneRect: s, rect } = canvas.dimensions;
		return { x: s.x, y: s.y, padded: rect.width > s.width };
	});
	p.check(r.padded && r.x >= 300, "the Scene has padding around the map", r);
	const past = await gm.evaluate((r) => game.modules.get("simplefog").api.revealArea({
		shape: "rectangle", x: r.x - 200, y: r.y + 300, width: 600, height: 500
	}), r);
	p.check(past?.status === "committed", "a box is revealed across the map's edge, into the padding", past);
	await viewScene(pl, padId);
	await until(pl, (pt) => {
		const tex = canvas.simplefog?.maskTexture;
		return tex && canvas.app.renderer.extract.pixels(tex, new PIXI.Rectangle(pt.x, pt.y, 1, 1))[0] === 0;
	}, { x: r.x + 200, y: r.y + 550 }, { timeout: 20000 });
	const saved = await pl.evaluate(() => canvas.scene.getFlag("simplefog", canvas.simplefog.getHistoryKey())?.events?.[0]?.[0]?.vertices ?? null);
	p.check(saved?.[0] === r.x - 200, "the reveal is saved as given, padding and all (only what is shown changes)", saved);

	const line = await profile(pl, r.y + 550, r.x - 60, r.x + 60, 2);
	await p.shot(pl, "padding");
	console.log(`  note  the player's mask at x ${r.x - 40}, ${r.x + 40}, and the fog point: ${await maskAt(pl, [{ x: r.x - 40, y: r.y + 550 }, { x: r.x + 40, y: r.y + 550 }, { x: r.x + 300, y: r.y + 200 }])}`);
	const fogRef = await screenPixel(pl, { x: r.x + 300, y: r.y + 200 });
	const fog = Math.round((fogRef[0] + fogRef[1] + fogRef[2]) / 3);
	const padding = line.filter(([x]) => x <= r.x - 6);
	const pad = band(line, r.x, 40);
	console.log(`  note  across the map's edge (x ${r.x}): ${line.map(([x, v]) => `${x}:${v}`).join(" ")}; fog elsewhere ${fog}`);
	p.check(padding.every(([, v]) => Math.abs(v - fog) <= 1), "outside the map, the revealed padding shows the player the fog, as the fog elsewhere", { fog, padding });
	p.check(pad.dip <= 3, "and no line at the map's edge: never darker than the map or the fog beside it", pad);
	const gmPadding = await gm.evaluate(() => canvas.simplefog.dimensions === canvas.dimensions.sceneRect && !canvas.simplefog.paddingFog);
	p.check(gmPadding, "the Gamemaster's fog covers only the map, as before (the padding is not fogged for the GM)");
} catch(err) {
	await p.threw(err);
}
await p.finish();
