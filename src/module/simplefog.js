import SimplefogLayer from "./layers/SimplefogLayer.js";
import { createAPI } from "./api.js";
import { controlToken, registerSettings } from "./settings.js";

Hooks.once("init", async () => {
	registerSettings();
	game.modules.get("simplefog").api = createAPI();
	CONFIG.Canvas.layers.simplefog = { group: "interface", layerClass: SimplefogLayer };

	const isActiveControl = () => ui.controls.control?.name === "simplefog";
	const { SHIFT } = foundry.helpers.interaction.KeyboardManager.MODIFIER_KEYS;
	game.keybindings.register("simplefog", "swap", {
		name: "SIMPLEFOG.KEYBINDINGS.swap.name",
		hint: "SIMPLEFOG.KEYBINDINGS.swap.hint",
		editable: [
			{
				key: "KeyS",
				modifiers: ["Control"]
			}
		],
		onDown: () => {
			// No Scene viewed, or the canvas switched off: there is no layer to swap to
			if (!canvas.ready || !canvas.simplefog) return false;
			const layer = isActiveControl() ? "tokens" : "simplefog";
			canvas[layer].activate();
			return true;
		},
		restricted: true,
		precedence: CONST.KEYBINDING_PRECEDENCE.PRIORITY
	});
	game.keybindings.register("simplefog", "opacity", {
		name: "SIMPLEFOG.KEYBINDINGS.opacity.name",
		hint: "SIMPLEFOG.KEYBINDINGS.opacity.hint",
		uneditable: [],
		editable: [
			{
				key: "KeyT"
			}
		],
		onDown: () => {
			if (isActiveControl()) {
				canvas.simplefog.toggleEraser(canvas.simplefog.brushOpacity === "0xffffff");
				return true;
			}
		},
		restricted: true,
	});
	game.keybindings.register("simplefog", "brushReduce", {
		name: "SIMPLEFOG.KEYBINDINGS.brushReduce.name",
		hint: "SIMPLEFOG.KEYBINDINGS.brushReduce.hint",
		editable: [
			{
				key: "BracketLeft"
			}
		],
		onDown: (context) => {
			if (isActiveControl() && canvas.simplefog.activeTool === "brush") {
				const size = context.isShift ? 10 : Number(canvas.simplefog.brushSize) * 0.8;
				const brushSize = Math.max(size, 10).toNearest(10, "floor");
				canvas.simplefog.setBrushSize(brushSize);
				return true;
			}
		},
		reservedModifiers: [SHIFT],
		repeat: true,
		restricted: true,
	});
	game.keybindings.register("simplefog", "brushIncrease", {
		name: "SIMPLEFOG.KEYBINDINGS.brushIncrease.name",
		hint: "SIMPLEFOG.KEYBINDINGS.brushIncrease.hint",
		editable: [
			{
				key: "BracketRight"
			}
		],
		onDown: (context) => {
			if (isActiveControl() && canvas.simplefog.activeTool === "brush") {
				const size = context.isShift ? 500 : Number(canvas.simplefog.brushSize) * 1.25;
				const brushSize = Math.min(size, 500).toNearest(10, "ceil");
				canvas.simplefog.setBrushSize(brushSize);
				return true;
			}
		},
		reservedModifiers: [SHIFT],
		repeat: true,
		restricted: true,
	});
	game.keybindings.register("simplefog", "forceShape", {
		name: "SIMPLEFOG.KEYBINDINGS.forceShape.name",
		hint: "SIMPLEFOG.KEYBINDINGS.forceShape.hint",
		uneditable: [
			{
				key: "Shift"
			}
		],
		repeat: true,
		restricted: true,
		precedence: CONST.KEYBINDING_PRECEDENCE.DEFERRED
	});
	game.keybindings.register("simplefog", "passThroughDoors", {
		name: "SIMPLEFOG.KEYBINDINGS.passThroughDoors.name",
		hint: "SIMPLEFOG.KEYBINDINGS.passThroughDoors.hint",
		uneditable: [
			{
				key: "Shift"
			}
		],
		repeat: true,
		restricted: true,
		precedence: CONST.KEYBINDING_PRECEDENCE.DEFERRED
	});
});

Hooks.once("ready", async () => {
	if (game.settings.get("simplefog", "previewPlayerVision") && game.user.isGM) {
		Hooks.on("controlToken", controlToken);
	}
});

// preCreate runs only on the client creating the Scene, so the flag goes in with the creation itself.
// (createScene runs on every connected client, and a player's setFlag there is refused by the server.)
// A Scene that comes with the fog already on or off (a duplicate, an import) keeps it as it is.
Hooks.on("preCreateScene", (doc) => {
	if (game.settings.get("simplefog", "autoEnableSceneFog") && (doc.flags.simplefog?.visible === undefined)) {
		doc.updateSource({ "flags.simplefog.visible": true });
	}
});

// A door opening reveals the room on each side of it, when the world asks for it. The active GM's client does it,
// whoever opened the door, and only on the Scene that client is viewing: the rooms are worked out from the
// canvas's walls, as the Room Tool does (open doors bound them). Nothing happens while the Scene's fog is off.
Hooks.on("updateWall", (wall, changed) => {
	if (changed.ds !== CONST.WALL_DOOR_STATES.OPEN) return;
	if (!game.settings.get("simplefog", "revealOnDoorOpen")) return;
	if (!game.users.activeGM?.isSelf || !canvas.ready || wall.parent !== canvas.scene) return;
	revealDoor(wall);
});

/** How long a door's reveal waits for the GM to finish drawing, and how often it looks. */
const DOOR_RETRY_MS = 250;
const DOOR_RETRY_LIMIT = 240;

/**
 * Reveal the rooms either side of an open door. While the GM's fog layer is busy (a stroke or shape being drawn,
 * a save in flight) the API skips the request, so this tries again until it is idle, for up to a minute, as long
 * as the door is still open and its Scene still viewed.
 * @param {WallDocument} wall
 * @param {number} [attempt]
 */
async function revealDoor(wall, attempt = 0) {
	if ((wall.ds !== CONST.WALL_DOOR_STATES.OPEN) || !game.users.activeGM?.isSelf) return;
	if (!canvas.ready || (wall.parent !== canvas.scene)) return;
	try {
		const result = await game.modules.get("simplefog").api.revealDoorSides({ wall });
		if ((result?.status === "skipped") && (result.reason === "busy") && (attempt < DOOR_RETRY_LIMIT)) {
			setTimeout(() => revealDoor(wall, attempt + 1), DOOR_RETRY_MS);
		}
	} catch(err) {
		// A door on another Level, or a canvas between Levels, is not this client's to reveal.
		if (!["INVALID_WALL", "NOT_READY"].includes(err?.code)) console.error("Simple Fog | revealing a door's rooms failed:", err);
	}
}

Hooks.on("canvasInit", () => {
	const overlayFile = canvas.simplefog?.getSetting("fogImageOverlayFilePath");
	if (overlayFile) {
		canvas.loadTexturesOptions.additionalSources.push(overlayFile);
	}
});
