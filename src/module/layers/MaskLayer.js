/* MaskLayer extends CanvasLayer
 *
 * Creates an interactive layer which has an alpha channel mask
 * that can be rendered to and history for syncing between players
 * and replaying the mask / undo etc.
 */

import BrushPreview from "./BrushPreview.js";
import FogColorLayer from "./FogColorLayer.js";

export default class MaskLayer extends foundry.canvas.layers.InteractionLayer {
	constructor() {
		super();
		this.lock = false;
		this.dragStart = { x: 0, y: 0 };
		this.BRUSH_TYPES = {
			ELLIPSE: 0,
			BOX: 1,
			ROUNDED_RECT: 2,
			POLYGON: 3,
		};
		this._activeLevelId = null;
		this.settings = game.settings.get("simplefog", "config");
		this.fadeDuration = game.settings.get("simplefog", "fadeDuration");
	}

	#fades = [];

	#fadeBase = null;

	#onFadeTick = () => this.#fadeTick();

	/** Array of brushes not yet applied to the mask.
	 * @type {Object[]}
	 * */
	historyBuffer = [];

	/**
	 * Array of IDs of history batches that the mask.
	 * @type {String[]}
	 * */
	#rendered = [];

	static get layerOptions() {
		return foundry.utils.mergeObject(super.layerOptions, {
			baseClass: MaskLayer,
		});
	}

	/**
	 * @returns {PIXI.Rectangle}
	 */
	get dimensions() {
		return game.user.isGM ? canvas.dimensions.sceneRect : canvas.dimensions.rect;
	}

	get historyKey() {
		const levelId = this._activeLevelId ?? canvas.level?.id ?? null;
		return levelId ? `levelHistory.${levelId}` : "history";
	}

	get isCommitPending() {
		return this.lock || this.historyBuffer.length > 0;
	}

	/** How many history batches the mask holds. */
	get pointer() {
		return this.#rendered.length;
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
		// Both dimensions may not exceed MAX_TEXTURE_SIZE
		resolution = Math.min(resolution, MaskLayer.maxTextureSize() / Math.max(width, height));

		// Create the mask elements
		return PIXI.RenderTexture.create({ width, height, resolution });
	}

	/** The largest texture side this client's GPU supports. */
	static maxTextureSize() {
		const gl = canvas.app?.renderer?.gl;
		const size = gl?.getParameter(gl.MAX_TEXTURE_SIZE);
		return Number.isFinite(size) && (size > 0) ? size : 4096;
	}

	/**
   * Gets and sets various layer wide properties
   * Some properties have different values depending on if user is a GM or player
   */

	getSetting(name) {
		return canvas.scene.getFlag("simplefog", name) ?? this.settings[name];
	}

	async setSetting(name, value) {
		return await canvas.scene.setFlag("simplefog", name, value);
	}

	async setUserSetting(name, value) {
		return await game.user.setFlag("simplefog", name, value);
	}

	/* -------------------------------------------- */
	/*  History							            */
	/* -------------------------------------------- */

	/**
	 * The batches in force in a record, oldest first. Each has an id that names it for as long as it is saved,
	 * so a renderer can tell a record that only grew from one that changed.
	 * @param {object|undefined} record
	 * @returns {{id: string, ops: object[]}[]}
	 */
	_historyBatches(record) {
		if (!record) return [];
		const batches = [];
		const { events, pointer } = record;
		for (let i = 0; i < pointer; i += 1) {
			if (Array.isArray(events[i])) batches.push({ id: `e${i}`, ops: events[i] });
		}
		return batches;
	}

	/**
	 * Renders the history stack to the mask.
	 * @param fadeDuration {Number}        The duration of the fading animation.
	 * @param redraw {Boolean}        Forces a full redraw of the mask.
	*/
	renderStack({ fadeDuration = 0, redraw = false } = {}) {
		const history = canvas.scene?.getFlag("simplefog", this.historyKey);
		if (!this.maskTexture) return;
		const batches = this._historyBatches(history);
		const ids = batches.map((b) => b.id);
		const drawn = this.#rendered;
		const follows = !redraw && (drawn.length <= ids.length) && drawn.every((id, i) => id === ids[i]);
		const ops = batches.slice(follows ? drawn.length : 0).flatMap((b) => b.ops);
		if (!follows) {
			this.#dropFades();
			this.setFill();
			this.drawOps([...ops, ...this.historyBuffer]);
		} else if (ops.length) {
			if (fadeDuration > 0) this.fadeIn(ops, fadeDuration);
			else this.drawOps(ops);
		}
		this.#rendered = ids;
	}

	/**
	 * Draw brush operations into the mask, in order, a chunk per render pass.
	 * @param {object[]} ops
	 */
	drawOps(ops) {
		for (let i = 0; i < ops.length; i += 500) {
			const brushes = new PIXI.Container();
			for (const op of ops.slice(i, i + 500)) brushes.addChild(new BrushPreview(op));
			this.composite(brushes);
			brushes.destroy({ children: true });
		}
	}

	/**
   * Add buffered history stack to scene flag and clear buffer
   */
	async commitHistory() {
		// Do nothing if no history to be committed, otherwise get history
		if (this.lock || this.historyBuffer.length === 0) return;
		this.lock = true;
		const historyKey = this.historyKey;
		const history = canvas.scene.getFlag("simplefog", historyKey) ?? { events: [], pointer: 0 };
		history.events = history.events.slice(0, history.pointer);
		// Push the new history buffer to the scene
		history.events.push(this.historyBuffer);
		history.pointer = history.events.length;
		await canvas.scene.setFlag("simplefog", historyKey, history);
		this.historyBuffer = [];
		this.lock = false;
	}

	/* -------------------------------------------- */
	/*  Mask							            */
	/* -------------------------------------------- */

	/**
   * Resets the mask of the layer
   * @param save {Boolean} If true, also resets the layer history
   */
	async resetMask(save = true) {
		this.setFill();
		if (!save || this.lock) return;
		this.lock = true;
		await canvas.scene.unsetFlag("simplefog", this.historyKey);
		this.#rendered = [];
		this.lock = false;
	}

	/**
   * Resets the mask of the layer
   * @param save {Boolean} If true, also resets the layer history
   */
	async blankMask() {
		if (this.lock) return;
		this.lock = true;
		await this.resetMask();
		this.renderBrush({
			shape: this.BRUSH_TYPES.BOX,
			fill: 0x000000,
			...this.dimensions
		});
		this.commitHistory();
	}

	async _onUndoKey() {
		const historyKey = this.historyKey;
		const history = canvas.scene?.getFlag("simplefog", historyKey);
		if (!history?.pointer || this.isCommitPending || this.op) return false;
		this.lock = true;
		const batches = this._historyBatches(history);
		const previousPointer = batches.length - 1;
		await canvas.scene.update({
			flags: {
				simplefog: {
					[historyKey]: {
						events: history.events.slice(0, previousPointer),
						pointer: previousPointer
					}
				}
			}
		});
		this.lock = false;
		return true;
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
		if (!this.maskTexture) return;
		this.finishFades();
		const opt = {
			renderTexture: this.maskTexture,
			clear: false,
			transform: null,
			skipUpdateTransform: false
		};
		canvas.app.renderer.render(brush, opt);
	}

	async _tearDown(options) {
		this.#dropFades();
		await super._tearDown(options);
		this.maskTexture?.destroy(true);
		this.maskTexture = null;
		this.maskSprite = null;
		this.#rendered = [];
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

	/* -------------------------------------------- */
	/*  Fade							            */
	/* -------------------------------------------- */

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

	/* -------------------------------------------- */
	/*  Drawing							            */
	/* -------------------------------------------- */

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

	/**
   * Toggles visibility of primary layer
   */
	async toggle() {
		const v = canvas.scene.getFlag("simplefog", "visible") ?? false;
		this.visible = !v;
		await canvas.scene.setFlag("simplefog", "visible", !v);
	}

	async _draw() {
		this.#dropFades();
		this.#rendered = [];
		this.zIndex = game.settings.get("simplefog", "zIndex");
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

		// Allow zIndex prop to function for items on this layer
		this.sortableChildren = true;

		// Render entire history stack
		this.renderStack({ redraw: true });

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
