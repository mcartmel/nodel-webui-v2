import Konva from 'konva';

/** Selection ink changes neither hit geometry nor hit ordering. */
export class TopologyLayer extends Konva.Layer {
  private sceneFrame: number | undefined;
  private fullFrame: number | undefined;
  private editingSceneOnly = false;
  private frozen = false;

  constructor(name: string, private readonly ownedBatch = false) {
    super({ name });
    // A native full draw already covers any pending scene-only invalidation.
    this.on('draw.selectionScene', () => this.cancelSceneFrame());
    this.on('listeningChange.topologyHit', () => {
      const stage = this.getStage();
      if (stage && this.listening()) this.getHitCanvas().setSize(stage.width(), stage.height());
    });
  }

  // The trace overlay never uses Konva colour picking. Avoid
  // allocating viewport-sized hit surfaces until legacy picking is enabled.
  override setSize(size: { width: number; height: number }): this {
    if (this.listening()) return super.setSize(size);
    this.getCanvas().setSize(size.width, size.height);
    this._setSmoothEnabled();
    return this;
  }

  batchDrawScene(): void {
    if (this.frozen) return;
    this.sceneFrame ??= window.requestAnimationFrame(() => {
      this.sceneFrame = undefined;
      if (this.getStage()) this.drawScene();
    });
  }

  /** Konva requests a full draw even for mutations of non-listening shapes. */
  editSceneOnly(edit: () => void): void {
    this.withoutAutoDraw(edit);
    this.batchDrawScene();
  }

  /** An offscreen insertion changes neither buffer. Never cancel an earlier invalidation. */
  withoutAutoDraw(edit: () => void): void {
    const previous = this.editingSceneOnly;
    this.editingSceneOnly = true;
    try { edit(); } finally { this.editingSceneOnly = previous; }
  }

  override batchDraw(): this {
    if (this.frozen || this.editingSceneOnly) return this;
    this.cancelSceneFrame();
    if (this.ownedBatch) {
      this.fullFrame ??= window.requestAnimationFrame(() => { if (this.getStage()) this.draw(); else this.cancelFullFrame(); });
      return this;
    }
    return super.batchDraw();
  }

  override draw(): this {
    this.cancelFullFrame();
    return this.frozen ? this : super.draw();
  }

  override drawScene(...args: Parameters<Konva.Layer['drawScene']>): this {
    return this.frozen ? this : super.drawScene(...args);
  }

  override drawHit(...args: Parameters<Konva.Layer['drawHit']>): this {
    return this.frozen ? this : super.drawHit(...args);
  }

  setFrozen(frozen: boolean): void {
    if (this.frozen === frozen) return;
    this.frozen = frozen;
    if (frozen) {
      this.cancelSceneFrame();
      this.cancelFullFrame();
    } else this.batchDraw();
  }

  get drawPending(): boolean { return this.fullFrame !== undefined; }

  flushPendingDraw(): boolean {
    if (this.fullFrame === undefined) return false;
    this.draw();
    return true;
  }

  override destroy(): this {
    this.cancelSceneFrame();
    this.cancelFullFrame();
    return super.destroy();
  }

  private cancelFullFrame(): void {
    if (this.fullFrame === undefined) return;
    window.cancelAnimationFrame(this.fullFrame);
    this.fullFrame = undefined;
  }

  private cancelSceneFrame(): void {
    if (this.sceneFrame === undefined) return;
    window.cancelAnimationFrame(this.sceneFrame);
    this.sceneFrame = undefined;
  }
}
