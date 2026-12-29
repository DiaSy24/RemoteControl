// Screen-orientation locking helper for mobile session auto-rotation,
// portrait keyboard mode, and landscape joystick/steering mode.

export type OrientationType = "portrait" | "landscape";

export interface ScreenDimensionsLike {
  width: number;
  height: number;
}

export interface VideoDimensionsLike {
  videoWidth: number;
  videoHeight: number;
}

/** How long a rotation is considered "still settling" after it is requested
 * or observed — visualViewport and innerHeight are transiently inconsistent
 * during rotation animations. */
const SETTLE_MS = 800;

let settleUntil = 0;
let autoEnteredFullscreen = false;

function markSettling(): void {
  settleUntil = Date.now() + SETTLE_MS;
}

if (typeof screen !== "undefined") {
  screen.orientation?.addEventListener?.("change", markSettling);
}

if (typeof document !== "undefined") {
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) {
      autoEnteredFullscreen = false;
    }
  });
}

export function isMobileTouchDevice(): boolean {
  if (typeof window === "undefined") return false;
  const coarse = window.matchMedia?.("(pointer: coarse)")?.matches ?? false;
  const hasTouch = (navigator.maxTouchPoints ?? 0) > 0;
  return coarse || (hasTouch && Math.min(window.screen?.width ?? 9999, window.screen?.height ?? 9999) <= 1024);
}

/**
 * Resolves the target phone screen orientation from the connected remote display
 * dimensions (preferred) or decoded video dimensions (fallback).
 */
export function resolveScreenOrientation(
  remoteScreen?: ScreenDimensionsLike | null,
  video?: VideoDimensionsLike | null,
): OrientationType | null {
  if (remoteScreen && remoteScreen.width > 0 && remoteScreen.height > 0) {
    return remoteScreen.width > remoteScreen.height ? "landscape" : "portrait";
  }
  if (video && video.videoWidth > 0 && video.videoHeight > 0) {
    return video.videoWidth > video.videoHeight ? "landscape" : "portrait";
  }
  return null;
}

async function tryRawLock(type: OrientationType): Promise<boolean> {
  if (typeof screen === "undefined") return false;
  const orientation = screen.orientation as unknown as { lock?: (t: string) => Promise<void> };
  if (typeof orientation?.lock !== "function") return false;
  try {
    await orientation.lock(type);
    return true;
  } catch {
    return false;
  }
}

export async function lockOrientation(
  type: OrientationType,
  opts?: { requestFullscreen?: boolean },
): Promise<boolean> {
  markSettling();
  // 1. Try locking directly first (works immediately in installed PWAs).
  if (await tryRawLock(type)) {
    return true;
  }

  // 2. In regular Android browser tabs, orientation.lock requires fullscreen first.
  //    We MUST await requestFullscreen() before calling orientation.lock().
  if (
    opts?.requestFullscreen &&
    typeof document !== "undefined" &&
    document.fullscreenEnabled &&
    !document.fullscreenElement
  ) {
    try {
      await document.documentElement.requestFullscreen?.();
      autoEnteredFullscreen = true;
      markSettling();
      return await tryRawLock(type);
    } catch {
      return false;
    }
  }

  return false;
}

export async function unlockOrientation(opts?: { exitAutoFullscreen?: boolean }): Promise<void> {
  markSettling();
  try {
    (screen.orientation as unknown as { unlock?: () => void })?.unlock?.();
  } catch {
    /* unsupported */
  }
  if (
    opts?.exitAutoFullscreen &&
    autoEnteredFullscreen &&
    typeof document !== "undefined" &&
    document.fullscreenElement
  ) {
    autoEnteredFullscreen = false;
    try {
      await document.exitFullscreen?.();
    } catch {
      /* ignore */
    }
  }
}

export function wasFullscreenAutoEntered(): boolean {
  return autoEnteredFullscreen;
}

export function currentOrientationType(): OrientationType {
  if (typeof screen !== "undefined" && screen.orientation?.type) {
    return screen.orientation.type.startsWith("portrait") ? "portrait" : "landscape";
  }
  if (typeof window !== "undefined") {
    return window.innerHeight >= window.innerWidth ? "portrait" : "landscape";
  }
  return "portrait";
}

export function isOrientationSettling(): boolean {
  return Date.now() < settleUntil;
}
