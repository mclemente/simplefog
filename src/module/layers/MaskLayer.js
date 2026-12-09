/* MaskLayer extends CanvasLayer
 *
 * Creates an interactive layer which has an alpha channel mask
 * that can be rendered to and history for syncing between players
 * and replaying the mask / undo etc.
 */

import BrushPreview from "./BrushPreview.js";
import FogColorLayer from "./FogColorLayer.js";
import { appendHistory } from "../history.js";

export default class MaskLayer extends foundry.canvas.layers.InteractionLayer {
	constructor() {
		super();
		this.lock = false;
		this.historyBuffer = [];
		this.pointer = 0;
		this.gridLayout = {};
		this.dragStart = { x: 0, y: 0 };
		this.BRUSH_TYPES = {
			ELLIPSE: 0,
			BOX: 1,
			ROUNDED_RECT: 2,
			POLYGON: 3,
		};

		// Throttled partial sync state
		this._partialSyncTimer = null;
		this._partialSyncInterval = 150;
		this._partialSyncActive = false;
		this._activeLevelId = null;
		this._historyContextVersion = 0;
		this.settings = game.settings.get("simplefog", "config");
	}

	getHistoryKey() {
		const levelId = this._activeLevelId ?? canvas.level?.id ?? null;
		return levelId ? `levelHistory.${levelId}` : "history";
	}

	_getHistoryContext() {
		return {
			scene: canvas.scene, historyKey: this.getHistoryKey(),
			texture: this.maskTexture, version: this._historyContextVersion
		};
	}

	_isHistoryContextCurrent(context) {
		return canvas.scene === context.scene && this.maskTexture === context.texture
			&& this._historyContextVersion === context.version;
	}

	static get layerOptions() {
		return foundry.utils.mergeObject(super.layerOptions, {
			baseClass: MaskLayer,
			zIndex: game.settings.get("simplefog", "zIndex"),
		});
	}

	/**
	 * @returns {PIXI.Rectangle}
	 */
	get dimensions() {
		return game.user.isGM ? canvas.dimensions.sceneRect : canvas.dimensions.rect;
	}

	/* -------------------------------------------- */
	/*  Getters and setters for layer props         */
	/* -------------------------------------------- */

	/**
	 * @returns {PIXI.RenderTexture}
	 */
	static getMaskTexture() {
		// PIXI.RenderTexture requires the whole canvas' size, not just the scene's rectangle
		const { width, height } = canvas.dimensions;
		const pixels = width * height;
		let resolution = 1.0;
		if (pixels > 16000 ** 2) resolution = 0.25;
		else if (pixels > 8000 ** 2) resolution = 0.5;

		// Create the mask elements
		return PIXI.RenderTexture.create({ width, height, resolution });
	}

	/**
   * Gets and sets various layer wide properties
   * Some properties have different values depending on if user is a GM or player
   */

	getSetting(name) {
		return canvas.scene.getFlag("simplefog", name) ?? this.settings[name];
	}

	/**
	 * How opaque the fog colour is drawn for a user: fully for a player; at the GM opacity for a Gamemaster;
	 * for an Assistant GM, at the Assistant GM opacity when one is set, else at the GM opacity.
	 * (User#isGM is true for both: it is hasRole(ASSISTANT).)
	 * @param {User} [user]
	 * @returns {number}  0 to 1
	 */
	fogColorAlpha(user = game.user) {
		if (!user.isGM) return 1;
		const assistant = user.role === CONST.USER_ROLES.ASSISTANT ? this.getSetting("assistantColorAlpha") : null;
		return (Number.isFinite(assistant) ? assistant : this.getSetting("gmColorAlpha")) / 100;
	}

	async setSetting(name, value) {
		return await canvas.scene.setFlag("simplefog", name, value);
	}

	async setUserSetting(name, value) {
		return await game.user.setFlag("simplefog", name, value);
	}

	/**
   * Renders the history stack to the mask
   * @param history {Array}       A collection of history events
   * @param start {Number}        The position in the history stack to begin rendering from
   * @param start {Number}        The position in the history stack to stop rendering
   * @param fade {Number}         Fade the events in over this many ms, when they follow on from what is drawn
   */
	renderStack({
		history = canvas.scene.getFlag("simplefog", this.getHistoryKey()),
		start = this.pointer,
		stop = canvas.scene.getFlag("simplefog", `${this.getHistoryKey()}.pointer`),
		isInit = false,
		fade = 0
	}) {
		if (!history || !Array.isArray(history.events)) history = { events: [], pointer: 0 };
		// If history is blank, do nothing
		if (history === undefined && !isInit) {
			this.visible = game.settings.get("simplefog", "autoEnableSceneFog");
			return;
		}
		// If history is zero, reset scene fog
		if (history.events.length === 0) this.resetMask(false);
		if (start === undefined) start = 0;
		if (stop === undefined) stop = history.events.length;
		// If pointer preceeds the stop, reset and start from 0
		if (stop <= this.pointer) {
			this.resetMask(false);
			start = 0;
		}

		// Render all ops starting from pointer: faded in when asked and they follow on from what is drawn
		// (an undo or a reset redraws from the start, at once)
		if (fade > 0 && start === this.pointer && stop > start) {
			this.fadeIn(history.events.slice(start, stop).flat(), fade);
		} else {
			for (let i = start; i < stop; i += 1) {
				for (let j = 0; j < history.events[i].length; j += 1) {
					this.renderBrush(history.events[i][j], false);
				}
			}
		}
		// Update local pointer
		this.pointer = stop;
		// Prevent calling update when no lights loaded
		if (!canvas.sight?.light?.los?.geometry) return;
		// Update sight layer
		this.updatePerception();
	}

	updatePerception() {
		canvas.perception.update({
			refreshLighting: true,
			refreshVision: true,
			refreshOcclusion: true
		});
	}

	/**
   * Add buffered history stack to scene flag and clear buffer
   */
	async commitHistory() {
		// Do nothing if no history to be committed, otherwise get history
		if (this.historyBuffer.length === 0) return;
		if (this.lock) return;
		this.lock = true;
		const count = this.historyBuffer.length;
		const context = this._getHistoryContext();
		const buffer = this.historyBuffer;
		try {
			const history = await appendHistory(context.scene, context.historyKey, buffer);
			if (this._isHistoryContextCurrent(context)) this.pointer = history.pointer;
			buffer.splice(0, count);
		} finally {
			this.lock = false;
		}
	}

	/** Save an API batch independently of the manual drawing buffer. */
	async commitHistoryBatch(events, { scene, historyKey }, isCurrent) {
		if (this.lock) throw new Error("Simple Fog history is busy.");
		this.lock = true;
		try {
			const history = await appendHistory(scene, historyKey, events);
			if (isCurrent()) {
				// The scene update hook may already have rendered this batch on the GM.
				if (this.pointer !== history.pointer) this.renderStack({ history, stop: history.pointer });
				this.updatePerception();
			}
		} finally {
			this.lock = false;
		}
	}

	/**
   * Resets the mask of the layer
   * @param save {Boolean} If true, also resets the layer history
   */
	async resetMask(save = true) {
		if (!save) {
			this.setFill();
			return;
		}
		if (this.lock) return;
		this.lock = true;
		const context = this._getHistoryContext();
		try {
			await context.scene.setFlag("simplefog", context.historyKey, { events: [], pointer: 0 });
			if (this._isHistoryContextCurrent(context)) {
				this.setFill();
				this.pointer = 0;
			}
		} finally {
			this.lock = false;
		}
	}

	/**
   * Resets the mask of the layer
   * @param save {Boolean} If true, also resets the layer history
   */
	async blankMask() {
		if (this.lock) return;
		this.lock = true;
		const context = this._getHistoryContext();
		try {
			const { x, y, width, height } = this.dimensions;
			const history = {
				events: [[{ shape: this.BRUSH_TYPES.BOX, fill: 0x000000, x, y, width, height }]],
				pointer: 1
			};
			await context.scene.setFlag("simplefog", context.historyKey, history);
			if (this._isHistoryContextCurrent(context)) this.renderStack({ history, start: 0, stop: 1 });
		} finally {
			this.lock = false;
		}
	}

	async _onUndoKey() {
		if (this.lock || this.historyBuffer.length || this.op) return false;
		this.lock = true;
		const context = this._getHistoryContext();
		try {
			const history = foundry.utils.deepClone(context.scene.getFlag("simplefog", context.historyKey)
				?? { events: [], pointer: 0 });
			history.pointer = Math.max(0, this.pointer - 1);
			await context.scene.setFlag("simplefog", context.historyKey, history);
			if (this._isHistoryContextCurrent(context)) this.pointer = history.pointer;
			return true;
		} finally {
			this.lock = false;
		}
	}

	/* -------------------------------------------- */
	/*  Shapes, sprites and PIXI objs               */
	/* -------------------------------------------- */

	/**
   * Gets a brush using the given parameters, renders it to mask and saves the event to history
   * @param data {Object}       A collection of brush parameters
   * @param save {Boolean}      If true, will add the operation to the history buffer
   */
	renderBrush(data, save = true) {
		const brush = new BrushPreview(data);
		this.composite(brush);
		brush.destroy();
		if (save) this.historyBuffer.push(data);
	}

	/**
   * Renders the given brush to the layer mask
   * @param data {Object}       PIXI Object to be used as brush
   */
	composite(brush) {
		// Anything drawn straight onto the mask lands on what the fades end at
		this.finishFades();
		const opt = {
			renderTexture: this.maskTexture,
			clear: false,
			transform: null,
			skipUpdateTransform: false
		};
		canvas.app.renderer.render(brush, opt);
	}

	/* -------------------------------------------- */
	/*  Fading fog changes in                       */
	/* -------------------------------------------- */

	/**
	 * Fog changes fading in, oldest first: each is a texture holding only that change's brush operations
	 * (drawn opaque on transparent), when it began and how long it takes. #fadeBase is the mask as it was
	 * before the oldest. Every frame the mask is rebuilt as the base with each change laid over it at its own
	 * progress, so a pixel goes in a straight line from its old value to its new one, and when a change ends
	 * the mask holds exactly what drawing its operations at once would have made.
	 */
	#fades = [];

	#fadeBase = null;

	#onFadeTick = () => this.#fadeTick();

	/** True while fog changes are fading in. */
	get fading() {
		return this.#fades.length > 0;
	}

	#maskSizedTexture() {
		const { width, height } = canvas.dimensions;
		return PIXI.RenderTexture.create({ width, height, resolution: this.maskTexture.baseTexture.resolution });
	}

	#renderInto(texture, displayObject, clear = false) {
		const opt = { renderTexture: texture, clear, transform: null, skipUpdateTransform: false };
		canvas.app.renderer.render(displayObject, opt);
	}

	#drawTexture(target, texture, { alpha = 1, clear = false } = {}) {
		const sprite = new PIXI.Sprite(texture);
		sprite.alpha = alpha;
		this.#renderInto(target, sprite, clear);
		sprite.destroy();
	}

	/**
	 * Fade brush operations into the mask over `duration` ms, instead of drawing them at once.
	 * @param {object[]} ops       Brush operations, in order
	 * @param {number} duration    Milliseconds
	 */
	fadeIn(ops, duration) {
		if (!ops.length) return;
		if (!this.#fades.length) {
			this.#fadeBase = this.#maskSizedTexture();
			this.#drawTexture(this.#fadeBase, this.maskTexture, { clear: true });
			canvas.app.ticker.add(this.#onFadeTick);
		}
		const texture = this.#maskSizedTexture();
		const brushes = new PIXI.Container();
		for (const op of ops) brushes.addChild(new BrushPreview(op));
		this.#renderInto(texture, brushes, true);
		brushes.destroy({ children: true });
		this.#fades.push({ texture, start: performance.now(), duration });
		this.#fadeTick();
	}

	/** End every fade now: the mask becomes what they fade to. */
	finishFades() {
		if (!this.#fades.length) return;
		for (const f of this.#fades) f.start = -Infinity;
		this.#fadeTick();
	}

	#fadeTick() {
		const now = performance.now();
		// Changes that have ended go into the base
		while (this.#fades.length && ((now - this.#fades[0].start) >= this.#fades[0].duration)) {
			const done = this.#fades.shift();
			this.#drawTexture(this.#fadeBase, done.texture);
			done.texture.destroy(true);
		}
		this.#drawTexture(this.maskTexture, this.#fadeBase, { clear: true });
		for (const f of this.#fades) {
			const alpha = Math.min(1, Math.max(0, (now - f.start) / f.duration));
			this.#drawTexture(this.maskTexture, f.texture, { alpha });
		}
		if (!this.#fades.length) this.#dropFades();
	}

	/** Forget every fade without drawing anything (the mask is being replaced). */
	#dropFades() {
		canvas.app.ticker.remove(this.#onFadeTick);
		for (const f of this.#fades) f.texture.destroy(true);
		this.#fades = [];
		this.#fadeBase?.destroy(true);
		this.#fadeBase = null;
	}

	/**
	 * A player's fog over the Scene's padding (the margin core adds around the map), drawn whatever the mask holds.
	 * Core shades the padding and outlines the map just outside its edge; a reveal that runs past the map's edge
	 * (a brush, a box) would uncover both, which on a light fog reads as a grey line with a soft shadow. The saved
	 * history is left as it is. A Gamemaster's fog covers only the map, so a GM gets none.
	 * @returns {PIXI.Graphics|null}
	 */
	#drawPaddingFog() {
		if (game.user.isGM) return null;
		const { rect, sceneRect: s } = canvas.dimensions;
		if ((s.width >= rect.width) && (s.height >= rect.height)) return null;
		const fog = new PIXI.Graphics();
		fog.beginFill(0xffffff);
		fog.drawRect(rect.x, rect.y, rect.width, s.y - rect.y);
		fog.drawRect(rect.x, s.bottom, rect.width, rect.bottom - s.bottom);
		fog.drawRect(rect.x, s.y, s.x - rect.x, s.height);
		fog.drawRect(s.right, s.y, rect.right - s.right, s.height);
		fog.endFill();
		fog.tint = this.fogColorLayer.tint;
		fog.alpha = this.fogColorLayer.alpha;
		fog.zIndex = 7000;
		return fog;
	}

	async _tearDown(options) {
		this.#dropFades();
		return super._tearDown(options);
	}

	/**
   * Fills the mask layer with solid white
   */
	setFill() {
		const fill = new PIXI.Graphics();
		fill.beginFill(0xffffff);
		const { x, y, width, height } = this.dimensions;
		fill.drawRect(x, y, width, height);
		fill.endFill();
		this.composite(fill);
		fill.destroy();
	}

	/**
   * Toggles visibility of primary layer
   */
	async toggle() {
		const v = canvas.scene.getFlag("simplefog", "visible") ?? false;
		this.visible = !v;
		await canvas.scene.setFlag("simplefog", "visible", !v);

		// If first time, set autofog to opposite so it doesn't reapply it.
		let history = canvas.scene.getFlag("simplefog", this.getHistoryKey());

		if (history === undefined) {
			await canvas.scene.setFlag("simplefog", "autoFog", !v);
		}
	}

	async _draw() {
		this._historyContextVersion += 1;
		this.#dropFades();
		const imageAlpha = (game.user.isGM
			? this.getSetting("fogImageOverlayGMAlpha")
			: this.getSetting("fogImageOverlayPlayerAlpha")
		) / 100;
		// Check if masklayer is flagged visible
		this.visible = this.getSetting("visible") ?? false;

		// Filters
		this.blur = new PIXI.filters.BlurFilter();
		this.blur.padding = 0;
		this.blur.repeatEdgePixels = true;

		this.maskTexture = MaskLayer.getMaskTexture();
		this.maskSprite = new PIXI.Sprite(this.maskTexture);

		// The layer is the primary sprite to be displayed
		this.fogColorLayer = new FogColorLayer(this.dimensions);
		this.paddingFog = this.#drawPaddingFog();
		this.setFill();

		// Allow zIndex prop to function for items on this layer
		this.sortableChildren = true;

		// Render entire history stack
		this.renderStack({ start: 0, isInit: true });

		// apply image overlay to fog layer after we renderStack to prevent revealing the map
		const fogImageOverlayFilePath = this.getSetting("fogImageOverlayFilePath");
		const texture = fogImageOverlayFilePath ? foundry.canvas.getTexture(fogImageOverlayFilePath) : null;
		this.fogImageOverlayLayer = new PIXI.Sprite(texture);
		const { x, y, width, height } = canvas.dimensions.sceneRect;
		this.fogImageOverlayLayer.position.set(x, y);
		this.fogImageOverlayLayer.width = width;
		this.fogImageOverlayLayer.height = height;
		this.fogImageOverlayLayer.mask = this.maskSprite;
		this.fogImageOverlayLayer.zIndex = this.getSetting("fogImageOverlayZIndex");
		this.fogImageOverlayLayer.alpha = imageAlpha;

		this.addChild(this.fogImageOverlayLayer);
		this.addChild(this.fogColorLayer);
		this.addChild(this.fogColorLayer.mask);
		if (this.paddingFog) this.addChild(this.paddingFog);
	}
}
