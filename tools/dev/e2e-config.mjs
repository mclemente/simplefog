#!/usr/bin/env node
// dev:config: the fog's look, per Scene and for the world.
// - The control's cog opens this Scene's fog configuration, showing the world's defaults;
// - saving a GM alpha and a player tint there stores them as this Scene's flags (and only what
//   differs from the defaults), leaves the world setting alone, and redraws the fog with them;
// - the world's defaults window (Configure Settings) shows the world's values, not this Scene's, and saves
//   (with no overlay image chosen, a blank path the setting once refused);
// - Reset in the Scene's window drops the Scene's values, and the fog is drawn with the defaults again;
// - Save and Reset are one Scene update each: every update redraws the canvas on each other client.
// - the Assistant GM opacity is a blank number field (the GM opacity), saved as a flag and blanked again.
// - each Scene's window is its own (its id and title name the Scene; the cog brings an open one forward), its
//   labels belong to its fields, and saving it while another Scene is viewed leaves the canvas on that Scene.
// The world setting is put back as it was found.
import { PROBE_TAG, clickTool, fogControl, probe, probeScene, sweep, until, viewScene } from "./lib.mjs";

const p = probe("dev:config", { watchdogMs: 240000 });

/** Count the viewed Scene's updates from now on (its updateScene hook calls on this client). */
const countUpdates = (page) => page.evaluate(() => {
	if (window.__simplefogUpdates) Hooks.off("updateScene", window.__simplefogUpdates.hook);
	const id = canvas.scene.id;
	const state = { n: 0 };
	state.hook = Hooks.on("updateScene", (scene) => {
		if (scene.id === id) state.n += 1;
	});
	window.__simplefogUpdates = state;
});
const updates = (page) => page.evaluate(() => window.__simplefogUpdates?.n ?? null);

/** Values shown in a fog configuration window: the inputs whose name ends with each key. */
const shown = (page, selector) => page.evaluate((selector) => {
	const form = document.querySelector(selector);
	if (!form) return null;
	const val = (k) => form.querySelector(`[name$=".${k}"], [name="${k}"]`)?.value ?? null;
	return { gmColorAlpha: val("gmColorAlpha"), gmColorTint: val("gmColorTint"), playerColorTint: val("playerColorTint") };
}, selector);

/** Set a form control by its name's last key, the way a user's edit ends: a value, then a change event. */
const setField = (page, selector, key, value) => page.evaluate(({ selector, key, value }) => {
	const el = document.querySelector(selector)?.querySelector(`[name$=".${key}"], [name="${key}"]`);
	if (!el) return false;
	el.value = value;
	el.dispatchEvent(new Event("input", { bubbles: true }));
	el.dispatchEvent(new Event("change", { bubbles: true }));
	return true;
}, { selector, key, value });

try {
	const page = await p.gmPage();
	await sweep(page);
	const sceneId = await probeScene(p, page, "config");
	await fogControl(page);
	const world = await page.evaluate(() => {
		const c = game.settings.get("simplefog", "config");
		return { gmColorAlpha: c.gmColorAlpha, playerColorTint: String(c.playerColorTint) };
	});
	console.log(`  note  world defaults: ${JSON.stringify(world)}`);

	// The Scene's window.
	const SCENE = `#simplefog-scene-config-${sceneId}`;
	await clickTool(page, "sceneConfig");
	await page.waitForSelector(SCENE, { timeout: 10000 });
	const win = await page.evaluate((sel) => {
		const el = document.querySelector(sel);
		const app = foundry.applications.instances.get(sel.slice(1));
		const labelled = [...el.querySelectorAll("label[for]")].filter((l) => el.querySelector(`[id="${l.htmlFor}"]`)).length;
		return { title: app?.title ?? null, scene: canvas.scene.name, inputs: el.querySelectorAll("input[id], select[id]").length, labelled };
	}, SCENE);
	p.check(win.title?.endsWith(win.scene), "the Scene's fog window is its own, its title naming the Scene", win);
	p.check(win.inputs > 0 && win.labelled > 0, "the window's labels belong to its fields (its fields have ids)", win);
	await clickTool(page, "sceneConfig");
	// Windows only: the fields inside one carry ids that start with the window's own
	const windows = await page.evaluate(() => document.querySelectorAll(".application[id^=\"simplefog-scene-config\"]").length);
	p.check(windows === 1, "the cog a second time brings the open window forward, not a second one", windows);
	let v = await shown(page, SCENE);
	p.check(Number(v?.gmColorAlpha) === world.gmColorAlpha, "the Scene's fog window opens on the world's GM alpha", { shown: v, world });
	p.check(await setField(page, SCENE, "gmColorAlpha", 30) && await setField(page, SCENE, "playerColorTint", "#336699"), "the GM alpha and player tint fields can be edited");
	await countUpdates(page);
	await page.locator(`${SCENE} button[type="submit"]`).first().click();
	// The window saves one key per update, in the settings' order, so wait for the last of the two.
	const flags = await until(page, () => {
		const f = canvas.scene.flags.simplefog ?? {};
		return f.gmColorAlpha === 30 && "playerColorTint" in f ? f : null;
	}, null, { timeout: 15000 });
	p.check(flags?.gmColorAlpha === 30 && String(flags?.playerColorTint).toLowerCase() === "#336699", "saving stores the GM alpha and player tint as this Scene's flags", flags);
	p.check(flags && !("gmColorTint" in flags) && !("blurEnable" in flags), "values equal to the world's defaults are not stored on the Scene", flags && Object.keys(flags));
	const after = await page.evaluate(() => game.settings.get("simplefog", "config").gmColorAlpha);
	p.check(after === world.gmColorAlpha, "the world setting is unchanged", after);
	const alpha = await until(page, () => canvas.ready && Math.abs((canvas.simplefog.fogColorLayer?.alpha ?? 0) - 0.3) < 0.01 && canvas.simplefog.fogColorLayer.alpha, null, { timeout: 20000 });
	p.check(Math.abs((alpha || 0) - 0.3) < 0.01, "the fog is redrawn at the Scene's 30% GM alpha", alpha);
	// The window redraws the canvas after its last write, so every update has landed by now.
	const saves = await updates(page);
	p.check(saves === 1, "saving the Scene's fog window is one Scene update", saves);

	// The world's window must not show this Scene's override.
	const WORLD = "#simplefog-world-config";
	await page.evaluate(() => {
		for (const app of foundry.applications.instances.values()) if (app.id.startsWith("simplefog-")) app.close({ animate: false });
	});
	await page.waitForTimeout(500);
	await page.evaluate(() => new (game.settings.menus.get("simplefog.config").type)().render({ force: true }));
	await page.waitForSelector(WORLD, { timeout: 10000 });
	v = await shown(page, WORLD);
	p.check(Number(v?.gmColorAlpha) === world.gmColorAlpha, "the world's defaults window shows the world's GM alpha, not this Scene's", { shown: v, world });

	// The world's window saves, with no overlay image chosen (a blank path); then the world is put back.
	const putBack = (a) => page.evaluate(async (a) => {
		const c = game.settings.get("simplefog", "config");
		if (c.gmColorAlpha !== a) await game.settings.set("simplefog", "config", { ...c, gmColorAlpha: a });
	}, a);
	p.cleanup(() => putBack(world.gmColorAlpha));
	const changed = world.gmColorAlpha === 55 ? 56 : 55;
	const overlay = await page.evaluate(() => game.settings.get("simplefog", "config").fogImageOverlayFilePath || "");
	await setField(page, WORLD, "gmColorAlpha", changed);
	await page.locator(`${WORLD} button[type="submit"]`).first().click();
	const worldSaved = await until(page, (a) => game.settings.get("simplefog", "config").gmColorAlpha === a, changed, { timeout: 15000 });
	p.check(Boolean(worldSaved), `the world's defaults window saves${overlay ? "" : " with no overlay image chosen"}`,
		await page.evaluate(() => game.settings.get("simplefog", "config").gmColorAlpha));
	await putBack(world.gmColorAlpha);
	await until(page, (a) => canvas.ready && game.settings.get("simplefog", "config").gmColorAlpha === a, world.gmColorAlpha, { timeout: 15000 });
	await page.waitForTimeout(1000);
	await page.evaluate(() => {
		for (const app of foundry.applications.instances.values()) if (app.id.startsWith("simplefog-")) app.close({ animate: false });
	});
	await page.waitForTimeout(500);

	// Reset drops the Scene's values.
	await fogControl(page);
	await clickTool(page, "sceneConfig");
	await page.waitForSelector(SCENE, { timeout: 10000 });
	await countUpdates(page);
	await page.locator(`${SCENE} button[data-action="reset"]`).first().click();
	const cleared = await until(page, () => {
		const f = canvas.scene.flags.simplefog ?? {};
		return !("gmColorAlpha" in f) && !("playerColorTint" in f) ? f : null;
	}, null, { timeout: 15000 });
	p.check(Boolean(cleared), "Reset drops the Scene's GM alpha and player tint", cleared);
	const back = await until(page, () => canvas.ready && Math.abs((canvas.simplefog.fogColorLayer?.alpha ?? 0) - 0.6) < 0.01 && canvas.simplefog.fogColorLayer.alpha, null, { timeout: 20000 });
	p.check(Math.abs((back || 0) - 0.6) < 0.01, "after Reset the fog is drawn at the world's 60% GM alpha again", back);
	const resets = await updates(page);
	p.check(resets === 1, "Reset in the Scene's fog window is one Scene update", resets);
	const visible = await page.evaluate(() => canvas.scene.getFlag("simplefog", "visible"));
	p.check(visible === true, "Reset leaves the fog switched on (it drops settings, not the Scene's state)", visible);

	// The Assistant GM opacity (upstream issue #59): blank by default, meaning the GM opacity.
	const assistantField = async () => {
		await fogControl(page);
		await clickTool(page, "sceneConfig");
		await page.waitForSelector(SCENE, { timeout: 10000 });
		return page.evaluate((sel) => {
			const el = document.querySelector(sel)?.querySelector("[name$=\".assistantColorAlpha\"]");
			return el ? { type: el.type, value: el.value, placeholder: el.getAttribute("placeholder") } : null;
		}, SCENE);
	};
	let field = await assistantField();
	p.check(field?.type === "number" && field.value === "" && Number(field.placeholder) === world.gmColorAlpha,
		"the window's Assistant GM opacity is a blank number field with the GM opacity as its placeholder", field);
	await setField(page, SCENE, "assistantColorAlpha", 25);
	await page.locator(`${SCENE} button[type="submit"]`).first().click();
	const stored = await until(page, () => canvas.scene.flags.simplefog?.assistantColorAlpha === 25, null, { timeout: 15000 });
	p.check(Boolean(stored), "saving 25 stores it as this Scene's Assistant GM opacity");
	await page.waitForTimeout(800);
	field = await assistantField();
	p.check(field?.value === "25", "the window shows the Scene's Assistant GM opacity when it opens again", field);
	await setField(page, SCENE, "assistantColorAlpha", "");
	await page.locator(`${SCENE} button[type="submit"]`).first().click();
	const blanked = await until(page, () => !("assistantColorAlpha" in (canvas.scene.flags.simplefog ?? {})), null, { timeout: 15000 });
	p.check(Boolean(blanked), "saved blank, the Scene has no Assistant GM opacity of its own (not a stored null)");

	// Saved while another Scene is viewed: the setting goes to the window's Scene, the canvas stays put.
	// The other Scene is made first and viewed by hand: viewScene closes every open window.
	await page.waitForTimeout(800);
	const otherId = await page.evaluate(async (name) => {
		const scene = await foundry.documents.Scene.create({ name, width: 2000, height: 1500, padding: 0, grid: { type: 0 }, navigation: false });
		return scene.id;
	}, `${PROBE_TAG} config other`);
	p.cleanup(() => page.evaluate(async (id) => {
		await game.scenes.get(id)?.delete();
	}, otherId));
	await fogControl(page);
	await clickTool(page, "sceneConfig");
	await page.waitForSelector(SCENE, { timeout: 10000 });
	await page.evaluate((id) => game.scenes.get(id).view(), otherId);
	if (!await until(page, (id) => canvas.ready && canvas.scene?.id === id, otherId, { timeout: 60000 })) throw new Error("the other Scene never came onto the canvas");
	await page.waitForTimeout(800);
	await setField(page, SCENE, "gmColorAlpha", 45);
	await page.locator(`${SCENE} button[type="submit"]`).first().click();
	const savedThere = await until(page, (id) => game.scenes.get(id)?.flags.simplefog?.gmColorAlpha === 45, sceneId, { timeout: 15000 });
	await page.waitForTimeout(1500);
	const viewing = await page.evaluate(() => canvas.scene?.id);
	p.check(Boolean(savedThere) && viewing === otherId, "saving a Scene's window while another is viewed saves to its Scene and leaves the canvas where it is", { savedThere, viewing, otherId, sceneId });
	await viewScene(page, sceneId);
} catch(err) {
	await p.threw(err);
}
await p.finish();
