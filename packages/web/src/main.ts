import { escapeHtml, icon } from "../../shared/src/ui.js";
import "./styles.css";
import {
  DEFAULT_STREAM_CONFIG,
  STREAM_CODEC_OPTIONS,
  STREAM_FPS_OPTIONS,
  STREAM_SCALE_OPTIONS,
  formatTransportLabel,
  getTransportTone,
  normalizeDeviceId,
  type BlackoutState,
  type ConnectionTransport,
  type GamepadBackend,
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
import { PhoneJoystickMode } from "./joystick-mode.js";
import { attachKeyboardInput, type KeyboardInputController } from "./keyboard.js";
import { attachKeyboardMode, type KeyboardModeHandle } from "./keyboard-mode.js";
import {
  currentOrientationType,
  isMobileTouchDevice,
  lockOrientation,
  resolveScreenOrientation,
  unlockOrientation,
  type OrientationType,
} from "./orientation.js";
import { RemotePeerClient } from "./peer.js";
import { attachPointerInput, normalizedToClient, type PointerInputHandle } from "./pointer.js";
import { StreamStatsTracker, type TelemetrySnapshot } from "./stats.js";
import { attachViewTransform, type ViewTransformHandle } from "./view-transform.js";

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

interface RecentRemoteDevice {
  deviceId: string;
  hostName: string;
  lastConnectedAt: number;
}

const RECENT_DEVICES_KEY = "rc:web-recent-devices";

function loadRecentDevices(): RecentRemoteDevice[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_DEVICES_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (d): d is RecentRemoteDevice =>
        Boolean(d && typeof d.deviceId === "string" && typeof d.hostName === "string"),
    );
  } catch {
    return [];
  }
}

function saveRecentDevice(deviceId: string, hostName: string): void {
  const norm = normalizeDeviceId(deviceId);
  if (!norm) return;
  const list = loadRecentDevices().filter((d) => d.deviceId !== norm);
  list.unshift({ deviceId: norm, hostName: hostName || norm, lastConnectedAt: Date.now() });
  try {
    localStorage.setItem(RECENT_DEVICES_KEY, JSON.stringify(list.slice(0, 6)));
  } catch {}
}

function removeRecentDevice(deviceId: string): void {
  const norm = normalizeDeviceId(deviceId);
  const list = loadRecentDevices().filter((d) => d.deviceId !== norm);
  try {
    localStorage.setItem(RECENT_DEVICES_KEY, JSON.stringify(list));
    localStorage.removeItem(`rc:web-resume:${location.origin}:${norm}`);
  } catch {}
}

function formatDeviceCodeDraft(raw: string): string {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

let lanInfo: LanHostInfo | null = null;
let connectMode: "lan" | "wan" = "wan";
let showPassword = false;
let refreshingApp = false;
let swReloading = false;
const drafts = new Map<string, string>();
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
let gamepadName: string | null = null;
let latestStats: TelemetrySnapshot = {
  transport: "lan-direct",
  transportLabel: formatTransportLabel("lan-direct"),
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
let pointer: PointerInputHandle | null = null;
let keyboard: KeyboardInputController | null = null;
let keyboardMode: KeyboardModeHandle | null = null;
let viewTransform: ViewTransformHandle | null = null;
let stageEvents: AbortController | null = null;
let gameOverlay: MobileGameOverlay | null = null;
let joystickMode: PhoneJoystickMode | null = null;
let hostGamepadBackend: GamepadBackend = "keyboard-mouse";
let hostVigemAvailable = false;
let hostGamepadTargetPlugged = false;
let hostGamepadLastError = 0;
let gamepadPoller: WebGamepadPoller | null = null;
let statsTracker: StreamStatsTracker | null = null;
let orientationTapFallbackCleanup: (() => void) | null = null;

function clearOrientationTapFallback(): void {
  orientationTapFallbackCleanup?.();
  orientationTapFallbackCleanup = null;
}

function getDesiredSessionOrientation(video?: HTMLVideoElement | null): OrientationType | null {
  const activeScreen = screens.find((s) => s.id === activeScreenId) ?? screens[0] ?? null;
  const v = video ?? (document.getElementById("stage-video") as HTMLVideoElement | null);
  return resolveScreenOrientation(activeScreen, v);
}

function syncSessionOrientation(stageEl?: HTMLElement | null, video?: HTMLVideoElement | null): void {
  clearOrientationTapFallback();
  if (!connected || !authenticated || joystickMode?.isActive) return;
  if (!isMobileTouchDevice()) return;

  const target = getDesiredSessionOrientation(video);
  if (!target) return;

  if (target === "landscape") {
    void lockOrientation("landscape", { requestFullscreen: true }).then((locked) => {
      if (locked || !connected || !authenticated || joystickMode?.isActive) return;
      if (currentOrientationType() === "landscape") return;
      const stage = stageEl ?? document.getElementById("session-stage");
      if (!stage) return;
      // Non-PWA mobile browser tab where transient user activation expired before auth completed:
      // lock landscape on the first user tap inside the session stage.
      const onFirstTap = () => {
        orientationTapFallbackCleanup = null;
        if (!connected || !authenticated || joystickMode?.isActive) return;
        if (getDesiredSessionOrientation() !== "landscape") return;
        void lockOrientation("landscape", { requestFullscreen: true });
      };
      stage.addEventListener("pointerdown", onFirstTap, { once: true, capture: true });
      orientationTapFallbackCleanup = () =>
        stage.removeEventListener("pointerdown", onFirstTap, { capture: true });
    });
  } else {
    void unlockOrientation({ exitAutoFullscreen: true });
  }
}

async function detectLanOrigin(): Promise<void> {
  try {
    const res = await fetch("/api/info", { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as LanHostInfo;
      if (data.lanDirect && data.deviceId) {
        lanInfo = data;
        connectMode = urlParams.get("deviceId") ? "wan" : "lan";
        return;
      }
    }
  } catch {}
  connectMode = "wan";
}

function cleanupRefreshQueryParam(): void {
  try {
    const u = new URL(location.href);
    if (!u.searchParams.has("_r")) return;
    u.searchParams.delete("_r");
    history.replaceState(null, "", `${u.pathname}${u.search}${u.hash}`);
  } catch {}
}

function setupPwaAutoUpdate(): void {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (swReloading || connected || peer) return;
    swReloading = true;
    location.reload();
  });
}

function checkForPwaUpdate(): void {
  if (!("serviceWorker" in navigator) || connected || peer) return;
  void navigator.serviceWorker
    .getRegistration()
    .then((reg) => reg?.update())
    .catch(() => {});
}

async function hardRefreshApp(btn?: HTMLButtonElement | null): Promise<void> {
  if (refreshingApp) return;
  refreshingApp = true;
  if (btn) {
    btn.disabled = true;
    btn.classList.add("spinning");
  }
  statusIsError = false;
  statusMessage = "Güncelleme denetleniyor...";
  const stEl = document.getElementById("connect-status");
  if (stEl) {
    stEl.textContent = statusMessage;
    stEl.classList.remove("error");
  }

  // Verify server reachability before clearing Service Worker & Cache Storage
  // so an accidental offline tap never bricks the installed PWA.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const probe = await fetch(`/?rc-refresh-check=${Date.now()}`, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!probe.ok) throw new Error(`HTTP ${probe.status}`);
  } catch {
    clearTimeout(timer);
    refreshingApp = false;
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("spinning");
    }
    statusIsError = true;
    statusMessage = "Sunucuya ulaşılamadı. Bağlantınızı kontrol edip tekrar deneyin.";
    const el = document.getElementById("connect-status");
    if (el) {
      el.textContent = statusMessage;
      el.classList.add("error");
    }
    return;
  }
  clearTimeout(timer);

  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
    }
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
    }
  } catch {}

  const nextUrl = new URL(location.href);
  nextUrl.searchParams.set("_r", String(Date.now()));
  location.replace(nextUrl.toString());
}

function renderConnectScreen(): void {
  const isLanHosted = Boolean(lanInfo);
  const isWanMode = !isLanHosted || connectMode === "wan";
  const queryDeviceId = normalizeDeviceId(urlParams.get("deviceId") || "");
  const defaultDeviceId = queryDeviceId || (isLanHosted ? lanInfo?.deviceId || "" : "");
  const recentDevices = isWanMode ? loadRecentDevices() : [];
  const hasSavedTokenForCurrent =
    isWanMode && Boolean(defaultDeviceId && localStorage.getItem(`rc:web-resume:${location.origin}:${defaultDeviceId}`));

  root.innerHTML = `
    <div class="connect-screen">
      <button type="button" class="refresh-app-btn ${refreshingApp ? "spinning" : ""}" id="btn-refresh-app" aria-label="Uygulamayı yenile ve güncelle" title="Güncelle ve yenile" ${refreshingApp ? "disabled" : ""}>
        ${icon("refresh")}
      </button>
      <form id="connect-form" class="connect-card">
        <div class="brand-row">
          <div class="brand-icon">${icon("devices")}</div>
          <div>
            <h1>RemoteControl</h1>
            <p>${isLanHosted && !isWanMode ? "Yerel ağ · Doğrudan bağlantı (Sıfır Bulut)" : "İnternet bağlantısı · Doğrudan P2P öncelikli"}</p>
          </div>
        </div>

        ${
          lanInfo && !isWanMode
            ? `<div class="lan-banner">
                <div>
                  <strong>${escapeHtml(lanInfo.hostName)}</strong><br/>
                  <span>${lanInfo.screensCount} ekran · ${lanInfo.maxRefreshRate} Hz · Doğrudan yerel ağ</span>
                </div>
                <span class="bar-pill green">Yerel Ağ</span>
              </div>`
            : `<div class="lan-banner">
                <div>
                  <strong>Akıllı Bağlantı</strong><br/>
                  <span>Aynı Wi-Fi'daysanız doğrudan yerel bağlantı kurulur; Cloudflare yalnızca gerektiğinde devreye girer.</span>
                </div>
                <span class="bar-pill cyan">P2P</span>
              </div>`
        }

        ${
          isWanMode
            ? `<div class="field">
                <label>Cihaz Kodu</label>
                <input id="in-device-id" type="text" value="${escapeHtml(defaultDeviceId)}" placeholder="RC7X-94KP" autocomplete="off" autocapitalize="characters" spellcheck="false" inputmode="text" required />
              </div>`
            : ""
        }

        <div class="field">
          <label>Erişim Şifresi${hasSavedTokenForCurrent ? " (kayıtlı oturum varsa boş bırakabilirsiniz)" : ""}</label>
          <div class="pass-wrap">
            <input id="in-password" type="${showPassword ? "text" : "password"}" placeholder="Bilgisayarın erişim şifresi" autocomplete="current-password" />
            <button type="button" class="pass-toggle" id="btn-toggle-pass" aria-label="Şifreyi göster veya gizle" title="Şifreyi göster veya gizle">${icon("eye")}</button>
          </div>
        </div>

        <button type="submit" class="primary-btn" id="btn-connect">${statusIsError ? "Yeniden bağlan" : "Bağlan"} ${icon("exit")}</button>
        <div role="status" class="status-line ${statusIsError ? "error" : ""}" id="connect-status">${escapeHtml(statusMessage)}</div>

        ${
          recentDevices.length > 0
            ? `<div class="recent-wrap">
                <div class="recent-title">Son bağlanılan bilgisayarlar</div>
                <div class="recent-list">
                  ${recentDevices
                    .map(
                      (d) => `
                    <div class="recent-item">
                      <button type="button" class="recent-btn" data-recent-connect="${escapeHtml(d.deviceId)}">
                        <strong>${escapeHtml(d.hostName)}</strong>
                        <span>${escapeHtml(d.deviceId)}</span>
                      </button>
                      <button type="button" class="recent-del" data-recent-remove="${escapeHtml(d.deviceId)}" aria-label="Kaldır" title="Kaldır">✕</button>
                    </div>`,
                    )
                    .join("")}
                </div>
              </div>`
            : ""
        }
      </form>
    </div>
  `;

  root.querySelectorAll<HTMLInputElement>("input").forEach((input) => {
    if (drafts.has(input.id)) input.value = drafts.get(input.id)!;
    input.oninput = () => {
      if (input.id === "in-device-id") {
        const formatted = formatDeviceCodeDraft(input.value);
        if (input.value !== formatted) input.value = formatted;
      }
      drafts.set(input.id, input.value);
    };
    const label = input.closest(".field")?.querySelector("label");
    if (label) label.htmlFor = input.id;
  });

  const btnRefreshApp = document.getElementById("btn-refresh-app") as HTMLButtonElement | null;
  if (btnRefreshApp) {
    btnRefreshApp.onclick = () => void hardRefreshApp(btnRefreshApp);
  }

  const btnTogglePass = document.getElementById("btn-toggle-pass");
  if (btnTogglePass) {
    btnTogglePass.onclick = () => {
      showPassword = !showPassword;
      const inp = document.getElementById("in-password") as HTMLInputElement | null;
      if (inp) inp.type = showPassword ? "text" : "password";
    };
  }

  root.querySelectorAll<HTMLButtonElement>("[data-recent-connect]").forEach((btn) => {
    btn.onclick = () => {
      const code = btn.dataset.recentConnect!;
      const idInput = document.getElementById("in-device-id") as HTMLInputElement | null;
      if (idInput) {
        idInput.value = code;
        drafts.set("in-device-id", code);
      }
      const savedToken = localStorage.getItem(`rc:web-resume:${location.origin}:${code}`);
      if (savedToken) {
        startSession({ baseUrl: location.origin, deviceId: code, password: "", lanDirect: false });
      } else {
        (document.getElementById("in-password") as HTMLInputElement | null)?.focus();
      }
    };
  });

  root.querySelectorAll<HTMLButtonElement>("[data-recent-remove]").forEach((btn) => {
    btn.onclick = () => {
      removeRecentDevice(btn.dataset.recentRemove!);
      renderConnectScreen();
    };
  });

  const form = document.getElementById("connect-form") as HTMLFormElement;
  form.onsubmit = (e) => {
    e.preventDefault();
    const password = (document.getElementById("in-password") as HTMLInputElement).value;
    if (!isWanMode && lanInfo) {
      startSession({ baseUrl: location.origin, password, lanDirect: true, deviceId: lanInfo.deviceId });
    } else {
      const rawCode = (document.getElementById("in-device-id") as HTMLInputElement).value;
      const deviceId = normalizeDeviceId(rawCode);
      if (!deviceId) {
        statusIsError = true;
        statusMessage = "Geçerli bir cihaz kodu girin (örn. RC7X-94KP).";
        renderConnectScreen();
        return;
      }
      const baseUrl = urlParams.get("signalUrl")?.trim() || location.origin;
      startSession({ baseUrl, deviceId, password, lanDirect: false });
    }
  };
}

function renderHudContent(hudEl: HTMLElement): void {
  const s = latestStats;
  hudEl.textContent = `${s.renderFps} FPS · ${s.bitrateMbps.toFixed(1)} Mbps · ${s.rttMs.toFixed(0)} ms`;
}

function renderSheetContent(sheetEl: HTMLElement): void {
  const st = streamConfig;
  sheetEl.innerHTML = `
    <div class="sheet-head">
      <h3>Yayın ayarları</h3>
      <button class="bar-btn" aria-label="Kapat" id="btn-close-sheet">✕</button>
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
      <label>Yayın profili</label>
      <div class="seg">
        <button data-mode="gaming" class="${st.contentMode === "gaming" ? "active" : ""}">Oyun</button>
        <button data-mode="balanced" class="${st.contentMode === "balanced" ? "active" : ""}">Dengeli</button>
        <button data-mode="desktop" class="${st.contentMode === "desktop" ? "active" : ""}">Masaüstü</button>
      </div>
    </div>

    <div class="field">
      <label>En yüksek bit hızı: <strong>${st.preset === "auto" ? "Otomatik" : `${st.maxBitrateMbps} Mbps`}</strong></label>
      <input id="sh-bitrate" type="range" min="2" max="60" value="${st.maxBitrateMbps}" />
    </div>

    <div class="field">
      <label>Kodek ve ölçek</label>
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
                    `<option value="${escapeHtml(sc.id)}" ${sc.id === activeScreenId ? "selected" : ""}>${escapeHtml(sc.name)} (${sc.refreshRate}Hz)</option>`,
                )
                .join("")}
            </select>
          </div>`
        : ""
    }

    <label class="sheet-row">
      <span>Sistem sesi</span>
      <input id="sh-audio" type="checkbox" ${st.audio ? "checked" : ""} />
    </label>
    <label class="sheet-row">
      <span>Düşük gecikme</span>
      <input id="sh-lowlat" type="checkbox" ${st.lowLatencyPlayout ? "checked" : ""} />
    </label>
    <label class="sheet-row">
      <span>Gizlilik ekranı</span>
      <input id="sh-blackout" type="checkbox" ${blackoutState?.active ? "checked" : ""} />
    </label>
    <label class="sheet-row">
      <span>Dikey klavye modu</span>
      <input id="sh-kb-mode" type="checkbox" ${(keyboardMode?.isEnabled() ?? true) ? "checked" : ""} />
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
    document.getElementById("btn-stream")?.classList.remove("active");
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
      viewTransform?.reset();
      peer?.sendControl({ type: "select-screen", screenId: shScreen.value });
      syncSessionOrientation();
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
  const shKbMode = sheetEl.querySelector<HTMLInputElement>("#sh-kb-mode");
  if (shKbMode) {
    shKbMode.onchange = () => {
      keyboardMode?.setEnabled(shKbMode.checked);
    };
  }
  const btnEditGame = sheetEl.querySelector<HTMLButtonElement>("#btn-edit-game");
  if (btnEditGame) {
    btnEditGame.onclick = () => {
      document.getElementById("btn-stream")?.classList.remove("active");
      sheetVisible = false;
      sheetEl.classList.add("hidden");
      gameOverlay?.setEditMode(true);
    };
  }
}

function mountSessionStage(): HTMLVideoElement {
  root.innerHTML = `
    <div class="session-stage" id="session-stage">
      <div id="video-wrap">
        ${
          isDemo
            ? `<div class="demo-backdrop">
                <div class="demo-grid">
                  <div style="font-size:20px;font-weight:600">Yayın önizlemesi</div>
                  <div style="margin-top:6px;font-size:13px">2560 × 1440 · 60 FPS</div>
                </div>
              </div>`
            : ""
        }
        <video id="stage-video" tabindex="-1" autoplay playsinline disablepictureinpicture disableremoteplayback></video>
        <div id="local-cursor" hidden></div>
      </div>
      <button class="bar-btn" id="toggle-bar" title="Araç çubuğunu aç veya gizle" aria-expanded="true">${icon("menu")}</button>

      <div class="float-bar" role="toolbar" aria-label="Oturum kontrolleri">
        <span class="bar-pill ${getTransportTone(latestStats.transport)}" id="pill-net">${escapeHtml(latestStats.transportLabel)}</span>
        <span class="bar-pill hidden" id="pill-pad">Kol</span>
        ${[
          ["plock", "mouse", "Oyun faresi"], ["game-pad", "pad", "Oyun tuşları"],
          ["joystick", "wheel", "Joystick"],
          ["hud", "chart", "Performans"], ["kb", "keys", "Klavye"],
          ["stream", "stream", "Yayın"],
          ...(document.fullscreenEnabled ? [["full", "full", "Tam ekran"]] : []),
          ["exit", "exit", "Çıkış"],
        ].map(([id, glyph, label]) => `<button class="bar-btn ${id === "exit" ? "danger" : ""} ${id === "hud" && hudVisible ? "active" : ""}" id="btn-${id}" title="${label}" aria-label="${label}">${icon(glyph as Parameters<typeof icon>[0])}<span>${label}</span></button>`).join("")}
      </div>

      <div id="web-kb-keys" class="kb-keys hidden" role="toolbar" aria-label="Özel klavye tuşları">
        <button type="button" class="bar-btn" data-tap="Escape">Esc</button>
        <button type="button" class="bar-btn" data-tap="Tab">Tab</button>
        <button type="button" class="bar-btn mod-key" data-key="ControlLeft" aria-pressed="false">Ctrl</button>
        <button type="button" class="bar-btn mod-key" data-key="AltLeft" aria-pressed="false">Alt</button>
        <button type="button" class="bar-btn mod-key" data-key="ShiftLeft" aria-pressed="false">Shift</button>
        <button type="button" class="bar-btn mod-key" data-key="MetaLeft" aria-pressed="false">Win</button>
        <button type="button" class="bar-btn" data-tap="ArrowLeft" aria-label="Sol ok">←</button>
        <button type="button" class="bar-btn" data-tap="ArrowDown" aria-label="Aşağı ok">↓</button>
        <button type="button" class="bar-btn" data-tap="ArrowUp" aria-label="Yukarı ok">↑</button>
        <button type="button" class="bar-btn" data-tap="ArrowRight" aria-label="Sağ ok">→</button>
      </div>

      <textarea
        id="soft-keyboard"
        rows="1"
        spellcheck="false"
        autocapitalize="off"
        autocomplete="off"
        autocorrect="off"
        enterkeyhint="enter"
        data-lpignore="true"
        data-1p-ignore
      ></textarea>

      <div id="web-hud" class="hud ${hudVisible ? "" : "hidden"}"></div>
      <div id="web-sheet" class="sheet ${sheetVisible ? "" : "hidden"}"></div>
      <div id="web-game-overlay" class="game-overlay hidden"></div>
      <div id="web-joystick-mode" class="joystick-layer hidden"></div>
    </div>
  `;

  const stageEl = document.getElementById("session-stage")!;
  const videoWrap = document.getElementById("video-wrap")!;
  const video = document.getElementById("stage-video") as HTMLVideoElement;
  const localCursor = document.getElementById("local-cursor")!;
  const hudEl = document.getElementById("web-hud")!;
  const sheetEl = document.getElementById("web-sheet")!;
  const gameEl = document.getElementById("web-game-overlay")!;
  const joyEl = document.getElementById("web-joystick-mode")!;
  const kbKeysEl = document.getElementById("web-kb-keys")!;
  const softKeyboardInput = document.getElementById("soft-keyboard") as HTMLTextAreaElement;
  const btnKb = document.getElementById("btn-kb") as HTMLButtonElement;
  const btnPlock = document.getElementById("btn-plock") as HTMLButtonElement;
  const pillPad = document.getElementById("pill-pad")!;
  const toggle = document.getElementById("toggle-bar")!;
  toggle.onclick = () => {
    const hidden = root.querySelector(".float-bar")!.classList.toggle("hidden");
    toggle.setAttribute("aria-expanded", String(!hidden));
  };

  viewTransform = attachViewTransform(videoWrap, video);
  keyboardMode = attachKeyboardMode(
    stageEl,
    softKeyboardInput,
    undefined,
    () => getDesiredSessionOrientation(video),
  );

  renderHudContent(hudEl);
  renderSheetContent(sheetEl);

  pointer = attachPointerInput(videoWrap, video, (ev, rel) => peer?.sendInput(ev, rel), {
    isReady: () => authenticated && !sheetVisible && !joystickMode?.isActive,
    onCursorMove(x, y, active) {
      const wrapRect = videoWrap.getBoundingClientRect();
      const point = normalizedToClient(video, x, y);
      localCursor.style.left = `${point.x - wrapRect.left}px`;
      localCursor.style.top = `${point.y - wrapRect.top}px`;
      localCursor.hidden = false;
      localCursor.style.opacity = active ? "1" : "0";
    },
    onDragStateChange(dragging) {
      localCursor.classList.toggle("dragging", dragging);
    },
    viewTransform,
    isRelativeLook: () => Boolean(gameOverlay?.isVisible),
  });

  keyboard = attachKeyboardInput((ev, rel) => peer?.sendInput(ev, rel), {
    toolbar: kbKeysEl,
    softKeyboardInput,
    keyboardToggleButton: btnKb,
    isReady: () => authenticated && !sheetVisible && !joystickMode?.isActive,
    onBeforeShowKeyboard: async () => {
      if (sheetVisible) document.getElementById("btn-close-sheet")?.click();
      await keyboardMode?.prepareForKeyboard();
    },
    onSoftFocusChange(focused) {
      btnKb.classList.toggle("active", focused);
      kbKeysEl.classList.toggle("hidden", !focused);
    },
  });

  gameOverlay = new MobileGameOverlay(gameEl, (ev, rel) => {
    if (!sheetVisible && !joystickMode?.isActive) peer?.sendInput(ev, rel);
  });

  joystickMode = new PhoneJoystickMode(joyEl, stageEl, {
    sendInput: (ev, rel) => peer?.sendInput(ev, rel),
    setMediaPaused: (paused) => peer?.sendControl({ type: "media-pause", paused }),
    releaseAllInput: () => peer?.sendControl({ type: "release-all-input" }),
    setGamepadMode: (mode, keyProfile) => peer?.sendControl({ type: "gamepad-mode", mode, keyProfile }),
    onActiveChange: (active) => {
      if (active) {
        if (sheetVisible) {
          sheetVisible = false;
          sheetEl.classList.add("hidden");
          document.getElementById("btn-stream")?.classList.remove("active");
        }
        keyboard?.closeSoftKeyboard();
        keyboard?.releaseAll();
        if (gameOverlay?.isVisible) {
          gameOverlay.toggle();
          document.getElementById("btn-game-pad")?.classList.remove("active");
        }
        video.pause();
        gamepadPoller?.stop();
      } else {
        if (video.srcObject) void video.play().catch(() => {});
        gamepadPoller?.start();
      }
    },
    onExitOrientation: () => {
      syncSessionOrientation(stageEl, video);
    },
  });
  joystickMode.setHostBackend(
    hostGamepadBackend,
    hostVigemAvailable,
    hostGamepadTargetPlugged,
    hostGamepadLastError,
  );

  gamepadPoller = new WebGamepadPoller(
    (ev, rel) => peer?.sendInput(ev, rel),
    () => authenticated && !sheetVisible,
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
      if (pillNet) {
        pillNet.textContent = snap.transportLabel;
        pillNet.className = `bar-pill ${getTransportTone(snap.transport)}`;
      }
      if (hudVisible) renderHudContent(hudEl);
    },
  );
  statsTracker.start();

  stageEvents = new AbortController();
  document.addEventListener(
    "pointerlockchange",
    () => {
      btnPlock.classList.toggle("active", document.pointerLockElement === video);
    },
    { signal: stageEvents.signal },
  );
  video.addEventListener(
    "loadedmetadata",
    () => syncSessionOrientation(stageEl, video),
    { signal: stageEvents.signal },
  );
  video.addEventListener(
    "resize",
    () => syncSessionOrientation(stageEl, video),
    { signal: stageEvents.signal },
  );

  btnPlock.onclick = () => {
    if (sheetVisible) return;
    keyboard?.closeSoftKeyboard();
    video.focus();
    pointer?.togglePointerLock();
  };
  document.getElementById("btn-game-pad")!.onclick = (e) => {
    const on = gameOverlay!.toggle();
    (e.currentTarget as HTMLButtonElement).classList.toggle("active", on);
    if (on) {
      viewTransform?.reset();
      keyboard?.closeSoftKeyboard();
    }
  };
  document.getElementById("btn-joystick")!.onclick = () => {
    void joystickMode?.enter();
  };
  document.getElementById("btn-hud")!.onclick = (e) => {
    hudVisible = !hudVisible;
    hudEl.classList.toggle("hidden", !hudVisible);
    (e.currentTarget as HTMLButtonElement).classList.toggle("active", hudVisible);
    if (hudVisible) renderHudContent(hudEl);
  };
  document.getElementById("btn-stream")!.onclick = (e) => {
    if (!sheetVisible) {
      keyboard?.closeSoftKeyboard();
      keyboard?.releaseAll();
      peer?.sendControl({ type: "release-all-input" });
    }
    sheetVisible = !sheetVisible;
    sheetEl.classList.toggle("hidden", !sheetVisible);
    (e.currentTarget as HTMLButtonElement).classList.toggle("active", sheetVisible);
    if (sheetVisible) renderSheetContent(sheetEl);
  };
  const btnFull = document.getElementById("btn-full");
  if (btnFull) {
    btnFull.onclick = () => {
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      } else {
        void document.documentElement.requestFullscreen?.().catch(() => {});
      }
    };
  }
  document.getElementById("btn-exit")!.onclick = () => {
    stopSession();
    statusMessage = "";
    statusIsError = false;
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
  if (isDemo && urlParams.get("joystick") === "1") {
    void joystickMode.enter({ steering: urlParams.get("wheel") === "1" });
  } else {
    syncSessionOrientation(stageEl, video);
  }

  return video;
}

let timeout: ReturnType<typeof setTimeout>;
function stopSession(): void {
  clearTimeout(timeout);
  clearOrientationTapFallback();
  authenticated = connected = sheetVisible = hudVisible = false;
  const previous = peer;
  peer = null;
  previous?.disconnect();
  stageEvents?.abort();
  stageEvents = null;
  pointer?.dispose();
  keyboard?.detach();
  keyboardMode?.destroy();
  viewTransform?.destroy();
  statsTracker?.stop();
  gamepadPoller?.stop();
  joystickMode?.dispose();
  pointer = keyboard = keyboardMode = viewTransform = gameOverlay = joystickMode = statsTracker = gamepadPoller = null;
  hostGamepadBackend = "keyboard-mouse";
  hostVigemAvailable = false;
  hostGamepadTargetPlugged = false;
  hostGamepadLastError = 0;
  drafts.delete("in-password");
  screens = [];
  blackoutState = null;
  activeScreenId = "";
  streamConfig = { ...DEFAULT_STREAM_CONFIG };
  void unlockOrientation({ exitAutoFullscreen: true });
}

function fail(reason: string): void {
  stopSession();
  statusMessage = reason;
  statusIsError = true;
  renderConnectScreen();
}

function startSession(opts: {
  baseUrl: string;
  deviceId?: string;
  password?: string;
  lanDirect: boolean;
}): void {
  if (peer) return;
  for (const input of root.querySelectorAll("input")) {
    if (input.type !== "password") drafts.set(input.id, input.value);
  }
  timeout = setTimeout(() => fail("Bağlantı zaman aşımına uğradı."), 25000);
  statusIsError = false;
  statusMessage = "Bağlanılıyor...";
  const stEl = document.getElementById("connect-status");
  if (stEl) stEl.textContent = statusMessage;
  document.querySelector<HTMLButtonElement>("#btn-connect")!.disabled = true;

  let videoEl: HTMLVideoElement | null = null;
  let pendingStream: MediaStream | undefined;
  const normalizedDeviceId = opts.deviceId ? normalizeDeviceId(opts.deviceId) || opts.deviceId : "";
  const resumeKey = `rc:web-resume:${opts.baseUrl}:${normalizedDeviceId}`;
  const savedToken = !opts.password ? localStorage.getItem(resumeKey) || undefined : undefined;

  const client = new RemotePeerClient({
    onStatus: (st, detail) => {
      if (peer !== client) return;
      if (["error","offline","closed","failed","disconnected"].includes(st)) return fail(detail || "Bağlantı kesildi");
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
      if (peer !== client) return;
      pendingStream = stream;
      if (!videoEl || !authenticated) return;
      videoEl.srcObject = stream;
      void videoEl.play().catch(() => {});
    },
    onTransport: (transport: ConnectionTransport) => {
      if (peer !== client) return;
      latestStats = {
        ...latestStats,
        transport,
        transportLabel: formatTransportLabel(transport),
      };
      const pillNet = document.getElementById("pill-net");
      if (pillNet) {
        pillNet.textContent = latestStats.transportLabel;
        pillNet.className = `bar-pill ${getTransportTone(transport)}`;
      }
    },
    onControl: (msg: HostControlMessage) => {
      if (peer !== client) return;
      if (msg.type === "auth-result") {
        if (msg.ok) {
          clearTimeout(timeout);
          authenticated = true;
          drafts.delete("in-password");
          if (msg.resumeToken) localStorage.setItem(resumeKey, msg.resumeToken);
          if (!opts.lanDirect && normalizedDeviceId) {
            saveRecentDevice(normalizedDeviceId, msg.capabilities?.hostName || normalizedDeviceId);
          }
          if (msg.transport) {
            latestStats = {
              ...latestStats,
              transport: msg.transport,
              transportLabel: formatTransportLabel(msg.transport),
            };
          }
          if (msg.screens) screens = msg.screens;
          if (msg.activeScreenId) activeScreenId = msg.activeScreenId;
          if (msg.streamConfig) streamConfig = msg.streamConfig;
          if (msg.blackout) blackoutState = msg.blackout;
          if (msg.capabilities?.gamepadBackend) {
            hostGamepadBackend = msg.capabilities.gamepadBackend;
          }
          hostVigemAvailable = Boolean(msg.capabilities?.vigemAvailable ?? hostGamepadBackend === "vigem");
          hostGamepadTargetPlugged = Boolean(
            msg.capabilities?.gamepadTargetPlugged ?? hostGamepadBackend === "vigem",
          );
          hostGamepadLastError = msg.capabilities?.gamepadLastError ?? 0;
          peer?.applyPlayoutDelay(streamConfig.lowLatencyPlayout);
          if (!connected) {
            connected = true;
            videoEl = mountSessionStage();
            if (pendingStream) {
              videoEl.srcObject = pendingStream;
              void videoEl.play().catch(() => {});
            }
          } else {
            joystickMode?.setHostBackend(
              hostGamepadBackend,
              hostVigemAvailable,
              hostGamepadTargetPlugged,
              hostGamepadLastError,
            );
            syncSessionOrientation(undefined, videoEl);
          }
        } else {
          localStorage.removeItem(resumeKey);
          fail(msg.error ?? "Erişim şifresi hatalı.");
        }
      } else if (msg.type === "stream-config-ack") {
        streamConfig = msg.config;
        peer?.applyPlayoutDelay(streamConfig.lowLatencyPlayout);
        const sheet = document.getElementById("web-sheet");
        if (sheet && sheetVisible) renderSheetContent(sheet);
      } else if (msg.type === "screens") {
        screens = msg.screens;
        activeScreenId = msg.activeScreenId;
        const sheet = document.getElementById("web-sheet");
        if (sheet && sheetVisible) renderSheetContent(sheet);
        syncSessionOrientation(undefined, videoEl);
      } else if (msg.type === "blackout-state") {
        blackoutState = msg.state;
        const checkbox = document.querySelector<HTMLInputElement>("#sh-blackout");
        if (checkbox) checkbox.checked = msg.state.active;
      } else if (msg.type === "gamepad-backend") {
        hostGamepadBackend = msg.backend;
        if (msg.vigemAvailable !== undefined) hostVigemAvailable = msg.vigemAvailable;
        if (msg.gamepadTargetPlugged !== undefined) {
          hostGamepadTargetPlugged = msg.gamepadTargetPlugged;
        }
        if (msg.gamepadLastError !== undefined) hostGamepadLastError = msg.gamepadLastError;
        joystickMode?.setHostBackend(
          msg.backend,
          hostVigemAvailable,
          hostGamepadTargetPlugged,
          hostGamepadLastError,
        );
      } else if (msg.type === "input-blocked") {
        joystickMode?.setInputBlocked(msg.blocked, msg.reason);
      }
    },
    onDisconnect: (reason) => {
      if (peer === client) fail(reason || "Bağlantı sonlandı");
    },
  });

  peer = client;
  void client.connect({
    baseUrl: opts.baseUrl,
    deviceId: opts.deviceId,
    password: opts.password,
    resumeToken: savedToken,
    lanDirect: opts.lanDirect,
  }).catch(() => {
    if (peer === client) fail("Bağlantı adresini kontrol edin.");
  });
}

document.addEventListener("visibilitychange", () => {
  const visible = document.visibilityState === "visible";
  if (!authenticated) {
    if (visible) checkForPwaUpdate();
    return;
  }
  if (joystickMode?.isActive) {
    joystickMode.onVisibilityChange(visible);
    return;
  }
  peer?.sendControl({ type: "presence", visible });
});

async function init(): Promise<void> {
  cleanupRefreshQueryParam();
  setupPwaAutoUpdate();
  if (isDemo) {
    mountSessionStage();
    return;
  }
  await detectLanOrigin();
  renderConnectScreen();
  checkForPwaUpdate();
}

void init();
