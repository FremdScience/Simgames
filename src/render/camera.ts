/** Camera: pan position (world px at 100% zoom), smooth zoom, and map rotation. */
import type { Rotation } from '../shared/types';

export const ZOOM_LEVELS = [0.25, 0.5, 1, 2];
export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 2.5;

export class Camera {
  /** World point at the screen center. */
  x = 0;
  y = 0;
  zoom = 1;
  targetZoom = 1;
  rotation: Rotation = 0;
  /** Screen point to keep fixed while zooming (null = center). */
  private zoomAnchor: { sx: number; sy: number } | null = null;
  width = 800;
  height = 600;

  screenToWorld(sx: number, sy: number): [number, number] {
    return [this.x + (sx - this.width / 2) / this.zoom, this.y + (sy - this.height / 2) / this.zoom];
  }

  worldToScreen(wx: number, wy: number): [number, number] {
    return [(wx - this.x) * this.zoom + this.width / 2, (wy - this.y) * this.zoom + this.height / 2];
  }

  zoomTo(z: number, anchor?: { sx: number; sy: number }): void {
    this.targetZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
    this.zoomAnchor = anchor ?? null;
  }

  /** Step to the next discrete zoom level in a direction (+1 in, -1 out). */
  zoomStep(dir: number, anchor?: { sx: number; sy: number }): void {
    const cur = this.targetZoom;
    let next = cur;
    if (dir > 0) next = ZOOM_LEVELS.find((z) => z > cur + 1e-3) ?? MAX_ZOOM;
    else next = [...ZOOM_LEVELS].reverse().find((z) => z < cur - 1e-3) ?? MIN_ZOOM;
    this.zoomTo(next, anchor);
  }

  pan(dxScreen: number, dyScreen: number): void {
    this.x -= dxScreen / this.zoom;
    this.y -= dyScreen / this.zoom;
  }

  /** Advance the smooth zoom animation. Returns true if anything changed. */
  update(dtMs: number): boolean {
    if (Math.abs(this.targetZoom - this.zoom) < 1e-4) {
      if (this.zoom !== this.targetZoom) { this.zoom = this.targetZoom; return true; }
      return false;
    }
    const k = 1 - Math.exp(-dtMs / 70);
    const before = this.zoomAnchor ? this.screenToWorld(this.zoomAnchor.sx, this.zoomAnchor.sy) : null;
    this.zoom += (this.targetZoom - this.zoom) * k;
    if (Math.abs(this.targetZoom - this.zoom) < 1e-3) this.zoom = this.targetZoom;
    if (before && this.zoomAnchor) {
      const after = this.screenToWorld(this.zoomAnchor.sx, this.zoomAnchor.sy);
      this.x += before[0] - after[0];
      this.y += before[1] - after[1];
    }
    return true;
  }
}
