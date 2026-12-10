import SimplefogLayer from "./layers/SimplefogLayer.js";
import { controlToken, registerSettings } from "./settings.js";

Hooks.once("init", async () => {
	registerSettings();
	CONFIG.Canvas.layers.simplefog = { group: "interface", layerClass: SimplefogLayer };

	const isActiveControl = () => ui.controls.control.name === "simplefog";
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
			const layer = isActiveControl() ? "tokens" : "simplefog";
			canvas[layer]?.activate();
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
	if (!canvas.ready) return;
	canvas.simplefog.zIndex = game.settings.get("simplefog", "zIndex");
	canvas.simplefog.updatePerception();
});

Hooks.on("preCreateScene", (doc, options, userId) => {
	if (game.settings.get("simplefog", "autoEnableSceneFog") && !foundry.utils.hasProperty(doc, "flags.simplefog.visible")) {
		doc.updateSource({ "flags.simplefog.visible": true });
	}
});

Hooks.on("canvasInit", () => {
	const overlayFile = canvas.simplefog.getSetting("fogImageOverlayFilePath");
	if (overlayFile) {
		canvas.loadTexturesOptions.additionalSources.push(overlayFile);
	}
});
