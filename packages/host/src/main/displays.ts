import { screen, type Display } from "electron";
import type { ScreenInfo } from "@remotecontrol/shared";

export interface PhysicalBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function physicalBounds(display: Display): PhysicalBounds {
  const { bounds, scaleFactor } = display;
  if (process.platform === "win32") {
    return screen.dipToScreenRect(null, bounds);
  }
  return {
    x: Math.round(bounds.x * scaleFactor),
    y: Math.round(bounds.y * scaleFactor),
    width: Math.round(bounds.width * scaleFactor),
    height: Math.round(bounds.height * scaleFactor),
  };
}

export function listScreens(): ScreenInfo[] {
  const displays = screen.getAllDisplays();
  const primaryId = screen.getPrimaryDisplay().id;
  return displays.map((display, index) => {
    const bounds = physicalBounds(display);
    const label = display.label?.trim() || `Ekran ${index + 1}`;
    const refreshRate =
      typeof display.displayFrequency === "number" && display.displayFrequency > 0
        ? Math.round(display.displayFrequency)
        : 60;
    return {
      id: String(display.id),
      name: `${label}${display.id === primaryId ? " (Birincil)" : ""}`,
      width: bounds.width,
      height: bounds.height,
      primary: display.id === primaryId,
      refreshRate,
    };
  });
}

export function resolveActiveDisplay(activeScreenId: string): Display {
  const displays = screen.getAllDisplays();
  const match = displays.find((d) => String(d.id) === activeScreenId);
  return match ?? screen.getPrimaryDisplay();
}

export function effectiveScreenId(activeScreenId: string): string {
  return String(resolveActiveDisplay(activeScreenId).id);
}

export function getActiveScreenPhysicalBounds(activeScreenId: string): PhysicalBounds {
  return physicalBounds(resolveActiveDisplay(activeScreenId));
}
