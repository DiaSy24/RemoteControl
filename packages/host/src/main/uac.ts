import { execFile } from "node:child_process";
import { allowAnyForeground, isProcessElevated } from "./win32.ts";

export const RELAUNCH_WAIT_PID_FLAG = "--relaunch-wait-pid=";
export const SHOW_DASHBOARD_FLAG = "--show-dashboard";
export const NO_AUTO_ELEVATE_FLAG = "--no-auto-elevate";

export interface RelaunchArgsOptions {
  waitPid: number;
  forceShowDashboard?: boolean;
  preserveMinimized?: boolean;
}

export interface RelaunchResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
}

export function parseRelaunchWaitPid(argv: string[]): number | null {
  for (const arg of argv) {
    if (!arg.startsWith(RELAUNCH_WAIT_PID_FLAG)) continue;
    const pid = Number(arg.slice(RELAUNCH_WAIT_PID_FLAG.length));
    if (Number.isInteger(pid) && pid > 0) return pid;
  }
  return null;
}

export function buildRelaunchArgs(argv: string[], opts: RelaunchArgsOptions): string[] {
  const filtered = argv.slice(1).filter((arg) => {
    if (!arg) return false;
    if (arg.startsWith(RELAUNCH_WAIT_PID_FLAG)) return false;
    if (arg === SHOW_DASHBOARD_FLAG || arg === NO_AUTO_ELEVATE_FLAG) return false;
    if (opts.forceShowDashboard && arg === "--minimized") return false;
    return true;
  });

  filtered.push(`${RELAUNCH_WAIT_PID_FLAG}${opts.waitPid}`);
  if (opts.forceShowDashboard) {
    filtered.push(SHOW_DASHBOARD_FLAG);
  }
  return filtered;
}

/**
 * Prompts Windows UAC to launch an elevated copy of the current executable.
 *
 * Unlike a fire-and-forget spawn + immediate quit, this waits for PowerShell's
 * `Start-Process -Verb RunAs` call to finish so we know whether the user
 * approved or cancelled the UAC prompt before releasing the single-instance
 * lock and quitting the current instance.
 */
export function relaunchAsAdmin(opts: {
  waitPid?: number;
  forceShowDashboard?: boolean;
} = {}): Promise<RelaunchResult> {
  if (process.platform !== "win32" || isProcessElevated()) {
    return Promise.resolve({ ok: false, error: "Zaten yönetici yetkisiyle çalışıyor." });
  }

  allowAnyForeground();
  const exe = process.execPath.replace(/'/g, "''");
  const args = buildRelaunchArgs(process.argv, {
    waitPid: opts.waitPid ?? process.pid,
    forceShowDashboard: opts.forceShowDashboard,
  });
  const psArgs = args.map((a) => `'${a.replace(/'/g, "''")}'`).join(", ");
  const cmd = psArgs
    ? `Start-Process -FilePath '${exe}' -ArgumentList @(${psArgs}) -Verb RunAs`
    : `Start-Process -FilePath '${exe}' -Verb RunAs`;

  return new Promise<RelaunchResult>((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", cmd],
      { windowsHide: true },
      (err, _stdout, stderr) => {
        if (!err) {
          resolve({ ok: true });
          return;
        }
        const msg = (stderr || err.message || "").trim();
        const cancelled = /cancel|iptal|1223/i.test(msg);
        resolve({
          ok: false,
          cancelled,
          error: cancelled ? "Yönetici izni iptal edildi." : msg || "Yönetici olarak başlatılamadı.",
        });
      },
    );
  });
}
