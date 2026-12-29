import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";

export interface InstanceBridgeInfo {
  pid: number;
  port: number;
  token: string;
}

export interface InstanceFocusServer {
  port: number;
  token: string;
  stop: () => Promise<void>;
}

const INSTANCE_FILE = "instance.json";

export function instanceBridgePath(userDataDir: string): string {
  return join(userDataDir, INSTANCE_FILE);
}

/**
 * Starts a loopback-only HTTP server used to wake/focus the running primary
 * instance from a newly launched second instance.
 *
 * Unlike Chromium's WM_COPYDATA-based single-instance IPC, loopback TCP is not
 * blocked by Windows UIPI when a standard (medium-integrity) launch tries to
 * bring an elevated (high-integrity) tray instance to the foreground.
 */
export async function startInstanceFocusServer(
  userDataDir: string,
  onFocus: () => void,
): Promise<InstanceFocusServer> {
  const token = randomBytes(24).toString("hex");
  const filePath = instanceBridgePath(userDataDir);

  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/focus") {
      res.writeHead(404);
      res.end();
      return;
    }
    const headerToken = req.headers["x-rc-token"];
    if (headerToken !== token) {
      res.writeHead(403);
      res.end();
      return;
    }
    try {
      onFocus();
    } catch (err) {
      console.error("[remotecontrol] focus handler failed:", err);
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"ok":true}');
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  mkdirSync(userDataDir, { recursive: true });
  const info: InstanceBridgeInfo = { pid: process.pid, port, token };
  writeFileSync(filePath, JSON.stringify(info), "utf8");

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    try {
      if (existsSync(filePath)) {
        const stored = JSON.parse(readFileSync(filePath, "utf8")) as Partial<InstanceBridgeInfo>;
        if (stored.pid === process.pid) {
          rmSync(filePath, { force: true });
        }
      }
    } catch {}
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return { port, token, stop };
}

/**
 * Asks an already-running RemoteControl instance to show and focus its window
 * via the loopback focus server recorded in `userData/instance.json`.
 */
export async function requestRunningInstanceFocus(
  userDataDir: string,
  timeoutMs = 1500,
): Promise<boolean> {
  const filePath = instanceBridgePath(userDataDir);
  if (!existsSync(filePath)) return false;

  let info: Partial<InstanceBridgeInfo>;
  try {
    info = JSON.parse(readFileSync(filePath, "utf8")) as Partial<InstanceBridgeInfo>;
  } catch {
    return false;
  }

  if (
    typeof info.port !== "number" ||
    !Number.isInteger(info.port) ||
    info.port <= 0 ||
    typeof info.token !== "string" ||
    !info.token
  ) {
    return false;
  }

  return await new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: info.port,
        path: "/focus",
        method: "POST",
        headers: {
          "X-RC-Token": info.token!,
          "Content-Length": "0",
        },
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        finish(res.statusCode === 200);
      },
    );

    req.on("timeout", () => {
      req.destroy();
      finish(false);
    });
    req.on("error", () => finish(false));
    req.end();
  });
}
