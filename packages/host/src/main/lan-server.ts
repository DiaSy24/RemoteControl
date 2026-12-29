/**
 * Embedded LAN HTTP + WebSocket signaling & PWA server.
 *
 * Allows phones and other PCs on the same Wi-Fi/Ethernet network to connect
 * directly to the host with zero cloud dependency and <1ms signaling latency,
 * while also serving the built web PWA (`packages/web/dist`) over HTTP.
 */

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { basename, extname, join, normalize, resolve } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import type { SignalMessage } from "@remotecontrol/shared";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

export interface LanServerInfoProvider {
  getInfo: () => {
    deviceId: string;
    hostName: string;
    screensCount: number;
    maxRefreshRate: number;
    lanPort: number;
  };
}

export interface LanServerCallbacks {
  onClientJoined: (peerId: string) => void;
  onClientLeft: (peerId: string) => void;
  onClientSignal: (peerId: string, msg: SignalMessage) => void;
}

/** Returns preferred private IPv4 addresses on this machine (Wi-Fi/Ethernet first). */
export function getLocalLanAddresses(): string[] {
  const nets = networkInterfaces();
  const preferred: string[] = [];
  const other: string[] = [];

  for (const [name, list] of Object.entries(nets)) {
    if (!list) continue;
    const lower = name.toLowerCase();
    const isVirtual =
      lower.includes("vethernet") ||
      lower.includes("wsl") ||
      lower.includes("docker") ||
      lower.includes("tailscale") ||
      lower.includes("vmware") ||
      lower.includes("virtualbox");

    for (const addr of list) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      if (addr.address.startsWith("169.254.")) continue;
      if (isVirtual) other.push(addr.address);
      else preferred.push(addr.address);
    }
  }
  return [...preferred, ...other];
}

export function getPrimaryMacAddress(): string | undefined {
  const nets = networkInterfaces();
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const addr of list) {
      if (addr.family === "IPv4" && !addr.internal && addr.mac && addr.mac !== "00:00:00:00:00:00") {
        return addr.mac.toUpperCase();
      }
    }
  }
  return undefined;
}

export class LanServer {
  private httpServer?: http.Server;
  private wss?: WebSocketServer;
  private clients = new Map<string, WebSocket>();
  private runningPort = 0;

  private readonly staticDir: string | null;
  private readonly infoProvider: LanServerInfoProvider;
  private readonly callbacks: LanServerCallbacks;

  constructor(
    staticDir: string | null,
    infoProvider: LanServerInfoProvider,
    callbacks: LanServerCallbacks,
  ) {
    this.staticDir = staticDir;
    this.infoProvider = infoProvider;
    this.callbacks = callbacks;
  }

  get port(): number {
    return this.runningPort;
  }

  get clientCount(): number {
    return this.clients.size;
  }

  async start(port: number): Promise<number> {
    await this.stop();

    const server = http.createServer((req, res) => this.handleHttp(req, res));
    const wss = new WebSocketServer({ noServer: true });

    server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      if (url.pathname !== "/ws") {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        this.handleWs(ws);
      });
    });

    await new Promise<void>((resolveStart, rejectStart) => {
      server.once("error", rejectStart);
      server.listen(port, "0.0.0.0", () => {
        server.off("error", rejectStart);
        resolveStart();
      });
    });

    const address = server.address();
    this.runningPort = typeof address === "object" && address ? address.port : port;
    this.httpServer = server;
    this.wss = wss;
    return this.runningPort;
  }

  async stop(): Promise<void> {
    for (const ws of this.clients.values()) {
      try {
        ws.close(1001, "Server stopping");
      } catch {}
    }
    this.clients.clear();

    if (this.wss) {
      this.wss.close();
      this.wss = undefined;
    }
    if (this.httpServer) {
      const s = this.httpServer;
      this.httpServer = undefined;
      await new Promise<void>((res) => s.close(() => res()));
    }
    this.runningPort = 0;
  }

  sendToClient(peerId: string, msg: SignalMessage): boolean {
    const ws = this.clients.get(peerId);
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  disconnectClient(peerId: string, reason = "Host disconnected"): void {
    const ws = this.clients.get(peerId);
    if (!ws) return;
    try {
      ws.send(JSON.stringify({ type: "bye", peerId, reason } satisfies SignalMessage));
      ws.close(1000, reason);
    } catch {}
    this.clients.delete(peerId);
  }

  private handleWs(ws: WebSocket): void {
    const peerId = `lan-${randomUUID()}`;
    this.clients.set(peerId, ws);

    // Host is always online on its own embedded LAN server.
    this.sendToClient(peerId, { type: "host-online" });
    this.callbacks.onClientJoined(peerId);

    ws.on("message", (raw) => {
      let msg: SignalMessage;
      try {
        msg = JSON.parse(String(raw)) as SignalMessage;
      } catch {
        return;
      }
      if (msg.type === "ping") {
        this.sendToClient(peerId, { type: "pong", t: msg.t });
        return;
      }
      this.callbacks.onClientSignal(peerId, { ...msg, peerId } as SignalMessage);
    });

    ws.on("close", () => {
      if (this.clients.delete(peerId)) {
        this.callbacks.onClientLeft(peerId);
      }
    });

    ws.on("error", () => {
      if (this.clients.delete(peerId)) {
        this.callbacks.onClientLeft(peerId);
      }
    });
  }

  private handleHttp(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (url.pathname === "/api/info") {
      const info = this.infoProvider.getInfo();
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          ...info,
          lanDirect: true,
          addresses: getLocalLanAddresses(),
        }),
      );
      return;
    }

    if (url.pathname === "/api/ice") {
      // Direct LAN needs no STUN/TURN servers at all.
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ iceServers: [], lanDirect: true }));
      return;
    }

    if (!this.staticDir || !existsSync(this.staticDir)) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html><body style="font-family:system-ui;background:#0b0f17;color:#e2e8f0;padding:32px">
          <h2>RemoteControl LAN Sunucusu Aktif</h2>
          <p>Web istemci derlemesi (<code>packages/web/dist</code>) bulunamadı. <code>npm run build:web</code> çalıştırın.</p>
        </body></html>`,
      );
      return;
    }

    const root = resolve(this.staticDir);
    let relPath = decodeURIComponent(url.pathname);
    if (relPath === "/") relPath = "/index.html";
    const candidate = resolve(root, "." + normalize(relPath));
    if (!candidate.startsWith(root)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    let filePath = candidate;
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      filePath = join(root, "index.html");
    }

    const ext = extname(filePath).toLowerCase();
    const base = basename(filePath).toLowerCase();
    const noCache =
      ext === ".html" ||
      ext === ".webmanifest" ||
      base === "sw.js" ||
      base === "registersw.js";
    const cacheControl = noCache
      ? "no-cache, no-store, must-revalidate"
      : relPath.startsWith("/assets/")
        ? "public, max-age=31536000, immutable"
        : "public, max-age=3600";
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
      "Cache-Control": cacheControl,
    });
    createReadStream(filePath).pipe(res);
  }
}

/**
 * Adds Windows Firewall inbound allow rules for RemoteControl LAN TCP + UDP ports.
 * Requires elevation when UAC restricts netsh; returns ok/error cleanly.
 */
export function ensureWindowsFirewallRules(
  tcpPort: number,
  udpPort: number,
): Promise<{ ok: boolean; error?: string }> {
  if (process.platform !== "win32") return Promise.resolve({ ok: true });
  const script = [
    `netsh advfirewall firewall delete rule name="RemoteControl LAN TCP" >$null 2>&1`,
    `netsh advfirewall firewall delete rule name="RemoteControl LAN UDP" >$null 2>&1`,
    `netsh advfirewall firewall add rule name="RemoteControl LAN TCP" dir=in action=allow protocol=TCP localport=${tcpPort} profile=private,domain`,
    `netsh advfirewall firewall add rule name="RemoteControl LAN UDP" dir=in action=allow protocol=UDP localport=${udpPort} profile=private,domain`,
  ].join("; ");

  return new Promise((resolveFn) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 15_000 },
      (err, _stdout, stderr) => {
        if (err) resolveFn({ ok: false, error: (stderr || err.message).trim() });
        else resolveFn({ ok: true });
      },
    );
  });
}
