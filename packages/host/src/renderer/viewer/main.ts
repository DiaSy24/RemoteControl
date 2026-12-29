import { icon, escapeHtml } from "../../../../shared/src/ui.js";
import {
  DATA_CHANNEL_CONTROL,
  DATA_CHANNEL_INPUT_MOVE,
  DATA_CHANNEL_INPUT_STATE,
  DEFAULT_STREAM_CONFIG,
  DEFAULT_STUN_SERVERS,
  DIRECT_ICE_FALLBACK_MS,
  LAN_PROBE_TIMEOUT_MS,
  SIGNAL_WS_CLOSE_CONNECTED,
  GamepadButtonMask,
  MouseButtonCode,
  STREAM_CODEC_OPTIONS,
  STREAM_FPS_OPTIONS,
  STREAM_SCALE_OPTIONS,
  classifyIceCandidatePair,
  encodeInput,
  formatTransportLabel,
  getTransportTone,
  normalizeDeviceId,
  type BlackoutState,
  type ClientControlMessage,
  type ConnectionTransport,
  type HostControlMessage,
  type InputEvent,
  type LanEndpointHint,
  type ScreenInfo,
  type SignalMessage,
  type StreamCodec,
  type StreamConfig,
  type StreamContentMode,
  type StreamFps,
  type StreamScale,
} from "@remotecontrol/shared";

const params = new URLSearchParams(location.search);
const targetName = params.get("name") || "Uzak Bilgisayar";
const lanAddress = params.get("lanAddress") || "";
const lanPort = Number(params.get("lanPort") || 48210);
const rawDeviceId = params.get("deviceId") || "";
const deviceId = normalizeDeviceId(rawDeviceId) || rawDeviceId.trim();
const signalUrl = params.get("signalUrl") || "";
const accessToken = params.get("accessToken") || "";
const presetPassword = params.get("password") || "";
const connectMode = (params.get("connectMode") || "auto") as "auto" | "lan" | "wan";

const videoWrap = document.getElementById("video-wrap")!;
const videoEl = document.getElementById("remote-video") as HTMLVideoElement;
const hostTitleEl = document.getElementById("host-title")!;
const transportBadge = document.getElementById("transport-badge")!;
const gamepadBadge = document.getElementById("gamepad-badge")!;
const hudEl = document.getElementById("hud")!;
const drawerEl = document.getElementById("stream-drawer")!;
const keysMenuEl = document.getElementById("keys-menu")!;
const authOverlay = document.getElementById("auth-overlay")!;
const authStatus = document.getElementById("auth-status")!;
const authForm = document.getElementById("auth-form") as HTMLFormElement;
const authPasswordInput = document.getElementById("auth-password") as HTMLInputElement;
const btnPointerLock = document.getElementById("btn-pointer-lock")!;
const btnHud = document.getElementById("btn-hud")!;
const btnStreamPanel = document.getElementById("btn-stream-panel")!;
const btnKeys = document.getElementById("btn-keys")!;
const btnBlackout = document.getElementById("btn-blackout")!;
const btnFullscreen = document.getElementById("btn-fullscreen")!;
const btnDisconnect = document.getElementById("btn-disconnect")!;

hostTitleEl.textContent = targetName;
document.querySelectorAll<HTMLElement>("[data-icon]").forEach(el => {
  el.insertAdjacentHTML("afterbegin", icon(el.dataset.icon as Parameters<typeof icon>[0]));
  el.title ||= el.getAttribute("aria-label") || "";
});

let ws: WebSocket | null = null;
let pc: RTCPeerConnection | null = null;
let controlCh: RTCDataChannel | null = null;
let moveCh: RTCDataChannel | null = null;
let stateCh: RTCDataChannel | null = null;
let authenticated = false;
let incomingStream: MediaStream | undefined;
function playStream(): void {
  if (!authenticated || !incomingStream) return;
  videoEl.srcObject = incomingStream;
  void videoEl.play().catch(() => {});
}
let lanDirect = Boolean(lanAddress) && connectMode !== "wan";
let currentTransport: ConnectionTransport = lanDirect ? "lan-direct" : "wan-p2p";
let directFallbackTimer: ReturnType<typeof setTimeout> | undefined;
let signalingClosedIntentionally = false;
let relayRequested = false;
let lanUpgradeTried = false;
let relayIceServers: RTCIceServer[] = DEFAULT_STUN_SERVERS;
let screens: ScreenInfo[] = [];
let activeScreenId = "";
let streamConfig: StreamConfig = { ...DEFAULT_STREAM_CONFIG };
let blackoutState: BlackoutState | null = null;
let hudVisible = false;
let renderedFrames = 0;
let lastFpsSampleAt = performance.now();
let currentRenderFps = 0;
let lastBytesReceived = 0;
let lastBytesAt = performance.now();

const clientOriginId = `viewer-${Math.random().toString(36).slice(2)}`;
let lastLocalClipboard = "";

// Coalesced relative mouse delta buffer for ultra-smooth FPS look
let pendingRelDx = 0;
let pendingRelDy = 0;
let relFlushScheduled = false;

function resumeStorageKey(): string {
  if (deviceId) return `rc:resume:dev:${deviceId}`;
  return `rc:resume:${lanAddress ? `${lanAddress}:${lanPort}` : signalUrl}:${deviceId}`;
}

function loadSavedResumeToken(): string | undefined {
  const primary = localStorage.getItem(resumeStorageKey());
  if (primary) return primary;
  const legacyKey = `rc:resume:${lanAddress ? `${lanAddress}:${lanPort}` : signalUrl}:${deviceId}`;
  return localStorage.getItem(legacyKey) || undefined;
}

function updateTransportBadge(transport: ConnectionTransport): void {
  currentTransport = transport;
  lanDirect = transport === "lan-direct" || transport === "lan-p2p";
  transportBadge.textContent = formatTransportLabel(transport);
  transportBadge.className = `pill ${getTransportTone(transport)}`;
}

async function detectViewerTransport(conn: RTCPeerConnection, isLanDirect: boolean): Promise<void> {
  if (isLanDirect) {
    updateTransportBadge("lan-direct");
    return;
  }
  try {
    const report = await conn.getStats();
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

    if (!hasSelected) return;
    const local = selectedLocalId ? candidates.get(selectedLocalId) : undefined;
    const remote = selectedRemoteId ? candidates.get(selectedRemoteId) : undefined;
    updateTransportBadge(classifyIceCandidatePair(local, remote, false));
  } catch {}
}

async function probeLanEndpoint(
  address: string,
  port: number,
  expectedDeviceId: string,
  timeoutMs = LAN_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  try {
    const res = await fetch(`http://${address}:${port}/api/info`, {
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { lanDirect?: boolean; deviceId?: string };
    if (!data.lanDirect) return false;
    if (expectedDeviceId && data.deviceId) {
      return normalizeDeviceId(data.deviceId) === expectedDeviceId;
    }
    return true;
  } catch {
    return false;
  }
}

async function probeFirstReachableLanHint(
  hints: LanEndpointHint[],
  expectedDeviceId: string,
  skipAddress?: string,
): Promise<LanEndpointHint | null> {
  const candidates = hints.filter((h) => h.address && h.port > 0 && h.address !== skipAddress);
  if (candidates.length === 0) return null;
  const results = await Promise.all(
    candidates.map(async (hint) =>
      (await probeLanEndpoint(hint.address, hint.port, expectedDeviceId, 1000)) ? hint : null,
    ),
  );
  return results.find((h): h is LanEndpointHint => h !== null) ?? null;
}

function sendControl(msg: ClientControlMessage): void {
  if (controlCh && controlCh.readyState === "open") {
    controlCh.send(JSON.stringify(msg));
  }
}

function sendInput(event: InputEvent, reliable = false): void {
  if (!authenticated) return;
  const encoded = encodeInput(event);
  if (!encoded) return;
  const ch = reliable ? stateCh : moveCh?.readyState === "open" ? moveCh : stateCh;
  if (ch && ch.readyState === "open") {
    ch.send(encoded as Uint8Array<ArrayBuffer>);
  }
}

function applyLowLatencyPlayout(conn: RTCPeerConnection, enabled: boolean): void {
  for (const receiver of conn.getReceivers()) {
    const r = receiver as RTCRtpReceiver & {
      playoutDelayHint?: number;
      jitterBufferTarget?: number | null;
    };
    try {
      if ("playoutDelayHint" in r) r.playoutDelayHint = enabled ? 0 : undefined;
      if ("jitterBufferTarget" in r) r.jitterBufferTarget = enabled ? 0 : null;
    } catch {}
  }
}

function mapToVideoNormalized(clientX: number, clientY: number): { x: number; y: number } | null {
  const rect = videoEl.getBoundingClientRect();
  const vw = videoEl.videoWidth || rect.width;
  const vh = videoEl.videoHeight || rect.height;
  if (vw === 0 || vh === 0) return null;

  const elementAspect = rect.width / rect.height;
  const videoAspect = vw / vh;
  let left = rect.left;
  let top = rect.top;
  let width = rect.width;
  let height = rect.height;
  if (videoAspect > elementAspect) {
    height = rect.width / videoAspect;
    top = rect.top + (rect.height - height) / 2;
  } else {
    width = rect.height * videoAspect;
    left = rect.left + (rect.width - width) / 2;
  }
  if (width === 0 || height === 0) return null;
  const x = (clientX - left) / width;
  const y = (clientY - top) / height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x, y };
}

function browserButtonToCode(button: number): MouseButtonCode {
  switch (button) {
    case 0: return MouseButtonCode.Left;
    case 1: return MouseButtonCode.Middle;
    case 2: return MouseButtonCode.Right;
    case 3: return MouseButtonCode.X1;
    case 4: return MouseButtonCode.X2;
    default: return MouseButtonCode.Left;
  }
}

function scheduleRelativeFlush(): void {
  if (relFlushScheduled) return;
  relFlushScheduled = true;
  queueMicrotask(() => {
    relFlushScheduled = false;
    if (pendingRelDx !== 0 || pendingRelDy !== 0) {
      sendInput({ type: "mouse-move-relative", dx: pendingRelDx, dy: pendingRelDy }, false);
      pendingRelDx = 0;
      pendingRelDy = 0;
    }
  });
}

function renderStreamDrawer(): void {
  const st = streamConfig;
  drawerEl.innerHTML = `
    <h3>Yayın ayarları</h3>
    <div>
      <label>Kare Hızı (FPS)</label>
      <div class="seg">
        ${STREAM_FPS_OPTIONS.map(
          (f) => `<button data-fps="${f}" class="${st.fps === f ? "active" : ""}">${f}</button>`,
        ).join("")}
      </div>
    </div>
    <div>
      <label>İçerik Modu</label>
      <div class="seg">
        <button data-mode="gaming" class="${st.contentMode === "gaming" ? "active" : ""}">Oyun</button>
        <button data-mode="balanced" class="${st.contentMode === "balanced" ? "active" : ""}">Dengeli</button>
        <button data-mode="desktop" class="${st.contentMode === "desktop" ? "active" : ""}">Masaüstü</button>
      </div>
    </div>
    <div>
      <label>Maksimum Bit Hızı: <strong>${st.preset === "auto" ? "Otomatik" : `${st.maxBitrateMbps} Mbps`}</strong></label>
      <input id="dr-bitrate" type="range" min="2" max="60" value="${st.maxBitrateMbps}" />
    </div>
    <div>
      <label>Kodek</label>
      <select id="dr-codec">
        ${STREAM_CODEC_OPTIONS.map(
          (c) => `<option value="${c}" ${st.codec === c ? "selected" : ""}>${c.toUpperCase()}</option>`,
        ).join("")}
      </select>
    </div>
    <div>
      <label>Ölçekleme</label>
      <select id="dr-scale">
        ${STREAM_SCALE_OPTIONS.map(
          (sc) => `<option value="${sc}" ${st.scale === sc ? "selected" : ""}>${sc === "native" ? "Doğal (1:1)" : sc}</option>`,
        ).join("")}
      </select>
    </div>
    ${
      screens.length > 1
        ? `<div>
            <label>Ekran</label>
            <select id="dr-screen">
              ${screens
                .map(
                  (sc) =>
                    `<option value="${escapeHtml(sc.id)}" ${sc.id === activeScreenId ? "selected" : ""}>${escapeHtml(sc.name)} (${sc.refreshRate}Hz)</option>`,
                )
                .join("")}
            </select>
          </div>`
        : ""
    }
    <label style="display:flex;align-items:center;gap:8px;color:var(--ink)">
      <input id="dr-audio" type="checkbox" ${st.audio ? "checked" : ""} /> Sistem sesi
    </label>
    <label style="display:flex;align-items:center;gap:8px;color:var(--ink)">
      <input id="dr-lowlat" type="checkbox" ${st.lowLatencyPlayout ? "checked" : ""} /> Düşük gecikme
    </label>
  `;

  drawerEl.querySelectorAll<HTMLButtonElement>("[data-fps]").forEach((b) => {
    b.onclick = () => sendControl({ type: "stream-config", config: { fps: Number(b.dataset.fps) as StreamFps } });
  });
  drawerEl.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => {
    b.onclick = () =>
      sendControl({ type: "stream-config", config: { contentMode: b.dataset.mode as StreamContentMode } });
  });
  const drBit = document.getElementById("dr-bitrate") as HTMLInputElement;
  drBit.onchange = () =>
    sendControl({ type: "stream-config", config: { preset: "custom", maxBitrateMbps: Number(drBit.value) } });
  const drCodec = document.getElementById("dr-codec") as HTMLSelectElement;
  drCodec.onchange = () =>
    sendControl({ type: "stream-config", config: { codec: drCodec.value as StreamCodec } });
  const drScale = document.getElementById("dr-scale") as HTMLSelectElement;
  drScale.onchange = () =>
    sendControl({ type: "stream-config", config: { scale: drScale.value as StreamScale } });
  const drScreen = document.getElementById("dr-screen") as HTMLSelectElement | null;
  if (drScreen) drScreen.onchange = () => sendControl({ type: "select-screen", screenId: drScreen.value });
  const drAudio = document.getElementById("dr-audio") as HTMLInputElement;
  drAudio.onchange = () => sendControl({ type: "stream-config", config: { audio: drAudio.checked } });
  const drLowLat = document.getElementById("dr-lowlat") as HTMLInputElement;
  drLowLat.onchange = () => {
    streamConfig.lowLatencyPlayout = drLowLat.checked;
    if (pc) applyLowLatencyPlayout(pc, drLowLat.checked);
    sendControl({ type: "stream-config", config: { lowLatencyPlayout: drLowLat.checked } });
  };
}

function handleHostControl(msg: HostControlMessage): void {
  switch (msg.type) {
    case "auth-result":
      if (msg.ok) {
        authenticated = true;
        authPasswordInput.value = "";
        playStream();
        videoEl.focus();
        authOverlay.classList.add("hidden");
        if (msg.resumeToken) {
          try { localStorage.setItem(resumeStorageKey(), msg.resumeToken); } catch {}
        }
        screens = msg.screens ?? [];
        activeScreenId = msg.activeScreenId ?? "";
        if (msg.streamConfig) streamConfig = msg.streamConfig;
        if (msg.blackout) blackoutState = msg.blackout;
        if (pc) applyLowLatencyPlayout(pc, streamConfig.lowLatencyPlayout);
        if (msg.transport) {
          updateTransportBadge(msg.transport);
        } else {
          updateTransportBadge(currentTransport);
        }
        if (deviceId && msg.capabilities?.lanAddress && msg.capabilities?.lanPort) {
          void window.rc?.updateSavedDeviceLan(
            deviceId,
            msg.capabilities.lanAddress,
            msg.capabilities.lanPort,
          );
        }
        renderStreamDrawer();
      } else {
        authenticated = false;
        authPasswordInput.value = "";
        localStorage.removeItem(resumeStorageKey());
        authStatus.textContent = msg.error ?? "Şifre hatalı";
        authForm.classList.remove("hidden");
        authPasswordInput.focus();
      }
      break;
    case "transport-update":
      updateTransportBadge(msg.transport);
      break;
    case "stream-config-ack":
      streamConfig = msg.config;
      if (pc) applyLowLatencyPlayout(pc, streamConfig.lowLatencyPlayout);
      renderStreamDrawer();
      break;
    case "screens":
      screens = msg.screens;
      activeScreenId = msg.activeScreenId;
      renderStreamDrawer();
      break;
    case "blackout-state":
      blackoutState = msg.state;
      btnBlackout.classList.toggle("active", msg.state.active);
      break;
    case "clipboard-sync":
      if (msg.originId !== clientOriginId && msg.text) {
        lastLocalClipboard = msg.text;
        void window.rc?.writeClipboardText(msg.text);
      }
      break;
  }
}

const retry = document.getElementById("retry")!;
retry.onclick = () => location.reload();
function disconnected(message = "Bağlantı kesildi."): void {
  if (!retry.classList.contains("hidden")) return;
  authenticated = false;
  clearTimeout(connectTimer);
  clearTimeout(directFallbackTimer);
  directFallbackTimer = undefined;
  clearInterval(statsTimer);
  clearInterval(clipboardTimer);
  cancelAnimationFrame(padFrame);
  if (document.pointerLockElement) document.exitPointerLock();
  pc?.close();
  pc = null;
  ws?.close();
  ws = null;
  incomingStream = undefined;
  videoEl.srcObject = null;
  authOverlay.classList.remove("hidden");
  authForm.classList.add("hidden");
  authStatus.textContent = message;
  transportBadge.textContent = "Çevrimdışı";
  transportBadge.className = "pill";
  retry.classList.remove("hidden");
}

async function fetchRelayIceServers(cleanSignalBase: string): Promise<RTCIceServer[]> {
  try {
    const httpBase = cleanSignalBase.replace(/^ws/i, "http");
    const iceUrl = new URL(`${httpBase}/api/ice`);
    if (deviceId) iceUrl.searchParams.set("deviceId", deviceId);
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

function connectOverWebSocket(wsUrl: string, isLanSocket: boolean, cleanSignalBase: string): void {
  signalingClosedIntentionally = false;
  clearTimeout(directFallbackTimer);
  directFallbackTimer = undefined;
  if (ws) {
    try {
      ws.close(1000, SIGNAL_WS_CLOSE_CONNECTED);
    } catch {}
  }

  const socket = new WebSocket(wsUrl);
  ws = socket;

  const triggerRelayFallback = async (): Promise<void> => {
    if (isLanSocket || relayRequested || socket !== ws) return;
    if (socket.readyState !== WebSocket.OPEN) return;
    if (pc && pc.connectionState === "connected") return;

    relayRequested = true;
    clearTimeout(directFallbackTimer);
    directFallbackTimer = undefined;
    authStatus.textContent = "Doğrudan bağlanılamadı, Cloudflare Relay deneniyor...";
    relayIceServers = await fetchRelayIceServers(cleanSignalBase);
    if (socket === ws && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "request-relay", reason: "direct-ice-timeout" }));
    }
  };

  socket.onmessage = async (ev) => {
    if (socket !== ws) return;
    const msg = JSON.parse(String(ev.data)) as SignalMessage;
    if (msg.type === "host-offline") {
      disconnected("Uzak bilgisayar çevrimdışı.");
      return;
    }
    if (msg.type === "bye") return disconnected(msg.reason);
    if (msg.type === "offer") {
      // Bonus auto-LAN upgrade: if UDP discovery was blocked but Host sent LAN hints over WAN,
      // probe them directly and switch to 0-Cloudflare LAN Direct when reachable.
      if (
        !isLanSocket &&
        !msg.lanDirect &&
        !msg.relayFallback &&
        !lanUpgradeTried &&
        connectMode !== "wan" &&
        msg.lanHints &&
        msg.lanHints.length > 0
      ) {
        lanUpgradeTried = true;
        const hit = await probeFirstReachableLanHint(msg.lanHints, deviceId, lanAddress);
        if (hit && socket === ws) {
          signalingClosedIntentionally = true;
          try {
            socket.close(1000, SIGNAL_WS_CLOSE_CONNECTED);
          } catch {}
          authStatus.textContent = `Yerel ağ bulundu, doğrudan bağlanılıyor (${hit.address}:${hit.port})...`;
          connectOverWebSocket(`ws://${hit.address}:${hit.port}/ws?role=client`, true, cleanSignalBase);
          return;
        }
      }

      const offerLanDirect = Boolean(msg.lanDirect || isLanSocket);
      lanDirect = offerLanDirect;
      const offerIceServers = offerLanDirect
        ? []
        : msg.relayFallback
          ? relayIceServers
          : DEFAULT_STUN_SERVERS;

      clearTimeout(directFallbackTimer);
      directFallbackTimer = undefined;

      const conn = new RTCPeerConnection({
        iceServers: offerIceServers,
        bundlePolicy: "max-bundle",
        rtcpMuxPolicy: "require",
      });
      authenticated = false;
      videoEl.srcObject = null;
      incomingStream = undefined;
      authOverlay.classList.remove("hidden");
      pc?.close();
      pc = conn;

      conn.onconnectionstatechange = () => {
        if (pc !== conn) return;
        if (conn.connectionState === "connected") {
          clearTimeout(directFallbackTimer);
          directFallbackTimer = undefined;
          if (!offerLanDirect && socket === ws && socket.readyState === WebSocket.OPEN) {
            signalingClosedIntentionally = true;
            try {
              socket.close(1000, SIGNAL_WS_CLOSE_CONNECTED);
            } catch {}
          }
          void detectViewerTransport(conn, offerLanDirect);
        } else if (conn.connectionState === "failed") {
          if (!offerLanDirect && !msg.relayFallback && !relayRequested) {
            void triggerRelayFallback();
          } else {
            disconnected();
          }
        } else if (conn.connectionState === "disconnected" && authenticated) {
          disconnected();
        }
      };

      conn.oniceconnectionstatechange = () => {
        if (pc !== conn) return;
        if (
          conn.iceConnectionState === "failed" &&
          !offerLanDirect &&
          !msg.relayFallback &&
          !relayRequested
        ) {
          void triggerRelayFallback();
        }
      };

      conn.onicecandidate = (e) => {
        if (e.candidate && ws === socket && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({ type: "candidate", peerId: msg.peerId, candidate: e.candidate.toJSON() }),
          );
        }
      };

      conn.ontrack = (e) => {
        if (e.streams[0]) {
          if (pc !== conn) return;
          incomingStream = e.streams[0];
          playStream();
        }
        applyLowLatencyPlayout(conn, streamConfig.lowLatencyPlayout);
      };

      conn.ondatachannel = (e) => {
        const ch = e.channel;
        if (ch.label === DATA_CHANNEL_CONTROL) {
          controlCh = ch;
          ch.onclose = () => {
            if (pc === conn) disconnected();
          };
          ch.onopen = () => {
            clearTimeout(connectTimer);
            clearTimeout(directFallbackTimer);
            directFallbackTimer = undefined;
            const savedToken = loadSavedResumeToken();
            if (presetPassword || savedToken) {
              sendControl({
                type: "auth",
                password: presetPassword || undefined,
                resumeToken: presetPassword ? undefined : savedToken,
                clientName: "Desktop Viewer",
              });
            } else {
              authStatus.textContent = "Erişim şifresini girin:";
              authForm.classList.remove("hidden");
              authPasswordInput.focus();
            }
          };
          ch.onmessage = (m) => {
            if (pc === conn && typeof m.data === "string") {
              handleHostControl(JSON.parse(m.data) as HostControlMessage);
            }
          };
        } else if (ch.label === DATA_CHANNEL_INPUT_MOVE) {
          moveCh = ch;
        } else if (ch.label === DATA_CHANNEL_INPUT_STATE) {
          stateCh = ch;
        }
      };

      await conn.setRemoteDescription({ type: "offer", sdp: msg.sdp });
      const answer = await conn.createAnswer();
      await conn.setLocalDescription(answer);
      if (ws === socket && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "answer", peerId: msg.peerId, sdp: answer.sdp }));
      }

      if (!offerLanDirect && !msg.relayFallback && !relayRequested) {
        directFallbackTimer = setTimeout(() => {
          if (pc === conn && conn.connectionState !== "connected") {
            void triggerRelayFallback();
          }
        }, DIRECT_ICE_FALLBACK_MS);
      }
    } else if (msg.type === "candidate" && pc) {
      await pc.addIceCandidate(msg.candidate).catch(() => {});
    }
  };

  socket.onerror = () => {
    if (socket !== ws || signalingClosedIntentionally || pc?.connectionState === "connected") return;
    if (!authenticated) disconnected("Bağlantı kurulamadı.");
  };
  socket.onclose = () => {
    if (socket !== ws || signalingClosedIntentionally || pc?.connectionState === "connected") return;
    if (!authenticated) disconnected();
  };
}

async function connect(): Promise<void> {
  const cleanSignalBase = signalUrl.trim().replace(/\/+$/, "");
  const canTryWan = connectMode !== "lan" && Boolean(cleanSignalBase && deviceId);

  // Stage 1: Try Direct LAN first (0 Cloudflare requests) whenever a LAN address is known.
  if (connectMode !== "wan" && lanAddress) {
    authStatus.textContent = `Yerel ağ kontrol ediliyor (${lanAddress}:${lanPort})...`;
    const lanReachable = await probeLanEndpoint(lanAddress, lanPort, deviceId, LAN_PROBE_TIMEOUT_MS);
    if (lanReachable) {
      authStatus.textContent = `Yerel ağdan doğrudan bağlanılıyor (${lanAddress}:${lanPort})...`;
      connectOverWebSocket(`ws://${lanAddress}:${lanPort}/ws?role=client`, true, cleanSignalBase);
      return;
    }
    if (!canTryWan) {
      disconnected("Yerel ağdaki bilgisayara ulaşılamadı.");
      return;
    }
  }

  // Stage 2: Cloudflare signaling + Direct P2P (STUN-only, 0 TURN) -> Stage 3 TURN only if needed.
  if (!canTryWan) {
    clearTimeout(connectTimer);
    authStatus.textContent = "Bilgisayar kodu veya bağlantı adresi eksik.";
    return;
  }

  authStatus.textContent = "Doğrudan bağlantı (P2P) kuruluyor...";
  const wanWsUrl = `${cleanSignalBase.replace(/^http/i, "ws")}/ws?deviceId=${encodeURIComponent(deviceId)}&role=client${accessToken ? `&token=${encodeURIComponent(accessToken)}` : ""}`;
  connectOverWebSocket(wanWsUrl, false, cleanSignalBase);
}

// --- Input Binding (RemotePlay-matched Pointer Events + Double-Click Snapping + Pointer Lock + Scancodes) ---

const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_SLOP_PX = 6;
const viewerCursor = { x: 0.5, y: 0.5 };
const heldMouseButtons = new Set<MouseButtonCode>();
const keys = new Set<string>();
let lastMouseDown:
  | { button: MouseButtonCode; time: number; clientX: number; clientY: number; x: number; y: number }
  | undefined;
let snappedPress: { clientX: number; clientY: number } | undefined;

function menuOpen(): boolean {
  return !drawerEl.classList.contains("hidden") || !keysMenuEl.classList.contains("hidden");
}

function releaseHeldMouseButtons(button?: MouseButtonCode): void {
  const rel = document.pointerLockElement === videoEl;
  for (const held of [...heldMouseButtons]) {
    if (button !== undefined && held !== button) continue;
    heldMouseButtons.delete(held);
    sendInput(
      {
        type: "mouse-button",
        button: held,
        down: false,
        x: rel ? 0 : viewerCursor.x,
        y: rel ? 0 : viewerCursor.y,
        relative: rel,
      },
      true,
    );
  }
  if (heldMouseButtons.size === 0) snappedPress = undefined;
}

function releaseHeldKeys(): void {
  for (const code of keys) {
    sendInput({ type: "key", code, down: false }, true);
  }
  keys.clear();
}

videoWrap.addEventListener("contextmenu", (e) => e.preventDefault());

videoWrap.addEventListener("pointerdown", (e) => {
  if (!authenticated || menuOpen()) return;
  videoEl.focus();
  e.preventDefault();
  const rel = document.pointerLockElement === videoEl;
  const button = browserButtonToCode(e.button);
  if (rel) {
    heldMouseButtons.add(button);
    sendInput({ type: "mouse-button", button, down: true, x: 0, y: 0, relative: true }, true);
    return;
  }

  const pos = mapToVideoNormalized(e.clientX, e.clientY);
  if (!pos) return;
  try {
    videoWrap.setPointerCapture(e.pointerId);
  } catch {}
  const now = performance.now();
  const last = lastMouseDown;
  const snap =
    last !== undefined &&
    last.button === button &&
    now - last.time < DOUBLE_CLICK_MS &&
    Math.hypot(e.clientX - last.clientX, e.clientY - last.clientY) <= DOUBLE_CLICK_SLOP_PX;
  viewerCursor.x = snap ? last.x : pos.x;
  viewerCursor.y = snap ? last.y : pos.y;
  snappedPress = snap ? { clientX: e.clientX, clientY: e.clientY } : undefined;
  lastMouseDown = snap
    ? undefined
    : { button, time: now, clientX: e.clientX, clientY: e.clientY, x: viewerCursor.x, y: viewerCursor.y };
  sendInput({ type: "mouse-move", x: viewerCursor.x, y: viewerCursor.y }, false);
  heldMouseButtons.add(button);
  sendInput(
    { type: "mouse-button", button, down: true, x: viewerCursor.x, y: viewerCursor.y, relative: false },
    true,
  );
});

videoWrap.addEventListener("pointermove", (e) => {
  if (!authenticated || menuOpen()) return;
  if (document.pointerLockElement === videoEl) {
    pendingRelDx += e.movementX;
    pendingRelDy += e.movementY;
    scheduleRelativeFlush();
    return;
  }
  if (snappedPress) {
    if (Math.hypot(e.clientX - snappedPress.clientX, e.clientY - snappedPress.clientY) <= DOUBLE_CLICK_SLOP_PX) {
      return;
    }
    snappedPress = undefined;
  }
  const pos = mapToVideoNormalized(e.clientX, e.clientY);
  if (!pos) return;
  viewerCursor.x = pos.x;
  viewerCursor.y = pos.y;
  sendInput({ type: "mouse-move", x: viewerCursor.x, y: viewerCursor.y }, false);
});

function onViewerPointerUp(e: PointerEvent): void {
  if (!authenticated) {
    heldMouseButtons.clear();
    snappedPress = undefined;
    return;
  }
  releaseHeldMouseButtons(e.type === "pointerup" ? browserButtonToCode(e.button) : undefined);
}

videoWrap.addEventListener("pointerup", onViewerPointerUp);
videoWrap.addEventListener("pointercancel", onViewerPointerUp);
videoWrap.addEventListener("lostpointercapture", onViewerPointerUp);

videoWrap.addEventListener(
  "wheel",
  (e) => {
    if (!authenticated || menuOpen()) return;
    e.preventDefault();
    sendInput({ type: "wheel", deltaX: e.deltaX, deltaY: e.deltaY }, false);
  },
  { passive: false },
);

window.addEventListener("blur", () => {
  releaseHeldKeys();
  releaseHeldMouseButtons();
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    releaseHeldKeys();
    releaseHeldMouseButtons();
  }
});

window.addEventListener("keydown", (e) => {
  if (!authenticated || menuOpen() || (e.target as Element)?.closest?.("button,select,input")) return;
  if (e.ctrlKey && e.altKey && e.code === "KeyG") {
    e.preventDefault();
    togglePointerLock();
    return;
  }
  if (e.ctrlKey && e.altKey && e.code === "KeyS") {
    e.preventDefault();
    toggleHud();
    return;
  }
  if (e.code === "F11") {
    e.preventDefault();
    void window.rc?.toggleFullscreen();
    return;
  }
  keys.add(e.code);
  e.preventDefault();
  sendInput({ type: "key", code: e.code, down: true }, true);
});

window.addEventListener("keyup", (e) => {
  if (!authenticated || !keys.delete(e.code)) return;
  e.preventDefault();
  sendInput({ type: "key", code: e.code, down: false }, true);
});

document.addEventListener("pointerlockchange", () => {
  const locked = document.pointerLockElement === videoEl;
  btnPointerLock.classList.toggle("active", locked);
});

function togglePointerLock(): void {
  if (document.pointerLockElement === videoEl) {
    document.exitPointerLock();
  } else {
    void videoEl.requestPointerLock?.();
  }
}

function toggleHud(): void {
  hudVisible = !hudVisible;
  hudEl.classList.toggle("hidden", !hudVisible);
  btnHud.classList.toggle("active", hudVisible);
}

// --- Gamepad Polling Loop (60-120 Hz) ---
let lastPadSig = "";
function pollGamepads(): void {
  const pads = navigator.getGamepads?.() ?? [];
  const active = pads.find((p) => p && p.connected) ?? null;
  gamepadBadge.classList.toggle("hidden", !active);

  if (active && authenticated && !menuOpen()) {
    let buttons = 0;
    const b = active.buttons;
    if (b[0]?.pressed) buttons |= GamepadButtonMask.A;
    if (b[1]?.pressed) buttons |= GamepadButtonMask.B;
    if (b[2]?.pressed) buttons |= GamepadButtonMask.X;
    if (b[3]?.pressed) buttons |= GamepadButtonMask.Y;
    if (b[4]?.pressed) buttons |= GamepadButtonMask.LB;
    if (b[5]?.pressed) buttons |= GamepadButtonMask.RB;
    if (b[8]?.pressed) buttons |= GamepadButtonMask.Back;
    if (b[9]?.pressed) buttons |= GamepadButtonMask.Start;
    if (b[10]?.pressed) buttons |= GamepadButtonMask.LStick;
    if (b[11]?.pressed) buttons |= GamepadButtonMask.RStick;
    if (b[12]?.pressed) buttons |= GamepadButtonMask.DpadUp;
    if (b[13]?.pressed) buttons |= GamepadButtonMask.DpadDown;
    if (b[14]?.pressed) buttons |= GamepadButtonMask.DpadLeft;
    if (b[15]?.pressed) buttons |= GamepadButtonMask.DpadRight;
    if (b[16]?.pressed) buttons |= GamepadButtonMask.Guide;

    const lx = Math.round((active.axes[0] ?? 0) * 32767);
    const ly = Math.round((active.axes[1] ?? 0) * 32767);
    const rx = Math.round((active.axes[2] ?? 0) * 32767);
    const ry = Math.round((active.axes[3] ?? 0) * 32767);
    const lt = Math.round((b[6]?.value ?? 0) * 255);
    const rt = Math.round((b[7]?.value ?? 0) * 255);

    const sig = `${buttons}:${lx}:${ly}:${rx}:${ry}:${lt}:${rt}`;
    if (sig !== lastPadSig) {
      lastPadSig = sig;
      sendInput({ type: "gamepad", padIndex: active.index, buttons, lx, ly, rx, ry, lt, rt }, false);
    }
  }
  padFrame = requestAnimationFrame(pollGamepads);
}
let padFrame = requestAnimationFrame(pollGamepads);

// --- Telemetry HUD (requestVideoFrameCallback + RTCStatsReport) ---
if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
  const onFrame = () => {
    renderedFrames++;
    const now = performance.now();
    if (now - lastFpsSampleAt >= 1000) {
      currentRenderFps = Math.round((renderedFrames * 1000) / (now - lastFpsSampleAt));
      renderedFrames = 0;
      lastFpsSampleAt = now;
    }
    (videoEl as HTMLVideoElement & { requestVideoFrameCallback: (cb: () => void) => void }).requestVideoFrameCallback(onFrame);
  };
  (videoEl as HTMLVideoElement & { requestVideoFrameCallback: (cb: () => void) => void }).requestVideoFrameCallback(onFrame);
}

const statsTimer = setInterval(async () => {
  if (!pc || !hudVisible) return;
  try {
    const report = await pc.getStats();
    let bitrateMbps = 0;
    let rttMs = 0;
    let jitterMs = 0;
    let lossPct = 0;
    let codecName = "—";
    let dropped = 0;
    const codecMap = new Map<string, string>();

    report.forEach((s) => {
      if (s.type === "codec" && s.mimeType?.startsWith("video/")) {
        codecMap.set(s.id, s.mimeType.replace("video/", ""));
      }
    });

    report.forEach((s) => {
      if (s.type === "inbound-rtp" && s.kind === "video") {
        const now = performance.now();
        const dt = (now - lastBytesAt) / 1000;
        if (dt > 0 && lastBytesReceived > 0) {
          bitrateMbps = ((s.bytesReceived - lastBytesReceived) * 8) / dt / 1_000_000;
        }
        lastBytesReceived = s.bytesReceived ?? 0;
        lastBytesAt = now;
        jitterMs = (s.jitter ?? 0) * 1000;
        const total = (s.packetsReceived ?? 0) + (s.packetsLost ?? 0);
        lossPct = total > 0 ? ((s.packetsLost ?? 0) / total) * 100 : 0;
        dropped = s.framesDropped ?? 0;
        if (s.codecId && codecMap.has(s.codecId)) codecName = codecMap.get(s.codecId)!;
      }
      if (s.type === "candidate-pair" && s.state === "succeeded" && s.currentRoundTripTime !== undefined) {
        rttMs = s.currentRoundTripTime * 1000;
      }
    });

    hudEl.innerHTML = `
          <div class="hud-row"><span>${currentRenderFps} FPS · ${bitrateMbps.toFixed(1)} Mbps · ${rttMs.toFixed(0)} ms</span></div>
          <div class="hud-label">${videoEl.videoWidth} × ${videoEl.videoHeight} · ${escapeHtml(codecName)}</div>
          <div class="hud-label">Kayıp %${lossPct.toFixed(1)} · ${dropped} kare · ${jitterMs.toFixed(1)} ms sapma</div>
    `;
  } catch {}
}, 1000);

// --- Clipboard sync (viewer -> host) ---
const clipboardTimer = setInterval(async () => {
  if (!authenticated || !window.rc) return;
  try {
    const text = await window.rc.readClipboardText();
    if (text && text !== lastLocalClipboard) {
      lastLocalClipboard = text;
      sendControl({ type: "clipboard-sync", text, originId: clientOriginId });
    }
  } catch {}
}, 1200);

// --- Toolbar Events ---
authForm.onsubmit = (e) => {
  e.preventDefault();
  sendControl({ type: "auth", password: authPasswordInput.value, clientName: "Desktop Viewer" });
};

btnPointerLock.onclick = () => { if (authenticated) { videoEl.focus(); togglePointerLock(); } };
btnHud.onclick = () => toggleHud();
btnStreamPanel.onclick = () => {
  keysMenuEl.classList.add("hidden");
  drawerEl.classList.toggle("hidden");
  btnStreamPanel.classList.toggle("active", !drawerEl.classList.contains("hidden"));
};
btnKeys.onclick = () => {
  drawerEl.classList.add("hidden");
  btnStreamPanel.classList.remove("active");
  keysMenuEl.classList.toggle("hidden");
};
btnBlackout.onclick = () => sendControl({ type: "blackout-set", active: !blackoutState?.active, lockInput: true });
btnFullscreen.onclick = () => void window.rc?.toggleFullscreen();
btnDisconnect.onclick = () => {
  sendControl({ type: "disconnect" });
  window.close();
};

keysMenuEl.querySelectorAll<HTMLButtonElement>("[data-combo]").forEach((btn) => {
  btn.onclick = () => {
    keysMenuEl.classList.add("hidden");
    const c = btn.dataset.combo;
    const tap = (codes: string[]) => {
      for (const k of codes) sendInput({ type: "key", code: k, down: true }, true);
      setTimeout(() => {
        for (const k of [...codes].reverse()) sendInput({ type: "key", code: k, down: false }, true);
      }, 40);
    };
    if (c === "Alt+Tab") tap(["AltLeft", "Tab"]);
    else if (c === "Win") tap(["MetaLeft"]);
    else if (c === "Ctrl+Shift+Esc") tap(["ControlLeft", "ShiftLeft", "Escape"]);
    else if (c === "Win+D") tap(["MetaLeft", "KeyD"]);
    else if (c === "Alt+F4") tap(["AltLeft", "F4"]);
    else if (c === "ReleaseAll") sendControl({ type: "release-all-input" });
  };
});

const connectTimer = setTimeout(() => disconnected("Bağlantı zaman aşımına uğradı."), 25000);
void connect().catch(() => disconnected("Bağlantı adresini kontrol edin."));
