import SimplefogLayer from "./layers/SimplefogLayer.js";
import { createAPI } from "./api.js";
import { controlToken, registerSettings } from "./settings.js";

Hooks.once("init", async () => {
	registerSettings();
	game.modules.get("simplefog").api = createAPI();
	CONFIG.Canvas.layers.simplefog = { group: "interface", layerClass: SimplefogLayer };

	const isActiveControl = () => ui.controls.control.name === "simplefog";
	const { SHIFT } = foundry.helpers.interaction.KeyboardManager.MODIFIER_KEYS;
	game.keybindings.register("simplefog", "swap", {
		name: "Swap to Simple Fog's Controls",
		hint: "Toggles between the Token and Simple Fog layers.",
		editable: [
			{
				key: "KeyS",
				modifiers: ["Control"]
			}
		],
		onDown: () => {
			const layer = isActiveControl() ? "tokens" : "simplefog";
			canvas[layer].activate();
			return true;
		},
		restricted: true,
		precedence: CONST.KEYBINDING_PRECEDENCE.PRIORITY
	});
	game.keybindings.register("simplefog", "opacity", {
		name: "Toggle Opacity",
		hint: "Toggles the Brush Opacity's bar between Reveal/Hide. Only works while editing Simple Fog's layer.",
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
		name: "Reduce Brush Size",
		hint: "Only works while the Brush is selected.",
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
		name: "Increase Brush Size",
		hint: "Only works while the Brush is selected.",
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
		name: "Draw Square/Circle Shape (Hold)",
		hint: "Forces the width and height of the Rectangle and Ellipse tools to be the same.",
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
		name: "Pass Through Open Doors (Hold)",
		hint: "Room Tool's drawing passes through open doors.",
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
	if (!canvas.ready) return;
	canvas.simplefog.zIndex = game.settings.get("simplefog", "zIndex");
	canvas.simplefog.updatePerception();
});

// preCreate runs only on the client creating the Scene, so the flag goes in with the creation itself.
// (createScene runs on every connected client, and a player's setFlag there is refused by the server.)
Hooks.on("preCreateScene", (doc) => {
	if (game.settings.get("simplefog", "autoEnableSceneFog")) {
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
	game.modules.get("simplefog").api.revealDoorSides({ wall }).catch((err) => {
		// A door on another Level, or a canvas between Levels, is not this client's to reveal.
		if (!["INVALID_WALL", "NOT_READY"].includes(err?.code)) console.error("Simple Fog | revealing a door's rooms failed:", err);
	});
});

Hooks.on("canvasInit", () => {
	const overlayFile = canvas.simplefog.getSetting("fogImageOverlayFilePath");
	if (overlayFile) {
		canvas.loadTexturesOptions.additionalSources.push(overlayFile);
	}
});
