export { Room } from "./room.js";

export interface Env {
  ROOMS: DurableObjectNamespace;
  ASSETS?: Fetcher;
  ACCESS_TOKEN?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
}

const FALLBACK_ICE: RTCIceServer[] = [
  { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] },
];

function corsHeaders(request: Request): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": request.headers.get("Origin") ?? "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

function checkToken(request: Request, env: Env): boolean {
  if (!env.ACCESS_TOKEN) return true;
  const url = new URL(request.url);
  const queryToken = url.searchParams.get("token");
  const auth = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  return queryToken === env.ACCESS_TOKEN || auth === env.ACCESS_TOKEN;
}

async function fetchTurnCredentials(env: Env): Promise<RTCIceServer[]> {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) {
    return FALLBACK_ICE;
  }
  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ttl: 86400 }),
      },
    );
    if (!res.ok) return FALLBACK_ICE;
    const data = (await res.json()) as { iceServers?: RTCIceServer | RTCIceServer[] };
    if (!data.iceServers) return FALLBACK_ICE;
    return Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
  } catch {
    return FALLBACK_ICE;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json(
        { ok: true, service: "remotecontrol-signal", ts: Date.now() },
        { headers: corsHeaders(request) },
      );
    }

    if (url.pathname === "/api/ice") {
      if (!checkToken(request, env)) {
        return new Response("Unauthorized", { status: 401, headers: corsHeaders(request) });
      }
      const iceServers = await fetchTurnCredentials(env);
      return Response.json({ iceServers }, { headers: corsHeaders(request) });
    }

    if (url.pathname === "/ws") {
      if (!checkToken(request, env)) {
        return new Response("Unauthorized", { status: 401 });
      }
      const deviceId = url.searchParams.get("deviceId")?.trim();
      if (!deviceId) {
        return new Response("Missing deviceId", { status: 400 });
      }
      const stub = env.ROOMS.get(env.ROOMS.idFromName(deviceId));
      return stub.fetch(request);
    }

    if (url.pathname === "/api/wol-info") {
      if (!checkToken(request, env)) {
        return new Response("Unauthorized", { status: 401, headers: corsHeaders(request) });
      }
      const deviceId = url.searchParams.get("deviceId")?.trim();
      if (!deviceId) {
        return new Response("Missing deviceId", { status: 400, headers: corsHeaders(request) });
      }
      const stub = env.ROOMS.get(env.ROOMS.idFromName(deviceId));
      const innerUrl = new URL("/wol", request.url);
      const res = await stub.fetch(new Request(innerUrl, request));
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(corsHeaders(request))) headers.set(k, v);
      return new Response(res.body, { status: res.status, headers });
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("RemoteControl Signaling Server", { status: 200 });
  },
};
