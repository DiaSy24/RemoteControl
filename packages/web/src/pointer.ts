// Unified Pointer & Touch controller (ported from RemotePlay, preserving
// RemoteControl's Pointer Lock and X1/X2 mouse button support):
// - Touch: Trackpad with virtual cursor (0..1), speed acceleration, 450ms
//   long-press drag (1:1 gain + haptic + cursor fill), tap = left click,
//   two-finger tap = right click, two-finger drag = scroll, two-finger pinch =
//   CSS zoom/pan; OR relative FPS camera look when game overlay is active.
// - Desktop Mouse: Pointer Events with setPointerCapture, letterbox bounds
//   check, 500ms/6px double-click snapping, Pointer Lock 360° relative mode,
//   and 5-button support (Left, Middle, Right, X1, X2).

import { MouseButtonCode, type InputEvent as RemoteInputEvent } from "@remotecontrol/shared";
import type { ViewTransformHandle } from "./view-transform.js";

export type SendInputFn = (event: RemoteInputEvent, reliable?: boolean) => void;

export interface PointerInputOptions {
  /** Guard preventing new interactions while an overlay sheet is open or unauthenticated. */
  isReady?(): boolean;
  /** Notified whenever the cursor moves so the UI can draw #local-cursor. */
  onCursorMove?(x: number, y: number, active: boolean): void;
  /** Notified when long-press drag mode engages/disengages. */
  onDragStateChange?(dragging: boolean): void;
  /** Client-side pinch zoom/pan handle. */
  viewTransform?: ViewTransformHandle;
  /** When true, single-finger touch drags send relative mouse deltas for 3D games. */
  isRelativeLook?(): boolean;
  /** Multiplier applied to touch deltas in relative-look mode (default 1.6). */
  getLookSensitivity?(): number;
}

export interface PointerInputHandle {
  togglePointerLock(): void;
  dispose(): void;
}

const TWO_FINGER_TAP_MAX_MS = 350;
const TAP_MOVE_THRESHOLD_PX = 10;
const DRAG_HOLD_MS = 450;

const BASE_SENSITIVITY = 1.5;
const MAX_ACCELERATION = 2.5;
const ACCELERATION_PER_PX_PER_MS = 0.6;
const DRAG_SENSITIVITY = 1.0;

const SCROLL_FACTOR = 2;

const PINCH_DECIDE_PX = 12;
const SCROLL_DECIDE_PX = 10;

const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_SLOP_PX = 6;

export interface ContentRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The rectangle the video pixels actually occupy inside the element, taking
 * `object-fit: contain` letterboxing and CSS transforms into account. */
export function videoContentRect(video: HTMLVideoElement): ContentRect {
  const rect = video.getBoundingClientRect();
  const vw = video.videoWidth || rect.width;
  const vh = video.videoHeight || rect.height;
  if (vw === 0 || vh === 0) {
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  const elementAspect = rect.width / rect.height;
  const videoAspect = vw / vh;

  if (videoAspect > elementAspect) {
    const height = rect.width / videoAspect;
    return { left: rect.left, top: rect.top + (rect.height - height) / 2, width: rect.width, height };
  }
  const width = rect.height * videoAspect;
  return { left: rect.left + (rect.width - width) / 2, top: rect.top, width, height: rect.height };
}

/** Client point -> normalized 0..1 video coordinates, or null in letterbox bars. */
export function mapToVideoNormalized(
  video: HTMLVideoElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const content = videoContentRect(video);
  if (content.width === 0 || content.height === 0) return null;
  const x = (clientX - content.left) / content.width;
  const y = (clientY - content.top) / content.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x, y };
}

/** Normalized 0..1 video coordinates -> client point for #local-cursor placement. */
export function normalizedToClient(
  video: HTMLVideoElement,
  x: number,
  y: number,
): { x: number; y: number } {
  const content = videoContentRect(video);
  return { x: content.left + x * content.width, y: content.top + y * content.height };
}

interface TrackedTouch {
  id: number;
  clientX: number;
  clientY: number;
  startTime: number;
  lastMoveTime: number;
  travel: number;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function mouseButtonOf(ev: PointerEvent): MouseButtonCode {
  switch (ev.button) {
    case 0:
      return MouseButtonCode.Left;
    case 1:
      return MouseButtonCode.Middle;
    case 2:
      return MouseButtonCode.Right;
    case 3:
      return MouseButtonCode.X1;
    case 4:
      return MouseButtonCode.X2;
    default:
      return MouseButtonCode.Left;
  }
}

export function attachPointerInput(
  surface: HTMLElement,
  video: HTMLVideoElement,
  send: SendInputFn,
  options: PointerInputOptions = {},
): PointerInputHandle {
  const cursor = { x: 0.5, y: 0.5 };

  const touches = new Map<number, TrackedTouch>();
  let dragHoldTimer: ReturnType<typeof setTimeout> | undefined;
  let dragActive = false;

  const heldMouseButtons = new Set<MouseButtonCode>();
  let lastMouseDown:
    | { button: MouseButtonCode; time: number; clientX: number; clientY: number; x: number; y: number }
    | undefined;
  let snappedPress: { clientX: number; clientY: number } | undefined;

  let gestureMaxTouches = 0;
  let gestureScrolled = false;
  let gestureStartTime = 0;

  let lastMidpoint: { x: number; y: number } | undefined;
  let lastDistance: number | undefined;
  let twoFingerMode: "undecided" | "zoom" | "scroll" = "undecided";

  // Sub-pixel accumulator + microtask coalescing for int16 relative deltas
  let relRemX = 0;
  let relRemY = 0;
  let relFlushQueued = false;

  function isReady(): boolean {
    return options.isReady ? options.isReady() : true;
  }

  function isPointerLocked(): boolean {
    return document.pointerLockElement === video || document.pointerLockElement === surface;
  }

  function queueRelative(dx: number, dy: number): void {
    relRemX += dx;
    relRemY += dy;
    if (relFlushQueued) return;
    relFlushQueued = true;
    queueMicrotask(() => {
      relFlushQueued = false;
      const ix = Math.trunc(relRemX);
      const iy = Math.trunc(relRemY);
      if (ix !== 0 || iy !== 0) {
        relRemX -= ix;
        relRemY -= iy;
        send({ type: "mouse-move-relative", dx: ix, dy: iy }, false);
      }
    });
  }

  function emitMove(active = true): void {
    send({ type: "mouse-move", x: cursor.x, y: cursor.y }, false);
    options.onCursorMove?.(cursor.x, cursor.y, active);
  }

  function emitButton(button: MouseButtonCode, down: boolean, relative = false): void {
    send(
      {
        type: "mouse-button",
        button,
        down,
        x: relative ? 0 : cursor.x,
        y: relative ? 0 : cursor.y,
        relative,
      },
      true,
    );
  }

  function emitClick(button: MouseButtonCode): void {
    emitButton(button, true);
    emitButton(button, false);
  }

  function cancelDragHold(): void {
    if (dragHoldTimer !== undefined) {
      clearTimeout(dragHoldTimer);
      dragHoldTimer = undefined;
    }
  }

  function endDrag(): void {
    if (!dragActive) return;
    emitButton(MouseButtonCode.Left, false);
    dragActive = false;
    options.onDragStateChange?.(false);
  }

  function moveCursorBy(dxPx: number, dyPx: number, elapsedMs: number): void {
    const content = videoContentRect(video);
    if (content.width === 0 || content.height === 0) return;

    const distance = Math.hypot(dxPx, dyPx);
    const speed = elapsedMs > 0 ? distance / elapsedMs : 0;
    const acceleration = Math.min(MAX_ACCELERATION, 1 + speed * ACCELERATION_PER_PX_PER_MS);
    const gain = dragActive ? DRAG_SENSITIVITY : BASE_SENSITIVITY * acceleration;

    cursor.x = clamp01(cursor.x + (dxPx * gain) / content.width);
    cursor.y = clamp01(cursor.y + (dyPx * gain) / content.height);
    emitMove(true);
  }

  function midpoint(): { x: number; y: number } | undefined {
    const all = [...touches.values()];
    if (all.length < 2) return undefined;
    return {
      x: (all[0].clientX + all[1].clientX) / 2,
      y: (all[0].clientY + all[1].clientY) / 2,
    };
  }

  function distance(): number | undefined {
    const all = [...touches.values()];
    if (all.length < 2) return undefined;
    return Math.hypot(all[0].clientX - all[1].clientX, all[0].clientY - all[1].clientY);
  }

  function trySetPointerCapture(pointerId: number): void {
    try {
      surface.setPointerCapture(pointerId);
    } catch {
      /* pointer may already be inactive */
    }
  }

  function releaseMouseButtons(button?: MouseButtonCode, relative = false): void {
    for (const held of [...heldMouseButtons]) {
      if (button !== undefined && held !== button) continue;
      heldMouseButtons.delete(held);
      emitButton(held, false, relative);
    }
    if (heldMouseButtons.size === 0) snappedPress = undefined;
  }

  function onPointerDown(ev: PointerEvent): void {
    if (!isReady()) return;

    if (ev.pointerType === "mouse") {
      if (isPointerLocked()) {
        const button = mouseButtonOf(ev);
        heldMouseButtons.add(button);
        emitButton(button, true, true);
        return;
      }

      const pos = mapToVideoNormalized(video, ev.clientX, ev.clientY);
      if (!pos) return;
      trySetPointerCapture(ev.pointerId);
      const button = mouseButtonOf(ev);
      const now = performance.now();
      const last = lastMouseDown;
      const snap =
        last !== undefined &&
        last.button === button &&
        now - last.time < DOUBLE_CLICK_MS &&
        Math.hypot(ev.clientX - last.clientX, ev.clientY - last.clientY) <= DOUBLE_CLICK_SLOP_PX;
      cursor.x = snap ? last.x : pos.x;
      cursor.y = snap ? last.y : pos.y;
      snappedPress = snap ? { clientX: ev.clientX, clientY: ev.clientY } : undefined;
      lastMouseDown = snap
        ? undefined
        : { button, time: now, clientX: ev.clientX, clientY: ev.clientY, x: cursor.x, y: cursor.y };
      emitMove(true);
      heldMouseButtons.add(button);
      emitButton(button, true, false);
      return;
    }

    trySetPointerCapture(ev.pointerId);
    const now = performance.now();

    if (touches.size === 0) {
      gestureMaxTouches = 0;
      gestureScrolled = false;
      gestureStartTime = now;
    }

    touches.set(ev.pointerId, {
      id: ev.pointerId,
      clientX: ev.clientX,
      clientY: ev.clientY,
      startTime: now,
      lastMoveTime: now,
      travel: 0,
    });
    gestureMaxTouches = Math.max(gestureMaxTouches, touches.size);

    if (touches.size === 1) {
      if (!options.isRelativeLook?.()) {
        dragHoldTimer = setTimeout(() => {
          dragHoldTimer = undefined;
          dragActive = true;
          emitButton(MouseButtonCode.Left, true);
          navigator.vibrate?.(30);
          options.onDragStateChange?.(true);
        }, DRAG_HOLD_MS);
      }
    } else if (touches.size === 2) {
      cancelDragHold();
      endDrag();
      lastMidpoint = midpoint();
      lastDistance = distance();
      twoFingerMode = "undecided";
    }
  }

  function onPointerMove(ev: PointerEvent): void {
    if (!isReady()) return;

    if (ev.pointerType === "mouse") {
      if (isPointerLocked()) {
        queueRelative(ev.movementX, ev.movementY);
        return;
      }

      if (snappedPress) {
        if (
          Math.hypot(ev.clientX - snappedPress.clientX, ev.clientY - snappedPress.clientY) <=
          DOUBLE_CLICK_SLOP_PX
        ) {
          return;
        }
        snappedPress = undefined;
      }
      const pos = mapToVideoNormalized(video, ev.clientX, ev.clientY);
      if (!pos) return;
      cursor.x = pos.x;
      cursor.y = pos.y;
      emitMove(true);
      return;
    }

    const touch = touches.get(ev.pointerId);
    if (!touch) return;

    const now = performance.now();
    const dx = ev.clientX - touch.clientX;
    const dy = ev.clientY - touch.clientY;
    const elapsed = Math.max(1, now - touch.lastMoveTime);
    touch.lastMoveTime = now;
    touch.travel += Math.hypot(dx, dy);
    touch.clientX = ev.clientX;
    touch.clientY = ev.clientY;

    if (options.isRelativeLook?.()) {
      if (touches.size === 1 && (dx !== 0 || dy !== 0)) {
        const sens = options.getLookSensitivity?.() ?? 1.6;
        queueRelative(dx * sens, dy * sens);
      }
      return;
    }

    if (!dragActive && touch.travel > TAP_MOVE_THRESHOLD_PX) cancelDragHold();

    if (touches.size === 1) {
      if (touch.travel > TAP_MOVE_THRESHOLD_PX || dragActive) {
        moveCursorBy(dx, dy, elapsed);
      }
      return;
    }

    if (touches.size === 2) {
      const current = midpoint();
      const currentDistance = distance();
      if (!current || !lastMidpoint || currentDistance === undefined || lastDistance === undefined) return;
      const mdx = current.x - lastMidpoint.x;
      const mdy = current.y - lastMidpoint.y;
      const distanceDelta = currentDistance - lastDistance;

      if (twoFingerMode === "undecided") {
        if (Math.abs(distanceDelta) > PINCH_DECIDE_PX) {
          twoFingerMode = "zoom";
        } else if (Math.hypot(mdx, mdy) > SCROLL_DECIDE_PX) {
          twoFingerMode = "scroll";
        } else {
          return;
        }
      }

      if (twoFingerMode === "zoom") {
        gestureScrolled = true;
        if (options.viewTransform && currentDistance > 0 && lastDistance > 0) {
          options.viewTransform.zoomAt(current.x, current.y, currentDistance / lastDistance);
        }
        if (Math.abs(mdx) > 0.5 || Math.abs(mdy) > 0.5) {
          options.viewTransform?.panBy(mdx, mdy);
        }
        lastMidpoint = current;
        lastDistance = currentDistance;
        return;
      }

      if (Math.abs(mdx) > 0.5 || Math.abs(mdy) > 0.5) {
        gestureScrolled = true;
        send(
          {
            type: "wheel",
            deltaX: -mdx * SCROLL_FACTOR,
            deltaY: -mdy * SCROLL_FACTOR,
          },
          false,
        );
        lastMidpoint = current;
        lastDistance = currentDistance;
      }
    }
  }

  function onPointerUp(ev: PointerEvent): void {
    if (ev.pointerType === "mouse") {
      const rel = isPointerLocked();
      releaseMouseButtons(ev.type === "pointerup" ? mouseButtonOf(ev) : undefined, rel);
      return;
    }

    const touch = touches.get(ev.pointerId);
    touches.delete(ev.pointerId);
    if (!touch) return;
    cancelDragHold();
    lastMidpoint = undefined;
    lastDistance = undefined;
    twoFingerMode = "undecided";

    if (touches.size > 0) return;

    if (options.isRelativeLook?.()) {
      if (dragActive) endDrag();
      return;
    }

    const now = performance.now();
    const gestureElapsed = now - gestureStartTime;

    if (dragActive) {
      endDrag();
    } else if (gestureMaxTouches === 1) {
      if (touch.travel <= TAP_MOVE_THRESHOLD_PX) emitClick(MouseButtonCode.Left);
    } else if (gestureMaxTouches === 2) {
      if (!gestureScrolled && gestureElapsed < TWO_FINGER_TAP_MAX_MS) {
        emitClick(MouseButtonCode.Right);
      }
    }

    options.onCursorMove?.(cursor.x, cursor.y, false);
  }

  function onPointerLeave(ev: PointerEvent): void {
    if (ev.pointerType === "mouse" && heldMouseButtons.size === 0) {
      options.onCursorMove?.(cursor.x, cursor.y, false);
    }
  }

  function onWheel(ev: WheelEvent): void {
    if (!isReady()) return;
    ev.preventDefault();
    send({ type: "wheel", deltaX: ev.deltaX, deltaY: ev.deltaY }, false);
  }

  function onContextMenu(ev: MouseEvent): void {
    ev.preventDefault();
  }

  function onWindowBlur(): void {
    cancelDragHold();
    endDrag();
    releaseMouseButtons(undefined, isPointerLocked());
    touches.clear();
  }

  surface.addEventListener("pointerdown", onPointerDown);
  surface.addEventListener("pointermove", onPointerMove);
  surface.addEventListener("pointerup", onPointerUp);
  surface.addEventListener("pointercancel", onPointerUp);
  surface.addEventListener("lostpointercapture", onPointerUp);
  surface.addEventListener("pointerleave", onPointerLeave);
  surface.addEventListener("wheel", onWheel, { passive: false });
  surface.addEventListener("contextmenu", onContextMenu);
  window.addEventListener("blur", onWindowBlur);

  return {
    togglePointerLock() {
      if (isPointerLocked()) {
        document.exitPointerLock();
      } else {
        void video.requestPointerLock?.();
      }
    },
    dispose() {
      cancelDragHold();
      endDrag();
      releaseMouseButtons(undefined, isPointerLocked());
      touches.clear();
      relRemX = 0;
      relRemY = 0;
      if (isPointerLocked()) document.exitPointerLock();
      surface.removeEventListener("pointerdown", onPointerDown);
      surface.removeEventListener("pointermove", onPointerMove);
      surface.removeEventListener("pointerup", onPointerUp);
      surface.removeEventListener("pointercancel", onPointerUp);
      surface.removeEventListener("lostpointercapture", onPointerUp);
      surface.removeEventListener("pointerleave", onPointerLeave);
      surface.removeEventListener("wheel", onWheel);
      surface.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("blur", onWindowBlur);
    },
  };
}
