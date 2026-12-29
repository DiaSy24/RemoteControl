import { BrowserWindow } from "electron";
import { join } from "node:path";
import { getWindowIconPath } from "./icon.js";
import { isProcessElevated } from "./win32.js";

export interface ViewerTarget {
  name: string;
  lanAddress?: string;
  lanPort?: number;
  deviceId?: string;
  signalUrl?: string;
  accessToken?: string;
  password?: string;
  connectMode?: "auto" | "lan" | "wan";
}

const openViewers = new Set<BrowserWindow>();

export function openViewerWindow(
  target: ViewerTarget,
  preloadPath: string,
  rendererDir: string,
): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 780,
    minWidth: 720,
    minHeight: 450,
    title: `RemoteControl — ${target.name}`,
    icon: getWindowIconPath(),
    backgroundColor: "#060910",
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: !(process.platform === "win32" && isProcessElevated()),
    },
  });

  openViewers.add(win);
  win.on("closed", () => openViewers.delete(win));

  const params = new URLSearchParams();
  params.set("name", target.name);
  if (target.lanAddress) params.set("lanAddress", target.lanAddress);
  if (target.lanPort) params.set("lanPort", String(target.lanPort));
  if (target.deviceId) params.set("deviceId", target.deviceId);
  if (target.signalUrl) params.set("signalUrl", target.signalUrl);
  if (target.accessToken) params.set("accessToken", target.accessToken);
  if (target.password) params.set("password", target.password);
  if (target.connectMode) params.set("connectMode", target.connectMode);

  const devUrl = process.env["ELECTRON_RENDERER_URL"];
  if (devUrl) {
    void win.loadURL(`${devUrl}/viewer.html?${params.toString()}`);
  } else {
    void win.loadFile(join(rendererDir, "viewer.html"), {
      query: Object.fromEntries(params.entries()),
    });
  }

  return win;
}

export function closeAllViewers(): void {
  for (const win of openViewers) {
    if (!win.isDestroyed()) win.close();
  }
  openViewers.clear();
}
