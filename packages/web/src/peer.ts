import {
  DATA_CHANNEL_CONTROL,
  DATA_CHANNEL_INPUT_MOVE,
  DATA_CHANNEL_INPUT_STATE,
  encodeInput,
  normalizeDeviceId,
  type ClientControlMessage,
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
}

export class RemotePeerClient {
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private controlCh: RTCDataChannel | null = null;
  private moveCh: RTCDataChannel | null = null;
  private stateCh: RTCDataChannel | null = null;
  private lowLatencyPlayout = true;
  private closed = false;
  lanDirect = false;

  constructor(private readonly callbacks: PeerCallbacks) {}

  get peerConnection(): RTCPeerConnection | null {
    return this.pc;
  }

  async connect(opts: ConnectOptions): Promise<void> {
    this.disconnect();
    this.closed = false;
    this.lanDirect = Boolean(opts.lanDirect);

    const httpBase = opts.baseUrl.replace(/\/+$/, "");
    const wsBase = httpBase.replace(/^http/i, "ws");
    const normalizedId = opts.deviceId ? normalizeDeviceId(opts.deviceId) || opts.deviceId.trim() : "";

    let iceServers: RTCIceServer[] = [];
    if (!this.lanDirect) {
      try {
        const iceUrl = new URL(`${httpBase}/api/ice`);
        if (normalizedId) iceUrl.searchParams.set("deviceId", normalizedId);
        if (opts.accessToken) iceUrl.searchParams.set("token", opts.accessToken);
        const res = await fetch(iceUrl);
        if (res.ok) {
          const data = (await res.json()) as { iceServers?: RTCIceServer[]; lanDirect?: boolean };
          if (data.lanDirect) this.lanDirect = true;
          iceServers = Array.isArray(data.iceServers) ? data.iceServers : [];
        }
      } catch {
        iceServers = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
      }
    }

    if (this.closed) return;
    const wsUrl = new URL(`${wsBase}/ws`);
    wsUrl.searchParams.set("role", "client");
    if (normalizedId) wsUrl.searchParams.set("deviceId", normalizedId);
    if (opts.accessToken) wsUrl.searchParams.set("token", opts.accessToken);

    this.callbacks.onStatus("connecting", this.lanDirect ? "Yerel ağa doğrudan bağlanılıyor..." : "Bilgisayar aranıyor...");
    const ws = new WebSocket(wsUrl.toString());
    this.ws = ws;

    ws.onmessage = async (ev) => {
      if (this.closed) return;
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
        this.callbacks.onStatus("connecting", "Bilgisayar bulundu, doğrulama bekleniyor...");
        return;
      }

      if (msg.type === "offer") {
        if (msg.lanDirect) this.lanDirect = true;
        try {
          await this.handleOffer(msg.peerId, msg.sdp, iceServers, opts);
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
      if (!this.closed && this.pc?.connectionState !== "connected") this.callbacks.onStatus("error", "Sinyal bağlantısı kurulamadı");
    };

    ws.onclose = () => {
      if (!this.closed && (!this.pc || this.pc.connectionState !== "connected")) {
        this.callbacks.onStatus("closed", "Bağlantı kapandı");
      }
    };
  }

  private async handleOffer(
    peerId: string,
    sdp: string,
    iceServers: RTCIceServer[],
    opts: ConnectOptions,
  ): Promise<void> {
    if (this.pc) {
      try { this.pc.close(); } catch {}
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
      if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        this.callbacks.onStatus(pc.connectionState, "Bağlantı kesildi");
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
              this.callbacks.onControl(JSON.parse(m.data) as HostControlMessage);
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
    this.ws?.send(JSON.stringify({ type: "answer", peerId, sdp: answer.sdp }));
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
    try { this.sendControl({ type: "disconnect" }); } catch {}
    try { this.pc?.close(); } catch {}
    try { this.ws?.close(); } catch {}
    this.pc = null;
    this.ws = null;
    this.controlCh = null;
    this.moveCh = null;
    this.stateCh = null;
  }
}
