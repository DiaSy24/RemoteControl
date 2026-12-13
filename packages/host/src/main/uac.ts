import { app } from "electron";
import { spawn } from "node:child_process";
import { allowAnyForeground, isProcessElevated } from "./win32.js";

export function relaunchAsAdmin(): boolean {
  if (process.platform !== "win32" || isProcessElevated()) return false;
  try {
    allowAnyForeground();
    const exe = process.execPath.replace(/'/g, "''");
    const args = process.argv
      .slice(1)
      .map((a) => `'${a.replace(/'/g, "''")}'`)
      .join(", ");
    const cmd = args
      ? `Start-Process -FilePath '${exe}' -ArgumentList @(${args}) -Verb RunAs`
      : `Start-Process -FilePath '${exe}' -Verb RunAs`;
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    app.quit();
    return true;
  } catch {
    return false;
  }
}
