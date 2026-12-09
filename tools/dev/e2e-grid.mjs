#!/usr/bin/env node
// dev:grid: the grid tool, which reveals whole cells, on Scenes of the probe's own.
// - On a gridless Scene the tool is not offered.
// - On a square grid a drag across three cells saves one event of three BOXes, each on its cell as
//   Foundry's grid places it, and reveals those cells and no neighbour.
// - On a pointy hex grid (type 2) and a flat hex grid (type 4) a click saves one POLYGON whose corners
//   are Foundry's own corners for the clicked hex (canvas.grid.getVertices), and reveals that hex up to
//   near its corners and not the hexes beside it. The module computes hexes with its own library
//   (libs/hexagons.js), so this is where the two can disagree.
import { CLEAR, FOG, clickAt, dragThrough, fogControl, lastEventOps, maskAt, probe, probeScene, sweep, untilEvents } from "./lib.mjs";

const p = probe("dev:grid", { watchdogMs: 300000 });
const SIZE = 100;

/** The newest saved event's operations, as saved. */
const lastOps = lastEventOps;

try {
	const page = await p.gmPage();
	await sweep(page);

	// Gridless: no grid tool.
	await probeScene(p, page, "gridless");
	await fogControl(page);
	// Foundry drops a tool whose visible is false from the built controls, so offered means present.
	const gridless = await page.evaluate(() => ({
		type: canvas.grid?.type ?? null,
		inControls: "grid" in (ui.controls.controls.simplefog?.tools ?? {}),
		buttons: document.querySelectorAll("#scene-controls [data-tool=\"grid\"]").length
	}));
	p.check(gridless.type === 0 && !gridless.inControls && gridless.buttons === 0,
		"on a gridless Scene the grid tool is not offered", gridless);

	// Square grid: three cells in a row.
	await probeScene(p, page, "square", { grid: { type: 1, size: SIZE } });
	await fogControl(page, "grid");
	const sq = await page.evaluate(() => {
		const cells = [{ i: 3, j: 3 }, { i: 3, j: 4 }, { i: 3, j: 5 }];
		return {
			centers: cells.map((c) => canvas.grid.getCenterPoint(c)),
			corners: cells.map((c) => canvas.grid.getTopLeftPoint(c)),
			beside: [canvas.grid.getCenterPoint({ i: 3, j: 6 }), canvas.grid.getCenterPoint({ i: 4, j: 4 }), canvas.grid.getCenterPoint({ i: 2, j: 4 })]
		};
	});
	await dragThrough(page, sq.centers);
	let s = await untilEvents(page, 1);
	const ops = await lastOps(page);
	p.check(s.events === 1 && ops.length === 3 && ops.every((o) => o.shape === 1), "a drag across three square cells saves one event of three BOXes", { events: s.events, ops: ops.map((o) => ({ shape: o.shape, x: o.x, y: o.y, w: o.width })) });
	const placed = ops.map((o) => `${o.x},${o.y},${o.width}x${o.height}`).sort();
	const want = sq.corners.map((c) => `${c.x},${c.y},${SIZE}x${SIZE}`).sort();
	p.check(JSON.stringify(placed) === JSON.stringify(want), "each BOX is its cell, as Foundry's grid places it", { placed, want });
	let m = await maskAt(page, [...sq.centers, ...sq.beside]);
	p.check(m?.slice(0, 3).every((x) => x === CLEAR), "the three cells are revealed", m);
	p.check(m?.slice(3).every((x) => x === FOG), "the cells beside them stay fogged", m);

	// Hex grids: one click, one hex.
	// A legacy hex Scene (from before Foundry 10) has hexes core sizes differently: the tool must paint core's.
	for (const [type, label, flags] of [[2, "pointy hex (type 2)"], [4, "flat hex (type 4)"],
		[2, "legacy pointy hex (flags.core.legacyHex)", { core: { legacyHex: true } }]]) {
		await probeScene(p, page, `hex ${type}${flags ? " legacy" : ""}`, { grid: { type, size: SIZE }, flags });
		await fogControl(page, "grid");
		const hex = await page.evaluate(() => {
			const cell = { i: 5, j: 5 };
			const center = canvas.grid.getCenterPoint(cell);
			const corners = canvas.grid.getVertices(cell);
			// 80% of the way from the centre to each corner: inside the hex, near its edge.
			const near = corners.map((v) => ({ x: center.x + ((v.x - center.x) * 0.8), y: center.y + ((v.y - center.y) * 0.8) }));
			const beside = canvas.grid.getAdjacentOffsets(cell).map((o) => canvas.grid.getCenterPoint(o));
			return { center, corners, near, beside };
		});
		await clickAt(page, hex.center);
		s = await untilEvents(page, 1);
		const hops = await lastOps(page);
		p.check(s.events === 1 && hops.length === 1 && hops[0]?.shape === 3, `${label}: a click saves one event of one POLYGON`, { events: s.events, ops: hops.map((o) => o.shape) });
		const verts = [];
		for (let k = 0; k + 1 < (hops[0]?.vertices?.length ?? 0); k += 2) verts.push({ x: hops[0].vertices[k], y: hops[0].vertices[k + 1] });
		const off = hex.corners.map((c) => Math.min(...verts.map((v) => Math.hypot(v.x - c.x, v.y - c.y))));
		p.check(off.length === 6 && off.every((d) => d <= 2), `${label}: the polygon's corners are Foundry's corners for the clicked hex (within 2 px)`,
			{ worstOffsetPx: Math.round(Math.max(...off)), foundry: hex.corners.map((c) => [Math.round(c.x), Math.round(c.y)]), module: verts.slice(0, 6).map((v) => [Math.round(v.x), Math.round(v.y)]) });
		m = await maskAt(page, [hex.center, ...hex.near]);
		p.check(m?.every((x) => x === CLEAR), `${label}: the hex is revealed from its centre out to near its corners`, m);
		m = await maskAt(page, hex.beside);
		p.check(m?.length === 6 && m.every((x) => x === FOG), `${label}: the six hexes around it stay fogged`, m);
	}
} catch(err) {
	await p.threw(err);
}
await p.finish();
