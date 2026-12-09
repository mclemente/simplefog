import SimplefogConfig from "./apps/SimplefogConfig.js";

export function registerSettings() {
	const { BooleanField, ColorField, FilePathField, NumberField, SchemaField } = foundry.data.fields;
	// Register global config settings
	game.settings.registerMenu("simplefog", "config", {
		name: "SIMPLEFOG.SETTINGS.config.name",
		label: "SIMPLEFOG.SETTINGS.config.label",
		hint: "SIMPLEFOG.SETTINGS.config.hint",
		icon: "fas fa-cloud",
		type: SimplefogConfig,
		restricted: true,
	});

	game.settings.register("simplefog", "previewPlayerVision", {
		name: "SIMPLEFOG.SETTINGS.previewPlayerVision.name",
		hint: "SIMPLEFOG.SETTINGS.previewPlayerVision.hint",
		scope: "world",
		config: true,
		default: true,
		type: Boolean,
		onChange: (v) => {
			if (game.user.isGM) {
				if (v) Hooks.on("controlToken", controlToken);
				else Hooks.off("controlToken", controlToken);
			}
		}
	});
	game.settings.register("simplefog", "config", {
		scope: "world",
		config: false,
		type: new SchemaField({
			blurEnable: new BooleanField({ initial: true, label: "SIMPLEFOG.blurEnable" }),
			gmColorAlpha: new NumberField({
				required: true,
				nullable: false,
				initial: 60,
				min: 0,
				max: 100,
				step: 1,
				integer: true,
				label: "SIMPLEFOG.gmColorAlpha",
				hint: "SIMPLEFOG.gmColorAlphaHint"
			}),
			// Blank (null): an Assistant GM sees the fog at the GM opacity, as before this setting existed.
			assistantColorAlpha: new NumberField({
				required: false,
				nullable: true,
				initial: null,
				min: 0,
				max: 100,
				step: 1,
				integer: true,
				label: "SIMPLEFOG.assistantColorAlpha",
				hint: "SIMPLEFOG.assistantColorAlphaHint"
			}),
			gmColorTint: new ColorField({ required: true, nullable: false, initial: "#000000", label: "SIMPLEFOG.gmColorTint" }),
			playerColorTint: new ColorField({ required: true, nullable: false, initial: "#000000", label: "SIMPLEFOG.playerColorTint" }),
			fogImageOverlayFilePath: new FilePathField({
				categories: ["IMAGE", "VIDEO"],
				initial: "",
				required: false,
				// No overlay is a blank path: a FilePathField refuses one unless told, and the settings are validated
				// strictly, so without this the world defaults window could not save with no overlay image chosen
				blank: true,
				label: "SIMPLEFOG.fogImageOverlay",
				hint: "SIMPLEFOG.fogImageOverlayNotes",
			}),
			fogImageOverlayGMAlpha: new NumberField({
				required: true,
				nullable: false,
				initial: 60,
				min: 0,
				max: 100,
				step: 1,
				integer: true,
				label: "SIMPLEFOG.fogImageOverlayGMAlpha"
			}),
			fogImageOverlayPlayerAlpha: new NumberField({
				required: true,
				nullable: false,
				initial: 60,
				min: 0,
				max: 100,
				step: 1,
				integer: true,
				label: "SIMPLEFOG.fogImageOverlayPlayerAlpha"
			}),
			fogImageOverlayZIndex: new NumberField({
				required: true,
				nullable: false,
				initial: 6000,
				integer: true,
				choices: {
					4000: "SIMPLEFOG.fogImageOverlayZIndexOptions.4000",
					6000: "SIMPLEFOG.fogImageOverlayZIndexOptions.6000",
				},
				label: "SIMPLEFOG.fogImageOverlayZIndex"
			})
		}),
		onChange: (v) => {
			const layer = canvas.simplefog;
			if (!layer) return;
			layer.settings = v;
			// The fog's colours, opacity, blur and overlay are read as the canvas draws
			if (canvas.ready) canvas.draw();
		}
	});
	// What the brush does, 0 (reveal) to 100 (hide): each GM's own, kept in their browser. The layer sets it.
	game.settings.register("simplefog", "brushOpacity", {
		scope: "client",
		config: false,
		type: new NumberField({
			required: true,
			nullable: false,
			initial: 0,
			min: 0,
			max: 100,
			step: 1,
			integer: true
		})
	});
	game.settings.register("simplefog", "fadeDuration", {
		name: "SIMPLEFOG.SETTINGS.fadeDuration.name",
		hint: "SIMPLEFOG.SETTINGS.fadeDuration.hint",
		scope: "world",
		config: true,
		type: new NumberField({
			required: true,
			nullable: false,
			initial: 0,
			min: 0,
			max: 3000,
			step: 100,
			integer: true
		})
	});
	game.settings.register("simplefog", "revealOnDoorOpen", {
		name: "SIMPLEFOG.SETTINGS.revealOnDoorOpen.name",
		hint: "SIMPLEFOG.SETTINGS.revealOnDoorOpen.hint",
		scope: "world",
		config: true,
		default: false,
		type: Boolean,
	});
	game.settings.register("simplefog", "confirmFogDisable", {
		name: "SIMPLEFOG.SETTINGS.confirmFogDisable.name",
		hint: "SIMPLEFOG.SETTINGS.confirmFogDisable.hint",
		scope: "world",
		config: true,
		default: true,
		type: Boolean,
	});
	game.settings.register("simplefog", "autoEnableSceneFog", {
		name: "SIMPLEFOG.SETTINGS.autoEnableSceneFog.name",
		hint: "SIMPLEFOG.SETTINGS.autoEnableSceneFog.hint",
		scope: "world",
		config: true,
		default: true,
		type: Boolean,
	});
	game.settings.register("simplefog", "zIndex", {
		name: "SIMPLEFOG.SETTINGS.zIndex.name",
		hint: "SIMPLEFOG.SETTINGS.zIndex.hint",
		scope: "world",
		config: true,
		type: new NumberField({
			required: true,
			nullable: false,
			initial: 1120,
			choices: {
				190: "SIMPLEFOG.SETTINGS.zIndex.choices.belowTokens",
				220: "SIMPLEFOG.SETTINGS.zIndex.choices.tokens",
				1020: "SIMPLEFOG.SETTINGS.zIndex.choices.controls",
				1120: "SIMPLEFOG.SETTINGS.zIndex.choices.interface"
			},
			integer: true
		}),
		onChange: () => {
			const layer = canvas.simplefog;
			if (layer) layer.zIndex = layer.getZIndex();
		}
	});
}

export function controlToken(token, active) {
	if (canvas.simplefog?.visible) {
		if (active && token.actor?.hasPlayerOwner) {
			canvas.simplefog.fogColorLayer.alpha = 1;
			canvas.simplefog.fogColorLayer.tint = canvas.simplefog.getSetting("playerColorTint");
			canvas.simplefog.fogImageOverlayLayer.alpha = canvas.simplefog.getSetting("fogImageOverlayPlayerAlpha") / 100;
		} else {
			canvas.simplefog.fogColorLayer.alpha = canvas.simplefog.fogColorAlpha();
			canvas.simplefog.fogColorLayer.tint = canvas.simplefog.getSetting("gmColorTint");
			canvas.simplefog.fogImageOverlayLayer.alpha = canvas.simplefog.getSetting("fogImageOverlayGMAlpha") / 100;
		}
	}
}
