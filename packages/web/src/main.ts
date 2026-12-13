import "./styles.css";
import {
  DEFAULT_STREAM_CONFIG,
  STREAM_CODEC_OPTIONS,
  STREAM_FPS_OPTIONS,
  STREAM_SCALE_OPTIONS,
  type BlackoutState,
  type HostControlMessage,
  type ScreenInfo,
  type StreamCodec,
  type StreamConfig,
  type StreamContentMode,
  type StreamFps,
  type StreamScale,
} from "@remotecontrol/shared";
import { MobileGameOverlay } from "./game-controls.js";
import { WebGamepadPoller } from "./gamepad.js";
import { RemotePeerClient } from "./peer.js";
import { PointerController } from "./pointer.js";
import { StreamStatsTracker, type TelemetrySnapshot } from "./stats.js";

const root = document.getElementById("root")!;
const urlParams = new URLSearchParams(location.search);
const isDemo = urlParams.get("demo") === "1";

interface LanHostInfo {
  deviceId: string;
  hostName: string;
  screensCount: number;
  maxRefreshRate: number;
  lanDirect: boolean;
}

let lanInfo: LanHostInfo | null = null;
let connectMode: "lan" | "wan" = "lan";
let connected = isDemo;
let authenticated = isDemo;
let statusMessage = "";
let statusIsError = false;
let streamConfig: StreamConfig = { ...DEFAULT_STREAM_CONFIG };
let screens: ScreenInfo[] = isDemo
  ? [
      { id: "1", name: "ROG PG279Q (Birincil)", width: 2560, height: 1440, primary: true, refreshRate: 144 },
      { id: "2", name: "Dell U2720Q", width: 1920, height: 1080, primary: false, refreshRate: 60 },
    ]
  : [];
let activeScreenId = isDemo ? "1" : "";
let blackoutState: BlackoutState | null = null;
let hudVisible = isDemo;
let sheetVisible = false;
let kbVisible = false;
let gamepadName: string | null = null;
let latestStats: TelemetrySnapshot = {
  transportLabel: "LAN Direct",
  renderFps: 60,
  targetFps: 60,
  bitrateMbps: 31.4,
  rttMs: 2.1,
  jitterMs: 0.6,
  packetLossPct: 0,
  droppedFrames: 0,
  codec: "H264",
  width: 2560,
  height: 1440,
};

let peer: RemotePeerClient | null = null;
let pointer: PointerController | null = null;
let gameOverlay: MobileGameOverlay | null = null;
let gamepadPoller: WebGamepadPoller | null = null;
let statsTracker: StreamStatsTracker | null = null;

async function detectLanOrigin(): Promise<void> {
  try {
    const res = await fetch("/api/info", { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as LanHostInfo;
      if (data.lanDirect && data.deviceId) {
        lanInfo = data;
        connectMode = "lan";
      }
    }
  } catch {}
}

function renderConnectScreen(): void {
  const defaultSignalUrl = urlParams.get("signalUrl") || location.origin;
  const defaultDeviceId = urlParams.get("deviceId") || lanInfo?.deviceId || "";
  const defaultLanUrl = lanInfo ? location.origin : localStorage.getItem("rc:last-lan-url") || "";

  root.innerHTML = `
    <div class="connect-screen">
      <form id="connect-form" class="connect-card">
        <div class="brand-row">
          <div class="brand-icon">RC</div>
          <div>
            <h1>RemoteControl</h1>
            <p>60–120 FPS Düşük Gecikmeli Uzaktan Kontrol</p>
          </div>
        </div>

        ${
          lanInfo
            ? `<div class="lan-banner">
                <div>
                  <strong>${lanInfo.hostName}</strong> bulundu (LAN Doğrudan)<br/>
                  <span>${lanInfo.screensCount} Ekran • ${lanInfo.maxRefreshRate} Hz • &lt;1ms sinyal</span>
                </div>
                <span class="bar-pill">LAN</span>
              </div>`
            : ""
        }

        <div class="seg">
          <button type="button" data-cmode="lan" class="${connectMode === "lan" ? "active" : ""}">Aynı Ağ (LAN Doğrudan)</button>
          <button type="button" data-cmode="wan" class="${connectMode === "wan" ? "active" : ""}">İnternet (Cihaz Kodu)</button>
        </div>

        ${
          connectMode === "lan"
            ? `<div class="field">
                <label>Host LAN Adresi</label>
                <input id="in-lan-url" type="text" value="${defaultLanUrl}" placeholder="http://192.168.1.42:48210" required />
              </div>`
            : `<div class="field">
                <label>Cihaz Kodu</label>
                <input id="in-device-id" type="text" value="${defaultDeviceId}" placeholder="RC7X-94KP" required />
              </div>
              <div class="field">
                <label>Sinyal Sunucusu URL</label>
                <input id="in-signal-url" type="text" value="${defaultSignalUrl}" placeholder="https://remotecontrol-signal.workers.dev" required />
              </div>`
        }

        <div class="field">
          <label>Erişim Şifresi</label>
          <input id="in-password" type="password" placeholder="Host üzerindeki şifre" autocomplete="current-password" />
        </div>

        <button type="submit" class="primary-btn" id="btn-connect">Bağlan ve Başlat</button>
        <div class="status-line ${statusIsError ? "error" : ""}" id="connect-status">${statusMessage}</div>
      </form>
    </div>
  `;

  root.querySelectorAll<HTMLButtonElement>("[data-cmode]").forEach((btn) => {
    btn.onclick = () => {
      connectMode = btn.dataset.cmode as "lan" | "wan";
      renderConnectScreen();
    };
  });

  const form = document.getElementById("connect-form") as HTMLFormElement;
  form.onsubmit = (e) => {
    e.preventDefault();
    const password = (document.getElementById("in-password") as HTMLInputElement).value;
    if (connectMode === "lan") {
      let baseUrl = (document.getElementById("in-lan-url") as HTMLInputElement).value.trim();
      if (!/^https?:\/\//i.test(baseUrl)) baseUrl = `http://${baseUrl}`;
      localStorage.setItem("rc:last-lan-url", baseUrl);
      startSession({ baseUrl, password, lanDirect: true, deviceId: lanInfo?.deviceId });
    } else {
      const deviceId = (document.getElementById("in-device-id") as HTMLInputElement).value.trim();
      const baseUrl = (document.getElementById("in-signal-url") as HTMLInputElement).value.trim();
      startSession({ baseUrl, deviceId, password, lanDirect: false });
    }
  };
}

function renderHudContent(hudEl: HTMLElement): void {
  const s = latestStats;
  hudEl.innerHTML = `
    <div class="hud-row"><span class="hud-label">Yol</span><span class="hud-val">${s.transportLabel}</span></div>
    <div class="hud-row"><span class="hud-label">FPS</span><span class="hud-val">${s.renderFps} / ${s.targetFps}</span></div>
    <div class="hud-row"><span class="hud-label">Bit Hızı</span><span class="hud-val">${s.bitrateMbps.toFixed(1)} Mbps</span></div>
    <div class="hud-row"><span class="hud-label">RTT / Jitter</span><span class="hud-val">${s.rttMs.toFixed(1)}ms / ${s.jitterMs.toFixed(1)}ms</span></div>
    <div class="hud-row"><span class="hud-label">Kayıp / Düşen</span><span class="hud-val">${s.packetLossPct.toFixed(2)}% / ${s.droppedFrames}</span></div>
    <div class="hud-row"><span class="hud-label">Video</span><span class="hud-val">${s.width}×${s.height} ${s.codec}</span></div>
  `;
}

function renderSheetContent(sheetEl: HTMLElement): void {
  const st = streamConfig;
  sheetEl.innerHTML = `
    <div class="sheet-head">
      <h3>Canlı Yayın & Oyun Ayarları</h3>
      <button class="bar-btn" id="btn-close-sheet">✕</button>
    </div>

    <div class="field">
      <label>Kare Hızı (FPS)</label>
      <div class="seg">
        ${STREAM_FPS_OPTIONS.map(
          (f) => `<button data-fps="${f}" class="${st.fps === f ? "active" : ""}">${f} FPS</button>`,
        ).join("")}
      </div>
    </div>

    <div class="field">
      <label>Mod (Kodlayıcı Önceliği)</label>
      <div class="seg">
        <button data-mode="gaming" class="${st.contentMode === "gaming" ? "active" : ""}">Oyun</button>
        <button data-mode="balanced" class="${st.contentMode === "balanced" ? "active" : ""}">Dengeli</button>
        <button data-mode="desktop" class="${st.contentMode === "desktop" ? "active" : ""}">Masaüstü</button>
      </div>
    </div>

    <div class="field">
      <label>Bit Hızı Tavanı: <strong>${st.preset === "auto" ? "Otomatik (LAN 30-40 Mbps)" : `${st.maxBitrateMbps} Mbps`}</strong></label>
      <input id="sh-bitrate" type="range" min="2" max="60" value="${st.maxBitrateMbps}" />
    </div>

    <div class="field">
      <label>Kodek & Ölçek</label>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <select id="sh-codec">
          ${STREAM_CODEC_OPTIONS.map(
            (c) => `<option value="${c}" ${st.codec === c ? "selected" : ""}>${c.toUpperCase()}</option>`,
          ).join("")}
        </select>
        <select id="sh-scale">
          ${STREAM_SCALE_OPTIONS.map(
            (sc) => `<option value="${sc}" ${st.scale === sc ? "selected" : ""}>${sc === "native" ? "Doğal" : sc}</option>`,
          ).join("")}
        </select>
      </div>
    </div>

    ${
      screens.length > 1
        ? `<div class="field">
            <label>Ekran Seçimi</label>
            <select id="sh-screen">
              ${screens
                .map(
                  (sc) =>
                    `<option value="${sc.id}" ${sc.id === activeScreenId ? "selected" : ""}>${sc.name} (${sc.refreshRate}Hz)</option>`,
                )
                .join("")}
            </select>
          </div>`
        : ""
    }

    <label class="sheet-row">
      <span>Sistem Sesi (Opus Stereo)</span>
      <input id="sh-audio" type="checkbox" ${st.audio ? "checked" : ""} />
    </label>
    <label class="sheet-row">
      <span>Sıfır Tampon Oynatma (Oyun)</span>
      <input id="sh-lowlat" type="checkbox" ${st.lowLatencyPlayout ? "checked" : ""} />
    </label>
    <label class="sheet-row">
      <span>Gizlilik Karartması (Blackout)</span>
      <input id="sh-blackout" type="checkbox" ${blackoutState?.active ? "checked" : ""} />
    </label>
    ${
      gameOverlay?.isVisible
        ? `<button class="bar-btn" id="btn-edit-game">Oyun Tuşlarını Düzenle</button>`
        : ""
    }
  `;

  sheetEl.querySelector<HTMLButtonElement>("#btn-close-sheet")!.onclick = () => {
    sheetVisible = false;
    sheetEl.classList.add("hidden");
  };

  const applyCfg = (partial: Partial<StreamConfig>) => {
    streamConfig = { ...streamConfig, ...partial };
    peer?.sendControl({ type: "stream-config", config: partial });
    renderSheetContent(sheetEl);
  };

  sheetEl.querySelectorAll<HTMLButtonElement>("[data-fps]").forEach((b) => {
    b.onclick = () => applyCfg({ fps: Number(b.dataset.fps) as StreamFps });
  });
  sheetEl.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => {
    b.onclick = () => applyCfg({ contentMode: b.dataset.mode as StreamContentMode });
  });
  sheetEl.querySelector<HTMLInputElement>("#sh-bitrate")!.onchange = (e) =>
    applyCfg({ preset: "custom", maxBitrateMbps: Number((e.target as HTMLInputElement).value) });
  sheetEl.querySelector<HTMLSelectElement>("#sh-codec")!.onchange = (e) =>
    applyCfg({ codec: (e.target as HTMLSelectElement).value as StreamCodec });
  sheetEl.querySelector<HTMLSelectElement>("#sh-scale")!.onchange = (e) =>
    applyCfg({ scale: (e.target as HTMLSelectElement).value as StreamScale });
  const shScreen = sheetEl.querySelector<HTMLSelectElement>("#sh-screen");
  if (shScreen) {
    shScreen.onchange = () => {
      activeScreenId = shScreen.value;
      peer?.sendControl({ type: "select-screen", screenId: shScreen.value });
    };
  }
  sheetEl.querySelector<HTMLInputElement>("#sh-audio")!.onchange = (e) =>
    applyCfg({ audio: (e.target as HTMLInputElement).checked });
  sheetEl.querySelector<HTMLInputElement>("#sh-lowlat")!.onchange = (e) => {
    const v = (e.target as HTMLInputElement).checked;
    peer?.applyPlayoutDelay(v);
    applyCfg({ lowLatencyPlayout: v });
  };
  sheetEl.querySelector<HTMLInputElement>("#sh-blackout")!.onchange = (e) => {
    peer?.sendControl({ type: "blackout-set", active: (e.target as HTMLInputElement).checked, lockInput: true });
  };
  const btnEditGame = sheetEl.querySelector<HTMLButtonElement>("#btn-edit-game");
  if (btnEditGame) {
    btnEditGame.onclick = () => {
      sheetVisible = false;
      sheetEl.classList.add("hidden");
      gameOverlay?.setEditMode(true);
    };
  }
}

function mountSessionStage(): HTMLVideoElement {
  root.innerHTML = `
    <div class="session-stage">
      ${
        isDemo
          ? `<div class="demo-backdrop">
              <div class="demo-grid">
                <div style="font-size:28px;font-weight:800;color:#38bdf8;letter-spacing:-.02em">RemoteControl Canlı Yayın Önizlemesi</div>
                <div style="margin-top:8px;font-size:14px">2560×1440 • 60 FPS • LAN Direct • Donanım H.264 • 2.1 ms RTT</div>
              </div>
            </div>`
          : ""
      }
      <video id="stage-video" autoplay playsinline></video>

      <div class="float-bar">
        <span class="bar-pill" id="pill-net">${latestStats.transportLabel}</span>
        <span class="bar-pill hidden" id="pill-pad">🎮 Kol</span>
        <button class="bar-btn" id="btn-plock">🎯 FPS Fare</button>
        <button class="bar-btn" id="btn-game-pad">🎮 Oyun Tuşları</button>
        <button class="bar-btn ${hudVisible ? "active" : ""}" id="btn-hud">📊 HUD</button>
        <button class="bar-btn" id="btn-kb">⌨️ Klavye</button>
        <button class="bar-btn" id="btn-stream">⚙️ Yayın</button>
        <button class="bar-btn danger" id="btn-exit">Çıkış</button>
      </div>

      <div id="web-hud" class="hud ${hudVisible ? "" : "hidden"}"></div>
      <div id="web-sheet" class="sheet ${sheetVisible ? "" : "hidden"}"></div>
      <div id="web-game-overlay" class="game-overlay hidden"></div>
      <form id="web-kb-bar" class="kb-bar hidden">
        <input id="web-kb-input" type="text" placeholder="Uzak bilgisayara yazılacak metin..." autocomplete="off" />
        <button type="submit" class="bar-btn active">Gönder</button>
        <button type="button" class="bar-btn" id="btn-kb-close">✕</button>
      </form>
    </div>
  `;

  const video = document.getElementById("stage-video") as HTMLVideoElement;
  const hudEl = document.getElementById("web-hud")!;
  const sheetEl = document.getElementById("web-sheet")!;
  const gameEl = document.getElementById("web-game-overlay")!;
  const kbForm = document.getElementById("web-kb-bar") as HTMLFormElement;
  const kbInput = document.getElementById("web-kb-input") as HTMLInputElement;
  const pillPad = document.getElementById("pill-pad")!;

  renderHudContent(hudEl);
  renderSheetContent(sheetEl);

  pointer = new PointerController(
    video,
    (ev, rel) => peer?.sendInput(ev, rel),
    () => authenticated,
  );

  gameOverlay = new MobileGameOverlay(gameEl, (ev, rel) => peer?.sendInput(ev, rel));

  gamepadPoller = new WebGamepadPoller(
    (ev, rel) => peer?.sendInput(ev, rel),
    () => authenticated,
    (name) => {
      gamepadName = name;
      pillPad.classList.toggle("hidden", !gamepadName);
    },
  );
  gamepadPoller.start();

  statsTracker = new StreamStatsTracker(
    video,
    () => peer?.peerConnection ?? null,
    () => ({ lanDirect: Boolean(peer?.lanDirect), targetFps: streamConfig.fps }),
    (snap) => {
      latestStats = snap;
      const pillNet = document.getElementById("pill-net");
      if (pillNet) pillNet.textContent = snap.transportLabel;
      if (hudVisible) renderHudContent(hudEl);
    },
  );
  statsTracker.start();

  // Desktop scancode keyboard
  window.onkeydown = (e) => {
    if (!authenticated || kbVisible) return;
    e.preventDefault();
    peer?.sendInput({ type: "key", code: e.code, down: true }, true);
  };
  window.onkeyup = (e) => {
    if (!authenticated || kbVisible) return;
    e.preventDefault();
    peer?.sendInput({ type: "key", code: e.code, down: false }, true);
  };

  document.getElementById("btn-plock")!.onclick = () => pointer?.togglePointerLock();
  document.getElementById("btn-game-pad")!.onclick = (e) => {
    const on = gameOverlay!.toggle();
    (e.currentTarget as HTMLButtonElement).classList.toggle("active", on);
    pointer?.setTouchMode(on ? "fps-camera" : "trackpad");
  };
  document.getElementById("btn-hud")!.onclick = (e) => {
    hudVisible = !hudVisible;
    hudEl.classList.toggle("hidden", !hudVisible);
    (e.currentTarget as HTMLButtonElement).classList.toggle("active", hudVisible);
    if (hudVisible) renderHudContent(hudEl);
  };
  document.getElementById("btn-stream")!.onclick = (e) => {
    sheetVisible = !sheetVisible;
    sheetEl.classList.toggle("hidden", !sheetVisible);
    (e.currentTarget as HTMLButtonElement).classList.toggle("active", sheetVisible);
    if (sheetVisible) renderSheetContent(sheetEl);
  };
  document.getElementById("btn-kb")!.onclick = () => {
    kbVisible = !kbVisible;
    kbForm.classList.toggle("hidden", !kbVisible);
    if (kbVisible) kbInput.focus();
  };
  document.getElementById("btn-kb-close")!.onclick = () => {
    kbVisible = false;
    kbForm.classList.add("hidden");
  };
  kbForm.onsubmit = (e) => {
    e.preventDefault();
    if (kbInput.value) {
      peer?.sendInput({ type: "text", text: kbInput.value }, true);
      kbInput.value = "";
    }
  };
  document.getElementById("btn-exit")!.onclick = () => {
    peer?.disconnect();
    statsTracker?.stop();
    gamepadPoller?.stop();
    connected = false;
    authenticated = false;
    renderConnectScreen();
  };

  if (isDemo && urlParams.get("sheet") === "1") {
    sheetVisible = true;
    sheetEl.classList.remove("hidden");
    renderSheetContent(sheetEl);
  }
  if (isDemo && urlParams.get("game") === "1") {
    gameOverlay.toggle();
    document.getElementById("btn-game-pad")!.classList.add("active");
  }

  return video;
}

function startSession(opts: {
  baseUrl: string;
  deviceId?: string;
  password?: string;
  lanDirect: boolean;
}): void {
  statusIsError = false;
  statusMessage = "Bağlanılıyor...";
  const stEl = document.getElementById("connect-status");
  if (stEl) stEl.textContent = statusMessage;

  let videoEl: HTMLVideoElement | null = null;
  const resumeKey = `rc:web-resume:${opts.deviceId || opts.baseUrl}`;
  const savedToken = !opts.password ? localStorage.getItem(resumeKey) || undefined : undefined;

  peer = new RemotePeerClient({
    onStatus: (st, detail) => {
      if (!connected) {
        statusMessage = detail ?? st;
        statusIsError = st === "error" || st === "offline";
        const el = document.getElementById("connect-status");
        if (el) {
          el.textContent = statusMessage;
          el.classList.toggle("error", statusIsError);
        }
      }
    },
    onStream: (stream) => {
      if (!videoEl) {
        connected = true;
        videoEl = mountSessionStage();
      }
      videoEl.srcObject = stream;
      void videoEl.play().catch(() => {});
    },
    onControl: (msg: HostControlMessage) => {
      if (msg.type === "auth-result") {
        if (msg.ok) {
          authenticated = true;
          if (msg.resumeToken) localStorage.setItem(resumeKey, msg.resumeToken);
          if (msg.screens) screens = msg.screens;
          if (msg.activeScreenId) activeScreenId = msg.activeScreenId;
          if (msg.streamConfig) streamConfig = msg.streamConfig;
          if (msg.blackout) blackoutState = msg.blackout;
          peer?.applyPlayoutDelay(streamConfig.lowLatencyPlayout);
          if (!connected) {
            connected = true;
            videoEl = mountSessionStage();
          }
        } else {
          authenticated = false;
          connected = false;
          statusIsError = true;
          statusMessage = msg.error ?? "Kimlik doğrulama başarısız";
          peer?.disconnect();
          renderConnectScreen();
        }
      } else if (msg.type === "stream-config-ack") {
        streamConfig = msg.config;
        peer?.applyPlayoutDelay(streamConfig.lowLatencyPlayout);
        const sheet = document.getElementById("web-sheet");
        if (sheet && sheetVisible) renderSheetContent(sheet);
      } else if (msg.type === "screens") {
        screens = msg.screens;
        activeScreenId = msg.activeScreenId;
      } else if (msg.type === "blackout-state") {
        blackoutState = msg.state;
      }
    },
    onDisconnect: (reason) => {
      connected = false;
      authenticated = false;
      statusMessage = reason ?? "Bağlantı sonlandı";
      statusIsError = false;
      renderConnectScreen();
    },
  });

  void peer.connect({
    baseUrl: opts.baseUrl,
    deviceId: opts.deviceId,
    password: opts.password,
    resumeToken: savedToken,
    lanDirect: opts.lanDirect,
  });
}

document.addEventListener("visibilitychange", () => {
  if (authenticated) {
    peer?.sendControl({ type: "presence", visible: document.visibilityState === "visible" });
  }
});

async function init(): Promise<void> {
  if (isDemo) {
    mountSessionStage();
    return;
  }
  await detectLanOrigin();
  renderConnectScreen();
}

void init();
