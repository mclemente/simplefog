import { hexToWeb } from "../helpers.js";
const { HandlebarsApplicationMixin, ApplicationV2 } = foundry.applications.api;

export default class SimplefogConfig extends HandlebarsApplicationMixin(ApplicationV2) {
	/**
	 * @param {Scene} [scene]   The Scene whose fog settings to edit; none for the world's defaults
	 * @param {object} [options]
	 */
	constructor(scene, options = {}) {
		// Each Scene's window, and the world's, is its own: one never takes over another's edits
		super({ ...options, id: SimplefogConfig.idFor(scene) });
		this.scene = scene ?? null;
	}

	/** @param {Scene} [scene] */
	static idFor(scene) {
		return scene ? `simplefog-scene-config-${scene.id}` : "simplefog-world-config";
	}

	/**
	 * Open the window for a Scene (or the world's defaults), or bring forward the one already open.
	 * @param {Scene} [scene]
	 */
	static open(scene) {
		const open = foundry.applications.instances.get(SimplefogConfig.idFor(scene));
		if (open) {
			open.bringToFront();
			return open.render({ force: true });
		}
		return new SimplefogConfig(scene).render({ force: true });
	}

	static DEFAULT_OPTIONS = {
		id: "simplefog-world-config",
		form: {
			handler: SimplefogConfig.handler,
			closeOnSubmit: true,
		},
		position: {
			width: 500,
			height: "auto",
		},
		tag: "form",
		window: {
			icon: "fas fa-cloud",
			title: "SIMPLEFOG.fogConfiguration",
			contentClasses: ["standard-form"],
		},
		options: {
			scrollable: true,
		},
		actions: {
			reset: SimplefogConfig.#reset
		}
	};

	static PARTS = {
		body: {
			template: "modules/simplefog/templates/scene-config.html",
		},
		footer: {
			template: "templates/generic/form-footer.hbs",
		},
	};

	/* -------------------------------------------- */

	/** The window says which Scene it edits. */
	get title() {
		const title = game.i18n.localize(this.options.window.title);
		return this.scene ? `${title}: ${this.scene.name}` : title;
	}

	/** Whether the canvas is showing this window's Scene. */
	get #sceneIsViewed() {
		return !!this.scene && canvas.ready && (canvas.scene === this.scene);
	}

	/* -------------------------------------------- */

	/**
	 * Obtain module metadata and merge it with game settings which track current module visibility
	 * @return {Object}   The data provided to the template when rendering the form
	 */
	async _prepareContext() {
		// The world's window shows the world's defaults; a Scene's shows its own values over them.
		// (canvas.simplefog.getSetting reads the viewed Scene first, which the world's window must not.)
		const world = game.settings.get("simplefog", "config");
		const get = (key) => (this.scene ? this.scene.getFlag("simplefog", key) : undefined) ?? world[key];
		return {
			rootId: this.id,
			fields: game.settings.settings.get("simplefog.config").type.fields,
			gmColorAlpha: Math.round(get("gmColorAlpha")),
			assistantColorAlpha: Number.isFinite(get("assistantColorAlpha")) ? Math.round(get("assistantColorAlpha")) : null,
			gmColorTint: hexToWeb(get("gmColorTint")),
			playerColorTint: hexToWeb(get("playerColorTint")),
			blurEnable: get("blurEnable"),
			fogImageOverlayFilePath: get("fogImageOverlayFilePath"),
			fogImageOverlayGMAlpha: Math.round(get("fogImageOverlayGMAlpha")),
			fogImageOverlayPlayerAlpha: Math.round(get("fogImageOverlayPlayerAlpha")),
			fogImageOverlayZIndex: get("fogImageOverlayZIndex"),
			buttons: [
				{
					type: "submit",
					icon: "fas fa-save",
					label: this.scene ? "SETTINGS.Save" : "SIMPLEFOG.saveAsDef",
				},
				{
					type: "button",
					action: "reset",
					icon: "fas fa-undo",
					label: "SETTINGS.Reset",
				}
			],
		};
	}

	/**
	 * This method is called upon form submission after form data is validated
	 * @param event {Event}       The initial triggering submission event
	 * @param formData {Object}   The object of validated form data with which to update the object
	 * @private
	 */
	static async handler(event, form, formData) {
		const settings = foundry.utils.expandObject(formData.object).simplefog.config;
		if (this.scene) {
			// One update for the whole form: each Scene update redraws the canvas on every other client.
			const defaultSettings = game.settings.get("simplefog", "config");
			const saved = this.scene.flags.simplefog ?? {};
			const flags = {};
			for (const [key, val] of Object.entries(settings)) {
				// A blank (the Assistant GM opacity) is no override: the world's value applies.
				if (val === null) {
					if (key in saved) flags[key] = _del;
					continue;
				}
				const isEqualToDefault = defaultSettings[key] === val || defaultSettings[key]?.css === val;
				if (!isEqualToDefault) flags[key] = val;
				else if (key in saved) flags[key] = _del;
			}
			if (foundry.utils.isEmpty(flags)) return;
			await this.scene.update({ flags: { simplefog: flags } });
			// Every other client draws the canvas again on the update; this one does it here, if it shows the Scene
			if (this.#sceneIsViewed) await canvas.draw();
		} else {
			// The setting's onChange draws every client's canvas again
			await game.settings.set("simplefog", "config", settings);
		}
	}

	static async #reset() {
		if (this.scene) {
			// One update dropping every key this Scene overrides (never its fog state or history).
			const saved = this.scene.flags.simplefog ?? {};
			const flags = {};
			for (const key of Object.keys(game.settings.get("simplefog", "config"))) {
				if (key in saved) flags[key] = _del;
			}
			if (!foundry.utils.isEmpty(flags)) {
				await this.scene.update({ flags: { simplefog: flags } });
				if (this.#sceneIsViewed) await canvas.draw();
			}
		} else {
			await game.settings.set("simplefog", "config", undefined);
		}
		this.render();
	}
}
