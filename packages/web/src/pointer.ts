/**
 * Unified Pointer & Touch controller:
 * - Desktop: Absolute cursor mapping + Pointer Lock 360° relative FPS mode + Mouse4/5.
 * - Touch: Smart Trackpad (tap = left click, two-finger tap = right click,
 *   two-finger scroll) OR FPS Relative Camera mode (drag anywhere = raw dx/dy).
 */

import { MouseButtonCode, type InputEvent } from "@remotecontrol/shared";

export type TouchPointerMode = "trackpad" | "fps-camera";

function mapBrowserButton(button: number): MouseButtonCode {
  switch (button) {
    case 0: return MouseButtonCode.Left;
    case 1: return MouseButtonCode.Middle;
    case 2: return MouseButtonCode.Right;
    case 3: return MouseButtonCode.X1;
    case 4: return MouseButtonCode.X2;
    default: return MouseButtonCode.Left;
  }
}

export class PointerController {
  private touchMode: TouchPointerMode = "trackpad";
  private sensitivity = 1.35;
  private activeTouches = new Map<number, { x: number; y: number }>();
  private touchStartAt = 0;
  private touchMoved = false;
  private maxTouchCount = 0;
  private pendingDx = 0;
  private pendingDy = 0;
  private flushQueued = false;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly send: (ev: InputEvent, reliable?: boolean) => void,
    private readonly isReady: () => boolean,
  ) {
    this.bind();
  }

  setTouchMode(mode: TouchPointerMode): void {
    this.touchMode = mode;
  }

  setSensitivity(val: number): void {
    this.sensitivity = Math.max(0.3, Math.min(4, val));
  }

  togglePointerLock(): void {
    if (document.pointerLockElement === this.video) {
      document.exitPointerLock();
    } else {
      void this.video.requestPointerLock?.();
    }
  }

  private queueRelative(dx: number, dy: number): void {
    this.pendingDx += dx;
    this.pendingDy += dy;
    if (this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      if (this.pendingDx !== 0 || this.pendingDy !== 0) {
        this.send({ type: "mouse-move-relative", dx: this.pendingDx, dy: this.pendingDy }, false);
        this.pendingDx = 0;
        this.pendingDy = 0;
      }
    });
  }

  private normCoords(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.video.getBoundingClientRect();
    const vw = this.video.videoWidth || rect.width || 1;
    const vh = this.video.videoHeight || rect.height || 1;
    const scale = Math.min(rect.width / vw, rect.height / vh);
    const drawW = vw * scale;
    const drawH = vh * scale;
    const offX = rect.left + (rect.width - drawW) / 2;
    const offY = rect.top + (rect.height - drawH) / 2;
    return {
      x: Math.min(1, Math.max(0, (clientX - offX) / Math.max(1, drawW))),
      y: Math.min(1, Math.max(0, (clientY - offY) / Math.max(1, drawH))),
    };
  }

  private releases = new Set<ReturnType<typeof setTimeout>>();
  private events = new AbortController();
  dispose(): void {
    this.events.abort();
    this.releases.forEach(clearTimeout);
    this.releases.clear();
    if (document.pointerLockElement === this.video) document.exitPointerLock();
  }

  private bind(): void {
    const held = new Set<number>();
    this.video.addEventListener("contextmenu", (e) => e.preventDefault());

    // --- Desktop Mouse ---
    this.video.addEventListener("mousemove", (e) => {
      if (!this.isReady()) return;
      if (document.pointerLockElement === this.video) {
        this.queueRelative(e.movementX, e.movementY);
      } else {
        const pt = this.normCoords(e.clientX, e.clientY);
        this.send({ type: "mouse-move", x: pt.x, y: pt.y }, false);
      }
    });

    this.video.addEventListener("mousedown", (e) => {
      if (!this.isReady()) return;
      held.add(e.button);
      this.video.focus();
      e.preventDefault();
      const rel = document.pointerLockElement === this.video;
      const pt = rel ? { x: 0, y: 0 } : this.normCoords(e.clientX, e.clientY);
      this.send(
        { type: "mouse-button", button: mapBrowserButton(e.button), down: true, x: pt.x, y: pt.y, relative: rel },
        true,
      );
    });

    window.addEventListener("mouseup", (e) => {
      if (!held.delete(e.button)) return;
      const rel = document.pointerLockElement === this.video;
      const pt = rel ? { x: 0, y: 0 } : this.normCoords(e.clientX, e.clientY);
      this.send(
        { type: "mouse-button", button: mapBrowserButton(e.button), down: false, x: pt.x, y: pt.y, relative: rel },
        true,
      );
    }, { signal: this.events.signal });

    this.video.addEventListener(
      "wheel",
      (e) => {
        if (!this.isReady()) return;
        e.preventDefault();
        this.send({ type: "wheel", deltaX: e.deltaX, deltaY: e.deltaY }, false);
      },
      { passive: false },
    );

    // --- Mobile Touch ---
    this.video.addEventListener(
      "touchstart",
      (e) => {
        if (!this.isReady()) return;
        e.preventDefault();
        if (this.activeTouches.size === 0) {
          this.touchStartAt = performance.now();
          this.touchMoved = false;
          this.maxTouchCount = 0;
        }
        for (const t of Array.from(e.changedTouches)) {
          this.activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
        }
        this.maxTouchCount = Math.max(this.maxTouchCount, this.activeTouches.size);
      },
      { passive: false },
    );

    this.video.addEventListener(
      "touchmove",
      (e) => {
        if (!this.isReady()) return;
        e.preventDefault();
        const touches = Array.from(e.changedTouches);
        if (this.activeTouches.size === 1 && touches.length === 1) {
          const t = touches[0];
          const prev = this.activeTouches.get(t.identifier);
          if (prev) {
            const dx = t.clientX - prev.x;
            const dy = t.clientY - prev.y;
            if (Math.hypot(dx, dy) > 3) this.touchMoved = true;
            this.queueRelative(dx * this.sensitivity, dy * this.sensitivity);
            this.activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
          }
        } else if (this.activeTouches.size === 2 && this.touchMode === "trackpad") {
          const t = touches[0];
          const prev = this.activeTouches.get(t.identifier);
          if (prev) {
            const dy = t.clientY - prev.y;
            const dx = t.clientX - prev.x;
            if (Math.hypot(dx, dy) > 3) this.touchMoved = true;
            this.send({ type: "wheel", deltaX: -dx * 2, deltaY: -dy * 2 }, false);
            this.activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
          }
        }
      },
      { passive: false },
    );

    this.video.addEventListener(
      "touchend",
      (e) => {
        if (!this.isReady()) return;
        e.preventDefault();
        for (const t of Array.from(e.changedTouches)) {
          this.activeTouches.delete(t.identifier);
        }
        if (this.activeTouches.size === 0 && !this.touchMoved && performance.now() - this.touchStartAt < 260) {
          const btn = this.maxTouchCount >= 2 ? MouseButtonCode.Right : MouseButtonCode.Left;
          this.send({ type: "mouse-button", button: btn, down: true, x: 0, y: 0, relative: true }, true);
          const release = setTimeout(() => {
            this.releases.delete(release);
            this.send({ type: "mouse-button", button: btn, down: false, x: 0, y: 0, relative: true }, true);
          }, 35);
          this.releases.add(release);
        }
      },
      { passive: false },
    );
  }
}
