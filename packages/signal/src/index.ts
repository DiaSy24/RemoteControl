import { DEFAULT_STUN_SERVERS, normalizeDeviceId } from "@remotecontrol/shared";
export { Room } from "./room.js";

export interface Env {
  ROOMS: DurableObjectNamespace;
  ASSETS?: Fetcher;
  ACCESS_TOKEN?: string;
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  TURN_KEY_SECRET?: string;
}

const FALLBACK_ICE: RTCIceServer[] = DEFAULT_STUN_SERVERS;

const TURN_TTL_SECONDS = 3600;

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

function sanitizeTurnIceServers(raw: RTCIceServer | RTCIceServer[]): RTCIceServer[] {
  const list = Array.isArray(raw) ? raw : [raw];
  const cleaned: RTCIceServer[] = [];

  for (const entry of list) {
    if (!entry || !entry.urls) continue;
    const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls]).filter(
      (u) => typeof u === "string" && !u.includes(":53?") && !u.endsWith(":53"),
    );
    if (urls.length === 0) continue;
    cleaned.push({ ...entry, urls });
  }

  return cleaned.length > 0 ? cleaned : FALLBACK_ICE;
}

async function fetchTurnCredentials(env: Env, deviceId: string): Promise<RTCIceServer[]> {
  const keyId = env.TURN_KEY_ID?.trim();
  const apiToken = (env.TURN_KEY_API_TOKEN || env.TURN_KEY_SECRET)?.trim();
  if (!keyId || !apiToken) {
    return FALLBACK_ICE;
  }

  // Only issue TURN credentials when a real host is currently online in that device room
  // so anonymous internet scanners cannot burn TURN bandwidth quota.
  try {
    const stub = env.ROOMS.get(env.ROOMS.idFromName(deviceId));
    const statusRes = await stub.fetch("https://room.internal/has-host");
    const status = (await statusRes.json().catch(() => null)) as { online?: boolean } | null;
    if (!status?.online) {
      return FALLBACK_ICE;
    }
  } catch {
    return FALLBACK_ICE;
  }

  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ttl: TURN_TTL_SECONDS }),
      },
    );
    if (!res.ok) return FALLBACK_ICE;
    const data = (await res.json()) as { iceServers?: RTCIceServer | RTCIceServer[] };
    if (!data.iceServers) return FALLBACK_ICE;
    return sanitizeTurnIceServers(data.iceServers);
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
      const turnConfigured = Boolean(
        env.TURN_KEY_ID?.trim() && (env.TURN_KEY_API_TOKEN || env.TURN_KEY_SECRET)?.trim(),
      );
      return Response.json(
        { ok: true, service: "remotecontrol-signal", turn: turnConfigured, ts: Date.now() },
        { headers: corsHeaders(request) },
      );
    }

    if (url.pathname === "/api/ice") {
      if (!checkToken(request, env)) {
        return new Response("Unauthorized", { status: 401, headers: corsHeaders(request) });
      }
      const rawDeviceId = url.searchParams.get("deviceId");
      const deviceId = rawDeviceId ? normalizeDeviceId(rawDeviceId) : "";
      if (rawDeviceId !== null && !deviceId) {
        return new Response("Invalid deviceId", { status: 400, headers: corsHeaders(request) });
      }
      const mode = url.searchParams.get("mode")?.toLowerCase();
      const relayParam = url.searchParams.get("relay");
      const stunOnly = mode === "stun" || relayParam === "0" || relayParam === "false";
      const iceServers =
        deviceId && !stunOnly ? await fetchTurnCredentials(env, deviceId) : FALLBACK_ICE;
      return Response.json({ iceServers }, { headers: corsHeaders(request) });
    }

    if (url.pathname === "/ws") {
      if (!checkToken(request, env)) {
        return new Response("Unauthorized", { status: 401 });
      }
      const deviceId = normalizeDeviceId(url.searchParams.get("deviceId") ?? "");
      if (!deviceId) {
        return new Response("Missing or invalid deviceId", { status: 400 });
      }
      const stub = env.ROOMS.get(env.ROOMS.idFromName(deviceId));
      return stub.fetch(request);
    }

    if (url.pathname === "/api/wol-info") {
      if (!checkToken(request, env)) {
        return new Response("Unauthorized", { status: 401, headers: corsHeaders(request) });
      }
      const deviceId = normalizeDeviceId(url.searchParams.get("deviceId") ?? "");
      if (!deviceId) {
        return new Response("Missing or invalid deviceId", { status: 400, headers: corsHeaders(request) });
      }
      const stub = env.ROOMS.get(env.ROOMS.idFromName(deviceId));
      const innerUrl = new URL("/wol", request.url);
      const res = await stub.fetch(new Request(innerUrl, request));
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(corsHeaders(request))) headers.set(k, v);
      return new Response(res.body, { status: res.status, headers });
    }

    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      const path = url.pathname.toLowerCase();
      const isNoCacheShell =
        path === "/" ||
        path === "/index.html" ||
        path === "/sw.js" ||
        path === "/registersw.js" ||
        path === "/manifest.webmanifest" ||
        (assetRes.headers.get("Content-Type") || "").includes("text/html");
      if (isNoCacheShell) {
        const headers = new Headers(assetRes.headers);
        headers.set("Cache-Control", "no-cache, no-store, must-revalidate");
        return new Response(assetRes.body, {
          status: assetRes.status,
          statusText: assetRes.statusText,
          headers,
        });
      }
      return assetRes;
    }

    return new Response("RemoteControl Signaling Server", { status: 200 });
  },
};
