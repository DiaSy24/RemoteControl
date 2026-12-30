import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  screen,
  session,
} from "electron";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  DEFAULT_DISCOVERY_PORT,
  DEFAULT_STUN_SERVERS,
  normalizeDeviceId,
  sanitizeStreamConfig,
  type ClientControlMessage,
  type ConnectionTransport,
  type DiscoveredHost,
  type HostCapabilities,
  type HostControlMessage,
  type InputEvent,
  type LanEndpointHint,
  type SignalMessage,
  type StreamConfig,
} from "@remotecontrol/shared";
import { getAutoStartEnabled, setAutoStart } from "./autostart.js";
import { BlackoutController } from "./blackout/index.js";
import { ClipboardSync } from "./clipboard.js";
import {
  initConfigStore,
  issueResumeToken,
  loadConfig,
  resolveEffectiveSignalUrl,
  setBlackoutPin,
  setPassword,
  updateConfig,
  verifyPassword,
  verifyResumeToken,
} from "./config.js";
import { effectiveScreenId, listScreens } from "./displays.js";
import { GamepadInjector } from "./gamepad.js";
import { getWindowIconPath } from "./icon.js";
import {
  requestRunningInstanceFocus,
  startInstanceFocusServer,
  type InstanceFocusServer,
} from "./instance-bridge.js";
import { InputGuard } from "./input-guard.js";
import { InputInjector } from "./input.js";
import { LanDiscovery } from "./lan-discovery.js";
import {
  ensureWindowsFirewallRules,
  getLocalLanAddresses,
  getPrimaryMacAddress,
  LanServer,
} from "./lan-server.js";
import { setActiveClientCount } from "./power.js";
import { WanSignalingClient, type WanStatus } from "./signaling.js";
import { AppTray } from "./tray.js";
import {
  NO_AUTO_ELEVATE_FLAG,
  SHOW_DASHBOARD_FLAG,
  parseRelaunchWaitPid,
  relaunchAsAdmin,
} from "./uac.js";
import { Updater } from "./updater.js";
import { installVigemBusDriver } from "./vigem.js";
import { closeAllViewers, openViewerWindow } from "./viewer-windows.js";
import { allowAnyForeground, isProcessElevated } from "./win32.js";
import { sendLocalWakeOnLan } from "./wol.js";

// CRITICAL: Disable Windows Graphics Capture (WGC) so Electron 43 uses DXGI
// Desktop Duplication — works seamlessly with elevated windows and delivers
// low-latency 60–120 FPS capture without E_ACCESSDENIED.
// Also disable WebRtcHideLocalIpsWithMdns so Host emits its real LAN IPv4
// host candidate, allowing same-Wi-Fi phones/browsers to connect via direct
// LAN P2P (zero Cloudflare TURN) without needing mDNS or mic permissions.
app.commandLine.appendSwitch(
  "disable-features",
  "AllowWgcScreenCapturer,WebRtcHideLocalIpsWithMdns",
);
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("enable-gpu-rasterization");

// Electron 43 / Chromium Windows renderer & GPU sandbox (AppContainer/LPAC)
// crashes under elevated administrator tokens when installed in per-user
// %LocalAppData%\Programs, leaving windows stuck on a blank gray screen.
// Keep full sandboxing for normal launches; disable sandbox only when elevated.
const runningElevated = process.platform === "win32" && isProcessElevated();
if (runningElevated) {
  app.commandLine.appendSwitch("no-sandbox");
  app.commandLine.appendSwitch("disable-gpu-sandbox");
}

// Ensure complete isolation from any other Electron app (like RemotePlay).
app.setName("RemoteControl");
if (process.platform === "win32") {
  app.setAppUserModelId("com.remotecontrol.app");
}

const relaunchWaitPid = parseRelaunchWaitPid(process.argv);
const initialLock = app.requestSingleInstanceLock();

interface ConnectedPeer {
  peerId: string;
  label: string;
  lanDirect: boolean;
  transport: ConnectionTransport;
  connectedAt: number;
}

const PRELOAD_PATH = join(__dirname, "../preload/index.cjs");
const RENDERER_DIR = join(__dirname, "../renderer");

let captureWindow: BrowserWindow | null = null;
let dashboardWindow: BrowserWindow | null = null;
let tray: AppTray | null = null;
let lanError = "";
let lanServer: LanServer | null = null;
let lanDiscovery: LanDiscovery | null = null;
let wanClient: WanSignalingClient | null = null;
let wanStatus: WanStatus = "disabled";
let discoveredHosts: DiscoveredHost[] = [];
let inputInjector: InputInjector;
let gamepadInjector: GamepadInjector;
let clipboardSync: ClipboardSync;
let blackout: BlackoutController;
let inputGuard: InputGuard;
let updater: Updater;
let instanceFocusServer: InstanceFocusServer | null = null;
let isQuitting = false;

const connectedPeers = new Map<string, ConnectedPeer>();

function resolveWebDistDir(): string | null {
  const candidates = [
    join(process.resourcesPath, "web-dist"),
    resolve(__dirname, "../../../web/dist"),
    resolve(process.cwd(), "packages/web/dist"),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "index.html"))) return dir;
  }
  return null;
}

function getCapabilities(lanDirect = true): HostCapabilities {
  const cfg = loadConfig();
  const addrs = getLocalLanAddresses();
  return {
    elevated: process.platform === "win32" ? isProcessElevated() : false,
    gamepadBackend: gamepadInjector.backend,
    gamepadKeyProfile: gamepadInjector.currentKeyProfile,
    vigemAvailable: gamepadInjector.isVigemAvailable,
    gamepadTargetPlugged: gamepadInjector.isTargetPlugged,
    gamepadLastError: gamepadInjector.lastVigemError,
    clipboardSync: cfg.clipboardSync,
    blackoutSupported: process.platform === "win32",
    lanDirect,
    hostName: cfg.hostName,
    lanAddress: addrs[0],
    lanAddresses: addrs,
    lanPort: lanServer?.port || cfg.lan.port,
  };
}

function getLanHints(): LanEndpointHint[] {
  const port = lanServer?.port;
  if (!port) return [];
  return getLocalLanAddresses().map((address) => ({ address, port }));
}

function buildSnapshot() {
  const cfg = loadConfig();
  const screens = listScreens();
  const activeScreenId = effectiveScreenId(cfg.activeScreenId);
  const lanAddresses = getLocalLanAddresses();
  const lanPort = lanServer?.port || cfg.lan.port;
  const primaryIp = lanAddresses[0] ?? "127.0.0.1";
  const lanRunning = Boolean(lanServer?.port);
  const lanUrl = lanRunning ? `http://${primaryIp}:${lanPort}` : "";
  const effectiveWanUrl = resolveEffectiveSignalUrl(cfg);
  const wanConfigured = Boolean(effectiveWanUrl);
  const wanUrl =
    cfg.wan.enabled && effectiveWanUrl
      ? `${effectiveWanUrl}/?deviceId=${encodeURIComponent(cfg.deviceId)}`
      : "";

  return {
    deviceId: cfg.deviceId,
    hostName: cfg.hostName,
    initialPasswordHint: cfg.initialPasswordHint,
    lanEnabled: cfg.lan.enabled,
    lanDiscoveryEnabled: cfg.lan.discoveryEnabled,
    lanRunning,
    lanError,
    lanPort,
    lanAddresses,
    lanUrl,
    wanEnabled: cfg.wan.enabled,
    wanConfigured,
    wanStatus,
    wanUrl,
    screens,
    activeScreenId,
    stream: cfg.stream,
    capabilities: getCapabilities(true),
    blackout: blackout.getState(),
    clipboardSync: cfg.clipboardSync,
    autostart: getAutoStartEnabled(),
    startMinimized: cfg.startMinimized,
    runAsAdmin: cfg.runAsAdmin,
    alwaysPlugXboxController: cfg.alwaysPlugXboxController,
    gamepadDiagnostics: gamepadInjector.getDiagnostics(),
    connectedClients: [...connectedPeers.values()],
    discoveredHosts,
    savedDevices: cfg.savedDevices,
    macAddress: getPrimaryMacAddress(),
    appVersion: app.getVersion(),
    autoCheckUpdates: cfg.update.autoCheck,
    updateState: updater ? updater.current() : { status: "idle" as const },
  };
}

function pushSnapshot(): void {
  const snap = buildSnapshot();
  if (dashboardWindow && !dashboardWindow.isDestroyed()) {
    dashboardWindow.webContents.send("rc:snapshot", snap);
  }
  const updateReadyVersion =
    snap.updateState.status === "downloaded" ? snap.updateState.version : undefined;
  tray?.update({
    clientCount: connectedPeers.size,
    lanPort: snap.lanPort,
    blackoutActive: snap.blackout.active,
    updateReadyVersion,
  });
}

function sendControlToPeers(msg: HostControlMessage, peerId?: string): void {
  if (captureWindow && !captureWindow.isDestroyed()) {
    captureWindow.webContents.send("rc:broadcast-control", { peerId, msg });
  }
}

function sendCaptureCommand(
  cmd:
    | { type: "apply-stream"; config: StreamConfig }
    | { type: "select-screen"; screenId: string }
    | { type: "disconnect-peer"; peerId: string }
    | { type: "disconnect-all" },
): void {
  if (captureWindow && !captureWindow.isDestroyed()) {
    captureWindow.webContents.send("rc:capture-command", cmd);
  }
}

function forwardSignalToCapture(peerId: string, lanDirect: boolean, msg: SignalMessage): void {
  if (captureWindow && !captureWindow.isDestroyed()) {
    captureWindow.webContents.send("rc:signal-to-capture", { peerId, lanDirect, msg });
  }
}

function createCaptureWindow(): void {
  captureWindow = new BrowserWindow({
    width: 320,
    height: 240,
    show: false,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: !runningElevated,
      backgroundThrottling: false,
    },
  });

  const devUrl = process.env["ELECTRON_RENDERER_URL"];
  if (devUrl) {
    void captureWindow.loadURL(`${devUrl}/capture.html`);
  } else {
    void captureWindow.loadFile(join(RENDERER_DIR, "capture.html"));
  }
}

function loadDashboardUrl(win: BrowserWindow): void {
  const devUrl = process.env["ELECTRON_RENDERER_URL"];
  if (devUrl) {
    void win.loadURL(`${devUrl}/app.html`);
  } else {
    void win.loadFile(join(RENDERER_DIR, "app.html"));
  }
}

function openDashboardWindow(): void {
  if (dashboardWindow && !dashboardWindow.isDestroyed()) {
    if (dashboardWindow.isMinimized()) dashboardWindow.restore();
    dashboardWindow.show();
    dashboardWindow.focus();
    return;
  }

  dashboardWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 860,
    minHeight: 600,
    title: "RemoteControl",
    icon: getWindowIconPath(),
    backgroundColor: "#070b13",
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: !runningElevated,
    },
  });

  let rendererReloadAttempts = 0;
  dashboardWindow.webContents.on("render-process-gone", (_e, details) => {
    console.error("[remotecontrol] dashboard renderer gone:", details);
    if (!dashboardWindow || dashboardWindow.isDestroyed() || isQuitting) return;
    if (rendererReloadAttempts < 1) {
      rendererReloadAttempts++;
      setTimeout(() => {
        if (dashboardWindow && !dashboardWindow.isDestroyed()) {
          loadDashboardUrl(dashboardWindow);
        }
      }, 250);
    }
  });

  dashboardWindow.webContents.on("did-fail-load", (_e, errorCode, errorDescription) => {
    console.error("[remotecontrol] dashboard failed to load:", errorCode, errorDescription);
  });

  dashboardWindow.on("close", (e) => {
    if (!isQuitting) {
      e.preventDefault();
      dashboardWindow?.hide();
    }
  });

  loadDashboardUrl(dashboardWindow);
}

async function restartNetworking(): Promise<void> {
  const cfg = loadConfig();

  if (lanServer) {
    await lanServer.stop();
    lanServer = null;
  }
  if (lanDiscovery) {
    lanDiscovery.stop();
    lanDiscovery = null;
  }

  lanError = "";
  if (cfg.lan.enabled) {
    lanServer = new LanServer(
      resolveWebDistDir(),
      {
        getInfo: () => {
          const screens = listScreens();
          const maxRefreshRate = screens.reduce((m, s) => Math.max(m, s.refreshRate), 60);
          return {
            deviceId: cfg.deviceId,
            hostName: cfg.hostName,
            screensCount: screens.length,
            maxRefreshRate,
            lanPort: lanServer?.port || cfg.lan.port,
          };
        },
      },
      {
        onClientJoined: (peerId) => {
          forwardSignalToCapture(peerId, true, { type: "peer-joined", peerId, lanDirect: true });
        },
        onClientLeft: (peerId) => {
          forwardSignalToCapture(peerId, true, { type: "peer-left", peerId });
        },
        onClientSignal: (peerId, msg) => {
          forwardSignalToCapture(peerId, true, msg);
        },
      },
    );
    try {
      await lanServer.start(cfg.lan.port);
    } catch (err) {
      lanError = err instanceof Error ? err.message : String(err);
      console.error("[remotecontrol] LAN server start failed:", err);
    }
  }

  if (lanServer?.port && cfg.lan.discoveryEnabled) {
    lanDiscovery = new LanDiscovery(
      () => {
        const screens = listScreens();
        const maxRefreshRate = screens.reduce((m, s) => Math.max(m, s.refreshRate), 60);
        return {
          v: 1,
          deviceId: cfg.deviceId,
          hostName: cfg.hostName,
          lanPort: lanServer?.port || cfg.lan.port,
          screensCount: screens.length,
          maxRefreshRate,
          mac: getPrimaryMacAddress(),
          ts: Date.now(),
        };
      },
      (hosts) => {
        discoveredHosts = hosts;
        pushSnapshot();
      },
      DEFAULT_DISCOVERY_PORT,
    );
    lanDiscovery.start();
  }

  const effectiveSignalUrl = resolveEffectiveSignalUrl(cfg);
  wanClient?.configure({
    enabled: cfg.wan.enabled && Boolean(effectiveSignalUrl),
    signalUrl: effectiveSignalUrl,
    deviceId: cfg.deviceId,
    accessToken: cfg.wan.accessToken,
  });

  pushSnapshot();
}

function setupDisplayMediaHandler(): void {
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const cfg = loadConfig();
      const targetId = effectiveScreenId(cfg.activeScreenId);
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1, height: 1 },
      });
      const chosen =
        sources.find((s) => s.display_id === targetId) ??
        sources[0];

      if (!chosen) {
        callback({});
        return;
      }

      if (request.audioRequested && cfg.stream.audio) {
        callback({
          video: chosen,
          audio: cfg.stream.muteLocalAudio ? "loopbackWithMute" : "loopback",
        });
      } else {
        callback({ video: chosen });
      }
    } catch (err) {
      console.error("[remotecontrol] setDisplayMediaRequestHandler failed:", err);
      callback({});
    }
  });
}

function registerIpc(): void {
  ipcMain.handle("rc:get-snapshot", () => buildSnapshot());

  ipcMain.handle("rc:update-stream", (_e, partial: Partial<StreamConfig>) => {
    const cfg = updateConfig((c) => {
      c.stream = sanitizeStreamConfig({ ...c.stream, ...partial });
    });
    sendCaptureCommand({ type: "apply-stream", config: cfg.stream });
    sendControlToPeers({ type: "stream-config-ack", config: cfg.stream });
    pushSnapshot();
    return cfg.stream;
  });

  ipcMain.handle("rc:select-screen", (_e, screenId: string) => {
    updateConfig((c) => {
      c.activeScreenId = screenId;
    });
    const effective = effectiveScreenId(screenId);
    sendCaptureCommand({ type: "select-screen", screenId: effective });
    sendControlToPeers({ type: "screens", screens: listScreens(), activeScreenId: effective });
    pushSnapshot();
  });

  ipcMain.handle("rc:set-password", (_e, password: string) => {
    const trimmed = password.trim();
    if (trimmed.length < 4) return { ok: false, error: "Şifre en az 4 karakter olmalıdır." };
    setPassword(trimmed);
    pushSnapshot();
    return { ok: true };
  });

  ipcMain.handle(
    "rc:set-lan",
    async (_e, opts: { enabled: boolean; port: number; discoveryEnabled: boolean }) => {
      const port = Math.min(65535, Math.max(1024, Math.round(opts.port)));
      updateConfig((c) => {
        c.lan.enabled = opts.enabled;
        c.lan.port = port;
        c.lan.discoveryEnabled = opts.discoveryEnabled;
      });
      await restartNetworking();
      return lanError ? { ok: false, error: lanError } : { ok: true };
    },
  );

  ipcMain.handle("rc:set-wan", async (_e, opts: { enabled: boolean }) => {
    updateConfig((c) => {
      c.wan.enabled = Boolean(opts.enabled);
    });
    await restartNetworking();
    return { ok: true };
  });

  ipcMain.handle("rc:firewall-rules", () => {
    const cfg = loadConfig();
    return ensureWindowsFirewallRules(cfg.lan.port, DEFAULT_DISCOVERY_PORT);
  });

  ipcMain.handle("rc:set-clipboard", (_e, enabled: boolean) => {
    updateConfig((c) => {
      c.clipboardSync = enabled;
    });
    clipboardSync.setEnabled(enabled);
    pushSnapshot();
  });

  ipcMain.handle(
    "rc:set-blackout",
    async (_e, opts: { active: boolean; lockInput?: boolean }) => {
      const state = opts.active
        ? await blackout.enable(opts.lockInput ?? loadConfig().blackout.lockInput)
        : await blackout.disable();
      pushSnapshot();
      return state;
    },
  );

  ipcMain.handle("rc:set-blackout-pin", (_e, pin: string) => {
    const clean = pin.replace(/\D/g, "");
    if (clean.length < 4) return { ok: false };
    setBlackoutPin(clean);
    pushSnapshot();
    return { ok: true };
  });

  ipcMain.handle(
    "rc:set-autostart",
    (_e, opts: { enabled: boolean; startMinimized: boolean }) => {
      updateConfig((c) => {
        c.autostart = opts.enabled;
        c.startMinimized = opts.startMinimized;
      });
      setAutoStart(opts.enabled, opts.startMinimized);
      pushSnapshot();
    },
  );

  ipcMain.handle("rc:set-run-as-admin", async (_e, enabled: boolean) => {
    const next = Boolean(enabled);
    if (!next) {
      updateConfig((c) => {
        c.runAsAdmin = false;
      });
      pushSnapshot();
      return { ok: true, restarted: false };
    }

    if (process.platform !== "win32" || isProcessElevated()) {
      updateConfig((c) => {
        c.runAsAdmin = true;
      });
      pushSnapshot();
      return { ok: true, restarted: false };
    }

    const dialogOptions: Electron.MessageBoxOptions = {
      type: "warning",
      title: "Yönetici Yetkisiyle Yeniden Başlat",
      message: "Uygulama yönetici yetkisiyle yeniden başlatılacak",
      detail:
        "RemoteControl şu an yönetici yetkisiyle çalışmıyor. Bu seçeneği etkinleştirmek için uygulama kapatılıp yönetici yetkisiyle yeniden başlatılacak. Devam etmek istiyor musunuz?",
      buttons: ["Yeniden Başlat", "İptal"],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    };

    const choice =
      dashboardWindow && !dashboardWindow.isDestroyed()
        ? await dialog.showMessageBox(dashboardWindow, dialogOptions)
        : await dialog.showMessageBox(dialogOptions);

    if (choice.response !== 0) {
      pushSnapshot();
      return { ok: false, cancelled: true };
    }

    updateConfig((c) => {
      c.runAsAdmin = true;
    });
    updater?.holdInstallOnQuit();
    const res = await relaunchAsAdmin({ waitPid: process.pid, forceShowDashboard: true });
    if (!res.ok) {
      updateConfig((c) => {
        c.runAsAdmin = false;
      });
      updater?.releaseInstallOnQuit();
      pushSnapshot();
      return { ok: false, cancelled: res.cancelled, error: res.error };
    }

    void quitForElevatedRelaunch();
    return { ok: true, restarted: true };
  });

  ipcMain.handle("rc:relaunch-admin", async () => {
    updater?.holdInstallOnQuit();
    const res = await relaunchAsAdmin({ waitPid: process.pid, forceShowDashboard: true });
    if (!res.ok) {
      updater?.releaseInstallOnQuit();
      return false;
    }
    void quitForElevatedRelaunch();
    return true;
  });

  ipcMain.handle("rc:install-vigem", async () => {
    const res = await installVigemBusDriver();
    const backend = gamepadInjector.reconnectVigem();
    const vigemAvailable = gamepadInjector.isVigemAvailable;
    const gamepadTargetPlugged = gamepadInjector.isTargetPlugged;
    const gamepadLastError = gamepadInjector.lastVigemError;
    sendControlToPeers({
      type: "gamepad-backend",
      backend,
      vigemAvailable,
      gamepadTargetPlugged,
      gamepadLastError,
      keyProfile: gamepadInjector.currentKeyProfile,
    });
    pushSnapshot();
    return { ...res, backend, vigemAvailable, gamepadTargetPlugged, gamepadLastError };
  });

  ipcMain.handle("rc:reconnect-vigem", () => {
    const backend = gamepadInjector.reconnectVigem();
    const vigemAvailable = gamepadInjector.isVigemAvailable;
    const gamepadTargetPlugged = gamepadInjector.isTargetPlugged;
    const gamepadLastError = gamepadInjector.lastVigemError;
    sendControlToPeers({
      type: "gamepad-backend",
      backend,
      vigemAvailable,
      gamepadTargetPlugged,
      gamepadLastError,
      keyProfile: gamepadInjector.currentKeyProfile,
    });
    pushSnapshot();
    return { backend, vigemAvailable, gamepadTargetPlugged, gamepadLastError };
  });

  ipcMain.handle("rc:set-always-plug-xbox", (_e, enabled: boolean) => {
    const next = Boolean(enabled);
    updateConfig((c) => {
      c.alwaysPlugXboxController = next;
    });
    gamepadInjector.setAlwaysPlugVigem(next);
    sendControlToPeers({
      type: "gamepad-backend",
      backend: gamepadInjector.backend,
      vigemAvailable: gamepadInjector.isVigemAvailable,
      gamepadTargetPlugged: gamepadInjector.isTargetPlugged,
      gamepadLastError: gamepadInjector.lastVigemError,
      keyProfile: gamepadInjector.currentKeyProfile,
    });
    pushSnapshot();
    return gamepadInjector.getDiagnostics();
  });

  ipcMain.handle("rc:open-joy-cpl", () => {
    if (process.platform !== "win32") return { ok: false, error: "Yalnızca Windows'ta kullanılabilir." };
    try {
      const child = spawn("rundll32.exe", ["shell32.dll,Control_RunDLL", "joy.cpl"], {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("rc:get-gamepad-diagnostics", () => gamepadInjector.getDiagnostics());

  ipcMain.handle("rc:check-updates", async () => {
    await updater?.check();
    return updater?.current();
  });

  ipcMain.handle("rc:install-update", (_e, force: boolean) => {
    return updater ? updater.install(Boolean(force)) : { ok: false };
  });

  ipcMain.handle("rc:set-auto-update", (_e, enabled: boolean) => {
    updateConfig((c) => {
      c.update.autoCheck = Boolean(enabled);
    });
    updater?.setAuto(Boolean(enabled));
    pushSnapshot();
  });

  ipcMain.handle("rc:disconnect-client", (_e, peerId: string) => {
    sendCaptureCommand({ type: "disconnect-peer", peerId });
    lanServer?.disconnectClient(peerId);
    connectedPeers.delete(peerId);
    onPeerCountChanged();
  });

  ipcMain.handle("rc:disconnect-all", () => {
    sendCaptureCommand({ type: "disconnect-all" });
    for (const peerId of connectedPeers.keys()) {
      lanServer?.disconnectClient(peerId);
    }
    connectedPeers.clear();
    onPeerCountChanged();
  });

  ipcMain.handle("rc:open-viewer", (_e, target) => {
    const cfg = loadConfig();
    const connectMode: "auto" | "lan" | "wan" =
      target.connectMode === "lan" || target.connectMode === "wan" ? target.connectMode : "auto";
    const normalizedId = target.deviceId ? normalizeDeviceId(target.deviceId) : "";
    let resolved = { ...target, deviceId: normalizedId || target.deviceId, connectMode };

    // Smart hybrid routing:
    // 1. Unless user explicitly forced WAN, resolve the best known LAN address
    //    (live UDP discovery takes priority, then explicit target IP, then saved device IP).
    if (connectMode !== "wan") {
      const lanMatch = normalizedId
        ? discoveredHosts.find((h) => normalizeDeviceId(h.deviceId) === normalizedId)
        : undefined;
      const savedMatch = normalizedId
        ? cfg.savedDevices.find((d) => d.deviceId && normalizeDeviceId(d.deviceId) === normalizedId)
        : undefined;

      if (lanMatch) {
        resolved = {
          ...resolved,
          name:
            resolved.name && resolved.name !== "Uzak Bilgisayar"
              ? resolved.name
              : lanMatch.hostName,
          lanAddress: lanMatch.address,
          lanPort: lanMatch.lanPort,
        };
      } else if (!resolved.lanAddress && savedMatch?.lanAddress) {
        resolved = {
          ...resolved,
          lanAddress: savedMatch.lanAddress,
          lanPort: savedMatch.lanPort ?? resolved.lanPort,
        };
      }
    } else {
      resolved = { ...resolved, lanAddress: undefined, lanPort: undefined };
    }

    // 2. Always attach WAN fallback credentials in "auto" and "wan" modes when deviceId is known,
    //    so if a saved LAN IP is unreachable (e.g. outside home), the Viewer seamlessly falls back.
    if (connectMode !== "lan") {
      const signalUrl = resolved.signalUrl || resolveEffectiveSignalUrl(cfg);
      if (signalUrl && resolved.deviceId) {
        resolved = {
          ...resolved,
          signalUrl,
          accessToken: resolved.accessToken || cfg.wan.accessToken || undefined,
        };
      }
    }

    if (!resolved.lanAddress && (!resolved.signalUrl || !resolved.deviceId)) {
      return {
        ok: false,
        error:
          connectMode === "lan"
            ? "Yerel ağ adresi bulunamadı."
            : "İnternet bağlantı servisi bu derlemede yapılandırılmamış.",
      };
    }

    openViewerWindow(resolved, PRELOAD_PATH, RENDERER_DIR);
    return { ok: true };
  });

  ipcMain.handle(
    "rc:update-saved-device-lan",
    (_e, { deviceId, lanAddress, lanPort }: { deviceId: string; lanAddress: string; lanPort: number }) => {
      const norm = normalizeDeviceId(deviceId);
      if (!norm || !lanAddress || !lanPort) return;
      let changed = false;
      updateConfig((c) => {
        for (const d of c.savedDevices) {
          if (d.deviceId && normalizeDeviceId(d.deviceId) === norm) {
            if (d.lanAddress !== lanAddress || d.lanPort !== lanPort) {
              d.lanAddress = lanAddress;
              d.lanPort = lanPort;
              d.lastConnectedAt = Date.now();
              changed = true;
            }
          }
        }
      });
      if (changed) pushSnapshot();
    },
  );

  ipcMain.handle("rc:save-device", (_e, device) => {
    updateConfig((c) => {
      const id = device.id || randomUUID();
      const idx = c.savedDevices.findIndex((d) => d.id === id);
      const normalizedId = device.deviceId ? normalizeDeviceId(device.deviceId) : undefined;
      const next = {
        ...device,
        id,
        deviceId: normalizedId || device.deviceId,
        lastConnectedAt: Date.now(),
      };
      if (idx >= 0) c.savedDevices[idx] = next;
      else c.savedDevices.unshift(next);
    });
    pushSnapshot();
  });

  ipcMain.handle("rc:remove-device", (_e, id: string) => {
    updateConfig((c) => {
      c.savedDevices = c.savedDevices.filter((d) => d.id !== id);
    });
    pushSnapshot();
  });

  ipcMain.handle("rc:wake-device", async (_e, mac: string) => {
    try {
      await sendLocalWakeOnLan(mac);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // --- Capture Renderer IPC ---
  ipcMain.on("rc:signal-from-capture", (_e, { peerId, lanDirect, msg }) => {
    if (lanDirect) {
      lanServer?.sendToClient(peerId, msg);
    } else {
      wanClient?.send(msg);
    }
  });

  ipcMain.handle("rc:get-ice-servers", async (_e, lanDirect: boolean, includeRelay = false) => {
    if (lanDirect) return [];
    if (!includeRelay) return DEFAULT_STUN_SERVERS;
    const fromWorker = await wanClient?.fetchIceServers(true);
    if (fromWorker && fromWorker.length > 0) return fromWorker;
    return DEFAULT_STUN_SERVERS;
  });

  ipcMain.handle("rc:get-lan-hints", () => getLanHints());

  ipcMain.on(
    "rc:peer-transport",
    (_e, { peerId, transport }: { peerId: string; transport: ConnectionTransport }) => {
      const peer = connectedPeers.get(peerId);
      if (!peer || peer.transport === transport) return;
      peer.transport = transport;
      peer.lanDirect = transport === "lan-direct";
      pushSnapshot();
    },
  );

  ipcMain.handle(
    "rc:auth-peer",
    (
      _e,
      {
        peerId,
        lanDirect,
        msg,
      }: { peerId: string; lanDirect: boolean; msg: Extract<ClientControlMessage, { type: "auth" }> },
    ): HostControlMessage => {
      const cfg = loadConfig();
      const okByToken = msg.resumeToken ? verifyResumeToken(msg.resumeToken, cfg) : false;
      const okByPass = msg.password ? verifyPassword(msg.password, cfg) : false;

      if (!okByToken && !okByPass) {
        return { type: "auth-result", ok: false, error: "Hatalı şifre veya oturum anahtarı." };
      }

      const label = msg.clientName?.trim() || (lanDirect ? "LAN İstemci" : "Uzak İstemci");
      const resumeToken = okByToken ? msg.resumeToken : issueResumeToken(label, cfg);
      const initialTransport: ConnectionTransport = lanDirect ? "lan-direct" : "wan-p2p";
      connectedPeers.set(peerId, {
        peerId,
        label,
        lanDirect,
        transport: initialTransport,
        connectedAt: Date.now(),
      });
      onPeerCountChanged();

      return {
        type: "auth-result",
        ok: true,
        resumeToken,
        screens: listScreens(),
        activeScreenId: effectiveScreenId(cfg.activeScreenId),
        streamConfig: cfg.stream,
        capabilities: getCapabilities(lanDirect),
        blackout: blackout.getState(),
        transport: initialTransport,
      };
    },
  );

  ipcMain.handle(
    "rc:control-from-peer",
    async (
      _e,
      { peerId, msg }: { peerId: string; msg: ClientControlMessage },
    ): Promise<HostControlMessage | null> => {
      switch (msg.type) {
        case "stream-config": {
          const cfg = updateConfig((c) => {
            c.stream = sanitizeStreamConfig({ ...c.stream, ...msg.config });
          });
          sendCaptureCommand({ type: "apply-stream", config: cfg.stream });
          pushSnapshot();
          return { type: "stream-config-ack", config: cfg.stream };
        }
        case "select-screen": {
          updateConfig((c) => {
            c.activeScreenId = msg.screenId;
          });
          const effective = effectiveScreenId(msg.screenId);
          sendCaptureCommand({ type: "select-screen", screenId: effective });
          pushSnapshot();
          return { type: "screens", screens: listScreens(), activeScreenId: effective };
        }
        case "blackout-set": {
          const state = msg.active
            ? await blackout.enable(msg.lockInput ?? loadConfig().blackout.lockInput)
            : await blackout.disable();
          pushSnapshot();
          return { type: "blackout-state", state };
        }
        case "blackout-pin": {
          const clean = msg.pin.replace(/\D/g, "");
          if (clean.length >= 4) setBlackoutPin(clean);
          pushSnapshot();
          return { type: "blackout-state", state: blackout.getState() };
        }
        case "clipboard-sync": {
          clipboardSync.applyFromRemote(msg.text, msg.originId);
          return null;
        }
        case "gamepad-mode": {
          if (msg.keyProfile) gamepadInjector.setKeyProfile(msg.keyProfile);
          const backend = msg.mode ? gamepadInjector.setMode(msg.mode) : gamepadInjector.backend;
          pushSnapshot();
          return {
            type: "gamepad-backend",
            backend,
            vigemAvailable: gamepadInjector.isVigemAvailable,
            gamepadTargetPlugged: gamepadInjector.isTargetPlugged,
            gamepadLastError: gamepadInjector.lastVigemError,
            keyProfile: gamepadInjector.currentKeyProfile,
          };
        }
        case "release-all-input": {
          inputInjector.forceReleaseAll();
          gamepadInjector.releaseAll();
          return null;
        }
        case "ping":
          return { type: "pong", t: msg.t };
        case "disconnect":
          connectedPeers.delete(peerId);
          onPeerCountChanged();
          return null;
        default:
          return null;
      }
    },
  );

  ipcMain.on("rc:inject-input", (_e, event: InputEvent) => {
    if (event.type === "gamepad") {
      gamepadInjector.inject(event);
    } else {
      inputInjector.inject(event);
    }
  });

  ipcMain.on("rc:peer-disconnected", (_e, peerId: string) => {
    if (connectedPeers.delete(peerId)) {
      onPeerCountChanged();
    }
  });

  // --- Viewer helpers ---
  ipcMain.handle("rc:clipboard-read", () => {
    try {
      return clipboard.readText();
    } catch {
      return "";
    }
  });

  ipcMain.handle("rc:clipboard-write", (_e, text: string) => {
    try {
      clipboard.writeText(text);
    } catch {}
  });

  ipcMain.handle("rc:toggle-fullscreen", (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return false;
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return next;
  });
}

function onPeerCountChanged(): void {
  const count = connectedPeers.size;
  setActiveClientCount(count);
  if (count > 0) {
    inputGuard.start();
    if (loadConfig().clipboardSync) clipboardSync.start();
  } else {
    inputGuard.stop();
    clipboardSync.stop();
    inputInjector.releaseAll();
    gamepadInjector.releaseAll();
  }
  pushSnapshot();
}

async function quitForElevatedRelaunch(): Promise<void> {
  isQuitting = true;
  try {
    await instanceFocusServer?.stop();
  } catch {}
  instanceFocusServer = null;
  app.releaseSingleInstanceLock();
  app.quit();
  setTimeout(() => app.exit(0), 2500).unref();
}

async function waitForSingleInstanceLock(timeoutMs = 6000): Promise<boolean> {
  if (initialLock) return true;
  if (!relaunchWaitPid) return false;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    if (app.requestSingleInstanceLock()) return true;
  }
  return false;
}

async function bootstrap(): Promise<void> {
  const gotLock = await waitForSingleInstanceLock();
  if (!gotLock) {
    await requestRunningInstanceFocus(app.getPath("userData"));
    app.exit(0);
    return;
  }

  app.on("second-instance", () => {
    if (process.platform === "win32") allowAnyForeground();
    openDashboardWindow();
  });

  await app.whenReady();

  initConfigStore(app.getPath("userData"));
  const cfg = loadConfig();
  const startMinimized =
    (process.argv.includes("--minimized") || cfg.startMinimized) &&
    !process.argv.includes(SHOW_DASHBOARD_FLAG);

  if (
    process.platform === "win32" &&
    cfg.runAsAdmin &&
    !runningElevated &&
    !process.argv.includes(NO_AUTO_ELEVATE_FLAG)
  ) {
    const res = await relaunchAsAdmin({
      waitPid: process.pid,
      forceShowDashboard: !startMinimized,
    });
    if (res.ok) {
      await quitForElevatedRelaunch();
      return;
    }
    console.warn("[remotecontrol] startup elevation skipped/cancelled:", res.error);
  }

  inputInjector = new InputInjector(() => effectiveScreenId(loadConfig().activeScreenId));
  gamepadInjector = new GamepadInjector({ alwaysPlugVigem: cfg.alwaysPlugXboxController });
  clipboardSync = new ClipboardSync((text, originId) => {
    sendControlToPeers({ type: "clipboard-sync", text, originId });
  });
  clipboardSync.setEnabled(cfg.clipboardSync);

  blackout = new BlackoutController((state) => {
    sendControlToPeers({ type: "blackout-state", state });
    pushSnapshot();
  });

  inputGuard = new InputGuard((status) => {
    sendControlToPeers({
      type: "input-blocked",
      blocked: status.blocked,
      reason: status.reason,
      elevated: status.elevated,
    });
  });

  updater = new Updater({
    onChange: () => pushSnapshot(),
    onReady: () => pushSnapshot(),
    connectedClients: () => [...connectedPeers.values()].map((c) => c.label),
  });
  updater.start(cfg.update.autoCheck);

  wanClient = new WanSignalingClient({
    onStatus: (status) => {
      wanStatus = status;
      pushSnapshot();
    },
    onMessage: (msg) => {
      const peerId = "peerId" in msg && msg.peerId ? msg.peerId : "";
      if (peerId) forwardSignalToCapture(peerId, false, msg);
    },
  });

  setupDisplayMediaHandler();
  registerIpc();

  try {
    instanceFocusServer = await startInstanceFocusServer(app.getPath("userData"), () => {
      if (process.platform === "win32") allowAnyForeground();
      openDashboardWindow();
    });
  } catch (err) {
    console.warn("[remotecontrol] instance focus server failed:", err);
  }

  createCaptureWindow();

  tray = new AppTray({
    onOpenDashboard: () => openDashboardWindow(),
    onToggleBlackout: () => {
      if (blackout.isActive) void blackout.disable();
      else void blackout.enable(loadConfig().blackout.lockInput);
    },
    onDisconnectAll: () => {
      sendCaptureCommand({ type: "disconnect-all" });
      connectedPeers.clear();
      onPeerCountChanged();
    },
    onInstallUpdate: () => {
      const res = updater.install(false);
      if (!res.ok) openDashboardWindow();
    },
    onQuit: () => {
      isQuitting = true;
      app.quit();
    },
  });

  screen.on("display-added", () => {
    const screens = listScreens();
    sendControlToPeers({
      type: "screens",
      screens,
      activeScreenId: effectiveScreenId(loadConfig().activeScreenId),
    });
    pushSnapshot();
  });
  screen.on("display-removed", () => {
    const screens = listScreens();
    sendControlToPeers({
      type: "screens",
      screens,
      activeScreenId: effectiveScreenId(loadConfig().activeScreenId),
    });
    pushSnapshot();
  });

  // Emergency key-release shortcut if any remote key ever gets stuck.
  globalShortcut.register("CommandOrControl+Alt+Shift+Backspace", () => {
    inputInjector.forceReleaseAll();
    gamepadInjector.releaseAll();
  });

  await restartNetworking();

  if (!startMinimized) {
    openDashboardWindow();
  }
}

void bootstrap().catch((err) => {
  console.error("[remotecontrol] fatal bootstrap error:", err);
});

app.on("before-quit", () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  closeAllViewers();
  blackout?.shutdown();
  inputInjector?.releaseAll();
  gamepadInjector?.dispose();
  clipboardSync?.stop();
  inputGuard?.stop();
  lanDiscovery?.stop();
  void lanServer?.stop();
  wanClient?.stop();
  void instanceFocusServer?.stop();
  instanceFocusServer = null;
  tray?.destroy();
});

app.on("window-all-closed", () => {
  // Keep running in system tray.
});
