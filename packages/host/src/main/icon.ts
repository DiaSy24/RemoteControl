import { nativeImage } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

function resolveIconPath(filename: string): string | null {
  const candidates = [
    join(process.resourcesPath, "icons", filename),
    resolve(__dirname, "../../build", filename),
    resolve(process.cwd(), "packages/host/build", filename),
    resolve(process.cwd(), "build", filename),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Returns the desktop window icon path (.ico on Windows, .png elsewhere) so
 * BrowserWindow titlebars and taskbar buttons always display the brand logo.
 */
export function getWindowIconPath(): string | undefined {
  const preferred = process.platform === "win32" ? ["icon.ico", "icon.png"] : ["icon.png", "icon.ico"];
  for (const name of preferred) {
    const found = resolveIconPath(name);
    if (found) return found;
  }
  return undefined;
}

/**
 * Loads a crisp raster tray icon supporting 1x (16x16) and 2x (32x32) Windows DPI.
 * Avoids SVG data URLs because Electron's nativeImage does not decode SVG on Windows.
 */
export function getTrayIcon(): Electron.NativeImage {
  const p16 = resolveIconPath("tray-16.png");
  const p32 = resolveIconPath("tray-32.png");

  if (p16 && p32) {
    const multi = nativeImage.createEmpty();
    multi.addRepresentation({ scaleFactor: 1, width: 16, height: 16, buffer: readFileSync(p16) });
    multi.addRepresentation({ scaleFactor: 2, width: 32, height: 32, buffer: readFileSync(p32) });
    if (!multi.isEmpty()) return multi;
  }

  for (const fallback of ["tray-32.png", "tray-16.png", "icon.ico", "icon.png"]) {
    const path = resolveIconPath(fallback);
    if (!path) continue;
    const img = nativeImage.createFromPath(path);
    if (!img.isEmpty()) return img.resize({ width: 16, height: 16 });
  }

  return nativeImage.createEmpty();
}
