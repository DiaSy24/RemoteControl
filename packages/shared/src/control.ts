// Control-channel JSON messages exchanged over the reliable "control" WebRTC
// data channel. Strictly focused on remote control, streaming & system features.

import type { ConnectionTransport, StreamConfig } from "./stream-config.ts";

export interface ScreenInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  primary: boolean;
  /** Native display refresh rate in Hz (e.g. 60, 120, 144, 240). */
  refreshRate: number;
}

export type GamepadBackend = "vigem" | "keyboard-mouse" | "none";
export type GamepadKeyProfile = "racing-arrows" | "racing-wasd" | "fps";

export interface HostCapabilities {
  elevated: boolean;
  gamepadBackend: GamepadBackend;
  gamepadKeyProfile?: GamepadKeyProfile;
  vigemAvailable?: boolean;
  gamepadTargetPlugged?: boolean;
  gamepadLastError?: number;
  clipboardSync: boolean;
  blackoutSupported: boolean;
  lanDirect: boolean;
  hostName: string;
  /** Local LAN address info advertised to clients for future direct connections. */
  lanAddress?: string;
  lanAddresses?: string[];
  lanPort?: number;
}

export interface BlackoutState {
  active: boolean;
  mode: "vdd" | "ddc" | "overlay";
  inputLocked: boolean;
  hasPin: boolean;
  vddAvailable: boolean;
}

export type ClientControlMessage =
  | { type: "auth"; password?: string; resumeToken?: string; clientName?: string }
  | { type: "stream-config"; config: Partial<StreamConfig> }
  | { type: "select-screen"; screenId: string }
  | { type: "presence"; visible: boolean }
  | { type: "media-pause"; paused: boolean }
  | { type: "blackout-set"; active: boolean; lockInput?: boolean }
  | { type: "blackout-pin"; pin: string }
  | { type: "clipboard-sync"; text: string; originId: string }
  | {
      type: "gamepad-mode";
      mode?: "auto" | "vigem" | "keyboard-mouse";
      keyProfile?: GamepadKeyProfile;
    }
  | { type: "release-all-input" }
  | { type: "ping"; t: number }
  | { type: "disconnect" };

export type HostControlMessage =
  | {
      type: "auth-result";
      ok: boolean;
      error?: string;
      resumeToken?: string;
      screens?: ScreenInfo[];
      activeScreenId?: string;
      streamConfig?: StreamConfig;
      capabilities?: HostCapabilities;
      blackout?: BlackoutState;
      transport?: ConnectionTransport;
    }
  | { type: "stream-config-ack"; config: StreamConfig; appliedFps?: number; note?: string }
  | { type: "screens"; screens: ScreenInfo[]; activeScreenId: string }
  | {
      type: "input-blocked";
      blocked: boolean;
      reason?: "secure-desktop" | "higher-window";
      elevated: boolean;
    }
  | { type: "blackout-state"; state: BlackoutState }
  | { type: "clipboard-sync"; text: string; originId: string }
  | { type: "transport-update"; transport: ConnectionTransport }
  | {
      type: "gamepad-backend";
      backend: GamepadBackend;
      vigemAvailable?: boolean;
      gamepadTargetPlugged?: boolean;
      gamepadLastError?: number;
      keyProfile?: GamepadKeyProfile;
    }
  | { type: "capture-status"; state: "ok" | "recovering" | "failed"; detail?: string }
  | { type: "pong"; t: number }
  | { type: "disconnect"; reason?: string };

export const DATA_CHANNEL_CONTROL = "control";
export const DATA_CHANNEL_INPUT_MOVE = "input-move";
export const DATA_CHANNEL_INPUT_STATE = "input-state";
