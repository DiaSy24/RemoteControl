import { SIGNAL_WS_CLOSE_CONNECTED, type Role, type SignalMessage } from "@remotecontrol/shared";

interface Attachment {
  role: Role;
  peerId: string;
}

interface WolRecord {
  mac: string;
  targetHost: string;
  port: number;
  updatedAt: number;
}

/**
 * Durable Object coordinating WebRTC signaling (SDP/ICE) for a single host
 * deviceId and storing optional Wake-on-LAN metadata.
 */
export class Room implements DurableObject {
  constructor(private readonly state: DurableObjectState) {
    // Handle plain-text "ping" -> "pong" at the edge without waking the hibernating DO.
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/has-host") {
      return Response.json({ online: this.state.getWebSockets("host").length > 0 });
    }

    if (url.pathname === "/wol") {
      if (request.method === "PUT") {
        const body = (await request.json().catch(() => null)) as Partial<WolRecord> | null;
        if (!body?.mac || !body?.targetHost) {
          return new Response("Missing mac or targetHost", { status: 400 });
        }
        const record: WolRecord = {
          mac: body.mac,
          targetHost: body.targetHost,
          port: typeof body.port === "number" ? body.port : 9,
          updatedAt: Date.now(),
        };
        await this.state.storage.put("wol", record);
        return Response.json({ ok: true });
      }
      if (request.method === "GET") {
        const record = await this.state.storage.get<WolRecord>("wol");
        return Response.json({ ok: true, wol: record ?? null });
      }
      return new Response("Method Not Allowed", { status: 405 });
    }

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }

    const role = (url.searchParams.get("role") === "host" ? "host" : "client") as Role;
    const peerId = role === "host" ? "host" : crypto.randomUUID();

    // If a new host joins, replace any stale host socket.
    if (role === "host") {
      for (const ws of this.state.getWebSockets("host")) {
        try {
          ws.close(1000, "Replaced by new host connection");
        } catch {}
      }
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.state.acceptWebSocket(server, [role, peerId]);
    server.serializeAttachment({ role, peerId } satisfies Attachment);

    if (role === "host") {
      // Notify connected clients that the host is online and inform host about waiting clients.
      for (const ws of this.state.getWebSockets("client")) {
        const att = ws.deserializeAttachment() as Attachment | null;
        this.send(ws, { type: "host-online" });
        if (att?.peerId) {
          this.send(server, { type: "peer-joined", peerId: att.peerId, lanDirect: false });
        }
      }
    } else {
      const hosts = this.state.getWebSockets("host");
      if (hosts.length > 0) {
        this.send(server, { type: "host-online" });
        for (const hostWs of hosts) {
          this.send(hostWs, { type: "peer-joined", peerId, lanDirect: false });
        }
      } else {
        this.send(server, { type: "host-offline" });
      }
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string") return;
    let msg: SignalMessage;
    try {
      msg = JSON.parse(raw) as SignalMessage;
    } catch {
      return;
    }

    if (msg.type === "ping") {
      this.send(ws, { type: "pong", t: msg.t });
      return;
    }

    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att) return;

    if (att.role === "host") {
      if ("peerId" in msg && msg.peerId) {
        for (const target of this.state.getWebSockets(msg.peerId)) {
          this.send(target, msg);
        }
      }
    } else {
      // Stamp client's authoritative peerId when forwarding to host.
      const forwarded = { ...msg, peerId: att.peerId } as SignalMessage;
      for (const hostWs of this.state.getWebSockets("host")) {
        this.send(hostWs, forwarded);
      }
    }
  }

  async webSocketClose(ws: WebSocket, code = 1000, reason = ""): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att) return;

    if (att.role === "host") {
      const remainingHosts = this.state.getWebSockets("host").filter((s) => s !== ws);
      if (remainingHosts.length === 0) {
        for (const clientWs of this.state.getWebSockets("client")) {
          this.send(clientWs, { type: "host-offline" });
        }
      }
    } else {
      // Client intentionally closed signaling WS after WebRTC P2P connected.
      if (code === 1000 && reason === SIGNAL_WS_CLOSE_CONNECTED) {
        return;
      }
      for (const hostWs of this.state.getWebSockets("host")) {
        this.send(hostWs, { type: "peer-left", peerId: att.peerId });
      }
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  private send(ws: WebSocket, msg: SignalMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {}
  }
}
