// Client-side zoom for the remote video.
//
// The scale/pan lives entirely in a CSS transform on the <video> element:
// pointer.ts derives everything it needs from `video.getBoundingClientRect()`
// (see `videoContentRect`), which already reports the transformed box.
// Zooming in automatically makes the trackpad finer-grained and keeps the
// local cursor indicator aligned.
//
// Touch input is listened for on #video-wrap, not on the video, so the
// transform can never move the touch surface out from under the finger.

const MAX_SCALE = 4;
/** Below this the view snaps back to an exact 1:1 fit. */
const SNAP_SCALE = 1.05;

export interface ViewTransformHandle {
  /** Current scale; 1 means no zoom. */
  readonly scale: number;
  /** Multiplies the scale by `factor`, keeping client point (cx, cy) pinned. */
  zoomAt(cx: number, cy: number, factor: number): void;
  /** Pans by a client-pixel delta. No-op while not zoomed in. */
  panBy(dx: number, dy: number): void;
  reset(): void;
  destroy(): void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function attachViewTransform(surface: HTMLElement, video: HTMLElement): ViewTransformHandle {
  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;

  function apply(): void {
    if (scale === 1 && offsetX === 0 && offsetY === 0) {
      video.style.transform = "";
      return;
    }
    video.style.transform = `translate(${offsetX}px, ${offsetY}px) scale(${scale})`;
  }

  /** Keeps the scaled video covering the surface (transform-origin: 0 0). */
  function clampOffsets(): void {
    const rect = surface.getBoundingClientRect();
    offsetX = clamp(offsetX, rect.width * (1 - scale), 0);
    offsetY = clamp(offsetY, rect.height * (1 - scale), 0);
  }

  function zoomAt(cx: number, cy: number, factor: number): void {
    const previous = scale;
    let next = clamp(previous * factor, 1, MAX_SCALE);
    if (next < SNAP_SCALE) next = 1;
    if (next === previous) return;

    if (next === 1) {
      scale = 1;
      offsetX = 0;
      offsetY = 0;
      apply();
      return;
    }

    const rect = surface.getBoundingClientRect();
    const localX = cx - rect.left;
    const localY = cy - rect.top;
    const ratio = next / previous;
    offsetX = localX * (1 - ratio) + offsetX * ratio;
    offsetY = localY * (1 - ratio) + offsetY * ratio;
    scale = next;
    clampOffsets();
    apply();
  }

  function panBy(dx: number, dy: number): void {
    if (scale === 1) return;
    offsetX += dx;
    offsetY += dy;
    clampOffsets();
    apply();
  }

  function reset(): void {
    scale = 1;
    offsetX = 0;
    offsetY = 0;
    apply();
  }

  function onResize(): void {
    if (scale === 1) return;
    clampOffsets();
    apply();
  }

  window.addEventListener("resize", onResize);
  window.visualViewport?.addEventListener("resize", onResize);

  return {
    get scale() {
      return scale;
    },
    zoomAt,
    panBy,
    reset,
    destroy() {
      window.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("resize", onResize);
      reset();
    },
  };
}
