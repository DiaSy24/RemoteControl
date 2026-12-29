import {
  DATA_CHANNEL_CONTROL,
  DATA_CHANNEL_INPUT_MOVE,
  DATA_CHANNEL_INPUT_STATE,
  DEFAULT_STUN_SERVERS,
  DIRECT_ICE_FALLBACK_MS,
  SIGNAL_WS_CLOSE_CONNECTED,
  classifyIceCandidatePair,
  encodeInput,
  normalizeDeviceId,
  type ClientControlMessage,
  type ConnectionTransport,
  type HostControlMessage,
  type InputEvent,
  type SignalMessage,
} from "@remotecontrol/shared";

export interface ConnectOptions {
  /** Direct LAN base URL (e.g. "http://192.168.1.42:48210") OR Cloudflare Worker URL. */
  baseUrl: string;
  deviceId?: string;
  accessToken?: string;
  password?: string;
  resumeToken?: string;
  lanDirect?: boolean;
  clientName?: string;
}

export interface PeerCallbacks {
  onStatus: (status: string, detail?: string) => void;
  onStream: (stream: MediaStream) => void;
  onControl: (msg: HostControlMessage) => void;
  onDisconnect: (reason?: string) => void;
  onTransport?: (transport: ConnectionTransport) => void;
}

export class RemotePeerClient {
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private controlCh: RTCDataChannel | null = null;
  private moveCh: RTCDataChannel | null = null;
  private stateCh: RTCDataChannel | null = null;
  private directFallbackTimer?: ReturnType<typeof setTimeout>;
  private lowLatencyPlayout = true;
  private closed = false;
  private relayRequested = false;
  private signalingClosedIntentionally = false;
  private relayIceServers: RTCIceServer[] = DEFAULT_STUN_SERVERS;
  lanDirect = false;
  transport: ConnectionTransport = "wan-p2p";

  constructor(private readonly callbacks: PeerCallbacks) {}

  get peerConnection(): RTCPeerConnection | null {
    return this.pc;
  }

  async connect(opts: ConnectOptions): Promise<void> {
    this.disconnect();
    this.closed = false;
    this.relayRequested = false;
    this.signalingClosedIntentionally = false;
    this.relayIceServers = DEFAULT_STUN_SERVERS;
    this.lanDirect = Boolean(opts.lanDirect);
    this.transport = this.lanDirect ? "lan-direct" : "wan-p2p";

    const httpBase = opts.baseUrl.replace(/\/+$/, "");
    const wsBase = httpBase.replace(/^http/i, "ws");
    const normalizedId = opts.deviceId ? normalizeDeviceId(opts.deviceId) || opts.deviceId.trim() : "";

    if (this.closed) return;
    const wsUrl = new URL(`${wsBase}/ws`);
    wsUrl.searchParams.set("role", "client");
    if (normalizedId) wsUrl.searchParams.set("deviceId", normalizedId);
    if (opts.accessToken) wsUrl.searchParams.set("token", opts.accessToken);

    this.callbacks.onStatus(
      "connecting",
      this.lanDirect ? "Yerel ağa doğrudan bağlanılıyor..." : "Bilgisayar aranıyor (doğrudan P2P)...",
    );
    const ws = new WebSocket(wsUrl.toString());
    this.ws = ws;

    ws.onmessage = async (ev) => {
      if (this.closed || this.ws !== ws) return;
      let msg: SignalMessage;
      try {
        msg = JSON.parse(String(ev.data)) as SignalMessage;
      } catch {
        return;
      }

      if (msg.type === "host-offline") {
        this.callbacks.onStatus("offline", "Uzak bilgisayar çevrimdışı veya RemoteControl kapalı");
        return;
      }

      if (msg.type === "host-online") {
        this.callbacks.onStatus("connecting", "Bilgisayar bulundu, doğrudan bağlantı deneniyor...");
        return;
      }

      if (msg.type === "offer") {
        if (msg.lanDirect) this.lanDirect = true;
        const iceServers = this.lanDirect
          ? []
          : msg.relayFallback
            ? this.relayIceServers
            : DEFAULT_STUN_SERVERS;
        try {
          await this.handleOffer(
            msg.peerId,
            msg.sdp,
            iceServers,
            opts,
            httpBase,
            normalizedId,
            Boolean(msg.relayFallback),
          );
        } catch {
          if (!this.closed) this.callbacks.onDisconnect("Yayın bağlantısı kurulamadı.");
        }
      } else if (msg.type === "candidate" && this.pc) {
        await this.pc.addIceCandidate(msg.candidate).catch(() => {});
      } else if (msg.type === "bye") {
        this.callbacks.onDisconnect(msg.reason);
        this.disconnect();
      }
    };

    ws.onerror = () => {
      if (this.closed || this.ws !== ws || this.signalingClosedIntentionally) return;
      if (this.pc?.connectionState !== "connected") {
        this.callbacks.onStatus("error", "Sinyal bağlantısı kurulamadı");
      }
    };

    ws.onclose = () => {
      if (this.closed || this.ws !== ws || this.signalingClosedIntentionally) return;
      if (!this.pc || this.pc.connectionState !== "connected") {
        this.callbacks.onStatus("closed", "Bağlantı kapandı");
      }
    };
  }

  private async fetchRelayIceServers(
    httpBase: string,
    normalizedId: string,
    accessToken?: string,
  ): Promise<RTCIceServer[]> {
    try {
      const iceUrl = new URL(`${httpBase}/api/ice`);
      if (normalizedId) iceUrl.searchParams.set("deviceId", normalizedId);
      if (accessToken) iceUrl.searchParams.set("token", accessToken);
      iceUrl.searchParams.set("relay", "1");
      const res = await fetch(iceUrl);
      if (res.ok) {
        const data = (await res.json()) as { iceServers?: RTCIceServer[] };
        if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
          return data.iceServers;
        }
      }
    } catch {}
    return DEFAULT_STUN_SERVERS;
  }

  private async triggerRelayFallback(
    httpBase: string,
    normalizedId: string,
    opts: ConnectOptions,
  ): Promise<void> {
    if (this.closed || this.lanDirect || this.relayRequested) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.pc?.connectionState === "connected") return;

    this.relayRequested = true;
    clearTimeout(this.directFallbackTimer);
    this.directFallbackTimer = undefined;

    this.callbacks.onStatus("connecting", "Doğrudan bağlanılamadı, Cloudflare Relay deneniyor...");
    this.relayIceServers = await this.fetchRelayIceServers(httpBase, normalizedId, opts.accessToken);
    if (!this.closed && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "request-relay", reason: "direct-ice-timeout" }));
    }
  }

  private async detectTransport(pc: RTCPeerConnection): Promise<void> {
    if (this.closed || this.pc !== pc) return;
    if (this.lanDirect) {
      this.transport = "lan-direct";
      this.callbacks.onTransport?.("lan-direct");
      return;
    }
    try {
      const report = await pc.getStats();
      const candidates = new Map<string, { candidateType?: string; address?: string }>();
      let selectedLocalId: string | undefined;
      let selectedRemoteId: string | undefined;
      let hasSelected = false;

      report.forEach((s) => {
        if (s.type === "local-candidate" || s.type === "remote-candidate") {
          candidates.set(s.id, { candidateType: s.candidateType, address: s.address });
        } else if (s.type === "candidate-pair" && s.state === "succeeded" && (s.nominated || !hasSelected)) {
          hasSelected = true;
          selectedLocalId = s.localCandidateId;
          selectedRemoteId = s.remoteCandidateId;
        }
      });

      if (!hasSelected || this.closed || this.pc !== pc) return;
      const local = selectedLocalId ? candidates.get(selectedLocalId) : undefined;
      const remote = selectedRemoteId ? candidates.get(selectedRemoteId) : undefined;
      const next = classifyIceCandidatePair(local, remote, false);
      this.transport = next;
      this.callbacks.onTransport?.(next);
    } catch {}
  }

  private async handleOffer(
    peerId: string,
    sdp: string,
    iceServers: RTCIceServer[],
    opts: ConnectOptions,
    httpBase: string,
    normalizedId: string,
    isRelayFallback: boolean,
  ): Promise<void> {
    clearTimeout(this.directFallbackTimer);
    this.directFallbackTimer = undefined;
    if (this.pc) {
      try {
        this.pc.close();
      } catch {}
    }

    const pc = new RTCPeerConnection({
      iceServers: this.lanDirect ? [] : iceServers,
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    });
    this.pc = pc;

    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(
          JSON.stringify({ type: "candidate", peerId, candidate: ev.candidate.toJSON() }),
        );
      }
    };

    pc.ontrack = (ev) => {
      if (!this.closed && this.pc === pc && ev.streams[0]) {
        this.callbacks.onStream(ev.streams[0]);
      }
      this.applyPlayoutDelay(this.lowLatencyPlayout);
    };

    pc.onconnectionstatechange = () => {
      if (this.closed || this.pc !== pc) return;
      if (pc.connectionState === "connected") {
        clearTimeout(this.directFallbackTimer);
        this.directFallbackTimer = undefined;
        // Close Cloudflare signaling WS once WebRTC P2P is up to avoid idle DO usage.
        if (!this.lanDirect && this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.signalingClosedIntentionally = true;
          try {
            this.ws.close(1000, SIGNAL_WS_CLOSE_CONNECTED);
          } catch {}
        }
        void this.detectTransport(pc);
      } else if (pc.connectionState === "failed") {
        if (!this.lanDirect && !isRelayFallback && !this.relayRequested) {
          void this.triggerRelayFallback(httpBase, normalizedId, opts);
        } else {
          this.callbacks.onStatus("failed", "Bağlantı kesildi");
        }
      } else if (pc.connectionState === "disconnected") {
        this.callbacks.onStatus("disconnected", "Bağlantı kesildi");
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.closed || this.pc !== pc) return;
      if (
        pc.iceConnectionState === "failed" &&
        !this.lanDirect &&
        !isRelayFallback &&
        !this.relayRequested
      ) {
        void this.triggerRelayFallback(httpBase, normalizedId, opts);
      }
    };

    pc.ondatachannel = (ev) => {
      const ch = ev.channel;
      if (ch.label === DATA_CHANNEL_CONTROL) {
        this.controlCh = ch;
        ch.onclose = () => {
          if (!this.closed && this.pc === pc) this.callbacks.onDisconnect("Bağlantı kesildi");
        };
        ch.onopen = () => {
          clearTimeout(this.directFallbackTimer);
          this.directFallbackTimer = undefined;
          this.sendControl({
            type: "auth",
            password: opts.password,
            resumeToken: opts.resumeToken,
            clientName: opts.clientName ?? (navigator.maxTouchPoints > 0 ? "Mobil Tarayıcı" : "Web Tarayıcı"),
          });
        };
        ch.onmessage = (m) => {
          if (!this.closed && this.pc === pc && typeof m.data === "string") {
            try {
              const parsed = JSON.parse(m.data) as HostControlMessage;
              if (parsed.type === "transport-update") {
                this.transport = parsed.transport;
                this.callbacks.onTransport?.(parsed.transport);
              }
              this.callbacks.onControl(parsed);
            } catch {}
          }
        };
      } else if (ch.label === DATA_CHANNEL_INPUT_MOVE) {
        this.moveCh = ch;
      } else if (ch.label === DATA_CHANNEL_INPUT_STATE) {
        this.stateCh = ch;
      }
    };

    await pc.setRemoteDescription({ type: "offer", sdp });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "answer", peerId, sdp: answer.sdp }));
    }

    if (!this.lanDirect && !isRelayFallback && !this.relayRequested) {
      this.directFallbackTimer = setTimeout(() => {
        if (!this.closed && this.pc === pc && pc.connectionState !== "connected") {
          void this.triggerRelayFallback(httpBase, normalizedId, opts);
        }
      }, DIRECT_ICE_FALLBACK_MS);
    }
  }

  applyPlayoutDelay(lowLatency: boolean): void {
    this.lowLatencyPlayout = lowLatency;
    if (!this.pc) return;
    for (const r of this.pc.getReceivers()) {
      const rec = r as RTCRtpReceiver & {
        playoutDelayHint?: number;
        jitterBufferTarget?: number | null;
      };
      try {
        if ("playoutDelayHint" in rec) rec.playoutDelayHint = lowLatency ? 0 : undefined;
        if ("jitterBufferTarget" in rec) rec.jitterBufferTarget = lowLatency ? 0 : null;
      } catch {}
    }
  }

  sendControl(msg: ClientControlMessage): void {
    if (this.controlCh && this.controlCh.readyState === "open") {
      this.controlCh.send(JSON.stringify(msg));
    }
  }

  sendInput(event: InputEvent, reliable = false): void {
    const encoded = encodeInput(event);
    if (!encoded) return;
    const ch = reliable ? this.stateCh : this.moveCh?.readyState === "open" ? this.moveCh : this.stateCh;
    if (ch && ch.readyState === "open") {
      ch.send(encoded as Uint8Array<ArrayBuffer>);
    }
  }

  disconnect(): void {
    this.closed = true;
    clearTimeout(this.directFallbackTimer);
    this.directFallbackTimer = undefined;
    try {
      this.sendControl({ type: "disconnect" });
    } catch {}
    try {
      this.pc?.close();
    } catch {}
    try {
      this.ws?.close();
    } catch {}
    this.pc = null;
    this.ws = null;
    this.controlCh = null;
    this.moveCh = null;
    this.stateCh = null;
  }
}
