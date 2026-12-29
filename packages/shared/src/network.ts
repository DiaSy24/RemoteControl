import type { ConnectionTransport } from "./stream-config.ts";

export const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] },
];

/** Maximum wait for direct P2P (STUN-only) ICE before falling back to Cloudflare TURN relay. */
export const DIRECT_ICE_FALLBACK_MS = 5000;

/** Fast HTTP timeout for probing a known/cached LAN endpoint before falling back to WAN. */
export const LAN_PROBE_TIMEOUT_MS = 1200;

/** Clean WebSocket close reason indicating WebRTC P2P is up and signaling WS is no longer needed. */
export const SIGNAL_WS_CLOSE_CONNECTED = "webrtc-connected";

export type TransportTone = "green" | "cyan" | "amber";

export interface IceCandidateSummary {
  candidateType?: string;
  address?: string;
}

/**
 * Checks whether an ICE candidate address belongs to a private / local LAN
 * range (RFC1918 IPv4, link-local, loopback, IPv6 ULA/link-local, or mDNS .local).
 */
export function isPrivateNetworkAddress(addr?: string): boolean {
  if (!addr) return false;
  const clean = addr.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!clean) return false;
  if (clean.endsWith(".local")) return true;
  if (clean === "::1" || clean === "localhost") return true;
  if (clean.startsWith("fe80:") || clean.startsWith("fc") || clean.startsWith("fd")) {
    return true;
  }

  const ipv4 = clean.startsWith("::ffff:") ? clean.slice(7) : clean;
  const parts = ipv4.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;

  const [a, b] = nums;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/**
 * Classifies the active WebRTC ICE candidate pair into a concrete transport.
 */
export function classifyIceCandidatePair(
  local: IceCandidateSummary | undefined,
  remote: IceCandidateSummary | undefined,
  lanDirect: boolean,
): ConnectionTransport {
  if (lanDirect) return "lan-direct";
  if (local?.candidateType === "relay" || remote?.candidateType === "relay") {
    return "relay";
  }

  const localIsLan =
    local?.candidateType === "host" || isPrivateNetworkAddress(local?.address);
  const remoteIsLan =
    remote?.candidateType === "host" || isPrivateNetworkAddress(remote?.address);

  if (localIsLan && remoteIsLan) {
    return "lan-p2p";
  }

  return "wan-p2p";
}

export function formatTransportLabel(transport: ConnectionTransport): string {
  switch (transport) {
    case "lan-direct":
      return "Yerel Ağ (Doğrudan)";
    case "lan-p2p":
      return "Yerel Ağ (P2P)";
    case "wan-p2p":
      return "İnternet (Doğrudan P2P)";
    case "relay":
      return "Cloudflare Relay";
  }
}

export function getTransportTone(transport: ConnectionTransport): TransportTone {
  switch (transport) {
    case "lan-direct":
    case "lan-p2p":
      return "green";
    case "wan-p2p":
      return "cyan";
    case "relay":
      return "amber";
  }
}
