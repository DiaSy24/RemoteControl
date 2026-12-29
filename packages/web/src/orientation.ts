// Screen-orientation locking helper for portrait keyboard mode.

export type OrientationType = "portrait" | "landscape";

/** How long a rotation is considered "still settling" after it is requested
 * or observed — visualViewport and innerHeight are transiently inconsistent
 * during rotation animations. */
const SETTLE_MS = 800;

let settleUntil = 0;

function markSettling(): void {
  settleUntil = Date.now() + SETTLE_MS;
}

if (typeof screen !== "undefined") {
  screen.orientation?.addEventListener?.("change", markSettling);
}

export async function lockOrientation(type: OrientationType): Promise<void> {
  markSettling();
  try {
    const orientation = screen.orientation as unknown as { lock?: (t: string) => Promise<void> };
    await orientation?.lock?.(type);
  } catch {
    /* unsupported (iOS Safari, desktop, non-fullscreen contexts, ...) */
  }
}

export function currentOrientationType(): OrientationType {
  return screen.orientation?.type?.startsWith("portrait") ? "portrait" : "landscape";
}

export function isOrientationSettling(): boolean {
  return Date.now() < settleUntil;
}
