#!/usr/bin/env node
// dev:setup: what every other probe assumes. The module is active; its canvas layer, settings,
// keybindings and scene control are registered; its files are served; and on a Scene of the probe's
// own the layer is drawn, the fog is on (the "auto-enable fog on new Scenes" setting defaults on) and
// covers the whole Scene. A red here explains the reds in every other probe.
import { CLEAR, FOG, MODULE_ID, PROBE_TAG, at, fogControl, fogState, maskAt, probe, probeScene, sweep } from "./lib.mjs";

const p = probe("dev:setup", { watchdogMs: 180000 });
try {
	const page = await p.gmPage();
	const swept = await sweep(page);
	p.check(true, `joined as the Gamemaster (${swept} leftover probe document(s) swept)`);

	const r = await page.evaluate((id) => {
		const mod = game.modules.get(id);
		return {
			core: game.version,
			system: `${game.system.id} ${game.system.version}`,
			active: mod?.active === true,
			version: mod?.version,
			layer: CONFIG.Canvas.layers.simplefog?.layerClass?.name ?? null,
			group: CONFIG.Canvas.layers.simplefog?.group ?? null,
			settings: [...game.settings.settings.keys()].filter((k) => k.startsWith(`${id}.`)).sort(),
			menus: [...game.settings.menus.keys()].filter((k) => k.startsWith(`${id}.`)).sort(),
			keybindings: [...game.keybindings.actions.keys()].filter((k) => k.startsWith(`${id}.`)).sort(),
			lang: game.i18n.has("SIMPLEFOG.brushTool")
		};
	}, MODULE_ID);
	console.log(`  note  Foundry ${r.core}, ${r.system}, ${MODULE_ID} ${r.version}`);
	p.check(r.active, `${MODULE_ID} is active in the world`);
	p.check(r.layer === "SimplefogLayer" && r.group === "interface", "CONFIG.Canvas.layers.simplefog is the SimplefogLayer, in the interface group", { layer: r.layer, group: r.group });
	const wantSettings = ["autoEnableSceneFog", "brushOpacity", "config", "confirmFogDisable", "previewPlayerVision", "zIndex"].map((s) => `${MODULE_ID}.${s}`);
	p.check(wantSettings.every((s) => r.settings.includes(s)), "the six settings are registered", r.settings);
	p.check(r.menus.includes(`${MODULE_ID}.config`), "the settings menu is registered", r.menus);
	const wantKeys = ["brushIncrease", "brushReduce", "forceShape", "opacity", "passThroughDoors", "swap"].map((k) => `${MODULE_ID}.${k}`);
	p.check(wantKeys.every((k) => r.keybindings.includes(k)), "the six keybindings are registered", r.keybindings);
	p.check(r.lang, "the English strings are loaded (SIMPLEFOG.brushTool)");

	const served = await page.evaluate(async (id) => {
		const files = ["module.json", "module/simplefog.js", "styles/simplefog.css", "lang/en.json", "lang/es.json", "lang/it.json", "lang/ja.json",
			"templates/brush-controls.html", "templates/scene-config.html"];
		return Promise.all(files.map(async (f) => `${(await fetch(`modules/${id}/${f}`)).status} ${f}`));
	}, MODULE_ID);
	p.check(served.every((s) => s.startsWith("200 ")), "the module's manifest, script, styles, four languages and two templates are served", served);

	// The layer, on a Scene of the probe's own.
	await probeScene(p, page, "setup");
	const s = await page.evaluate(() => {
		const L = canvas.simplefog;
		return {
			onScene: canvas.scene?.name,
			layer: L?.constructor?.name ?? null,
			mask: L?.maskTexture ? { w: L.maskTexture.width, h: L.maskTexture.height } : null,
			canvas: { w: canvas.dimensions.width, h: canvas.dimensions.height },
			fogColor: L?.fogColorLayer ? { alpha: L.fogColorLayer.alpha, masked: L.fogColorLayer.mask === L.maskSprite } : null,
			key: L?.getHistoryKey?.() ?? null,
			level: canvas.level?.id ?? null
		};
	});
	p.check(s.onScene?.startsWith(PROBE_TAG), "the probe's own Scene is on the canvas", s.onScene);
	p.check(s.layer === "SimplefogLayer", "canvas.simplefog is drawn", s.layer);
	p.check(s.mask && s.mask.w === s.canvas.w && s.mask.h === s.canvas.h, "the mask texture is the size of the canvas", s);
	p.check(s.fogColor?.masked === true && Math.abs(s.fogColor.alpha - 0.6) < 0.01, "the fog colour sprite is masked by the mask, at the GM's 60% alpha", s.fogColor);
	console.log(`  note  history key on a new Scene: ${s.key} (canvas.level: ${s.level})`);

	const fresh = await fogState(page);
	p.check(fresh.flagVisible === true && fresh.layerVisible === true, "a new Scene has the fog switched on (autoEnableSceneFog's default)", fresh);
	p.check(fresh.events === 0, "a new Scene has no fog history", fresh);
	const pts = [await at(page, 0.5, 0.5), await at(page, 0.05, 0.05), await at(page, 0.95, 0.95)];
	const mask = await maskAt(page, pts);
	p.check(mask?.every((v) => v === FOG), `the mask is fog (${FOG}) everywhere on a new Scene`, mask);
	p.check(!mask?.includes(CLEAR), "nothing is revealed on a new Scene", mask);

	// The control: only a Gamemaster has it; opening it activates the layer on the brush.
	const c = await page.evaluate(() => {
		const ctl = ui.controls.controls?.simplefog;
		return { has: Boolean(ctl), visible: ctl?.visible, tools: Object.keys(ctl?.tools ?? {}) };
	});
	p.check(c.has && c.visible !== false, "the Simple Fog scene control is there for the Gamemaster", c);
	const wantTools = ["simplefogtoggle", "brush", "room", "polygon", "box", "ellipse", "eraser", "togglePalette2", "sceneConfig", "reset"];
	p.check(wantTools.every((t) => c.tools.includes(t)), "the control has its tools", c.tools);
	await fogControl(page);
	const after = await page.evaluate(() => ({ tool: canvas.simplefog.activeTool, opacity: canvas.simplefog.brushOpacity, size: canvas.simplefog.brushSize }));
	p.check(after.tool === "brush", "opening the control picks the brush", after);
	p.check(after.opacity === "0x000000", "the brush starts on reveal (0x000000)", after);
	p.check(Number(after.size) > 0, "the brush has a size", after);
} catch(err) {
	await p.threw(err);
}
await p.finish();
