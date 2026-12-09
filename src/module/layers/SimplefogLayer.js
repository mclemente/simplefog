/* SimplefogLayer extends MaskLayer
 *
 * Implements tools for manipulating the MaskLayer
 */

import SimplefogConfig from "../apps/SimplefogConfig.js";
import SimplefogPalette from "../apps/SimplefogPalette.js";
import { getRoomVertices } from "../roomGeometry.js";
import { historySources, onlyHistoryChanged } from "../history.js";
import { hexObjsToArr, hexToPercent, percentToHex } from "../helpers.js";
import BrushPreview from "./BrushPreview.js";
import MaskLayer from "./MaskLayer.js";

export default class SimplefogLayer extends MaskLayer {
	constructor() {
		super();

		// Register event listerenrs
		Hooks.on("ready", () => {
			this._registerMouseListeners();
		});

		this.DEFAULTS = {
			handlesize: 20
		};

		// React to changes to current scene
		Hooks.on("updateScene", this._updateScene.bind(this));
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

	get paletteOpen() {
		return this.#paletteOpen;
	}

  	#paletteOpen = false;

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

	// Start from the saved opacity: the canvas builds its layers after the settings are loaded.
	#brushOpacityPercent = game.settings.get("simplefog", "brushOpacity");

	/** What a stroke paints into the mask: a grey from 0x000000 (reveal) to 0xffffff (hide). */
	brushOpacity = percentToHex(this.#brushOpacityPercent);

	/** The brush's opacity as the palette shows it, 0 (reveal) to 100 (hide). */
	get brushOpacityPercent() {
		return this.#brushOpacityPercent;
	}

	/**
	 * Sets if an operation is currently happening.
	 * Has some special cases for features that draw when pointerup event is triggered.
	 * @type {Boolean|"box"|"ellipse"|"grid"|"room"}
	 * */
	op = false;

	roomExpand = false;

	static get layerOptions() {
		return foundry.utils.mergeObject(super.layerOptions, {
			name: "simplefog",
		});
	}

	get activeTool() {
		return this.#activeTool;
	}

	set activeTool(tool) {
		this.#activeTool = tool;
	}

	#activeTool;

	#lastPosition;

	/** Where the brush last left a dab, while a stroke is being drawn. */
	#brushPrev;

	#previewTint = 0xff0000;

	#rightclick;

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
		// The previews are the layer's children: a canvas draw destroys them, and they last until it does
		if (!this.#previewsReady) this.#makePreviews();
		canvas.interface.grid.addHighlightLayer("simplefog");
		// For cases when the layer is redrawn
		if (this.activeTool) this.setPreviewTint();
		this.togglePlaceablePalette();
	}

	/** @inheritDoc */
	_deactivate() {
		super._deactivate();
		// An operation still going (the layer is left mid-stroke, or the canvas is about to draw another Scene)
		// is saved now, where it began, and nothing carries over to the next one.
		if (this.op || this.historyBuffer.length) {
			this.#endOperation(null, { cancel: true }).catch((err) => console.error("Simple Fog | saving the fog failed:", err));
		}
		this.clearActiveTool();
		// The window closes; whether it was open is kept, so it opens again with the layer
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
			title: "SIMPLEFOG.sf",
			layer: "simplefog",
			icon: "fas fa-cloud",
			// After core's controls (which use 0 to 8): SceneControls sorts by order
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
							// SceneControls has already shown the button as pressed: put it back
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
					onChange: () => SimplefogConfig.open(canvas.scene),
					button: true
				},
				reset: {
					name: "reset",
					title: "SIMPLEFOG.reset",
					icon: "fas fa-trash",
					visible: canvas.simplefog?.visible,
					order: 2,
					onChange: () => {
						// The dialog acts on the Scene it was opened for, and only while that Scene is viewed
						const scene = canvas.scene;
						const onScene = (act) => () => (canvas.scene === scene ? act() : undefined);
						foundry.applications.api.DialogV2.wait({
							window: { title: game.i18n.localize("SIMPLEFOG.reset") },
							content: game.i18n.localize("SIMPLEFOG.confirmReset"),
							buttons: [
								{
									label: "SIMPLEFOG.resetAction",
									action: "reset",
									callback: onScene(() => canvas.simplefog.resetMask()),
									icon: "fas fa-trash",
								},
								{
									label: "SIMPLEFOG.blank",
									action: "blank",
									callback: onScene(() => canvas.simplefog.blankMask()),
									icon: "fas fa-eye",
								},
								{
									label: "COMMON.Cancel",
									action: "cancel",
									icon: "fas fa-times",
									// Enter cancels: the other two replace the Scene's fog history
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

	async toggle() {
		await super.toggle();
		if (!this.activeTool) this._changeTool("brush");
		// The palette goes with the drawing tools, and comes back with them if it was open
		if (!this.visible) this.palette?.close({ animate: false });
		await ui.controls.render({ reset: true });
		if (this.visible) await this.togglePlaceablePalette();
	}

	/**
	 * Set what the brush does, from 0 (reveal) to 100 (hide): the one place it changes, so the strokes, the
	 * preview, the palette and the eraser button agree. It is kept for this browser (each GM has their own).
	 * @param {number} percent
	 */
	setBrushOpacity(percent) {
		this.#brushOpacityPercent = Math.clamp(Math.round(Number(percent) || 0), 0, 100);
		this.brushOpacity = percentToHex(this.#brushOpacityPercent);
		game.settings.set("simplefog", "brushOpacity", this.#brushOpacityPercent);
		this.setPreviewTint();
		this.palette?.render();
		ui.controls.render({ reset: true });
	}

	toggleEraser(active) {
		this.setBrushOpacity(active ? 0 : 100);
	}

	/* -------------------------------------------- */
	/*  Event Listeners and Handlers                */
	/* -------------------------------------------- */

	/**
   * React to updates of canvas.scene flags
   */
	_updateScene(scene, changed, data, userId) {
		// Check if update applies to current viewed scene
		if (!canvas.ready || (scene !== canvas.scene)) return;
		const fog = changed.flags?.simplefog;
		if (fog !== undefined) {
			// This level's history: draw what changed (your own new batch again, to the same result)
			const sources = historySources(scene, this.getHistoryKey());
			if (sources.some((key) => foundry.utils.hasProperty(changed, `flags.simplefog.${key}`))) {
				// Someone else's change fades in when the world asks for it; your own shows at once
				const fade = userId === game.user.id ? 0 : game.settings.get("simplefog", "fadeDuration");
				this.renderHistory({ fade });
			}
			// Any other Simple Fog flag (the fog switched on or off, a colour, the overlay) draws the canvas again,
			// on the clients that did not make it. History, any level's, changes nothing but the fog drawn above.
			if (!onlyHistoryChanged(fog) && (game.user.id !== userId)) canvas.draw();
		}
		if (
			game.user.isGM
			&& this.activeTool === "grid"
			&& (changed.grid?.size || changed.grid?.type)
		) {
			this._initGrid();
		}
	}

	async _onCanvasLevelChange(newLevelId) {
		if (newLevelId === this._activeLevelId) return;
		this._historyContextVersion += 1;
		if (this.historyBuffer.length > 0) {
			await this.commitHistory();
		}
		this._activeLevelId = newLevelId;
		this.renderHistory({ full: true });
	}

	/**
   * Adds the mouse listeners to the layer
   */
	_registerMouseListeners() {
		this.addListener("pointerup", this._pointerUp);
		this.addListener("pointermove", this._pointerMove);
	}

	/**
	 * Where a shape tool puts a point: the pointer, or with Force Snap on, the grid vertex nearest it (a square's
	 * corner, a hexagon's corner). Gridless: nothing to snap to.
	 */
	getPositions(p) {
		if (!canvas.forceSnapVertices || canvas.grid.isGridless) return { x: p.x, y: p.y };
		const { x, y } = canvas.grid.getSnappedPoint({ x: p.x, y: p.y }, { mode: CONST.GRID_SNAPPING_MODES.VERTEX });
		return { x, y };
	}

	highlightConfig(x, y) {
		return { x, y, color: this.#previewTint, alpha: 0.4 };
	}

	setPreviewTint() {
		const bo = hexToPercent(this.brushOpacity) / 100;
		this.#previewTint = 0xff0000;
		if (bo < 1) this.#previewTint = 0x00ff00;
		if (!this.#previewsReady) return;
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
   * @param {Number}  Size in pixels
   */
	async setBrushSize(s) {
		this.brushSize = s;
		if (this.#previewsReady) {
			this.ellipsePreview.width = s * 2;
			this.ellipsePreview.height = s * 2;
		}
		this.palette?.render({ force: true });
	}

	/**
   * Aborts any active drawing tools
   */
	clearActiveTool() {
		canvas.interface.grid.clearHighlightLayer("simplefog");
		if (!this.#previewsReady) return;
		// Box preview
		this.boxPreview.visible = false;
		// Ellipse Preview
		this.ellipsePreview.visible = false;
		this.polygonPreview.clear();
		this.polygonPreview.visible = false;
		this.polygonHandle.visible = false;
		this.genericPointer.visible = false;
		this.polygon = [];
		// Cancel op flag only if not in a brush operation
		if (this.activeTool !== "brush") {
			this.op = false;
		}
		if (this.activeTool === "room") {
			canvas.walls.objects.visible = false;
			canvas.walls.placeables.forEach((l) => l.renderFlags.set({ refreshState: true }));
		}
	}

	/**
	 * The canvas point a pointer event happened at, rounded to whole pixels. Read from the event itself, not
	 * core's canvas.mousePosition: that follows pointer moves only, and a finger on a touch screen does not
	 * move before it touches, so a tap would land where the last touch ended. (On a mouse it also runs one
	 * move behind this layer's own listeners, which are called before the stage's.)
	 * @param {PIXI.FederatedPointerEvent} [e]
	 * @returns {{x: number, y: number}}
	 */
	#eventPoint(e) {
		const p = typeof e?.getLocalPosition === "function" ? e.getLocalPosition(canvas.stage) : canvas.mousePosition;
		return { x: Math.round(p.x), y: Math.round(p.y) };
	}

	_onClickLeft(e) {
		// Don't allow new action if history push still in progress
		if (this.lock || this.historyBuffer.length > 0) return;
		const p = this.#eventPoint(e);
		if (!canvas.dimensions.sceneRect.contains(p.x, p.y)) return;
		this.op = true;
		// What this operation draws is saved where it began, whatever the canvas shows by the time it ends
		this._strokeContext = this._getHistoryContext();
		// Check active tool
		switch (this.activeTool) {
			case "brush":
				this._pointerDownBrush(p);
				break;
			case "grid":
				this._pointerDownGrid();
				break;
			case "box":
				this._pointerDownBox(p);
				break;
			case "ellipse":
				this._pointerDownEllipse(p);
				break;
			case "polygon":
				this._pointerDownPolygon(p);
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
		// Core sends a second press within 250 ms here instead of to _onClickLeft: only the polygon tool takes it
		// as a double-click (closing the shape); for every other tool it is a click like any other.
		if (this.activeTool !== "polygon") return this._onClickLeft(e);
		// Don't allow new action if history push still in progress
		if (this.lock || this.historyBuffer.length > 0) return;
		const p = this.#eventPoint(e);
		if (!canvas.dimensions.sceneRect.contains(p.x, p.y)) return;
		this._strokeContext = this._getHistoryContext();
		this._pointerDown2Polygon(p);
		this._pointerMove(e);
	}

	_onClickRight(e) {
		if (this.historyBuffer.length > 0) return;
		// Todo: Not sure why this doesnt trigger when drawing ellipse & box
		if (["box", "ellipse"].includes(this.activeTool)) {
			this.clearActiveTool();
		} else if (this.activeTool === "polygon") this.#rightclick = true;
	}

	_pointerMove(e) {
		const p = this.#eventPoint(e);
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
				this._pointerMovePolygon(p);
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
		if (e.button === 0) {
			await this.#endOperation(e);
		} else if (e.button === 2) {
			if (this.activeTool === "polygon" && this.#rightclick) {
				this.clearActiveTool();
			}
		}
	}

	/**
	 * A left drag released anywhere, the map or not: over the sidebar or the hotbar the layer hears no pointerup
	 * of its own, and core's canvas reports the drop here. After a release on the map this finds nothing to do.
	 */
	_onDragLeftDrop(e) {
		return this.#endOperation(e);
	}

	/** A left drag cancelled (a right-click while dragging): a box, ellipse or room is dropped; a stroke is saved. */
	_onDragLeftCancel(e) {
		return this.#endOperation(e, { cancel: true });
	}

	/**
	 * End the operation in progress: draw what a release draws (unless cancelled), then save what was drawn as
	 * one batch. Safe to call when nothing is in progress, and when called again for the same release.
	 * @param {PIXI.FederatedPointerEvent|null} e
	 * @param {object} [options]
	 * @param {boolean} [options.cancel]   Draw nothing more: hide the shape being dragged
	 */
	async #endOperation(e, { cancel = false } = {}) {
		const op = this.op;
		if (!op && !this.historyBuffer.length) return;
		this.op = false;
		if (cancel) {
			if (this.#previewsReady) {
				this.boxPreview.visible = false;
				if (op === "ellipse") this.ellipsePreview.visible = false;
				if (op === "room") {
					this.polygonPreview.clear();
					this.polygonPreview.visible = false;
				}
			}
		} else if (e) {
			const p = this.#eventPoint(e);
			switch (op) {
				case "box":
					this._pointerUpBox(p, e);
					break;
				case "ellipse":
					this._pointerUpEllipse(p, e);
					break;
				case "room":
					this._pointerUpRoom(p, e);
					break;
				case true:
					if (this.activeTool === "brush") this.#finishBrush(p);
					break;
				default: // Do nothing
					break;
			}
		}
		this.#brushPrev = null;
		// Wait for a save in progress, then save anything drawn since
		while (this.lock) {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		if (this.historyBuffer.length > 0) await this.commitHistory();
	}

	/**
   * Brush Tool
   *
   * A stroke leaves a dab where it starts, one every half brush size along the way (a move shorter than that
   * waits for the next), and one where it ends: a dab each pointer move would save the same dab again and again.
   */
	_pointerDownBrush(p) {
		// Always allow starting a new brush operation
		this.op = true;
		this.#brushPrev = { x: p.x, y: p.y };
		this.#stampBrush(p);
	}

	#stampBrush({ x, y }) {
		this.renderBrush({
			shape: this.BRUSH_TYPES.ELLIPSE,
			x: Math.round(x),
			y: Math.round(y),
			fill: this.brushOpacity,
			width: this.brushSize,
			height: this.brushSize,
		});
	}

	/** The stroke's last dab, where it was released (unless a dab is there already). */
	#finishBrush(p) {
		const prev = this.#brushPrev;
		if (!prev || !canvas.dimensions.sceneRect.contains(p.x, p.y)) return;
		if ((Math.round(p.x) !== Math.round(prev.x)) || (Math.round(p.y) !== Math.round(prev.y))) this.#stampBrush(p);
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
		// If drag operation has started
		if (this.op && this.#brushPrev) {
			const last = this._renderBrushLine(this.#brushPrev, p);
			if (last) this.#brushPrev = last;
		}
	}

	/**
	 * Dabs from the last one towards the pointer, a step apart, not counting the one already at `prev`.
	 * @returns {{x: number, y: number}|null}   Where the last new dab went, or null when the move was too short
	 */
	_renderBrushLine(prev, current) {
		const dx = current.x - prev.x;
		const dy = current.y - prev.y;
		const distance = Math.hypot(dx, dy);
		const step = Math.max(this.brushSize * 0.5, 4);
		if (distance < step) return null;
		const count = Math.floor(distance / step);
		let last = null;
		for (let i = 1; i <= count; i += 1) {
			const t = (i * step) / distance;
			last = { x: Math.round(prev.x + (dx * t)), y: Math.round(prev.y + (dy * t)) };
			this.#stampBrush(last);
		}
		return last;
	}

	/*
   * Box Tool
   */
	_pointerDownBox(p) {
		const { x, y } = this.getPositions(p);
		// Set active drag operation
		this.op = "box";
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
			const { x, y } = this.getPositions(p);
			this.genericPointer.visible = true;
			this.genericPointer.x = x;
			this.genericPointer.y = y;
			return;
		}
		this.genericPointer.visible = false;
		const d = this._getDragBounds(this.getPositions(p), e);
		this.boxPreview.visible = true;
		this.boxPreview.width = d.w;
		this.boxPreview.height = d.h;
	}

	_pointerUpBox(p, e) {
		const d = this._getDragBounds(this.getPositions(p), e);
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

	/*
   * Ellipse Tool
   */
	_pointerDownEllipse(p) {
		const { x, y } = this.getPositions(p);
		// Set active drag operation
		this.op = "ellipse";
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
			const { x, y } = this.getPositions(p);
			this.genericPointer.visible = true;
			this.genericPointer.x = x;
			this.genericPointer.y = y;
			return;
		}
		this.genericPointer.visible = false;
		const d = this._getDragBounds(this.getPositions(p), e);
		this.ellipsePreview.width = d.w * 2;
		this.ellipsePreview.height = d.h * 2;
	}

	_pointerUpEllipse(p, e) {
		const d = this._getDragBounds(this.getPositions(p), e);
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

	/*
   * Polygon Tool
   */
	_pointerDownPolygon(p) {
		if (!this.polygon) this.polygon = [];
		const { x, y } = this.getPositions(p);
		// If this is not the first vertex...
		if (this.polygon.length) {
			// Check if new point is close enough to start to close the polygon
			const xo = Math.abs(this.polygon[0].x - x);
			const yo = Math.abs(this.polygon[0].y - y);
			if (xo < this.DEFAULTS.handlesize && yo < this.DEFAULTS.handlesize) {
				this._pointerClosePolygon();
				return;
			}
		}
		// If this is first vertex...
		else {
			// Draw shape handle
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

	_pointerMovePolygon(p) {
		// Show preview with ghost line from last vertex to cursor
		const { x, y } = this.getPositions(p);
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
			this.genericPointer.x = p.x;
			this.genericPointer.y = p.y;
			return;
		}
		if (!canvas.dimensions.sceneRect.contains(p.x, p.y)) {
			this.polygonPreview.visible = false;
			return;
		}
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
		return getRoomVertices({ x, y }, { radius, passThroughOpenDoors: !!e?.shiftKey });
	}

	/**
   * Grid Tool
   */
	_pointerDownGrid() {
		// Set active drag operation
		this.op = "grid";
		this._initGrid();
	}

	_pointerMoveGrid(p) {
		canvas.interface.grid.clearHighlightLayer("simplefog");
		if (!canvas.dimensions.sceneRect.contains(p.x, p.y) || canvas.grid.isGridless) return;
		// The grid space under the pointer, as core's grid has it (its size, its hexagons' corners)
		const offset = canvas.grid.getOffset({ x: p.x, y: p.y });
		const { x, y } = canvas.grid.getTopLeftPoint(offset);
		canvas.interface.grid.highlightPosition("simplefog", this.highlightConfig(x, y));
		this.#lastPosition = { x, y };
		if (!this.op) return;
		const cell = `${offset.i},${offset.j}`;
		if (this.dupes.has(cell)) return;
		this.dupes.add(cell);
		if (canvas.grid.isSquare) {
			this.renderBrush({
				shape: this.BRUSH_TYPES.BOX,
				x,
				y,
				width: canvas.grid.size,
				height: canvas.grid.size,
				fill: this.brushOpacity,
			});
		} else {
			this.renderBrush({
				shape: this.BRUSH_TYPES.POLYGON,
				vertices: canvas.grid.getVertices(offset).flatMap((v) => [v.x, v.y]),
				fill: this.brushOpacity,
			});
		}
	}

	/*
   * Returns height and width given a pointer coord and event for modifer keys.
   * Callers pass the snapped point (getPositions), so both corners keep to the grid.
   */
	_getDragBounds(p, e) {
		let h = p.y - this.dragStart.y;
		let w = p.x - this.dragStart.x;
		if (e?.shiftKey) {
			const ws = Math.sign(w);
			const hs = Math.sign(h);
			if (Math.abs(h) > Math.abs(w)) w = Math.abs(h) * ws;
			else h = Math.abs(w) * hs;
		}
		return { w, h };
	}

	/** The grid spaces painted in this drag, so each is painted once. */
	_initGrid() {
		this.dupes = new Set();
	}
}
