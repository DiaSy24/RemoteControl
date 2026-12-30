import { contextBridge, ipcRenderer } from "electron";
import type {
  BlackoutState,
  ClientControlMessage,
  ConnectionTransport,
  DiscoveredHost,
  HostCapabilities,
  HostControlMessage,
  InputEvent,
  LanEndpointHint,
  ScreenInfo,
  SignalMessage,
  StreamConfig,
} from "@remotecontrol/shared";

import type { GamepadDiagnostics } from "../main/gamepad.js";
import type { UpdateState } from "../main/updater.js";

export interface DashboardSnapshot {
  deviceId: string;
  hostName: string;
  initialPasswordHint?: string;
  lanEnabled: boolean;
  lanDiscoveryEnabled: boolean;
  lanRunning: boolean;
  lanError: string;
  lanPort: number;
  lanAddresses: string[];
  lanUrl: string;
  wanEnabled: boolean;
  wanConfigured: boolean;
  wanStatus: string;
  wanUrl: string;
  screens: ScreenInfo[];
  activeScreenId: string;
  stream: StreamConfig;
  capabilities: HostCapabilities;
  blackout: BlackoutState;
  clipboardSync: boolean;
  autostart: boolean;
  startMinimized: boolean;
  runAsAdmin: boolean;
  alwaysPlugXboxController: boolean;
  gamepadDiagnostics?: GamepadDiagnostics;
  connectedClients: Array<{
    peerId: string;
    label: string;
    lanDirect: boolean;
    transport: ConnectionTransport;
    connectedAt: number;
  }>;
  discoveredHosts: DiscoveredHost[];
  savedDevices: Array<{
    id: string;
    name: string;
    deviceId?: string;
    lanAddress?: string;
    lanPort?: number;
    mac?: string;
    signalUrl?: string;
  }>;
  macAddress?: string;
  appVersion: string;
  autoCheckUpdates: boolean;
  updateState: UpdateState;
}

const api = {
  // --- Dashboard IPC ---
  getSnapshot: (): Promise<DashboardSnapshot> => ipcRenderer.invoke("rc:get-snapshot"),
  onSnapshot: (cb: (snap: DashboardSnapshot) => void): (() => void) => {
    const handler = (_e: unknown, snap: DashboardSnapshot) => cb(snap);
    ipcRenderer.on("rc:snapshot", handler);
    return () => ipcRenderer.off("rc:snapshot", handler);
  },
  updateStreamConfig: (partial: Partial<StreamConfig>): Promise<StreamConfig> =>
    ipcRenderer.invoke("rc:update-stream", partial),
  selectScreen: (screenId: string): Promise<void> =>
    ipcRenderer.invoke("rc:select-screen", screenId),
  setPassword: (password: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke("rc:set-password", password),
  setLanSettings: (opts: {
    enabled: boolean;
    port: number;
    discoveryEnabled: boolean;
  }): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("rc:set-lan", opts),
  setWanSettings: (opts: { enabled: boolean }): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke("rc:set-wan", opts),
  addFirewallRules: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke("rc:firewall-rules"),
  setClipboardSync: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke("rc:set-clipboard", enabled),
  setBlackout: (active: boolean, lockInput?: boolean): Promise<BlackoutState> =>
    ipcRenderer.invoke("rc:set-blackout", { active, lockInput }),
  setBlackoutPin: (pin: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke("rc:set-blackout-pin", pin),
  setAutostart: (enabled: boolean, startMinimized: boolean): Promise<void> =>
    ipcRenderer.invoke("rc:set-autostart", { enabled, startMinimized }),
  setRunAsAdmin: (
    enabled: boolean,
  ): Promise<{ ok: boolean; restarted?: boolean; cancelled?: boolean; error?: string }> =>
    ipcRenderer.invoke("rc:set-run-as-admin", enabled),
  relaunchAsAdmin: (): Promise<boolean> => ipcRenderer.invoke("rc:relaunch-admin"),
  installVigemBus: (): Promise<{
    ok: boolean;
    error?: string;
    backend?: string;
    vigemAvailable?: boolean;
    gamepadTargetPlugged?: boolean;
    gamepadLastError?: number;
  }> => ipcRenderer.invoke("rc:install-vigem"),
  reconnectVigemBus: (): Promise<{
    backend: string;
    vigemAvailable: boolean;
    gamepadTargetPlugged: boolean;
    gamepadLastError: number;
  }> => ipcRenderer.invoke("rc:reconnect-vigem"),
  setAlwaysPlugXbox: (enabled: boolean): Promise<GamepadDiagnostics> =>
    ipcRenderer.invoke("rc:set-always-plug-xbox", enabled),
  openJoyCpl: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke("rc:open-joy-cpl"),
  getGamepadDiagnostics: (): Promise<GamepadDiagnostics> =>
    ipcRenderer.invoke("rc:get-gamepad-diagnostics"),
  disconnectClient: (peerId: string): Promise<void> =>
    ipcRenderer.invoke("rc:disconnect-client", peerId),
  disconnectAll: (): Promise<void> => ipcRenderer.invoke("rc:disconnect-all"),
  openViewer: (target: {
    name: string;
    lanAddress?: string;
    lanPort?: number;
    deviceId?: string;
    signalUrl?: string;
    accessToken?: string;
    password?: string;
    connectMode?: "auto" | "lan" | "wan";
  }): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke("rc:open-viewer", target),
  updateSavedDeviceLan: (deviceId: string, lanAddress: string, lanPort: number): Promise<void> =>
    ipcRenderer.invoke("rc:update-saved-device-lan", { deviceId, lanAddress, lanPort }),
  saveDevice: (device: {
    id?: string;
    name: string;
    deviceId?: string;
    lanAddress?: string;
    lanPort?: number;
    mac?: string;
    signalUrl?: string;
  }): Promise<void> => ipcRenderer.invoke("rc:save-device", device),
  removeDevice: (id: string): Promise<void> => ipcRenderer.invoke("rc:remove-device", id),
  wakeDevice: (mac: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke("rc:wake-device", mac),
  checkForUpdates: (): Promise<UpdateState | undefined> =>
    ipcRenderer.invoke("rc:check-updates"),
  installUpdate: (force: boolean): Promise<{ ok: boolean; clients?: string[] }> =>
    ipcRenderer.invoke("rc:install-update", force),
  setAutoUpdate: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke("rc:set-auto-update", enabled),

  // --- Capture Renderer IPC ---
  captureReady: (): void => ipcRenderer.send("rc:capture-ready"),
  onSignalFromMain: (
    cb: (payload: { peerId: string; lanDirect: boolean; msg: SignalMessage }) => void,
  ): (() => void) => {
    const handler = (
      _e: unknown,
      payload: { peerId: string; lanDirect: boolean; msg: SignalMessage },
    ) => cb(payload);
    ipcRenderer.on("rc:signal-to-capture", handler);
    return () => ipcRenderer.off("rc:signal-to-capture", handler);
  },
  sendSignalToMain: (peerId: string, lanDirect: boolean, msg: SignalMessage): void => {
    ipcRenderer.send("rc:signal-from-capture", { peerId, lanDirect, msg });
  },
  getIceServers: (lanDirect: boolean, includeRelay = false): Promise<RTCIceServer[]> =>
    ipcRenderer.invoke("rc:get-ice-servers", lanDirect, includeRelay),
  getLanHints: (): Promise<LanEndpointHint[]> => ipcRenderer.invoke("rc:get-lan-hints"),
  updatePeerTransport: (peerId: string, transport: ConnectionTransport): void => {
    ipcRenderer.send("rc:peer-transport", { peerId, transport });
  },
  authenticatePeer: (
    peerId: string,
    lanDirect: boolean,
    msg: Extract<ClientControlMessage, { type: "auth" }>,
  ): Promise<HostControlMessage> =>
    ipcRenderer.invoke("rc:auth-peer", { peerId, lanDirect, msg }),
  handleControlMessage: (
    peerId: string,
    msg: ClientControlMessage,
  ): Promise<HostControlMessage | null> =>
    ipcRenderer.invoke("rc:control-from-peer", { peerId, msg }),
  injectInput: (event: InputEvent): void => {
    ipcRenderer.send("rc:inject-input", event);
  },
  peerDisconnected: (peerId: string): void => {
    ipcRenderer.send("rc:peer-disconnected", peerId);
  },
  onHostBroadcastControl: (
    cb: (payload: { peerId?: string; msg: HostControlMessage }) => void,
  ): (() => void) => {
    const handler = (_e: unknown, payload: { peerId?: string; msg: HostControlMessage }) =>
      cb(payload);
    ipcRenderer.on("rc:broadcast-control", handler);
    return () => ipcRenderer.off("rc:broadcast-control", handler);
  },
  onCaptureCommand: (
    cb: (cmd: { type: "apply-stream"; config: StreamConfig } | { type: "select-screen"; screenId: string } | { type: "disconnect-peer"; peerId: string } | { type: "disconnect-all" }) => void,
  ): (() => void) => {
    const handler = (_e: unknown, cmd: any) => cb(cmd);
    ipcRenderer.on("rc:capture-command", handler);
    return () => ipcRenderer.off("rc:capture-command", handler);
  },

  // --- Viewer Window IPC ---
  readClipboardText: (): Promise<string> => ipcRenderer.invoke("rc:clipboard-read"),
  writeClipboardText: (text: string): Promise<void> =>
    ipcRenderer.invoke("rc:clipboard-write", text),
  toggleFullscreen: (): Promise<boolean> => ipcRenderer.invoke("rc:toggle-fullscreen"),
};

contextBridge.exposeInMainWorld("rc", api);

export type RemoteControlApi = typeof api;
