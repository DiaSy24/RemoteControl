/**
 * Optional WAN Signaling Client (connects to the Cloudflare Worker Room).
 * Runs alongside the embedded LanServer so the host is simultaneously
 * reachable directly on LAN (<1ms) and over the internet.
 */

import { WebSocket } from "ws";
import { DEFAULT_STUN_SERVERS, normalizeDeviceId, type SignalMessage } from "@remotecontrol/shared";

export type WanStatus = "disabled" | "connecting" | "online" | "reconnecting" | "error";

export interface WanSignalingCallbacks {
  onStatus: (status: WanStatus, error?: string) => void;
  onMessage: (msg: SignalMessage) => void;
}

export class WanSignalingClient {
  private ws?: WebSocket;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private pingTimer?: ReturnType<typeof setInterval>;
  private closed = false;
  private attempt = 0;

  private signalUrl = "";
  private deviceId = "";
  private accessToken = "";
  private readonly callbacks: WanSignalingCallbacks;

  constructor(callbacks: WanSignalingCallbacks) {
    this.callbacks = callbacks;
  }

  configure(opts: { enabled: boolean; signalUrl: string; deviceId: string; accessToken: string }): void {
    this.stop();
    this.signalUrl = opts.signalUrl.trim().replace(/\/+$/, "");
    this.deviceId = normalizeDeviceId(opts.deviceId) || opts.deviceId.trim();
    this.accessToken = opts.accessToken.trim();

    if (!opts.enabled || !this.signalUrl) {
      this.callbacks.onStatus("disabled");
      return;
    }
    this.closed = false;
    this.attempt = 0;
    this.connect();
  }

  stop(): void {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    this.reconnectTimer = undefined;
    this.pingTimer = undefined;
    if (this.ws) {
      try {
        this.ws.close(1000, "Stopped");
      } catch {}
      this.ws = undefined;
    }
  }

  send(msg: SignalMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  async fetchIceServers(includeRelay = false): Promise<RTCIceServer[]> {
    if (!includeRelay || !this.signalUrl) return DEFAULT_STUN_SERVERS;
    try {
      const httpBase = this.signalUrl.replace(/^ws/i, "http");
      const url = new URL(`${httpBase}/api/ice`);
      if (this.deviceId) url.searchParams.set("deviceId", this.deviceId);
      if (this.accessToken) url.searchParams.set("token", this.accessToken);
      url.searchParams.set("relay", "1");
      const res = await fetch(url);
      if (!res.ok) return DEFAULT_STUN_SERVERS;
      const data = (await res.json()) as { iceServers?: RTCIceServer[] };
      return Array.isArray(data.iceServers) && data.iceServers.length > 0
        ? data.iceServers
        : DEFAULT_STUN_SERVERS;
    } catch {
      return DEFAULT_STUN_SERVERS;
    }
  }

  private connect(): void {
    if (this.closed || !this.signalUrl) return;
    this.callbacks.onStatus(this.attempt === 0 ? "connecting" : "reconnecting");

    const wsBase = this.signalUrl.replace(/^http/i, "ws");
    const url = new URL(`${wsBase}/ws`);
    url.searchParams.set("deviceId", this.deviceId);
    url.searchParams.set("role", "host");
    if (this.accessToken) url.searchParams.set("token", this.accessToken);

    const ws = new WebSocket(url.toString());
    this.ws = ws;

    ws.on("open", () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.callbacks.onStatus("online");
      // Send plain-text "ping" matched by Cloudflare DO WebSocket auto-response
      // so idle hosts stay connected with zero Durable Object wake-ups/billing.
      this.pingTimer = setInterval(() => {
        if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send("ping");
          } catch {}
        }
      }, 50_000);
    });

    ws.on("message", (raw) => {
      const text = String(raw);
      if (text === "pong") return;
      try {
        const msg = JSON.parse(text) as SignalMessage;
        if (msg.type === "pong") return;
        this.callbacks.onMessage(msg);
      } catch {}
    });

    ws.on("close", () => {
      if (this.ws !== ws) return;
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
      this.ws = undefined;
      if (!this.closed) this.scheduleReconnect();
    });

    ws.on("error", (err) => {
      if (this.ws !== ws) return;
      this.callbacks.onStatus("error", err.message);
    });
  }

  private scheduleReconnect(): void {
    const delay = Math.min(15_000, 1000 * Math.pow(1.6, this.attempt++));
    this.callbacks.onStatus("reconnecting");
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }
}
