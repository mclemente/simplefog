import SimplefogConfig from "../apps/SimplefogConfig.js";
import SimplefogPalette from "../apps/SimplefogPalette.js";
import { CWSPNoDoors } from "../ClockwiseSweep.js";
import { hexObjsToArr, hexToPercent, percentToHex } from "../helpers.js";
import BrushPreview from "../pixi/BrushPreview.js";
import FogColorLayer from "../pixi/FogColorLayer.js";

export default class SimplefogLayer extends foundry.canvas.layers.InteractionLayer {
	constructor() {
		super();
		this.settings = game.settings.get("simplefog", "config");
		this.fadeDuration = game.settings.get("simplefog", "fadeDuration");

		// Register event listerenrs
		Hooks.on("ready", () => {
			this._registerMouseListeners();
		});

		this.DEFAULTS = {
			handlesize: 20
		};

		// React to changes to current scene
		Hooks.on("updateScene", (scene, changed, data, userId) => {
			// Check if update applies to current viewed scene
			if (!scene._view) return;
			if (foundry.utils.hasProperty(changed, `flags.simplefog.${this.historyKey}`)) {
				const fadeDuration = userId === game.user.id ? 0 : this.fadeDuration;
				this.renderStack({ fadeDuration, redraw: !!data.resetMask });
			} else if (game.user.id !== userId && foundry.utils.hasProperty(changed, "flags.simplefog")) {
				canvas.draw();
			}
			if (game.user.isGM && this.activeTool === "grid" && (changed.grid?.size || changed.grid?.type)) {
				this._initGrid();
				this._pointerMoveGrid(this.#lastPosition);
			}
		});
		Hooks.on("canvasReady", () => {
			this._onCanvasLevelChange(canvas.level?.id ?? null);
		});
		Hooks.on("canvasPan", (_canvas, position) => {
			const levelId = position?.level ?? canvas.level?.id ?? null;
			this._onCanvasLevelChange(levelId);
		});
	}

	// eslint-disable-next-line no-unused-private-class-members
	static #paletteClass = SimplefogPalette;

	async togglePlaceablePalette(toggle) {
		await this.palette?.close({ animate: false });
		const paletteClass = SimplefogPalette;
		if ( !paletteClass || !("togglePalette2" in ui.controls.tools) ) return;
		this.#setPaletteOpen(toggle !== undefined ? !!toggle : this.#paletteOpen);
		if ( !this.#paletteOpen ) return;
		const initialData = ui.controls.tool?.createData ?? {};
		const palette = new paletteClass({ initialData, position: { top: 180, left: 100 } });
		await palette.render({ force: true });
	}

	#setPaletteOpen(paletteOpen) {
		if ( this.#paletteOpen === paletteOpen ) return;
		this.#paletteOpen = paletteOpen;
		for ( const control of Object.values(ui.controls.controls) ) {
			if ( control.tools.togglePalette2 ) control.tools.togglePalette2.active = paletteOpen;
		}
		ui.controls.render();
	}

	_activeLevelId = null;

	BRUSH_TYPES = {
		ELLIPSE: 0,
		BOX: 1,
		ROUNDED_RECT: 2,
		POLYGON: 3,
	};

	brushOpacity = percentToHex(game.settings.get("simplefog", "brushOpacity"));

	dragStart = { x: 0, y: 0 };

	/**
	 * @type {PIXI.GraphicsGeometry[]}
	 */
	historyBuffer = [];

	lock = false;

	/**
	 * Sets if an operation is currently happening.
	 * Has some special cases for features that draw when pointerup event is triggered.
	 * @type {"box"|"ellipse"|"grid"|"polygon"|"room"|null}
	 * */
	op = null;

	/**
	 * The layer's number of processed operations.
	 */
	pointer = 0;

	roomExpand = false;

	static get layerOptions() {
		return foundry.utils.mergeObject(super.layerOptions, {
			baseClass: SimplefogLayer,
			name: "simplefog",
			zIndex: game.settings.get("simplefog", "zIndex"),
		});
	}

	get activeTool() {
		return this.#activeTool;
	}

	set activeTool(tool) {
		this.#activeTool = tool;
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

	get paletteOpen() {
		return this.#paletteOpen;
	}

	#activeTool;

	#brushPrev;

	#fades = [];

	#fadeBase = null;

	#lastPosition;

  	#paletteOpen = false;

	#previewTint = 0xff0000;

	#rightclick;

	#onFadeTick = () => this.#fadeTick();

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
		const gl = canvas.app?.renderer?.gl;
		const size = gl?.getParameter(gl.MAX_TEXTURE_SIZE);
		const maxTextureSize = Number.isFinite(size) && (size > 0) ? size : 4096;

		resolution = Math.min(resolution, maxTextureSize / Math.max(width, height));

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

	async setSetting(name, value) {
		return await canvas.scene.setFlag("simplefog", name, value);
	}

	async setUserSetting(name, value) {
		return await game.user.setFlag("simplefog", name, value);
	}

	/* -------------------------------------------- */

	/** Whether the tools' preview shapes exist: made at the first activation after each canvas draw. */
	get #previewsReady() {
		return !!this.boxPreview && !this.boxPreview.destroyed;
	}

	#makePreviews() {
		this.boxPreview = new BrushPreview({
			shape: this.BRUSH_TYPES.BOX,
			alpha: 0.4,
			visible: false
		});
		this.ellipsePreview = new BrushPreview({
			shape: this.BRUSH_TYPES.ELLIPSE,
			alpha: 0.4,
			visible: false
		});
		this.polygonPreview = new BrushPreview({
			shape: this.BRUSH_TYPES.POLYGON,
			alpha: 0.4,
			visible: false
		});
		this.polygonHandle = new BrushPreview({
			shape: this.BRUSH_TYPES.BOX,
			fill: 0xff6400,
			width: this.DEFAULTS.handlesize * 2,
			height: this.DEFAULTS.handlesize * 2,
			alpha: 0.4,
			visible: false,
			zIndex: 15,
		});
		// Pointer used for Polygon, Box and Ellipse tools
		this.genericPointer = new BrushPreview({
			shape: this.BRUSH_TYPES.ELLIPSE,
			width: this.DEFAULTS.handlesize / 2,
			height: this.DEFAULTS.handlesize / 2,
			alpha: 0.4,
			visible: false,
			zIndex: 15
		});

		this.addChild(this.boxPreview);
		this.addChild(this.ellipsePreview);
		this.addChild(this.polygonPreview);
		this.addChild(this.polygonHandle);
		this.addChild(this.genericPointer);
	}

	_activate() {
		super._activate();
		this.brushSize ??= canvas.grid.size / 2;
		if (!this.#previewsReady) this.#makePreviews();
		canvas.interface.grid.addHighlightLayer("simplefog");
		// For cases when the layer is redrawn
		if (this.activeTool) this.setPreviewTint();
		this.togglePlaceablePalette();
	}

	/** @inheritDoc */
	_deactivate() {
		super._deactivate();
		if (this.isCommitPending) this._endOperation(null, { cancel: true });
		this.clearActiveTool();
		this.palette?.close({ animate: false });
	}

	_changeTool(tool) {
		this.clearActiveTool();
		this.activeTool = tool;
		this.setPreviewTint();
		if (this.activeTool === "brush") {
			this.ellipsePreview.visible = true;
			this._pointerMoveBrush(canvas.mousePosition);
		} else if (this.activeTool === "grid") {
			this._initGrid();
			this._pointerMoveGrid(canvas.mousePosition);
		} else if (this.activeTool === "room") {
			this._pointerMoveRoom(canvas.mousePosition);
			canvas.walls.objects.visible = true;
			canvas.walls.placeables.forEach((l) => l.renderFlags.set({ refreshState: true }));
		}
		this.palette?.render({ force: true });
		ui.controls.render({ reset: true });
	}

	static prepareSceneControls() {
		return {
			name: "simplefog",
			title: "Simple Fog",
			layer: "simplefog",
			icon: "fas fa-cloud",
			order: 100,
			visible: game.user.isGM,
			onChange: (event, active) => {
				if ( active ) canvas.simplefog.activate();
			},
			onToolChange: (event, tool, active) => {
				if ( active ) canvas.simplefog._changeTool(tool.name);
			},
			activeTool: "brush",
			tools: {
				simplefogtoggle: {
					name: "simplefogtoggle",
					icon: "fas fa-eye",
					visible: true,
					order: 0,
					onChange: async (event, active) => {
						if (game.settings.get("simplefog", "confirmFogDisable") && canvas.simplefog.getSetting("visible")) {
							const confirmed = await foundry.applications.api.DialogV2.confirm({
								window: {
									title: game.i18n.localize("SIMPLEFOG.disableFog")
								},
								content: game.i18n.localize("SIMPLEFOG.confirmDisableFog")
							});
							if (!confirmed) return ui.controls.render({ reset: true });
						}
						return canvas.simplefog.toggle();
					},
					title: "SIMPLEFOG.onoff",
					active: canvas.simplefog?.visible,
					toggle: true,
				},
				brush: {
					name: "brush",
					title: "SIMPLEFOG.brushTool",
					icon: "fas fa-paint-brush",
					visible: canvas.simplefog?.visible,
					order: 1
				},
				grid: {
					name: "grid",
					title: "SIMPLEFOG.gridTool",
					icon: "fas fa-grid",
					visible: canvas.grid?.type !== 0 && canvas.simplefog?.visible,
					order: 1
				},
				room: {
					name: "room",
					title: "SIMPLEFOG.roomTool",
					icon: "fas fa-block-brick",
					visible: canvas.simplefog?.visible,
					order: 2
				},
				polygon: {
					name: "polygon",
					title: "SIMPLEFOG.polygonTool",
					icon: "fas fa-draw-polygon",
					visible: canvas.simplefog?.visible,
					order: 2
				},
				box: {
					name: "box",
					title: "SIMPLEFOG.boxTool",
					icon: "fas icon-fa-rectangle",
					visible: canvas.simplefog?.visible,
					order: 2
				},
				ellipse: {
					name: "ellipse",
					title: "SIMPLEFOG.ellipseTool",
					icon: "fas icon-fa-ellipse",
					visible: canvas.simplefog?.visible,
					order: 2
				},
				eraser: {
					name: "eraser",
					title: "SIMPLEFOG.eraser",
					icon: "fas fa-eraser",
					visible: canvas.simplefog?.visible,
					order: 2,
					onChange: (event, active) => canvas.simplefog.toggleEraser(active),
					active: canvas.simplefog?.brushOpacity === "0x000000",
					toggle: true,
				},
				expand: {
					name: "expand",
					title: "SIMPLEFOG.expand",
					icon: "fas fa-up-right-and-down-left-from-center",
					visible: canvas.simplefog?.activeTool === "room",
					order: 2,
					onChange: (event, active) => canvas.simplefog.roomExpand = active,
					active: canvas.simplefog?.roomExpand ?? false,
					toggle: true
				},
				snap: {
					name: "snap",
					title: "CONTROLS.CommonForceSnap",
					icon: "fa-solid fa-plus",
					visible: !canvas.grid?.isGridless && ["box", "ellipse", "polygon"].includes(canvas.simplefog?.activeTool),
					order: 2,
					onChange: (event, toggled) => canvas.forceSnapVertices = toggled,
					active: canvas.forceSnapVertices,
					toggle: true
				},
				togglePalette2: {
					name: "togglePalette2",
					title: "CONTROLS.Palette",
					icon: "fa-solid fa-palette",
					visible: canvas.simplefog?.visible,
					active: !!canvas.simplefog?.paletteOpen,
					toggle: true,
					order: 2,
					onChange: (event, toggled) => canvas.simplefog.togglePlaceablePalette(toggled)
				},
				sceneConfig: {
					name: "sceneConfig",
					title: "SIMPLEFOG.sceneConfig",
					icon: "fas fa-cog",
					visible: canvas.simplefog?.visible,
					order: 2,
					onChange: () => new SimplefogConfig(canvas.scene).render(true),
					button: true
				},
				reset: {
					name: "reset",
					title: "SIMPLEFOG.reset",
					icon: "fas fa-trash",
					visible: canvas.simplefog?.visible,
					order: 2,
					onChange: () => {
						const scene = canvas.scene;
						const onScene = (act) => () => (canvas.scene === scene ? act() : undefined);
						foundry.applications.api.DialogV2.wait({
							window: { title: game.i18n.localize("SIMPLEFOG.reset") },
							content: game.i18n.localize("SIMPLEFOG.confirmReset"),
							buttons: [
								{
									label: "SIMPLEFOG.resetAction",
									action: "reset",
									callback: () => onScene(canvas.simplefog.resetMask()),
									icon: "fas fa-trash",
								},
								{
									label: "SIMPLEFOG.blank",
									action: "blank",
									callback: () => onScene(canvas.simplefog.blankMask()),
									icon: "fas fa-eye",
								},
								{
									label: "COMMON.Cancel",
									action: "cancel",
									icon: "fas fa-times",
									default: true
								}
							]
						});
					},
					button: true
				}
			},
		};
	}

	/**
	 * Toggles visibility of primary layer
	 */
	async toggle() {
		const v = canvas.scene.getFlag("simplefog", "visible") ?? false;
		this.visible = !v;
		await canvas.scene.setFlag("simplefog", "visible", !v);
		if (!this.activeTool) this._changeTool("brush");
		await ui.controls.render({ reset: true });
		if (this.visible) await this.togglePlaceablePalette();
		else this.palette?.close({ animate: false });
	}

	/**
	 * Sets the brush's opacity. 0% reveals fog, 100% hides fog.
	 * @param {number} percent
	 */
	async setBrushOpacity(percent) {
		await game.settings.set("simplefog", "brushOpacity", percent);
		this.brushOpacity = percentToHex(percent);
		this.setPreviewTint();
		await this.palette?.render();
		await ui.controls.render({ reset: true });
	}

	async toggleEraser(active) {
		this.setBrushOpacity(active ? 0 : 100);
	}

	/* -------------------------------------------- */
	/*  Event Listeners and Handlers                */
	/* -------------------------------------------- */

	async _onCanvasLevelChange(newLevelId) {
		if (newLevelId === this._activeLevelId) return;
		if (this.isCommitPending) await this.commitHistory();
		this._activeLevelId = newLevelId;
	}

	/**
   * Adds the mouse listeners to the layer
   */
	_registerMouseListeners() {
		this.addListener("pointerup", this._pointerUp);
		this.addListener("pointermove", this._pointerMove);
	}

	/**
	 * Return the snapped position of the X/Y coords for the Box, Ellipse and Polygon tools.
	 * @param {{x: number, y: number}} p
	 * @param {Event} e
	 * @returns {{x: number, y: number}}
	 */
	getPositions(p, e) {
		if (!canvas.forceSnapVertices || e?.shiftKey) return { x: p.x, y: p.y };
		const { x, y } = canvas.grid.getSnappedPoint({ x: p.x, y: p.y }, { mode: CONST.GRID_SNAPPING_MODES.VERTEX });
		return { x, y };
	}

	/**
	 * The canvas point a pointer event happened at, rounded to whole pixels.
	 * @param {PIXI.FederatedPointerEvent} [e]
	 * @returns {{x: number, y: number}}
	 */
	getMousePosition(e) {
		const p = e?.getLocalPosition?.(canvas.stage) ?? canvas.mousePosition;
		return { x: Math.round(p.x), y: Math.round(p.y) };
	}

	highlightConfig(x, y) {
		return { x, y, color: this.#previewTint, alpha: 0.4 };
	}

	setPreviewTint() {
		const bo = hexToPercent(this.brushOpacity) / 100;
		this.#previewTint = 0xff0000;
		if (bo < 1) this.#previewTint = 0x00ff00;
		this.ellipsePreview.tint = this.#previewTint;
		this.boxPreview.tint = this.#previewTint;
		this.polygonPreview.tint = this.#previewTint;
		this.genericPointer.tint = this.#previewTint;
		if (this.activeTool === "grid" && this.#lastPosition) {
			const { x, y } = this.#lastPosition;
			canvas.interface.grid.clearHighlightLayer("simplefog");
			canvas.interface.grid.highlightPosition("simplefog", this.highlightConfig(x, y));
		}
	}

	/**
   * Sets the active tool & shows preview for brush & grid tools
   * @param {number} Size in pixels
   */
	async setBrushSize(s) {
		this.brushSize = s;
		this.ellipsePreview.width = s * 2;
		this.ellipsePreview.height = s * 2;
		this.palette?.render({ force: true });
	}

	/**
   * Aborts any active drawing tools
   */
	clearActiveTool() {
		canvas.interface.grid.clearHighlightLayer("simplefog");
		// Box preview
		this.boxPreview.visible = false;
		// Ellipse Preview
		this.ellipsePreview.visible = false;
		this.polygonPreview.clear();
		this.polygonPreview.visible = false;
		this.polygonHandle.visible = false;
		this.genericPointer.visible = false;
		this.polygon = [];
		if (this.activeTool === "room") {
			canvas.walls.objects.visible = false;
			canvas.walls.placeables.forEach((l) => l.renderFlags.set({ refreshState: true }));
		}
	}

	_onClickLeft(e) {
		// Don't allow new action if history push still in progress
		if (this.isCommitPending) return;
		const p = this.getMousePosition(e);
		if (!canvas.dimensions.sceneRect.contains(p.x, p.y)) return;
		this.op = this.activeTool;
		// Check active tool
		switch (this.activeTool) {
			case "brush":
				this._pointerDownBrush(p);
				break;
			case "grid":
				this._initGrid();
				break;
			case "box":
				this._pointerDownBox(p, e);
				break;
			case "ellipse":
				this._pointerDownEllipse(p, e);
				break;
			case "polygon":
				this._pointerDownPolygon(p, e);
				break;
			case "room":
				this._pointerDownRoom(p, e);
				break;
			default: // Do nothing
				break;
		}
		// Call _pointermove so single click will still draw brush if mouse does not move
		this._pointerMove(e);
	}

	_onClickLeft2(e) {
		if (this.isCommitPending) return;
		const p = this.getMousePosition(e);
		if (!canvas.dimensions.sceneRect.contains(p.x, p.y)) return;
		switch (this.activeTool) {
			case "polygon":
				this._pointerDown2Polygon(p);
				break;
			default:
				return this._onClickLeft(e);
		}
		this._pointerMove(e);
	}

	_onClickRight(e) {
		if (this.isCommitPending) return;
		switch (this.activeTool) {
			case "polygon":
				// Don't cancel immediately to not conflict with core's right-click hover feature
				this.#rightclick = true;
				break;
			default:
				break;
		}
	}

	/**
	 * A left drag released anywhere, the map or not: over the sidebar or the hotbar the layer hears no pointerup.
	 */
	_onDragLeftDrop(e) {
		return this._endOperation(e);
	}

	/** A left drag cancelled (a right-click while dragging). */
	_onDragLeftCancel(e) {
		return this._endOperation(e, { cancel: true });
	}

	/**
	 * End the operation in progress and commit what was being drawn, unless cancelled.
	 * @param {PIXI.FederatedPointerEvent|null} e
	 * @param {object} [options]
	 * @param {boolean} [options.cancel=false]   Draw nothing more: hide the shape being dragged
	 */
	async _endOperation(e, { cancel = false } = {}) {
		const p = this.getMousePosition(e);
		let redraw = false;
		switch (this.op) {
			case "brush":
			case "grid":
				if (cancel) {
					this.historyBuffer = [];
					redraw = true;
				}
				break;
			case "box":
				if (cancel) this.clearActiveTool();
				else this._pointerUpBox(p, e);
				break;
			case "ellipse":
				if (cancel) this.clearActiveTool();
				else this._pointerUpEllipse(p, e);
				break;
			case "room":
				if (cancel) {
					this.polygonPreview.clear();
					this.polygonPreview.visible = false;
				} else if (!this.roomExpand) this._pointerUpRoom(p, e);
				break;
			default: // Do nothing
				break;
		}
		this.op = null;
		this.#brushPrev = null;
		if (this.isCommitPending) await this.commitHistory();
		else if (redraw) this.renderStack({ redraw });
	}

	_pointerMove(e) {
		// Get mouse position translated to canvas coords
		const p = this.getMousePosition(e);
		switch (this.activeTool) {
			case "brush":
				this._pointerMoveBrush(p);
				break;
			case "box":
				this._pointerMoveBox(p, e);
				break;
			case "grid":
				this._pointerMoveGrid(p);
				break;
			case "ellipse":
				this._pointerMoveEllipse(p, e);
				break;
			case "polygon":
				this._pointerMovePolygon(p, e);
				this.#rightclick = false;
				break;
			case "room":
				this._pointerMoveRoom(p, e);
				break;
			default:
				break;
		}
	}

	async _pointerUp(e) {
		if (e.data.button === 0) {
			if (!this.op) return this._pointerMove(e);
			await this._endOperation(e);
		} else if (e.data.button === 2) {
			if (this.activeTool === "polygon" && this.polygon.length && this.#rightclick) {
				this.clearActiveTool();
			}
		}
	}

	/* -------------------------------------------- */
	/*  Brush Tool						            */
	/* -------------------------------------------- */

	_pointerDownBrush(p) {
		const { x, y } = p;
		this.#brushPrev = { x, y };
		this.renderBrush({
			shape: this.BRUSH_TYPES.ELLIPSE,
			x: Math.round(x),
			y: Math.round(y),
			fill: this.brushOpacity,
			width: this.brushSize,
			height: this.brushSize,
		});
	}

	_pointerMoveBrush(p) {
		if (!canvas.dimensions.sceneRect.contains(p.x, p.y)) {
			this.ellipsePreview.visible = false;
			return;
		}

		this.ellipsePreview.visible = true;
		const size = this.brushSize;
		this.ellipsePreview.width = size * 2;
		this.ellipsePreview.height = size * 2;
		this.ellipsePreview.x = p.x;
		this.ellipsePreview.y = p.y;

		if (!this.op) return;

		const prev = this.#brushPrev;
		const dx = p.x - prev.x;
		const dy = p.y - prev.y;
		const distance = Math.hypot(dx, dy);
		const step = Math.max(size * 0.5, 4);

		if (distance < step) return;

		const count = Math.max(1, Math.ceil(distance / step));
		const ops = [];
		const brushData = {
			shape: this.BRUSH_TYPES.ELLIPSE,
			fill: this.brushOpacity,
			width: size,
			height: size,
		};

		for (let i = 0; i <= count; i += 1) {
			const t = i / count;
			ops.push({ ...brushData, x: prev.x + (dx * t), y: prev.y + (dy * t) });
		}
		this.renderBrush(ops);

		this.#brushPrev = { x: p.x, y: p.y };
	}

	/* -------------------------------------------- */
	/*  Box Tool					                */
	/* -------------------------------------------- */

	_pointerDownBox(p, e) {
		const { x, y } = this.getPositions(p, e);
		// Set drag start coords
		this.dragStart.x = x;
		this.dragStart.y = y;
		// Reveal the preview shape
		this.boxPreview.visible = true;
		this.boxPreview.x = x;
		this.boxPreview.y = y;
	}

	_pointerMoveBox(p, e) {
		if (!this.op) {
			const { x, y } = this.getPositions(p, e);
			this.genericPointer.visible = true;
			this.genericPointer.x = x;
			this.genericPointer.y = y;
			return;
		}
		this.genericPointer.visible = false;
		const d = this._getDragBounds(p, e);
		this.boxPreview.visible = true;
		this.boxPreview.width = d.w;
		this.boxPreview.height = d.h;
	}

	_pointerUpBox(p, e) {
		const d = this._getDragBounds(p, e);
		this.renderBrush({
			shape: this.BRUSH_TYPES.BOX,
			x: this.dragStart.x,
			y: this.dragStart.y,
			width: d.w,
			height: d.h,
			fill: this.brushOpacity,
		});
		this.boxPreview.visible = false;
	}

	/* -------------------------------------------- */
	/*  Ellipse Tool					            */
	/* -------------------------------------------- */

	_pointerDownEllipse(p, e) {
		const { x, y } = this.getPositions(p, e);
		// Set drag start coords
		this.dragStart.x = x;
		this.dragStart.y = y;
		// Reveal the preview shape
		this.ellipsePreview.x = x;
		this.ellipsePreview.y = y;
		this.ellipsePreview.visible = true;
	}

	_pointerMoveEllipse(p, e) {
		if (!this.op) {
			const { x, y } = this.getPositions(p, e);
			this.genericPointer.visible = true;
			this.genericPointer.x = x;
			this.genericPointer.y = y;
			return;
		}
		this.genericPointer.visible = false;
		const d = this._getDragBounds(p, e);
		this.ellipsePreview.width = d.w * 2;
		this.ellipsePreview.height = d.h * 2;
	}

	_pointerUpEllipse(p, e) {
		const d = this._getDragBounds(p, e);
		this.renderBrush({
			shape: this.BRUSH_TYPES.ELLIPSE,
			x: this.dragStart.x,
			y: this.dragStart.y,
			width: Math.abs(d.w),
			height: Math.abs(d.h),
			fill: this.brushOpacity,
		});
		this.ellipsePreview.visible = false;
	}

	/* -------------------------------------------- */
	/*  Polygon Tool					            */
	/* -------------------------------------------- */

	_pointerDownPolygon(p, e) {
		if (!this.polygon) this.polygon = [];
		const { x, y } = this.getPositions(p, e);
		if (this.polygon.length) {
			// Check if new point is close enough to start to close the polygon
			const xo = Math.abs(this.polygon[0].x - x);
			const yo = Math.abs(this.polygon[0].y - y);
			if (xo < this.DEFAULTS.handlesize && yo < this.DEFAULTS.handlesize) {
				this._pointerClosePolygon();
				return;
			}
		} else {
			// Draw first vertex's handle
			this.polygonHandle.x = x - this.DEFAULTS.handlesize;
			this.polygonHandle.y = y - this.DEFAULTS.handlesize;
			this.polygonHandle.visible = true;
		}
		this._pointerUpdatePolygon(x, y);
	}

	_pointerDown2Polygon() {
		if (!this.polygon || this.polygon.length < 3) return;
		this._pointerClosePolygon();
	}

	_pointerClosePolygon() {
		const verts = hexObjsToArr(this.polygon);
		// render the new shape to history
		this.renderBrush({
			shape: this.BRUSH_TYPES.POLYGON,
			vertices: verts,
			fill: this.brushOpacity,
		});
		// Reset the preview shape
		this.polygonPreview.clear();
		this.polygonPreview.visible = false;
		this.polygonHandle.visible = false;
		this.polygon = [];
		return true;
	}

	_pointerUpdatePolygon(x, y) {
		// Add new vertex to polygon
		this.polygon.push({ x, y });
		this._updatePolygonPreview();
	}

	_updatePolygonPreview() {
		// Redraw polygon with all edges and vertices visible
		this.polygonPreview.clear();
		if (this.polygon.length === 0) {
			this.polygonPreview.visible = false;
			return;
		}
		// Draw filled polygon (semi-transparent)
		this.polygonPreview.beginFill(0xffffff, 0.3);
		this.polygonPreview.drawPolygon(hexObjsToArr(this.polygon));
		this.polygonPreview.endFill();
		// Draw edges with zoom-independent width
		const zoomInverse = 1 / canvas.stage.scale.x;
		this.polygonPreview.lineStyle(2 * zoomInverse, 0xffffff, 0.8);
		for (let i = 0; i < this.polygon.length; i++) {
			const curr = this.polygon[i];
			const next = this.polygon[(i + 1) % this.polygon.length];
			this.polygonPreview.moveTo(curr.x, curr.y);
			this.polygonPreview.lineTo(next.x, next.y);
		}
		// Draw vertex handles
		const handleSize = this.DEFAULTS.handlesize / 2;
		for (const vert of this.polygon) {
			this.polygonPreview.lineStyle(0);
			this.polygonPreview.beginFill(0xff6400, 0.8);
			this.polygonPreview.drawRect(vert.x - handleSize, vert.y - handleSize, handleSize * 2, handleSize * 2);
			this.polygonPreview.endFill();
		}
		this.polygonPreview.visible = true;
	}

	_pointerMovePolygon(p, e) {
		// Show preview with ghost line from last vertex to cursor
		const { x, y } = this.getPositions(p, e);
		this.genericPointer.visible = true;
		this.genericPointer.x = x;
		this.genericPointer.y = y;

		if (!this.polygon || this.polygon.length === 0) return;
		if (!canvas.dimensions.sceneRect.contains(p.x, p.y)) {
			this.polygonPreview.visible = false;
			this.genericPointer.visible = false;
			return;
		}
		this.polygonPreview.visible = true;
		// Update polygon preview first (edges + vertices)
		this._updatePolygonPreview();
		// Draw ghost line from last vertex to cursor
		const lastVert = this.polygon[this.polygon.length - 1];
		const zoomInverse = 1 / canvas.stage.scale.x;
		this.polygonPreview.lineStyle(2 * zoomInverse, 0xffff00, 0.6);
		this.polygonPreview.moveTo(lastVert.x, lastVert.y);
		this.polygonPreview.lineTo(x, y);
	}

	/* -------------------------------------------- */
	/*  Room Tool						            */
	/* -------------------------------------------- */

	_pointerUpRoom(p, e) {
		if (this.roomExpand) return;
		this.genericPointer.visible = true;
		this.genericPointer.x = p.x;
		this.genericPointer.y = p.y;
		this._drawRoom(p, e);
		this.polygonPreview.clear();
		this.polygonPreview.visible = false;
	}

	_pointerDownRoom(p, e) {
		if (!this.roomExpand) {
			this.op = "room";
			this.polygonOrigin = { x: p.x, y: p.y };
			this.genericPointer.visible = false;
			return;
		}
		this._drawRoom(p, e);
	}

	_drawRoom(p, e) {
		const vertices = this._getRoomVertices(p, e);
		if (!vertices) return false;

		this.renderBrush({
			shape: this.BRUSH_TYPES.POLYGON,
			vertices,
			fill: this.brushOpacity,
		});
	}

	_pointerMoveRoom(p, e) {
		if (!this.op && !this.roomExpand) {
			this.genericPointer.visible = true;
			this.genericPointer.x = p.x;
			this.genericPointer.y = p.y;
			this.polygonPreview.visible = false;
			return;
		}
		if (!canvas.dimensions.sceneRect.contains(p.x, p.y)) {
			this.polygonPreview.visible = false;
			return;
		}
		this.genericPointer.visible = false;
		this.polygonPreview.visible = true;
		this.polygonPreview.clear();
		this.polygonPreview.beginFill(0xffffff);
		this.polygonPreview.drawPolygon(this._getRoomVertices(p, e));
		this.polygonPreview.endFill();
	}

	_getRoomVertices(p, e) {
		const { x, y } = !this.roomExpand ? this.polygonOrigin : p;
		const radius = !this.roomExpand ? Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) : null;
		const sceneRect = canvas.dimensions.sceneRect;
		if (p.x < sceneRect.left || p.x > sceneRect.right || p.y < sceneRect.top || p.y > sceneRect.bottom) return [];
		const sweep = CWSPNoDoors.create({ x, y }, { type: "sight", edgeTypes: { innerBounds: { mode: 2 } }, radius, shiftKey: e?.shiftKey });
		return Array.from(sweep.points);
	}

	/* -------------------------------------------- */
	/*  Grid Tool						            */
	/* -------------------------------------------- */

	_pointerMoveGrid(p) {
		canvas.interface.grid.clearHighlightLayer("simplefog");
		if (!canvas.dimensions.sceneRect.contains(p.x, p.y)) return;
		const offset = canvas.grid.getOffset({ x: p.x, y: p.y });
		const { x, y } = canvas.grid.getTopLeftPoint(offset);
		canvas.interface.grid.highlightPosition("simplefog", this.highlightConfig(x, y));
		this.#lastPosition = { x, y };
		if (!this.op) return;
		const cell = `${offset.i},${offset.j}`;
		if (this.dupes.has(cell)) return;
		this.dupes.add(cell);
		const brush = canvas.grid.isSquare
			? {
				shape: this.BRUSH_TYPES.BOX,
				x,
				y,
				width: canvas.grid.size,
				height: canvas.grid.size,
			}
			: {
				shape: this.BRUSH_TYPES.POLYGON,
				vertices: canvas.grid.getVertices(offset).flatMap(({ x, y }) => [x, y]),
			};
		this.renderBrush({ ...brush, fill: this.brushOpacity });
	}

	/*
   * Returns height and width given a pointer coord and event for modifer keys
   */
	_getDragBounds(p, e) {
		let h = p.y - this.dragStart.y;
		let w = p.x - this.dragStart.x;
		if (e.data.originalEvent.shiftKey) {
			const ws = Math.sign(w);
			const hs = Math.sign(h);
			if (Math.abs(h) > Math.abs(w)) w = Math.abs(h) * ws;
			else h = Math.abs(w) * hs;
		}
		return { w, h };
	}

	/*
   * Checks grid type, creates a dupe detection matrix & if hex grid init a layout
   */
	_initGrid() {
		this.dupes = new Set();
	}

	/* -------------------------------------------- */
	/*  History							            */
	/* -------------------------------------------- */

	/**
	 * Renders the history stack to the mask.
	 * @param {number} fadeDuration        The duration of the fading animation.
	 * @param {boolean} redraw        Forces a full redraw of the mask.
	 */
	renderStack({ fadeDuration = 0, redraw = false } = {}) {
		const history = canvas.scene?.getFlag("simplefog", this.historyKey);
		if (!this.maskTexture) return;

		const { events = [], pointer = 0 } = history ?? {};

		const follows = !redraw && this.pointer <= pointer;
		const ops = events.slice(follows ? this.pointer : 0, pointer).flat();

		if (!follows) {
			this.#dropFades();
			this.setFill();
		}
		if (ops.length) {
			if (follows && fadeDuration > 0) this.fadeIn(ops, fadeDuration);
			else this.renderBrush(ops, false);
		}
		this.pointer = pointer;
	}

	/**
	 * @typedef {Object} SimplefogHistory
	 * @property {PIXI.GraphicsGeometry[]} events
	 * @property {number} pointer
	 */

	/**
	 * Add buffered history stack to scene flag and clear buffer
	 */
	async commitHistory() {
		// Do nothing if no history to be committed, otherwise get history
		if (this.lock || this.historyBuffer.length === 0) return;
		this.lock = true;
		const historyKey = this.historyKey;
		/** @type {SimplefogHistory} */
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
	 */
	async resetMask() {
		this.setFill();
		if (this.lock) return;
		this.lock = true;
		await canvas.scene.update({
			flags: {
				simplefog: { [this.historyKey]: _del }
			}
		}, { resetMask: true });
		this.lock = false;
	}

	/**
	 * Resets the mask of the layer
	 * @param {boolean} save If true, also resets the layer history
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
		history.events = history.events.slice(0, this.pointer - 1);
		history.pointer = Math.max(0, this.pointer - 1);
		await canvas.scene.setFlag("simplefog", historyKey, history);
		this.lock = false;
		return true;
	}

	/* -------------------------------------------- */
	/*  Shapes, sprites and PIXI objs               */
	/* -------------------------------------------- */

	/**
	 * Gets a brush using the given parameters, renders it to mask and saves the event to history
	 * @param {PIXI.GraphicsGeometry|PIXI.GraphicsGeometry[]} data       A collection of brush parameters
	 * @param {boolean} save      If true, will add the operation to the history buffer
	 */
	renderBrush(data, save = true) {
		if (!Array.isArray(data)) data = [data];
		const brushes = new PIXI.Container();
		for (const brush of data) {
			brushes.addChild(new BrushPreview(brush));
		}
		this.composite(brushes);
		brushes.destroy({ children: true });
		if (save) this.historyBuffer.push(...data);
	}

	/**
	 * Renders the given brush to the layer mask
	 * @param {PIXI.DisplayObject} data       PIXI Object to be used as brush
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
		const { width, height } = canvas.dimensions;
		const textureConfig = { width, height, resolution: this.maskTexture.baseTexture.resolution };
		if (!this.#fades.length) {
			this.#fadeBase = PIXI.RenderTexture.create(textureConfig);
			this.#drawTexture(this.#fadeBase, this.maskTexture, { clear: true });
			canvas.app.ticker.add(this.#onFadeTick);
		}
		const texture = PIXI.RenderTexture.create(textureConfig);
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

	async _draw(options) {
		super._draw(options);
		this.#dropFades();
		this.pointer = 0;
		const imageAlpha = (game.user.isGM
			? this.getSetting("fogImageOverlayGMAlpha")
			: this.getSetting("fogImageOverlayPlayerAlpha")
		) / 100;
		// Check if layer is flagged visible
		this.visible = this.getSetting("visible") ?? false;

		// Filters
		this.blur = new PIXI.filters.BlurFilter();
		this.blur.padding = 0;
		this.blur.repeatEdgePixels = true;

		this.maskTexture = SimplefogLayer.getMaskTexture();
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
