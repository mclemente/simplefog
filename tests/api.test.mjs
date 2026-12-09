import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

// Exercise the real API, layer methods, and history writer. Only Foundry's host,
// PIXI renderer, and polygon engine are substituted; geometry needs in-app QA.
let sweeps;
let makePolygon;
globalThis.PIXI = { Graphics: class {}, Sprite: class {} };
globalThis.Hooks = { on() {} };
globalThis.CONST = { EDGE_SENSE_TYPES: { NONE: 0 }, EDGE_DIRECTION_MODES: { BOTH: 0, NORMAL: 1 } };
// Foundry's ForcedDeletion operator: the Scene stub below deletes a key given it
globalThis._del = Object.freeze({ forcedDeletion: true });
let ids = 0;
globalThis.foundry = {
	utils: {
		deepClone: structuredClone,
		randomID: (n = 16) => String(ids++).padStart(n, "x"),
		hasProperty: (object, key) => {
			let target = object;
			for (const part of key.split(".")) {
				if (!target || (typeof target !== "object") || !(part in target)) return false;
				target = target[part];
			}
			return true;
		}
	},
	applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (base) => base }, fields: {} },
	canvas: {
		layers: { InteractionLayer: class {} },
		geometry: {
			ClockwiseSweepPolygon: class {
				static create(origin, config) {
					sweeps.push({ origin, config });
					return { points: makePolygon(origin) };
				}
			}
		}
	}
};

const { createAPI } = await import("../src/module/api.js");
const { historyBatches, onlyHistoryChanged } = await import("../src/module/history.js");
const { default: SimplefogLayer } = await import("../src/module/layers/SimplefogLayer.js");
const { getDoorOrigins } = await import("../src/module/roomGeometry.js");
const { CWSPNoDoors } = await import("../src/module/ClockwiseSweep.js");
let layer;
let scene;
let api;
let writes;
let rendered;
let flags;
let beforeWrite;

function deferred() {
	let resolve;
	const promise = new Promise((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

const isPlainObject = (v) => !!v && (typeof v === "object") && !Array.isArray(v) && (v !== _del);

/** Foundry's update merge, as far as flags go: objects merge key by key, arrays and values replace, _del deletes. */
function merge(target, change) {
	if (!isPlainObject(change)) return structuredClone(change);
	const out = isPlainObject(target) ? { ...target } : {};
	for (const [k, v] of Object.entries(change)) {
		if (v === _del) delete out[k];
		else out[k] = merge(out[k], v);
	}
	return out;
}

/** The batches in force under a flag key, oldest first. */
const batches = (key = "history") => historyBatches(flags.get(key));
const active = (key = "history") => batches(key).length;

function door(c = [50, 20, 50, 80], extras = {}) {
	const wall = { id: "door", documentName: "Wall", isDoor: true, c, levels: new Set(), ...extras };
	scene.walls.set(wall.id, wall);
	return wall;
}

beforeEach(() => {
	sweeps = [];
	writes = [];
	rendered = [];
	flags = new Map([["visible", true]]);
	beforeWrite = undefined;
	makePolygon = ({ x, y }) => [x, y, x + 1, y, x, y + 1];
	globalThis.game = { user: { isGM: true }, settings: { get: () => ({}) } };
	scene = {
		id: "scene", walls: new Map(),
		getFlag: (_scope, key) => flags.get(key),
		async update(data) {
			if (beforeWrite) await beforeWrite();
			const changes = data.flags.simplefog;
			writes.push({ changes });
			for (const [key, value] of Object.entries(changes)) {
				if (value === _del) flags.delete(key);
				else flags.set(key, merge(flags.get(key), value));
			}
			return scene;
		},
		async setFlag(scope, key, value) {
			return scene.update({ flags: { [scope]: { [key]: value } } });
		},
		unsetFlag() {
			throw new Error("Saving history must never delete the existing flag first.");
		}
	};
	layer = new SimplefogLayer();
	layer.maskTexture = {};
	layer.renderHistory = () => rendered.push(true);
	layer.setFill = () => {};
	globalThis.canvas = {
		ready: true, scene, simplefog: layer, level: null,
		dimensions: { sceneRect: {
			x: 0, y: 0, width: 100, height: 100, left: 0, right: 100, top: 0, bottom: 100,
			contains: (x, y) => x >= 0 && x < 100 && y >= 0 && y < 100
		} }
	};
	api = createAPI();
});

test("versioned API reveals from explicit coordinates without touching mouse or brush settings", async () => {
	assert.equal(api.apiVersion, 1);
	assert.ok(Object.isFrozen(api));
	Object.defineProperty(canvas, "mousePosition", { get() {
		throw new Error("Mouse dependency");
	} });
	Object.defineProperty(layer, "brushOpacity", { get() {
		throw new Error("Brush dependency");
	} });
	assert.deepEqual(await api.revealFromPoint({ x: 20, y: 30 }), {
		status: "committed", sceneId: "scene", levelId: null, polygons: 1
	});
	assert.equal(writes.length, 1);
	assert.equal(batches()[0].ops[0].fill, 0);
	assert.equal(sweeps[0].config.passThroughOpenDoors, false);
	assert.equal(sweeps[0].config.radius, null);
	assert.deepEqual(sweeps[0].origin, { x: 20, y: 30 });
	assert.deepEqual(layer.historyBuffer, []);
});

test("Apply Fog paints white for area, point and door and shares single-step Undo", async () => {
	await api.applyArea({ shape: "rectangle", x: 10, y: 20, width: 30, height: 40 });
	await api.applyFromPoint({ x: 20, y: 30 });
	await api.applyDoorSides({ wall: door() });
	assert.equal(writes.length, 3);
	for (const batch of batches()) for (const event of batch.ops) assert.equal(event.fill, 0xffffff);
	assert.equal(active(), 3);
	await layer._onUndoKey();
	assert.equal(active(), 2);
});

test("Apply Fog retains permission, disabled and invalid-geometry guards", async () => {
	const area = { shape: "rectangle", x: 0, y: 0, width: 10, height: 10 };
	flags.set("visible", false);
	assert.equal((await api.applyArea(area)).reason, "disabled");
	flags.set("visible", true);
	await assert.rejects(api.applyArea({ ...area, width: -1 }), { code: "INVALID_INPUT" });
	game.user.isGM = false;
	await assert.rejects(api.applyFromPoint({ x: 20, y: 30 }), { code: "NOT_GM" });
	assert.equal(writes.length, 0);
});

test("WallDocument and canvas Wall inputs both save two polygons as one undo step", async () => {
	const wall = door();
	await api.revealDoorSides({ wall });
	await api.revealDoorSides({ wall: { document: wall } });
	assert.equal(writes.length, 2);
	assert.deepEqual(batches().map((batch) => batch.ops.length), [2, 2]);
	await layer._onUndoKey();
	assert.equal(active(), 1);
	// Undo deletes the batch it takes back: nothing undone is kept
	assert.equal(Object.keys(flags.get("history").batches).length, 1);
});

test("door origins stay on opposite sides for horizontal, vertical, diagonal, and reversed walls", () => {
	for (const coords of [[20, 50, 80, 50], [50, 20, 50, 80], [20, 20, 80, 80], [80, 20, 20, 80]]) {
		const [x0, y0, x1, y1] = coords;
		const origins = getDoorOrigins(coords);
		const sides = origins.map((p) => ((x1 - x0) * (p.y - y0)) - ((y1 - y0) * (p.x - x0)));
		assert.ok(sides[0] * sides[1] < 0);
		assert.deepEqual(getDoorOrigins([x1, y1, x0, y0]), origins.toReversed());
	}
	assert.throws(() => getDoorOrigins([2, 2, 2, 2]), /non-zero/);
});

test("the scene-edge door omits the outside origin without moving it into a different room", async () => {
	const answer = await api.revealDoorSides({ wall: door([0, 20, 0, 80]) });
	assert.equal(answer.polygons, 1);
	assert.deepEqual(sweeps.map((s) => s.origin), [{ x: 2, y: 50 }]);
});

test("outside point and empty polygons produce no history writes", async () => {
	assert.equal((await api.revealFromPoint({ x: -10, y: 20 })).reason, "empty");
	makePolygon = () => [];
	assert.equal((await api.revealFromPoint({ x: 10, y: 20 })).reason, "empty");
	assert.equal(writes.length, 0);
});

test("open doors are boundaries by default and can be explicitly passed through", async () => {
	const sweep = new CWSPNoDoors();
	const edge = {
		type: "wall", object: { isOpen: true }, sight: 0, priority: 1, orientPoint: () => 1, direction: 0
	};
	const edgeTypes = { wall: { mode: 1, priority: 0 } };
	sweep.config = { type: "sight", boundaryShapes: [], passThroughOpenDoors: false };
	assert.equal(sweep._testEdgeInclusion(edge, edgeTypes), true);
	sweep.config.passThroughOpenDoors = true;
	assert.equal(sweep._testEdgeInclusion(edge, edgeTypes), false);
	edge.object.isOpen = false;
	assert.equal(sweep._testEdgeInclusion(edge, edgeTypes), false);
	edge.sight = 1;
	assert.equal(sweep._testEdgeInclusion(edge, edgeTypes), true);
	await api.revealFromPoint({ x: 20, y: 20, passThroughOpenDoors: true });
	assert.equal(sweeps[0].config.passThroughOpenDoors, true);
});

test("manual Room Tool keeps its drag origin, radius, and Shift behaviour", () => {
	layer.roomExpand = false;
	layer.polygonOrigin = { x: 10, y: 10 };
	layer._getRoomVertices({ x: 40, y: 30 }, { shiftKey: true });
	assert.deepEqual(sweeps[0].origin, { x: 10, y: 10 });
	assert.equal(sweeps[0].config.radius, 30);
	assert.equal(sweeps[0].config.passThroughOpenDoors, true);
	layer.roomExpand = true;
	canvas.mousePosition = { x: 25, y: 35 };
	layer._getRoomVertices(canvas.mousePosition, {});
	assert.deepEqual(sweeps[1].origin, canvas.mousePosition);
	assert.equal(sweeps[1].config.radius, null);
	assert.equal(sweeps[1].config.passThroughOpenDoors, false);
});

test("disabled fog is skipped without enabling it", async () => {
	flags.set("visible", false);
	assert.equal((await api.revealFromPoint({ x: 20, y: 20 })).reason, "disabled");
	assert.equal(writes.length, 0);
});

test("manual operations, buffered drawing, and saves in progress stay separate", async () => {
	for (const [key, value] of [["op", "polygon"], ["lock", true], ["historyBuffer", [{}]]]) {
		const previous = layer[key];
		layer[key] = value;
		assert.equal((await api.revealFromPoint({ x: 20, y: 20 })).reason, "busy", key);
		layer[key] = previous;
	}
	assert.equal(writes.length, 0);
});

test("rapid API calls wait their turn and preserve both history entries", async () => {
	const saving = deferred();
	const entered = deferred();
	beforeWrite = async () => {
		entered.resolve(); await saving.promise;
	};
	const first = api.revealFromPoint({ x: 10, y: 20 });
	const second = api.revealFromPoint({ x: 30, y: 40 });
	await entered.promise;
	assert.equal(sweeps.length, 1);
	assert.equal(layer.lock, true);
	saving.resolve();
	assert.equal((await first).status, "committed");
	assert.equal((await second).status, "committed");
	assert.equal(active(), 2);
	assert.equal(layer.lock, false);
});

test("a failed save preserves existing history and releases the queue for the next call", async () => {
	const existing = { events: [[{ existing: true }]], pointer: 1 };
	flags.set("history", existing);
	beforeWrite = () => {
		throw new Error("Connection lost");
	};
	await assert.rejects(api.revealFromPoint({ x: 20, y: 20 }), { code: "SAVE_FAILED" });
	assert.deepEqual(existing, { events: [[{ existing: true }]], pointer: 1 });
	assert.equal(flags.get("history"), existing);
	assert.equal(layer.lock, false);
	assert.equal(rendered.length, 0);
	beforeWrite = undefined;
	await api.revealFromPoint({ x: 30, y: 30 });
	assert.equal(active(), 2);
	// The older record's batch stays as it was; the new one is keyed after it
	assert.deepEqual(flags.get("history").events, [[{ existing: true }]]);
});

test("cancelled document writes reject instead of claiming a saved reveal", async () => {
	scene.update = async () => undefined;
	await assert.rejects(api.revealFromPoint({ x: 20, y: 20 }), { code: "SAVE_FAILED" });
	assert.equal(layer.lock, false);
});

test("a new reveal after Undo replaces only the abandoned future history", async () => {
	flags.set("history", { events: [[{ old: true }], [{ abandoned: true }]], pointer: 1 });
	await api.revealFromPoint({ x: 20, y: 20 });
	assert.equal(active(), 2);
	assert.deepEqual(batches()[0].ops, [{ old: true }]);
	assert.equal(batches()[1].ops[0].fill, 0);
});

test("queued calls are cancelled when the viewed scene changes", async () => {
	const pending = api.revealFromPoint({ x: 20, y: 20 });
	canvas.scene = { id: "other" };
	assert.equal((await pending).reason, "context-changed");
	assert.equal(writes.length, 0);
});

test("level changes, including switching away and back, cancel queued calls", async () => {
	const pending = api.revealFromPoint({ x: 20, y: 20 });
	canvas.level = { id: "upstairs" };
	await layer._onCanvasLevelChange("upstairs");
	canvas.level = null;
	await layer._onCanvasLevelChange(null);
	assert.equal((await pending).reason, "context-changed");
	assert.equal(writes.length, 0);
});

test("an in-flight save finishes on its captured scene without drawing onto the new scene", async () => {
	const saving = deferred();
	const entered = deferred();
	beforeWrite = async () => {
		entered.resolve(); await saving.promise;
	};
	const pending = api.revealFromPoint({ x: 20, y: 20 });
	await entered.promise;
	canvas.scene = { id: "other" };
	saving.resolve();
	assert.equal((await pending).sceneId, "scene");
	assert.equal(writes.length, 1);
	assert.equal(rendered.length, 0);
});

test("native level history is used without modifying another level", async () => {
	canvas.level = { id: "upstairs" };
	layer._activeLevelId = "upstairs";
	flags.set("levelHistory.downstairs", { events: [], pointer: 0 });
	const answer = await api.revealDoorSides({ wall: door(undefined, { levels: new Set(["upstairs"]) }) });
	assert.equal(answer.levelId, "upstairs");
	assert.deepEqual(Object.keys(writes[0].changes), ["levelHistory.upstairs"]);
	assert.equal(flags.get("levelHistory.downstairs").pointer, 0);
	assert.equal(sweeps[0].config.level, canvas.level);
});

test("invalid options, non-doors, foreign walls, other levels, and zero-length doors reject", async () => {
	for (const options of [null, [], { x: NaN, y: 0 }, { x: 0, y: Infinity }, { x: "10", y: 10 },
		{ x: 10, y: 10, passThroughOpenDoors: "false" }]) {
		await assert.rejects(api.revealFromPoint(options), { code: "INVALID_INPUT" });
	}
	const wall = door();
	for (const input of [{ ...wall }, "door", undefined, door(undefined, { isDoor: false }),
		door([0, 0, 0, 0]), door(undefined, { levels: new Set(["upstairs"]) })]) {
		await assert.rejects(api.revealDoorSides({ wall: input }), { code: "INVALID_WALL" });
	}
	assert.equal(writes.length, 0);
});

test("queued door requests revalidate after deletion", async () => {
	const wall = door();
	const pending = api.revealDoorSides({ wall });
	scene.walls.delete(wall.id);
	await assert.rejects(pending, { code: "INVALID_WALL" });
});

test("permission and readiness checks happen before writing and again after waiting", async () => {
	game.user.isGM = false;
	await assert.rejects(api.revealFromPoint({ x: 20, y: 20 }), { code: "NOT_GM" });
	game.user.isGM = true;
	canvas.ready = false;
	await assert.rejects(api.revealFromPoint({ x: 20, y: 20 }), { code: "NOT_READY" });
	canvas.ready = true;
	const pending = api.revealFromPoint({ x: 20, y: 20 });
	game.user.isGM = false;
	await assert.rejects(pending, { code: "NOT_GM" });
	assert.equal(writes.length, 0);
});

test("manual commits release their lock after failure and keep what was drawn", async () => {
	layer.historyBuffer.push({ manual: true });
	beforeWrite = () => {
		throw new Error("Connection lost");
	};
	await assert.rejects(layer.commitHistory());
	assert.equal(layer.lock, false);
	assert.equal(layer.historyBuffer.length, 1);
	beforeWrite = undefined;
	await layer.commitHistory();
	assert.equal(layer.historyBuffer.length, 0);
});

test("manual drawing, Undo, reset, and blank cannot interleave with an API save", async () => {
	const saving = deferred();
	const entered = deferred();
	beforeWrite = async () => {
		entered.resolve(); await saving.promise;
	};
	const pending = api.revealDoorSides({ wall: door() });
	await entered.promise;
	Object.defineProperty(canvas, "mousePosition", { get() {
		throw new Error("Drawing should be blocked");
	} });
	layer._onClickLeft({});
	layer._onClickLeft2({});
	assert.equal(await layer._onUndoKey(), false);
	await layer.resetMask();
	await layer.blankMask();
	saving.resolve();
	await pending;
	assert.equal(writes.length, 1);
});

test("reset, blank, and Undo block API writes while saving, and unlock on failure", async () => {
	flags.set("history", { events: [[{ old: true }]], pointer: 1 });
	for (const operation of ["resetMask", "blankMask", "_onUndoKey"]) {
		const saving = deferred();
		const entered = deferred();
		beforeWrite = async () => {
			entered.resolve(); await saving.promise; throw new Error("Offline");
		};
		const pending = layer[operation]();
		await entered.promise;
		assert.equal((await api.revealFromPoint({ x: 20, y: 20 })).reason, "busy");
		saving.resolve();
		await assert.rejects(pending);
		assert.equal(layer.lock, false);
	}
});

test("a failed reset preserves the local mask as well as the saved history", async () => {
	let filled = false;
	layer.setFill = () => {
		filled = true;
	};
	beforeWrite = () => {
		throw new Error("Offline");
	};
	await assert.rejects(layer.resetMask());
	assert.equal(filled, false);
});

test("late manual history completions cannot redraw on a new scene", async () => {
	for (const operation of ["resetMask", "blankMask", "_onUndoKey", "commitHistory"]) {
		canvas.scene = scene;
		flags.set("history", { events: [[{ a: 1 }], [{ b: 2 }]], pointer: 2 });
		if (operation === "commitHistory") layer.historyBuffer.push({ manual: true });
		const saving = deferred();
		const entered = deferred();
		beforeWrite = async () => {
			entered.resolve(); await saving.promise;
		};
		const pending = layer[operation]();
		await entered.promise;
		canvas.scene = { id: "new-scene" };
		saving.resolve();
		await pending;
		assert.equal(rendered.length, 0, operation);
	}
});

test("explicit areas bypass sight geometry and share the existing single-step Undo history", async () => {
	assert.deepEqual(await api.revealArea({ shape: "rectangle", x: 10, y: 20, width: 30, height: 40 }), {
		status: "committed", sceneId: "scene", levelId: null, polygons: 1
	});
	assert.deepEqual(batches()[0].ops[0].vertices, [10, 20, 40, 20, 40, 60, 10, 60]);
	const vertices = [10, 10, 80, 10, 30, 30, 80, 80, 10, 80];
	const pending = api.revealArea({ shape: "polygon", vertices }); vertices[0] = 999;
	await pending;
	assert.equal(batches()[1].ops[0].vertices[0], 10);
	assert.equal(sweeps.length, 0); assert.equal(active(), 2);
	await layer._onUndoKey(); assert.equal(active(), 1);
});

test("area validation rejects degenerate, non-finite, intersecting and oversized shapes without writes", async () => {
	for (const area of [null, {}, { shape: "rectangle", x: 0, y: 0, width: -1, height: 2 },
		{ shape: "polygon", vertices: [0, 0, 10, 10, 0, 10, 10, 0] },
		{ shape: "polygon", vertices: [0, 0, 1, 1, 2, 2] },
		{ shape: "polygon", vertices: [0, 0, Infinity, 0, 0, 10] },
		{ shape: "polygon", vertices: Array(516).fill(1) }]) {
		await assert.rejects(api.revealArea(area), { code: "INVALID_INPUT" });
	}
	assert.equal(writes.length, 0);
	await api.revealArea({ shape: "polygon", vertices: [0, 0, 0, 10, 10, 10, 10, 0, 0, 0] });
	assert.equal(writes.length, 1);
});

test("area reveals retain disabled, busy, permission and queued-context guards", async () => {
	const area = { shape: "rectangle", x: 0, y: 0, width: 10, height: 10 };
	flags.set("visible", false); assert.equal((await api.revealArea(area)).reason, "disabled");
	flags.set("visible", true); layer.lock = true; assert.equal((await api.revealArea(area)).reason, "busy");
	layer.lock = false;
	const pending = api.revealArea(area); canvas.scene = { id: "other" };
	assert.equal((await pending).reason, "context-changed"); canvas.scene = scene;
	game.user.isGM = false; await assert.rejects(api.revealArea(area), { code: "NOT_GM" });
	assert.equal(writes.length, 0);
});

test("a new batch is saved alone, under its own key, after the batches already saved", async () => {
	flags.set("history", { events: [[{ old: true }]], pointer: 1 });
	await api.revealFromPoint({ x: 20, y: 20 });
	await api.revealFromPoint({ x: 30, y: 30 });
	// Each write carries one batch and nothing of what was saved before
	for (const w of writes) {
		assert.deepEqual(Object.keys(w.changes.history), ["batches"]);
		assert.equal(Object.keys(w.changes.history.batches).length, 1);
	}
	assert.deepEqual(batches().map((b) => b.id.startsWith("e") ? b.id : "key"), ["e0", "key", "key"]);
	const keys = batches().slice(1).map((b) => b.id);
	assert.deepEqual(keys, keys.toSorted());
});

test("two clients saving from the same state both keep their batches", async () => {
	const { appendHistory } = await import("../src/module/history.js");
	// Both read the history before either write lands
	const stale = flags.get("history");
	scene.getFlag = (_scope, key) => (key === "history" ? stale : flags.get(key));
	await appendHistory(scene, "history", [{ first: true }]);
	await appendHistory(scene, "history", [{ second: true }]);
	scene.getFlag = (_scope, key) => flags.get(key);
	assert.equal(active(), 2);
	assert.deepEqual(batches().flatMap((b) => b.ops).map((op) => Object.keys(op)[0]).toSorted(), ["first", "second"]);
});

test("Undo steps an older record's pointer back once its keyed batches are gone", async () => {
	flags.set("history", { events: [[{ a: 1 }], [{ b: 2 }]], pointer: 2 });
	await api.revealFromPoint({ x: 20, y: 20 });
	await layer._onUndoKey();
	assert.deepEqual(flags.get("history").batches, {});
	assert.equal(active(), 2);
	await layer._onUndoKey();
	assert.equal(flags.get("history").pointer, 1);
	assert.deepEqual(batches().map((b) => b.ops), [[{ a: 1 }]]);
});

test("reset empties the history and Blank leaves one batch, in one write each", async () => {
	flags.set("history", { events: [[{ a: 1 }]], pointer: 1, batches: { b000000001x: [{ b: 2 }] } });
	await layer.resetMask();
	assert.equal(active(), 0);
	assert.equal(flags.get("history").batches, undefined);
	await layer.blankMask();
	assert.equal(writes.length, 2);
	assert.equal(active(), 1);
	assert.equal(batches()[0].ops[0].shape, layer.BRUSH_TYPES.BOX);
});

test("a level with no history of its own reads the pre-Levels record, and its first change moves it", async () => {
	scene.initialLevel = { id: "ground" };
	canvas.level = { id: "ground" };
	layer._activeLevelId = "ground";
	flags.set("history", { events: [[{ old: 1 }], [{ undone: 2 }]], pointer: 1 });
	assert.deepEqual(layer.activeHistory().map((b) => b.ops), [[{ old: 1 }]]);
	// Another level does not inherit it
	layer._activeLevelId = "upper";
	assert.equal(layer.activeHistory().length, 0);
	layer._activeLevelId = "ground";
	await api.revealFromPoint({ x: 20, y: 20 });
	assert.equal(flags.has("history"), false);
	assert.deepEqual(batches("levelHistory.ground").map((b) => b.ops[0]).slice(0, 1), [{ old: 1 }]);
	assert.equal(active("levelHistory.ground"), 2);
	assert.equal(writes.length, 1);
});

test("a change to another level's history, or only to history, does not draw the canvas again", () => {
	let draws = 0;
	canvas.draw = () => draws++;
	canvas.level = { id: "mine" };
	layer._activeLevelId = "mine";
	game.user.id = "me";
	const changed = (simplefog) => ({ flags: { simplefog } });
	layer._updateScene(scene, changed({ levelHistory: { other: { batches: { k: [] } } } }), {}, "other-gm");
	assert.equal(draws, 0);
	assert.equal(rendered.length, 0);
	layer._updateScene(scene, changed({ levelHistory: { mine: { batches: { k: [] } } } }), {}, "other-gm");
	assert.equal(draws, 0);
	assert.equal(rendered.length, 1);
	layer._updateScene(scene, changed({ visible: false }), {}, "other-gm");
	assert.equal(draws, 1);
	// Your own change of a setting is drawn by whoever made it, not by the hook
	layer._updateScene(scene, changed({ visible: true }), {}, "me");
	assert.equal(draws, 1);
	assert.equal(onlyHistoryChanged({ history: _del, levelHistory: {} }), true);
	assert.equal(onlyHistoryChanged({ levelHistory: {}, gmColorAlpha: 50 }), false);
});

/** A pointer event at a canvas point, as the layer reads it. */
const at = (x, y, extras = {}) => ({ button: 0, getLocalPosition: () => ({ x, y }), ...extras });

function brushLayer() {
	layer.activeTool = "brush";
	layer.brushSize = 20;
	layer.ellipsePreview = {};
	layer.renderBrush = (data) => layer.historyBuffer.push(data);
}

test("a brush stroke saves a dab where it starts, one per step along the way and one where it ends", async () => {
	brushLayer();
	layer._onClickLeft(at(10, 10));
	assert.equal(layer.historyBuffer.length, 1);
	// Moves shorter than a step (half the brush size) wait
	layer._pointerMove(at(14, 10));
	layer._pointerMove(at(18, 10));
	assert.equal(layer.historyBuffer.length, 1);
	// 40 px is four steps of 10
	layer._pointerMove(at(50, 10));
	assert.deepEqual(layer.historyBuffer.map((op) => op.x), [10, 20, 30, 40, 50]);
	await layer._pointerUp(at(55, 10));
	assert.equal(active(), 1);
	assert.deepEqual(batches()[0].ops.map((op) => op.x), [10, 20, 30, 40, 50, 55]);
	assert.equal(layer.op, false);
});

test("a second click within core's double-click time is a click like any other for the brush", () => {
	brushLayer();
	assert.doesNotThrow(() => layer._onClickLeft2(at(30, 30)));
	assert.equal(layer.op, true);
	assert.equal(layer.historyBuffer.length, 1);
});

test("a stroke released off the map ends with the drop core reports, and only once", async () => {
	brushLayer();
	layer._onClickLeft(at(10, 10));
	layer._pointerMove(at(50, 10));
	// Released over the sidebar: no pointerup reaches the layer
	await layer._onDragLeftDrop(at(500, 10));
	assert.equal(layer.op, false);
	assert.equal(writes.length, 1);
	assert.equal(layer.historyBuffer.length, 0);
	await layer._onDragLeftDrop(at(500, 10));
	await layer._pointerUp(at(500, 10));
	assert.equal(writes.length, 1);
	// Moving over the map again paints nothing
	layer._pointerMove(at(60, 60));
	assert.equal(layer.historyBuffer.length, 0);
});

test("an operation is saved to the Scene it began on, whatever the canvas shows when it ends", async () => {
	brushLayer();
	layer._onClickLeft(at(10, 10));
	const other = { ...scene, id: "other", update: () => assert.fail("saved to the wrong Scene") };
	canvas.scene = other;
	await layer._pointerUp(at(10, 10));
	assert.equal(writes.length, 1);
	assert.equal(active(), 1);
});
