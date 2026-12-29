// Signaling messages exchanged over WebSocket (both LAN server and Cloudflare Worker).

export type Role = "host" | "client";

export interface LanEndpointHint {
  address: string;
  port: number;
}

export type SignalMessage =
  | {
      type: "offer";
      peerId: string;
      sdp: string;
      lanDirect?: boolean;
      relayFallback?: boolean;
      lanHints?: LanEndpointHint[];
    }
  | { type: "answer"; peerId: string; sdp: string }
  | { type: "candidate"; peerId: string; candidate: RTCIceCandidateInit }
  | { type: "request-relay"; peerId?: string; reason?: string }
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

/**
 * Normalizes a device code (e.g. "rc7x 94kp" -> "RC7X-94KP").
 * Returns empty string if the input is invalid or outside safe bounds.
 */
export function normalizeDeviceId(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
  const compact = cleaned.replace(/-/g, "");
  if (compact.length < 4 || compact.length > 32) return "";
  if (compact.length === 8) {
    return `${compact.slice(0, 4)}-${compact.slice(4)}`;
  }
  return cleaned.replace(/-{2,}/g, "-").replace(/^-|-$/g, "");
}
