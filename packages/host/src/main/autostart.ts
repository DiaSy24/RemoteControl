import { app } from "electron";

export function setAutoStart(enabled: boolean, startMinimized = true): void {
  if (process.platform !== "win32") return;
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      args: startMinimized ? ["--minimized"] : [],
    });
  } catch (err) {
    console.warn("[remotecontrol] autostart failed:", err);
  }
}

export function getAutoStartEnabled(): boolean {
  if (process.platform !== "win32") return false;
  try {
    return app.getLoginItemSettings().openAtLogin;
  } catch {
    return false;
  }
}
