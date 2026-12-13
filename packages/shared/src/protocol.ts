// Signaling messages exchanged over WebSocket (both LAN server and Cloudflare Worker).

export type Role = "host" | "client";

export type SignalMessage =
  | { type: "offer"; peerId: string; sdp: string; lanDirect?: boolean }
  | { type: "answer"; peerId: string; sdp: string }
  | { type: "candidate"; peerId: string; candidate: RTCIceCandidateInit }
  | { type: "peer-joined"; peerId: string; lanDirect?: boolean }
  | { type: "peer-left"; peerId: string }
  | { type: "host-online" }
  | { type: "host-offline" }
  | { type: "bye"; peerId?: string; reason?: string }
  | { type: "ping"; t?: number }
  | { type: "pong"; t?: number }
  | { type: "error"; message: string };

export interface LanDiscoveryBeacon {
  v: 1;
  deviceId: string;
  hostName: string;
  lanPort: number;
  screensCount: number;
  maxRefreshRate: number;
  mac?: string;
  ts: number;
}

export interface DiscoveredHost {
  deviceId: string;
  hostName: string;
  address: string;
  lanPort: number;
  screensCount: number;
  maxRefreshRate: number;
  mac?: string;
  lastSeen: number;
}

export const DEFAULT_LAN_PORT = 48210;
export const DEFAULT_DISCOVERY_PORT = 48211;
