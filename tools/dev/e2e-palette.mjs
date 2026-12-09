#!/usr/bin/env node
// dev:palette: the brush palette (the control's palette toggle), on a Scene of the probe's own.
// - The toggle opens the palette, with the brush size and opacity;
// - its size slider sets the brush's size, and its Hide and Reveal buttons set the opacity setting and
//   the brush's opacity together;
// - after a reload the brush uses the opacity the setting saved (the palette shows the setting);
// - the palette's own close button closes it and turns the toggle off.
// The opacity is a client setting (each GM's own, kept in the browser): it is put back as it was found.
import { clickTool, fogControl, probe, probeScene, reload, sweep, until, viewScene } from "./lib.mjs";

const p = probe("dev:palette", { watchdogMs: 240000 });
const PALETTE = "#simplefogPalette";

/** The brush's state and the saved opacity setting. */
const brush = (page) => page.evaluate(() => ({
	size: Number(canvas.simplefog.brushSize),
	opacity: canvas.simplefog.brushOpacity,
	setting: game.settings.get("simplefog", "brushOpacity"),
	palette: Boolean(canvas.simplefog.palette?.rendered),
	toggle: ui.controls.tools?.togglePalette2?.active ?? null
}));

try {
	const page = await p.gmPage();
	await sweep(page);
	const initial = await page.evaluate(() => game.settings.get("simplefog", "brushOpacity"));
	p.cleanup(() => page.evaluate((v) => game.settings.set("simplefog", "brushOpacity", v), initial));
	const sceneId = await probeScene(p, page, "palette");
	await fogControl(page, "brush");

	await clickTool(page, "togglePalette2");
	await page.waitForSelector(PALETTE, { timeout: 10000 });
	let b = await brush(page);
	p.check(b.palette && b.toggle === true, "the palette toggle opens the palette and shows on", b);
	const inputs = await page.evaluate((sel) => ({
		size: document.querySelector(`${sel} input[name="brushSize"]`)?.value ?? null,
		opacity: document.querySelector(`${sel} input[name="brushOpacity"]`)?.value ?? null
	}), PALETTE);
	p.check(Number(inputs.size) === b.size && Number(inputs.opacity) === b.setting, "the palette shows the brush's size and the saved opacity", { inputs, b });

	// Size.
	await page.evaluate((sel) => {
		const el = document.querySelector(`${sel} input[name="brushSize"]`);
		el.value = 120;
		el.dispatchEvent(new Event("change", { bubbles: true }));
	}, PALETTE);
	b = await until(page, () => Number(canvas.simplefog.brushSize) === 120 && canvas.simplefog.brushSize, null, { timeout: 5000 });
	p.check(Number(b) === 120, "the size slider sets the brush's size", b);

	// Hide, then Reveal.
	await page.locator(`${PALETTE} [data-action="brushOpacityToggle"][data-value="100"]`).first().click();
	await until(page, () => game.settings.get("simplefog", "brushOpacity") === 100, null, { timeout: 10000 });
	b = await brush(page);
	p.check(b.setting === 100 && b.opacity === "0xffffff", "Hide sets the opacity setting to 100 and the brush to hiding (0xffffff)", b);
	await page.locator(`${PALETTE} [data-action="brushOpacityToggle"][data-value="0"]`).first().click();
	await until(page, () => game.settings.get("simplefog", "brushOpacity") === 0, null, { timeout: 10000 });
	b = await brush(page);
	p.check(b.setting === 0 && b.opacity === "0x000000", "Reveal sets the opacity setting to 0 and the brush to revealing (0x000000)", b);

	// The saved opacity survives a reload.
	await page.locator(`${PALETTE} [data-action="brushOpacityToggle"][data-value="100"]`).first().click();
	await until(page, () => game.settings.get("simplefog", "brushOpacity") === 100, null, { timeout: 10000 });
	await reload(page);
	await viewScene(page, sceneId);
	await fogControl(page, "brush");
	b = await brush(page);
	p.check(b.setting === 100 && b.opacity === "0xffffff", "after a reload the brush hides, as the saved opacity (100) says", b);

	// The palette's own close button.
	if (!b.palette) {
		await clickTool(page, "togglePalette2");
		await page.waitForSelector(PALETTE, { timeout: 10000 });
	}
	await page.locator(`${PALETTE} [data-action="closePalette"]`).first().click();
	await page.waitForTimeout(800);
	b = await brush(page);
	p.check(!b.palette, "the palette's close button closes it", b);
	p.check(b.toggle === false, "closing the palette turns its toggle off", b);
} catch(err) {
	await p.threw(err);
}
await p.finish();
