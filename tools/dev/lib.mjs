// Helpers for the browser probes in tools/dev (e2e-*.mjs): each is a `dev:<name>` script in
// package.json, run against a Foundry world with this module enabled:
//
//   FOUNDRY_URL=http://<host>:<port> npm run dev:setup
//
// A probe prints one line per check and a summary line last, and exits 0 only when everything passed:
//
//   "  ok    <what>"  a check that passed     "  FAIL  <what>"  a check that failed
//   "PASS 7/7 checks on <url>" or "FAIL 6/7 checks on <url>"
//
// A probe that hangs is stopped by its watchdog, which says "exceeded <n>ms: treating as a hang".
// MB_TIME_SCALE (a number, default 1) stretches every wait and the watchdog, for slow machines.
// MB_SHOTS is where screenshots of a failure go (default tools/dev/out).
//
// The rules every probe keeps:
// - It never activates a Scene. It makes its own, named with PROBE_TAG, views it, draws only while
//   that Scene is on the canvas (onProbeScene), and deletes it from a cleanup.
// - It leaves the world as it found it: whatever it makes carries PROBE_TAG in its name, so `sweep`
//   removes what a probe that died left behind.
//
// How Simple Fog keeps its fog, which the helpers below read:
// - A Scene's fog is a history of brush operations in its flags (flags.simplefog.levelHistory.<levelId>, or
//   flags.simplefog.history on a canvas with no Level). Each event (a stroke, a shape, an API reveal) is one
//   batch of operations under its own key in `batches`; Undo deletes the newest. Saves older than that keep
//   theirs in an `events` array, with a `pointer` counting those in force. canvas.simplefog.activeHistory()
//   reads both, oldest first: the helpers below count and read events through it.
// - The layer replays that history into a mask texture the size of the canvas. White is fog, black is
//   revealed; the fog colour sprite is masked by it. maskAt reads the mask's red channel at canvas points.

import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const FOUNDRY_URL = (process.env.FOUNDRY_URL ?? "").replace(/\/$/, "");
if (!FOUNDRY_URL) {
	console.error("FOUNDRY_URL is required: the Foundry server to probe, e.g. FOUNDRY_URL=http://<host>:30000");
	process.exit(2);
}
export const MODULE_ID = "simplefog";
/** Foundry's minimum supported resolution; below it, it logs a console error. */
export const VIEWPORT = { width: 1600, height: 1000 };
export const TIME_SCALE = Math.max(1, Number(process.env.MB_TIME_SCALE) || 1);
export const SHOTS = process.env.MB_SHOTS ?? path.resolve("tools/dev/out");
/** In the name of everything a probe creates. */
export const PROBE_TAG = "[simplefog-probe]";
/** The mask's red channel: 255 where there is fog, 0 where it is revealed. */
export const FOG = 255;
export const CLEAR = 0;

export const scaled = (ms) => Math.round(ms * TIME_SCALE);

/**
 * One probe's checks and summary line.
 *
 *   const p = probe("dev:setup")
 *   p.check(cond, "what was expected", "what was seen instead")
 *   await p.finish()   // runs the cleanups, prints the summary, closes the browser, exits
 */
export function probe(label, { watchdogMs = 300000 } = {}) {
	let passed = 0;
	let total = 0;
	const errors = [];
	const warnings = [];
	let browser = null;
	const pages = [];
	const cleanups = [];

	const check = (cond, what, seen) => {
		total++;
		if (cond) {
			passed++;
			console.log(`  ok    ${what}`);
		} else {
			console.log(`  FAIL  ${what}${seen === undefined ? "" : ` (saw: ${typeof seen === "string" ? seen : JSON.stringify(seen)})`}`);
		}
		return Boolean(cond);
	};

	const summary = () => {
		const good = passed === total && total > 0;
		console.log(`\n${good ? "PASS" : "FAIL"} ${passed}/${total} checks on ${FOUNDRY_URL} (${label})`);
		return good;
	};

	async function runCleanups() {
		while (cleanups.length) {
			const fn = cleanups.pop();
			try {
				await fn();
			} catch(err) {
				console.log(`  note  cleanup: ${String(err?.message ?? err).split("\n")[0]}`);
			}
		}
	}

	// A hang is the worst failure: it costs the run its time and says nothing. Undo what can be undone,
	// close the browser (a parked GM session would disturb the next probe) and exit with what was seen.
	const ms = scaled(watchdogMs);
	const timer = setTimeout(async () => {
		console.log(`  FAIL  ${label} exceeded ${ms}ms: treating as a hang`);
		total++;
		await Promise.race([runCleanups(), new Promise((resolve) => setTimeout(resolve, 5000))]).catch(() => {});
		await Promise.race([browser?.close(), new Promise((resolve) => setTimeout(resolve, 2000))]).catch(() => {});
		summary();
		process.exit(1);
	}, ms);
	timer.unref();

	async function newPage(pageErrors = errors, contextOptions = {}) {
		browser ??= await chromium.launch();
		const page = await (await browser.newContext({ viewport: VIEWPORT, ...contextOptions })).newPage();
		await page.addInitScript(armCompatibility, `/modules/${MODULE_ID}/`);
		watchPage(page, pageErrors, warnings);
		pages.push(page);
		return page;
	}

	return {
		check,
		errors,
		warnings,
		/** Something to undo however the probe ends; run last-registered first. */
		cleanup: (fn) => cleanups.push(fn),
		/**
		 * A browser page joined to the world as the Gamemaster, watched for errors. `context` goes to the
		 * page's browser context: { hasTouch: true } is a touch screen, the way Chrome on Android runs.
		 */
		async gmPage({ context } = {}) {
			const page = await newPage(errors, context);
			await joinAs(page);
			return page;
		},
		/**
		 * Another page, in its own browser context (its own session), joined as the named user. Its console
		 * errors go to `errorsOut` when given (a probe that checks them itself), else to the probe's own list.
		 */
		async pageAs(name, { errorsOut, context } = {}) {
			const page = await newPage(errorsOut ?? errors, context);
			await joinAs(page, name);
			// Log this user out before anything deletes it. A probe's temporary user is deleted by a cleanup
			// registered before this page opened, and cleanups run last-first, so this runs ahead of it: close
			// the page, then wait until another page sees the user go inactive. Foundry 14.371's server keeps a
			// user deleted while connected in its active-user list until it restarts, and every /join after that
			// throws (seen 2026-11-27 in another module's probes).
			cleanups.push(async () => {
				await page.context().close().catch(() => {});
				const other = pages.find((pg) => pg !== page && !pg.isClosed());
				if (!other) return;
				const gone = await until(other, (n) => game.users.getName(n)?.active !== true, name, { timeout: 15000 }).catch(() => true);
				if (!gone) console.log(`  note  cleanup: ${name} still shows as active after its page closed`);
			});
			return page;
		},
		/** A screenshot into SHOTS, named for the probe; never fails the probe. */
		async shot(page, name) {
			try {
				fs.mkdirSync(SHOTS, { recursive: true });
				const file = path.join(SHOTS, `${label.replace(/[^a-z0-9-]+/gi, "_")}-${name}.png`);
				await page.screenshot({ path: file });
				console.log(`  note  screenshot ${file}`);
			} catch(err) {
				console.log(`  note  no screenshot: ${String(err?.message ?? err).split("\n")[0]}`);
			}
		},
		/** Record a thrown error as a failed check, with a screenshot of every page. */
		async threw(err) {
			const lines = String(err?.message ?? err).split("\n");
			check(false, `the probe ran to the end without throwing: ${err?.name ?? "Error"}: ${lines[0]}`);
			// Playwright's call log (what it waited for, what was in the way) follows the first line
			for (const l of lines.slice(1, 12)) if (l.trim()) console.log(`        ${l.trim()}`);
			for (const [i, page] of pages.entries()) if (!page.isClosed()) await this.shot(page, `threw-${i}`);
		},
		async finish() {
			clearTimeout(timer);
			await runCleanups();
			if (errors.length) {
				console.log("\nconsole errors:");
				for (const e of errors.slice(0, 10)) console.log(`  ${e}`);
			}
			check(errors.length === 0, "no console errors, page errors or missing module files", `${errors.length}, listed above`);
			await browser?.close().catch(() => {});
			process.exit(summary() ? 0 : 1);
		}
	};
}

/**
 * Console errors, page errors and any of this module's files that 404, minus what headless Chromium
 * and core always raise; warnings are kept apart (a probe checks the ones it cares about).
 */
export function watchPage(page, errors = [], warnings = []) {
	const ignore = [
		/requires a screen resolution/i,
		/hardware acceleration/i,
		// A race inside core's notification UI (it re-queries its own card after an animation).
		/Cannot set properties of null \(setting 'hidden'\)[\s\S]*#postNotification/
	];
	const keep = (t) => !ignore.some((re) => re.test(t));
	page.on("console", (m) => {
		const where = m.location()?.url ? ` [${m.location().url.replace(FOUNDRY_URL, "")}]` : "";
		if (m.type() === "error" && keep(m.text())) errors.push(`${m.text()}${where}`);
		else if (m.type() === "warning") warnings.push(`${m.text()}${where}`);
	});
	page.on("pageerror", (e) => {
		const frames = String(e.stack ?? "").split("\n").slice(1, 5).map((s) => s.trim()).join(" <- ");
		const t = `pageerror: ${e.message}${frames ? `\n    at ${frames}` : ""}`;
		if (keep(t)) errors.push(t);
	});
	page.on("response", (r) => {
		if (r.status() === 404 && r.url().includes(`/modules/${MODULE_ID}/`)) errors.push(`404 ${r.url().replace(FOUNDRY_URL, "")}`);
	});
	return { errors, warnings };
}

/**
 * Run in every probe page before Foundry loads (page.addInitScript): Foundry's compatibility warnings
 * whose message or stack names this module's folder are logged as errors, not warnings, so any
 * deprecated API this module calls fails the probe that reached it (the finish check counts console
 * errors). What is deprecated now is what a later major version (15) removes. Foundry 14's
 * logCompatibilityWarning reads CONFIG.compatibility on every call: mode ERROR logs through logger.error,
 * and includePatterns is a filter tested against the message and the stack, so core's, the system's and
 * other packages' compatibility warnings are not logged at all in a probe page (no probe counts them).
 */
export function armCompatibility(folder) {
	const pattern = new RegExp(folder.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"));
	const arm = () => {
		const c = globalThis.CONFIG?.compatibility;
		const modes = globalThis.CONST?.COMPATIBILITY_MODES;
		if (!c || !modes) return false;
		c.mode = modes.ERROR;
		if (!c.includePatterns.some((r) => String(r) === String(pattern))) c.includePatterns.push(pattern);
		return true;
	};
	// Until the world is ready, in case anything sets CONFIG.compatibility again while it loads.
	const timer = setInterval(() => {
		if (arm() && globalThis.game?.ready) clearInterval(timer);
	}, 5);
}

/**
 * Join as the Gamemaster (the role-4 user), or as the user named, whichever join form this build
 * draws: a typed `username` on 14.367 and 14.368, a `userId` dropdown from 14.369 (which disables a
 * user already in the world: that is waited out, since a parked session would skew the probe).
 */
export async function joinAs(page, name = null) {
	await page.goto(`${FOUNDRY_URL}/join`, { waitUntil: "networkidle", timeout: scaled(60000) });
	const deadline = Date.now() + scaled(20000);
	for (;;) {
		await page.waitForSelector("select[name=\"userid\" i] option[value]:not([value=\"\"]), input[name=\"username\"]",
			{ state: "attached", timeout: scaled(30000) });
		const r = await page.evaluate((name) => {
			const raw = globalThis.game?.users;
			const users = raw?.contents ?? (Array.isArray(raw) ? raw : []);
			const user = name ? users.find((u) => u.name === name) : users.find((u) => u.role === 4);
			if (!user) return { picked: null };
			const id = user.id ?? user._id;
			const select = document.querySelector("select[name=\"userid\" i]");
			if (select) {
				const opt = [...select.options].find((o) => o.value === id);
				if (!opt) return { picked: null };
				if (opt.disabled || user.active === true) return { busy: user.name };
				select.value = id;
				select.dispatchEvent(new Event("change", { bubbles: true }));
				return { picked: user.name };
			}
			const field = document.querySelector("input[name=\"username\"]");
			if (!field) return { picked: null };
			if (user.active === true) return { busy: user.name };
			field.value = user.name;
			field.dispatchEvent(new Event("input", { bubbles: true }));
			field.dispatchEvent(new Event("change", { bubbles: true }));
			return { picked: user.name };
		}, name);
		if (r.picked) break;
		if (!r.busy) throw new Error(`join: the world has no ${name ? `user "${name}"` : "Gamemaster user"} to join as`);
		if (Date.now() > deadline) throw new Error(`join: "${r.busy}" already holds a session in this world (a parked tab or an orphaned probe browser)`);
		await page.waitForTimeout(2000);
		await page.goto(`${FOUNDRY_URL}/join`, { waitUntil: "networkidle", timeout: scaled(60000) });
	}
	await page.locator("button[type=\"submit\"][name=\"join\"], form#join-game button[type=\"submit\"]").first().click({ timeout: scaled(15000) });
	await waitReady(page, "after the join");
}

/**
 * Wait for game.ready and, when there is a Scene to show (the one this user views, else the active
 * one), a drawn canvas; on a timeout, say what the page showed instead.
 */
export async function waitReady(page, when) {
	try {
		await page.waitForFunction(() => globalThis.game?.ready === true && (!game.scenes.current || canvas.ready === true), null, { timeout: scaled(90000) });
	} catch(err) {
		const shown = await page.evaluate(() => `${location.pathname}: ${document.title}: ${document.body?.innerText?.replace(/\s+/g, " ").slice(0, 300)}`).catch(() => "?");
		throw new Error(`the world never became ready ${when}; the page showed ${shown}`, { cause: err });
	}
	await dismissChrome(page);
}

export async function reload(page) {
	await page.reload({ waitUntil: "networkidle", timeout: scaled(60000) });
	await waitReady(page, "after a reload");
}

/** Tours, notifications and framed windows (the host system's welcome) cover the canvas; clear them. */
export async function dismissChrome(page) {
	await page.evaluate(async () => {
		try {
			for (const t of globalThis.game?.tours?.contents ?? []) if (t.status === "in-progress") t.exit();
		} catch{ /* no tours */ }
		document.querySelectorAll(".tour-overlay, .tour.active").forEach((e) => e.remove());
		try {
			globalThis.ui?.notifications?.clear?.();
		} catch{ /* pre-ready */ }
		document.querySelectorAll("#notifications > li").forEach((e) => e.remove());
		for (const app of [...(globalThis.foundry?.applications?.instances?.values() ?? [])]) {
			if (app.hasFrame && app.rendered) await app.close({ animate: false }).catch(() => {});
		}
	}).catch(() => {});
}

/** Poll in the page until fn(arg) returns a truthy value, or give up and return it falsy. */
export async function until(page, fn, arg, { timeout = 15000, every = 150 } = {}) {
	const end = Date.now() + scaled(timeout);
	let v;
	do {
		v = await page.evaluate(fn, arg);
		if (v) return v;
		await page.waitForTimeout(every);
	} while (Date.now() < end);
	return v;
}

/** Delete every Scene and User a probe made (PROBE_TAG in its name). Returns how many went. */
export async function sweep(page) {
	return page.evaluate(async (tag) => {
		let n = 0;
		for (const coll of [game.scenes, game.users]) {
			const ids = coll.filter((d) => d.name?.includes(tag) && !(coll === game.users && d.id === game.user.id)).map((d) => d.id);
			if (ids.length) {
				await coll.documentClass.deleteDocuments(ids);
				n += ids.length;
			}
		}
		return n;
	}, PROBE_TAG);
}

/**
 * Make this probe's own Scene (gridless by default, 2000 x 1500, no padding unless asked, players may observe
 * it), view it, and delete it when the probe ends. Never activated: a world's active Scene is not a probe's.
 */
export async function probeScene(p, page, name, { grid = { type: 0 }, width = 2000, height = 1500, padding = 0, flags = {} } = {}) {
	const id = await page.evaluate(async ({ name, grid, width, height, padding, flags }) => {
		const scene = await foundry.documents.Scene.create({
			name, width, height, padding, grid, flags, navigation: false, ownership: { default: 2 }
		});
		return scene.id;
	}, { name: `${PROBE_TAG} ${name}`, grid, width, height, padding, flags });
	p.cleanup(() => page.evaluate(async (id) => {
		await game.scenes.get(id)?.delete();
	}, id));
	await viewScene(page, id);
	return id;
}

export async function viewScene(page, sceneId) {
	await page.evaluate(async (sceneId) => {
		const scene = game.scenes.get(sceneId);
		if (scene && canvas.scene?.id !== sceneId) await scene.view();
	}, sceneId);
	const ok = await until(page, (sceneId) => canvas.ready && canvas.scene?.id === sceneId, sceneId, { timeout: 60000 });
	if (!ok) throw new Error(`the Scene ${sceneId} never came onto the canvas`);
	await page.waitForTimeout(scaled(600));
	await dismissChrome(page);
}

/** Refuse to touch the canvas unless a probe's own Scene is on it. */
export async function onProbeScene(page) {
	const name = await page.evaluate(() => canvas.scene?.name ?? null);
	if (!name?.startsWith(PROBE_TAG)) throw new Error(`refusing to draw: the canvas shows "${name}", not a probe's Scene`);
}

/** Open Simple Fog's scene control (the layer comes active with it), and pick a tool when one is named. */
export async function fogControl(page, tool = null) {
	await page.evaluate(({ tool }) => ui.controls.activate(tool ? { control: "simplefog", tool } : { control: "simplefog" }), { tool });
	await page.waitForTimeout(scaled(400));
	const r = await page.evaluate(() => ({ active: canvas.activeLayer?.options?.name ?? null, tool: canvas.simplefog?.activeTool ?? null }));
	if (r.active !== "simplefog") throw new Error(`Simple Fog's control did not activate its layer (active layer: ${r.active})`);
	if (tool && r.tool !== tool) throw new Error(`Simple Fog's ${tool} tool did not take (active tool: ${r.tool})`);
}

/** Click one of the scene controls' tool buttons (a toggle or a button tool) the way a user does. */
export async function clickTool(page, name) {
	await page.locator(`#scene-controls [data-tool="${name}"]`).first().click({ timeout: scaled(10000) });
	await page.waitForTimeout(scaled(400));
}

/** Pan the view (scale 1) so a canvas point is on screen, and hand back where it is. */
export async function screenAt(page, point) {
	await page.evaluate((p) => canvas.pan({ x: p.x, y: p.y, scale: 1 }), point);
	await page.waitForTimeout(scaled(250));
	return page.evaluate((p) => canvas.clientCoordinatesFromCanvas(p), point);
}

export async function clickAt(page, point, { button = "left", clicks = 1 } = {}) {
	await onProbeScene(page);
	const c = await screenAt(page, point);
	await page.mouse.move(c.x - 6, c.y - 6);
	await page.mouse.move(c.x, c.y, { steps: 3 });
	await page.waitForTimeout(80);
	for (let i = 0; i < clicks; i++) {
		await page.mouse.down({ button });
		await page.waitForTimeout(clicks > 1 ? 30 : 60);
		await page.mouse.up({ button });
		if (i < clicks - 1) await page.waitForTimeout(60);
	}
	await page.waitForTimeout(scaled(300));
}

/** Drag through canvas points, in small steps so core sees one move a frame. All points must fit on screen. */
export async function dragThrough(page, points, { button = "left" } = {}) {
	await onProbeScene(page);
	const middle = { x: points.reduce((s, p) => s + p.x, 0) / points.length, y: points.reduce((s, p) => s + p.y, 0) / points.length };
	await screenAt(page, middle);
	const screen = await page.evaluate((list) => list.map((p) => canvas.clientCoordinatesFromCanvas(p)), points);
	await page.mouse.move(screen[0].x, screen[0].y, { steps: 3 });
	await page.waitForTimeout(120);
	await page.mouse.down({ button });
	for (const point of screen.slice(1)) {
		await page.mouse.move(point.x, point.y, { steps: 12 });
		await page.waitForTimeout(140);
	}
	await page.waitForTimeout(120);
	await page.mouse.up({ button });
	await page.waitForTimeout(scaled(600));
}

/**
 * Touch input the way a tablet's browser gets it, through Chrome DevTools' Input.dispatchTouchEvent: the
 * browser turns it into pointer events of pointerType "touch", with no pointer move ahead of the
 * pointerdown (a finger does not hover). The page's context needs { hasTouch: true }.
 */
async function touch(page, type, point) {
	page.__cdp ??= await page.context().newCDPSession(page);
	await page.__cdp.send("Input.dispatchTouchEvent", {
		type, touchPoints: type === "touchEnd" ? [] : [{ x: Math.round(point.x), y: Math.round(point.y), id: 1 }]
	});
}

/** A finger's tap at a canvas point. */
export async function tapAt(page, point) {
	await onProbeScene(page);
	const c = await screenAt(page, point);
	await touch(page, "touchStart", c);
	await page.waitForTimeout(60);
	await touch(page, "touchEnd");
	await page.waitForTimeout(scaled(300));
}

/** A finger dragged through canvas points, in small steps. All points must fit on screen. */
export async function touchThrough(page, points) {
	await onProbeScene(page);
	const middle = { x: points.reduce((s, p) => s + p.x, 0) / points.length, y: points.reduce((s, p) => s + p.y, 0) / points.length };
	await screenAt(page, middle);
	const screen = await page.evaluate((list) => list.map((p) => canvas.clientCoordinatesFromCanvas(p)), points);
	await touch(page, "touchStart", screen[0]);
	await page.waitForTimeout(80);
	let last = screen[0];
	for (const point of screen.slice(1)) {
		for (let i = 1; i <= 12; i++) {
			await touch(page, "touchMove", { x: last.x + ((point.x - last.x) * i / 12), y: last.y + ((point.y - last.y) * i / 12) });
			await page.waitForTimeout(16);
		}
		last = point;
		await page.waitForTimeout(100);
	}
	await touch(page, "touchEnd");
	await page.waitForTimeout(scaled(600));
}

/**
 * The colour on screen at a canvas point, [r, g, b]: a 1x1 screenshot, so it is what the user is shown
 * after everything is composited (the map, lighting, Simple Fog's layer). Does not pan.
 */
export async function screenPixel(page, point) {
	const c = await page.evaluate((p) => canvas.clientCoordinatesFromCanvas(p), point);
	const png = await page.screenshot({ clip: { x: Math.round(c.x), y: Math.round(c.y), width: 1, height: 1 } });
	return pngFirstPixel(png);
}

/**
 * The first pixel of a PNG, [r, g, b]. The first pixel of the first row has nothing above or to the left, so
 * every PNG row filter leaves it as stored: no unfiltering is needed. 8-bit RGB or RGBA (what Chromium writes).
 */
export function pngFirstPixel(buf) {
	let off = 8;
	let colorType = null;
	const idat = [];
	while (off < buf.length) {
		const len = buf.readUInt32BE(off);
		const type = buf.toString("ascii", off + 4, off + 8);
		const data = buf.subarray(off + 8, off + 8 + len);
		if (type === "IHDR") {
			if (data[8] !== 8) throw new Error(`a ${data[8]}-bit PNG: expected 8-bit`);
			colorType = data[9];
		} else if (type === "IDAT") idat.push(data);
		else if (type === "IEND") break;
		off += 12 + len;
	}
	if (colorType !== 2 && colorType !== 6) throw new Error(`PNG colour type ${colorType}: expected RGB or RGBA`);
	const raw = zlib.inflateSync(Buffer.concat(idat));
	return [raw[1], raw[2], raw[3]];
}

/** The canvas point at a fraction of the Scene's rectangle: at(0.5, 0.5) is its centre. */
export const at = (page, fx, fy) => page.evaluate(({ fx, fy }) => {
	const r = canvas.dimensions.sceneRect;
	return { x: Math.round(r.x + (r.width * fx)), y: Math.round(r.y + (r.height * fy)) };
}, { fx, fy });

/**
 * What the layer and the Scene hold: the fog switched on (flag and layer), which history key is in use,
 * how many events are in force (`events`, and `pointer` the same count) and how many are stored at all
 * (`stored`: in force or undone but kept), how many the layer has drawn (`localPointer`), and the shape codes
 * and fills of the newest event.
 */
export const fogState = (page) => page.evaluate(() => {
	const L = canvas.simplefog;
	const key = L.getHistoryKey();
	const record = canvas.scene.getFlag("simplefog", key);
	const batches = L.activeHistory();
	const last = batches.at(-1)?.ops ?? [];
	return {
		flagVisible: canvas.scene.getFlag("simplefog", "visible") ?? null,
		layerVisible: L.visible,
		key,
		events: batches.length,
		pointer: batches.length,
		stored: (record?.events?.length ?? 0) + Object.keys(record?.batches ?? {}).length,
		localPointer: L.pointer,
		buffer: L.historyBuffer.length,
		lastShapes: [...new Set(last.map((op) => op.shape))],
		lastFills: [...new Set(last.map((op) => String(op.fill)))],
		lastOps: last.length
	};
});

/**
 * The mask's red channel at canvas points (FOG 255 where fogged, CLEAR 0 where revealed), read back from
 * the GPU. Returns null when the layer has no mask texture.
 */
export const maskAt = (page, points) => page.evaluate((pts) => {
	const tex = canvas.simplefog?.maskTexture;
	if (!tex || tex.destroyed) return null;
	return pts.map((p) => {
		const px = canvas.app.renderer.extract.pixels(tex, new PIXI.Rectangle(Math.round(p.x), Math.round(p.y), 1, 1));
		return px[0];
	});
}, points);

/** Wait until the Scene's saved history has `n` events in force, all saved; returns the state. */
export async function untilEvents(page, n, { timeout = 15000 } = {}) {
	await until(page, (n) => {
		const L = canvas.simplefog;
		return L.activeHistory().length === n && L.historyBuffer.length === 0 && !L.lock;
	}, n, { timeout });
	return fogState(page);
}

/** The newest event's operations, as saved (none when the history is empty). */
export const lastEventOps = (page) => page.evaluate(() => canvas.simplefog.activeHistory().at(-1)?.ops ?? []);
