/**
 * UDP LAN Discovery (broadcast on port 48211).
 *
 * Announces this host on the local subnet every 3s (without any secrets) and
 * listens for other RemoteControl hosts so the Desktop Viewer shows a live
 * "Yerel Ağda Bulunan Bilgisayarlar" list with one-click LAN Direct connect.
 */

import dgram from "node:dgram";
import {
  DEFAULT_DISCOVERY_PORT,
  type DiscoveredHost,
  type LanDiscoveryBeacon,
} from "@remotecontrol/shared";

const BEACON_INTERVAL_MS = 3000;
const HOST_TTL_MS = 10_000;

export function parseDiscoveryBeacon(raw: Buffer | string): LanDiscoveryBeacon | null {
  try {
    const obj = JSON.parse(String(raw)) as Partial<LanDiscoveryBeacon>;
    if (
      obj.v !== 1 ||
      typeof obj.deviceId !== "string" ||
      typeof obj.hostName !== "string" ||
      typeof obj.lanPort !== "number" ||
      obj.lanPort <= 0 ||
      obj.lanPort > 65535
    ) {
      return null;
    }
    return {
      v: 1,
      deviceId: obj.deviceId,
      hostName: obj.hostName,
      lanPort: obj.lanPort,
      screensCount: typeof obj.screensCount === "number" ? obj.screensCount : 1,
      maxRefreshRate: typeof obj.maxRefreshRate === "number" ? obj.maxRefreshRate : 60,
      mac: typeof obj.mac === "string" ? obj.mac : undefined,
      ts: typeof obj.ts === "number" ? obj.ts : Date.now(),
    };
  } catch {
    return null;
  }
}

export class LanDiscovery {
  private socket?: dgram.Socket;
  private beaconTimer?: ReturnType<typeof setInterval>;
  private pruneTimer?: ReturnType<typeof setInterval>;
  private hosts = new Map<string, DiscoveredHost>();

  private readonly getBeacon: () => LanDiscoveryBeacon;
  private readonly onHostsChanged: (hosts: DiscoveredHost[]) => void;
  private readonly port: number;

  constructor(
    getBeacon: () => LanDiscoveryBeacon,
    onHostsChanged: (hosts: DiscoveredHost[]) => void,
    port = DEFAULT_DISCOVERY_PORT,
  ) {
    this.getBeacon = getBeacon;
    this.onHostsChanged = onHostsChanged;
    this.port = port;
  }

  start(): void {
    if (this.socket) return;
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });

    sock.on("error", (err) => {
      console.warn("[remotecontrol] lan-discovery socket error:", err.message);
    });

    sock.on("message", (msg, rinfo) => {
      const beacon = parseDiscoveryBeacon(msg);
      if (!beacon) return;
      const own = this.getBeacon();
      if (beacon.deviceId === own.deviceId) return;

      const prev = this.hosts.get(beacon.deviceId);
      const next: DiscoveredHost = {
        deviceId: beacon.deviceId,
        hostName: beacon.hostName,
        address: rinfo.address,
        lanPort: beacon.lanPort,
        screensCount: beacon.screensCount,
        maxRefreshRate: beacon.maxRefreshRate,
        mac: beacon.mac,
        lastSeen: Date.now(),
      };
      this.hosts.set(beacon.deviceId, next);

      const changed =
        !prev ||
        prev.address !== next.address ||
        prev.hostName !== next.hostName ||
        prev.lanPort !== next.lanPort ||
        prev.screensCount !== next.screensCount;
      if (changed) this.emitList();
    });

    sock.bind(this.port, () => {
      try {
        sock.setBroadcast(true);
      } catch {}
      this.broadcast();
      this.beaconTimer = setInterval(() => this.broadcast(), BEACON_INTERVAL_MS);
      this.pruneTimer = setInterval(() => this.prune(), 4000);
    });

    this.socket = sock;
  }

  stop(): void {
    if (this.beaconTimer) clearInterval(this.beaconTimer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.beaconTimer = undefined;
    this.pruneTimer = undefined;
    if (this.socket) {
      try {
        this.socket.close();
      } catch {}
      this.socket = undefined;
    }
  }

  list(): DiscoveredHost[] {
    return [...this.hosts.values()].sort((a, b) => a.hostName.localeCompare(b.hostName));
  }

  private broadcast(): void {
    if (!this.socket) return;
    try {
      const payload = Buffer.from(JSON.stringify(this.getBeacon()), "utf8");
      this.socket.send(payload, 0, payload.length, this.port, "255.255.255.255");
    } catch {}
  }

  private prune(): void {
    const now = Date.now();
    let removed = false;
    for (const [id, host] of this.hosts) {
      if (now - host.lastSeen > HOST_TTL_MS) {
        this.hosts.delete(id);
        removed = true;
      }
    }
    if (removed) this.emitList();
  }

  private emitList(): void {
    this.onHostsChanged(this.list());
  }
}
