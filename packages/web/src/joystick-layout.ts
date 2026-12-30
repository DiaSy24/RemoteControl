/**
 * Pure state, presets, control catalog, and localStorage persistence
 * for OLED Phone Joystick & Steering Wheel Mode.
 */

import {
  GamepadButtonMask,
  KEY_CODES,
  MouseButtonCode,
  type GamepadKeyProfile,
} from "@remotecontrol/shared";
import type { GyroResponseMode } from "./steering-gyro.js";

export type OledDimLevel = "stealth" | "low" | "medium";
export type XboxRacingMapping = "modern" | "classic-nfs";

export type JoystickControlKind =
  | "gamepad-button"
  | "gamepad-trigger"
  | "gamepad-stick"
  | "gamepad-dpad"
  | "steering-wheel"
  | "key"
  | "mouse";

export type ControlShape = "circle" | "pill" | "rect" | "stick" | "dpad" | "pedal" | "wheel";
export type ControlAccent = "cyan" | "green" | "red" | "blue" | "amber" | "purple";

export interface JoystickControlDef {
  id: string;
  label: string;
  kind: JoystickControlKind;
  buttonMask?: number;
  trigger?: "lt" | "rt";
  stick?: "left" | "right";
  keyCode?: string;
  mouseButton?: MouseButtonCode;
  /** Center X coordinate in viewport percentage (0..100). */
  x: number;
  /** Center Y coordinate in viewport percentage (0..100). */
  y: number;
  /** Width in CSS px. */
  w: number;
  /** Height in CSS px. */
  h: number;
  shape: ControlShape;
  accent?: ControlAccent;
}

export interface JoystickProfile {
  id: string;
  name: string;
  builtin?: boolean;
  steeringEnabled: boolean;
  controls: JoystickControlDef[];
}

export interface JoystickSettings {
  dimLevel: OledDimLevel;
  haptics: boolean;
  analogPedals: boolean;
  steeringMaxAngle: number;
  steeringDeadzone: number;
  /** Percentage (0..25) added past deadzone to eliminate in-game XInput stick slack. */
  steeringAntiDeadzone: number;
  steeringResponseMode: GyroResponseMode;
  steeringInvert: boolean;
  /** Xbox steering wheel button preset: Modern (RT/LT gas-brake) vs Classic NFS (A/X gas-brake). */
  xboxRacingMapping: XboxRacingMapping;
  /** Keyboard fallback mapping when ViGEmBus is not active on the host PC. */
  racingKeyProfile: "racing-arrows" | "racing-wasd";
  gamepadKeyProfile: GamepadKeyProfile;
}

export interface JoystickStore {
  activeProfileId: string;
  profiles: JoystickProfile[];
  settings: JoystickSettings;
}

export interface CatalogItem {
  category: "xbox" | "analog" | "racing-keys" | "game-keys" | "mouse";
  template: Omit<JoystickControlDef, "id">;
  hint?: string;
}

export const JOYSTICK_STORAGE_KEY = "rc:joystick-profiles-v1";

export const DEFAULT_JOYSTICK_SETTINGS: JoystickSettings = {
  dimLevel: "low",
  haptics: true,
  analogPedals: true,
  steeringMaxAngle: 45,
  steeringDeadzone: 2,
  steeringAntiDeadzone: 10,
  steeringResponseMode: "instant",
  steeringInvert: false,
  xboxRacingMapping: "modern",
  racingKeyProfile: "racing-arrows",
  gamepadKeyProfile: "fps",
};

/** Full Xbox 360 ergonomic landscape layout containing every standard controller input. */
export const FULL_XBOX_CONTROLS: readonly JoystickControlDef[] = [
  // Shoulders & Triggers (top corners)
  { id: "lt", label: "LT", kind: "gamepad-trigger", trigger: "lt", x: 11, y: 15, w: 72, h: 38, shape: "pill", accent: "cyan" },
  { id: "lb", label: "LB", kind: "gamepad-button", buttonMask: GamepadButtonMask.LB, x: 23, y: 15, w: 66, h: 36, shape: "pill", accent: "cyan" },
  { id: "rb", label: "RB", kind: "gamepad-button", buttonMask: GamepadButtonMask.RB, x: 77, y: 15, w: 66, h: 36, shape: "pill", accent: "cyan" },
  { id: "rt", label: "RT", kind: "gamepad-trigger", trigger: "rt", x: 89, y: 15, w: 72, h: 38, shape: "pill", accent: "cyan" },

  // Center system buttons
  { id: "back", label: "BACK", kind: "gamepad-button", buttonMask: GamepadButtonMask.Back, x: 40, y: 24, w: 56, h: 30, shape: "pill", accent: "purple" },
  { id: "guide", label: "XBOX", kind: "gamepad-button", buttonMask: GamepadButtonMask.Guide, x: 50, y: 24, w: 42, h: 42, shape: "circle", accent: "green" },
  { id: "start", label: "START", kind: "gamepad-button", buttonMask: GamepadButtonMask.Start, x: 60, y: 24, w: 56, h: 30, shape: "pill", accent: "purple" },

  // Left Stick + D-Pad + L3
  { id: "ls", label: "LS", kind: "gamepad-stick", stick: "left", x: 15, y: 55, w: 122, h: 122, shape: "stick", accent: "cyan" },
  { id: "dpad", label: "D-PAD", kind: "gamepad-dpad", x: 31, y: 74, w: 102, h: 102, shape: "dpad", accent: "cyan" },
  { id: "l3", label: "L3", kind: "gamepad-button", buttonMask: GamepadButtonMask.LStick, x: 25, y: 36, w: 42, h: 42, shape: "circle", accent: "cyan" },

  // Right Stick + Face buttons (ABXY) + R3
  { id: "rs", label: "RS", kind: "gamepad-stick", stick: "right", x: 69, y: 74, w: 112, h: 112, shape: "stick", accent: "cyan" },
  { id: "r3", label: "R3", kind: "gamepad-button", buttonMask: GamepadButtonMask.RStick, x: 75, y: 36, w: 42, h: 42, shape: "circle", accent: "cyan" },
  { id: "y", label: "Y", kind: "gamepad-button", buttonMask: GamepadButtonMask.Y, x: 87, y: 38, w: 52, h: 52, shape: "circle", accent: "amber" },
  { id: "x", label: "X", kind: "gamepad-button", buttonMask: GamepadButtonMask.X, x: 80, y: 53, w: 52, h: 52, shape: "circle", accent: "blue" },
  { id: "b", label: "B", kind: "gamepad-button", buttonMask: GamepadButtonMask.B, x: 94, y: 53, w: 52, h: 52, shape: "circle", accent: "red" },
  { id: "a", label: "A", kind: "gamepad-button", buttonMask: GamepadButtonMask.A, x: 87, y: 68, w: 52, h: 52, shape: "circle", accent: "green" },
];

/** Steering Wheel preset (90° landscape phone driving). */
export const STEERING_WHEEL_CONTROLS: readonly JoystickControlDef[] = [
  { id: "wheel", label: "DİREKSİYON", kind: "steering-wheel", x: 50, y: 54, w: 220, h: 130, shape: "wheel", accent: "cyan" },
  { id: "brake", label: "FREN", kind: "gamepad-trigger", trigger: "lt", x: 11, y: 62, w: 84, h: 184, shape: "pedal", accent: "red" },
  { id: "gas", label: "GAZ", kind: "gamepad-trigger", trigger: "rt", x: 89, y: 62, w: 84, h: 184, shape: "pedal", accent: "green" },
  { id: "shift-down", label: "VİTES -", kind: "gamepad-button", buttonMask: GamepadButtonMask.LB, x: 25, y: 24, w: 78, h: 42, shape: "pill", accent: "cyan" },
  { id: "shift-up", label: "VİTES +", kind: "gamepad-button", buttonMask: GamepadButtonMask.RB, x: 75, y: 24, w: 78, h: 42, shape: "pill", accent: "cyan" },
  { id: "handbrake", label: "EL FRENİ", kind: "gamepad-button", buttonMask: GamepadButtonMask.A, x: 26, y: 74, w: 76, h: 56, shape: "rect", accent: "amber" },
  { id: "nitro", label: "NİTRO", kind: "gamepad-button", buttonMask: GamepadButtonMask.X, x: 74, y: 74, w: 72, h: 56, shape: "rect", accent: "blue" },
  { id: "cam", label: "KAMERA", kind: "gamepad-button", buttonMask: GamepadButtonMask.Y, x: 74, y: 48, w: 68, h: 40, shape: "pill", accent: "purple" },
  { id: "horn", label: "KORNA", kind: "key", keyCode: "KeyH", x: 26, y: 48, w: 68, h: 40, shape: "pill", accent: "amber" },
  { id: "start", label: "START", kind: "gamepad-button", buttonMask: GamepadButtonMask.Start, x: 58, y: 86, w: 58, h: 32, shape: "pill", accent: "purple" },
  { id: "back", label: "BACK", kind: "gamepad-button", buttonMask: GamepadButtonMask.Back, x: 42, y: 86, w: 58, h: 32, shape: "pill", accent: "purple" },
];

/** Clean minimal layout for casual games or starting a custom setup. */
export const MINIMAL_CONTROLS: readonly JoystickControlDef[] = [
  { id: "ls", label: "LS", kind: "gamepad-stick", stick: "left", x: 18, y: 58, w: 132, h: 132, shape: "stick", accent: "cyan" },
  { id: "lt", label: "LT", kind: "gamepad-trigger", trigger: "lt", x: 14, y: 18, w: 78, h: 40, shape: "pill", accent: "cyan" },
  { id: "rt", label: "RT", kind: "gamepad-trigger", trigger: "rt", x: 86, y: 18, w: 78, h: 40, shape: "pill", accent: "cyan" },
  { id: "y", label: "Y", kind: "gamepad-button", buttonMask: GamepadButtonMask.Y, x: 84, y: 40, w: 56, h: 56, shape: "circle", accent: "amber" },
  { id: "x", label: "X", kind: "gamepad-button", buttonMask: GamepadButtonMask.X, x: 76, y: 58, w: 56, h: 56, shape: "circle", accent: "blue" },
  { id: "b", label: "B", kind: "gamepad-button", buttonMask: GamepadButtonMask.B, x: 92, y: 58, w: 56, h: 56, shape: "circle", accent: "red" },
  { id: "a", label: "A", kind: "gamepad-button", buttonMask: GamepadButtonMask.A, x: 84, y: 76, w: 56, h: 56, shape: "circle", accent: "green" },
];

export const BUILTIN_PROFILES: readonly JoystickProfile[] = [
  {
    id: "full-xbox",
    name: "Tam Xbox Kolu",
    builtin: true,
    steeringEnabled: false,
    controls: FULL_XBOX_CONTROLS.map((c) => ({ ...c })),
  },
  {
    id: "steering-wheel",
    name: "Direksiyon (Yarış)",
    builtin: true,
    steeringEnabled: true,
    controls: STEERING_WHEEL_CONTROLS.map((c) => ({ ...c })),
  },
  {
    id: "minimal",
    name: "Sade Oyun",
    builtin: true,
    steeringEnabled: false,
    controls: MINIMAL_CONTROLS.map((c) => ({ ...c })),
  },
];

export const CONTROL_CATALOG: readonly CatalogItem[] = [
  // Xbox buttons
  { category: "xbox", template: { label: "A", kind: "gamepad-button", buttonMask: GamepadButtonMask.A, x: 50, y: 50, w: 54, h: 54, shape: "circle", accent: "green" } },
  { category: "xbox", template: { label: "B", kind: "gamepad-button", buttonMask: GamepadButtonMask.B, x: 50, y: 50, w: 54, h: 54, shape: "circle", accent: "red" } },
  { category: "xbox", template: { label: "X", kind: "gamepad-button", buttonMask: GamepadButtonMask.X, x: 50, y: 50, w: 54, h: 54, shape: "circle", accent: "blue" } },
  { category: "xbox", template: { label: "Y", kind: "gamepad-button", buttonMask: GamepadButtonMask.Y, x: 50, y: 50, w: 54, h: 54, shape: "circle", accent: "amber" } },
  { category: "xbox", template: { label: "LB", kind: "gamepad-button", buttonMask: GamepadButtonMask.LB, x: 50, y: 50, w: 68, h: 38, shape: "pill", accent: "cyan" } },
  { category: "xbox", template: { label: "RB", kind: "gamepad-button", buttonMask: GamepadButtonMask.RB, x: 50, y: 50, w: 68, h: 38, shape: "pill", accent: "cyan" } },
  { category: "xbox", template: { label: "LT", kind: "gamepad-trigger", trigger: "lt", x: 50, y: 50, w: 72, h: 38, shape: "pill", accent: "cyan" } },
  { category: "xbox", template: { label: "RT", kind: "gamepad-trigger", trigger: "rt", x: 50, y: 50, w: 72, h: 38, shape: "pill", accent: "cyan" } },
  { category: "xbox", template: { label: "L3", kind: "gamepad-button", buttonMask: GamepadButtonMask.LStick, x: 50, y: 50, w: 46, h: 46, shape: "circle", accent: "cyan" } },
  { category: "xbox", template: { label: "R3", kind: "gamepad-button", buttonMask: GamepadButtonMask.RStick, x: 50, y: 50, w: 46, h: 46, shape: "circle", accent: "cyan" } },
  { category: "xbox", template: { label: "BACK", kind: "gamepad-button", buttonMask: GamepadButtonMask.Back, x: 50, y: 50, w: 58, h: 32, shape: "pill", accent: "purple" } },
  { category: "xbox", template: { label: "START", kind: "gamepad-button", buttonMask: GamepadButtonMask.Start, x: 50, y: 50, w: 58, h: 32, shape: "pill", accent: "purple" } },
  { category: "xbox", template: { label: "XBOX", kind: "gamepad-button", buttonMask: GamepadButtonMask.Guide, x: 50, y: 50, w: 46, h: 46, shape: "circle", accent: "green" } },
  { category: "xbox", template: { label: "▲", kind: "gamepad-button", buttonMask: GamepadButtonMask.DpadUp, x: 50, y: 50, w: 46, h: 46, shape: "rect", accent: "cyan" }, hint: "D-Pad Yukarı" },
  { category: "xbox", template: { label: "▼", kind: "gamepad-button", buttonMask: GamepadButtonMask.DpadDown, x: 50, y: 50, w: 46, h: 46, shape: "rect", accent: "cyan" }, hint: "D-Pad Aşağı" },
  { category: "xbox", template: { label: "◀", kind: "gamepad-button", buttonMask: GamepadButtonMask.DpadLeft, x: 50, y: 50, w: 46, h: 46, shape: "rect", accent: "cyan" }, hint: "D-Pad Sol" },
  { category: "xbox", template: { label: "▶", kind: "gamepad-button", buttonMask: GamepadButtonMask.DpadRight, x: 50, y: 50, w: 46, h: 46, shape: "rect", accent: "cyan" }, hint: "D-Pad Sağ" },

  // Analogs, D-Pad & Pedals
  { category: "analog", template: { label: "LS", kind: "gamepad-stick", stick: "left", x: 18, y: 58, w: 124, h: 124, shape: "stick", accent: "cyan" }, hint: "Sol Analog" },
  { category: "analog", template: { label: "RS", kind: "gamepad-stick", stick: "right", x: 72, y: 70, w: 116, h: 116, shape: "stick", accent: "cyan" }, hint: "Sağ Analog" },
  { category: "analog", template: { label: "D-PAD", kind: "gamepad-dpad", x: 32, y: 72, w: 104, h: 104, shape: "dpad", accent: "cyan" }, hint: "4 Yönlü D-Pad" },
  { category: "analog", template: { label: "GAZ", kind: "gamepad-trigger", trigger: "rt", x: 89, y: 62, w: 84, h: 180, shape: "pedal", accent: "green" }, hint: "Analog Gaz (RT)" },
  { category: "analog", template: { label: "FREN", kind: "gamepad-trigger", trigger: "lt", x: 11, y: 62, w: 84, h: 180, shape: "pedal", accent: "red" }, hint: "Analog Fren (LT)" },
  { category: "analog", template: { label: "DİREKSİYON", kind: "steering-wheel", x: 50, y: 54, w: 220, h: 130, shape: "wheel", accent: "cyan" }, hint: "Jiroskop + Dokunmatik" },

  // Racing PC Hotkeys
  { category: "racing-keys", template: { label: "KORNA", kind: "key", keyCode: "KeyH", x: 50, y: 50, w: 66, h: 42, shape: "pill", accent: "amber" }, hint: "H" },
  { category: "racing-keys", template: { label: "FAR", kind: "key", keyCode: "KeyL", x: 50, y: 50, w: 62, h: 42, shape: "pill", accent: "amber" }, hint: "L" },
  { category: "racing-keys", template: { label: "KAMERA", kind: "key", keyCode: "KeyV", x: 50, y: 50, w: 72, h: 42, shape: "pill", accent: "purple" }, hint: "V" },
  { category: "racing-keys", template: { label: "HARİTA", kind: "key", keyCode: "KeyM", x: 50, y: 50, w: 68, h: 42, shape: "pill", accent: "cyan" }, hint: "M" },
  { category: "racing-keys", template: { label: "NİTRO", kind: "key", keyCode: "KeyN", x: 50, y: 50, w: 66, h: 42, shape: "pill", accent: "blue" }, hint: "N" },
  { category: "racing-keys", template: { label: "DEBRİYAJ", kind: "key", keyCode: "KeyC", x: 50, y: 50, w: 76, h: 42, shape: "pill", accent: "cyan" }, hint: "C" },
  { category: "racing-keys", template: { label: "BOŞLUK", kind: "key", keyCode: "Space", x: 50, y: 50, w: 76, h: 46, shape: "rect", accent: "amber" }, hint: "Space" },

  // General PC Game Keys
  { category: "game-keys", template: { label: "W", kind: "key", keyCode: "KeyW", x: 50, y: 50, w: 50, h: 50, shape: "rect", accent: "cyan" } },
  { category: "game-keys", template: { label: "A", kind: "key", keyCode: "KeyA", x: 50, y: 50, w: 50, h: 50, shape: "rect", accent: "cyan" } },
  { category: "game-keys", template: { label: "S", kind: "key", keyCode: "KeyS", x: 50, y: 50, w: 50, h: 50, shape: "rect", accent: "cyan" } },
  { category: "game-keys", template: { label: "D", kind: "key", keyCode: "KeyD", x: 50, y: 50, w: 50, h: 50, shape: "rect", accent: "cyan" } },
  { category: "game-keys", template: { label: "SHIFT", kind: "key", keyCode: "ShiftLeft", x: 50, y: 50, w: 68, h: 42, shape: "pill", accent: "cyan" } },
  { category: "game-keys", template: { label: "CTRL", kind: "key", keyCode: "ControlLeft", x: 50, y: 50, w: 64, h: 42, shape: "pill", accent: "cyan" } },
  { category: "game-keys", template: { label: "E", kind: "key", keyCode: "KeyE", x: 50, y: 50, w: 50, h: 50, shape: "circle", accent: "green" } },
  { category: "game-keys", template: { label: "R", kind: "key", keyCode: "KeyR", x: 50, y: 50, w: 50, h: 50, shape: "circle", accent: "amber" } },
  { category: "game-keys", template: { label: "F", kind: "key", keyCode: "KeyF", x: 50, y: 50, w: 50, h: 50, shape: "circle", accent: "blue" } },
  { category: "game-keys", template: { label: "Q", kind: "key", keyCode: "KeyQ", x: 50, y: 50, w: 50, h: 50, shape: "circle", accent: "purple" } },
  { category: "game-keys", template: { label: "TAB", kind: "key", keyCode: "Tab", x: 50, y: 50, w: 62, h: 38, shape: "pill", accent: "purple" } },
  { category: "game-keys", template: { label: "ESC", kind: "key", keyCode: "Escape", x: 50, y: 50, w: 62, h: 38, shape: "pill", accent: "red" } },
  { category: "game-keys", template: { label: "ENTER", kind: "key", keyCode: "Enter", x: 50, y: 50, w: 70, h: 38, shape: "pill", accent: "green" } },

  // Mouse
  { category: "mouse", template: { label: "SOL TIK", kind: "mouse", mouseButton: MouseButtonCode.Left, x: 50, y: 50, w: 74, h: 48, shape: "rect", accent: "red" } },
  { category: "mouse", template: { label: "SAĞ TIK", kind: "mouse", mouseButton: MouseButtonCode.Right, x: 50, y: 50, w: 74, h: 48, shape: "rect", accent: "blue" } },
];

export const ALL_KEYBOARD_CODES: readonly string[] = KEY_CODES;

export interface XboxBindingOption {
  key: string;
  label: string;
  kind: "gamepad-trigger" | "gamepad-button";
  trigger?: "lt" | "rt";
  buttonMask?: number;
}

export const XBOX_BINDING_OPTIONS: readonly XboxBindingOption[] = [
  { key: "rt", label: "RT", kind: "gamepad-trigger", trigger: "rt" },
  { key: "lt", label: "LT", kind: "gamepad-trigger", trigger: "lt" },
  { key: "a", label: "A", kind: "gamepad-button", buttonMask: GamepadButtonMask.A },
  { key: "b", label: "B", kind: "gamepad-button", buttonMask: GamepadButtonMask.B },
  { key: "x", label: "X", kind: "gamepad-button", buttonMask: GamepadButtonMask.X },
  { key: "y", label: "Y", kind: "gamepad-button", buttonMask: GamepadButtonMask.Y },
  { key: "lb", label: "LB", kind: "gamepad-button", buttonMask: GamepadButtonMask.LB },
  { key: "rb", label: "RB", kind: "gamepad-button", buttonMask: GamepadButtonMask.RB },
  { key: "l3", label: "L3", kind: "gamepad-button", buttonMask: GamepadButtonMask.LStick },
  { key: "r3", label: "R3", kind: "gamepad-button", buttonMask: GamepadButtonMask.RStick },
  { key: "back", label: "BACK", kind: "gamepad-button", buttonMask: GamepadButtonMask.Back },
  { key: "start", label: "START", kind: "gamepad-button", buttonMask: GamepadButtonMask.Start },
  { key: "guide", label: "XBOX", kind: "gamepad-button", buttonMask: GamepadButtonMask.Guide },
];

export function getControlXboxBindingKey(c: JoystickControlDef): string | null {
  if (c.kind === "gamepad-trigger" && c.trigger) return c.trigger;
  if (c.kind === "gamepad-button" && c.buttonMask) {
    const found = XBOX_BINDING_OPTIONS.find((o) => o.kind === "gamepad-button" && o.buttonMask === c.buttonMask);
    return found?.key ?? null;
  }
  return null;
}

export function formatControlBindingBadge(c: JoystickControlDef): string | null {
  const key = getControlXboxBindingKey(c);
  if (!key) return null;
  const opt = XBOX_BINDING_OPTIONS.find((o) => o.key === key);
  if (!opt) return null;
  // Don't repeat the badge when the button's own label already equals its Xbox name (e.g. "A", "RT").
  if (c.label.trim().toUpperCase() === opt.label.toUpperCase()) return null;
  return opt.label;
}

export function applyControlXboxBinding(
  c: JoystickControlDef,
  bindingKey: string,
): JoystickControlDef {
  const opt = XBOX_BINDING_OPTIONS.find((o) => o.key === bindingKey);
  if (!opt) return c;
  if (opt.kind === "gamepad-trigger") {
    const { buttonMask: _b, ...rest } = c;
    return { ...rest, kind: "gamepad-trigger", trigger: opt.trigger };
  }
  const { trigger: _t, ...rest } = c;
  return { ...rest, kind: "gamepad-button", buttonMask: opt.buttonMask };
}

/**
 * Remaps Steering Wheel Gas / Brake / Handbrake / Nitro controls between:
 * - "modern": RT=Gaz, LT=Fren, A=El Freni, X=Nitro (Forza, GTA, ETS2, NFS Heat/Unbound)
 * - "classic-nfs": A=Gaz, X=Fren, LT=El Freni, RT=Nitro (NFS Most Wanted 2005 / Carbon PC)
 */
export function applyXboxRacingMapping(
  controls: readonly JoystickControlDef[],
  mapping: XboxRacingMapping,
): JoystickControlDef[] {
  const mapById: Record<string, string> =
    mapping === "classic-nfs"
      ? { gas: "a", brake: "x", handbrake: "lt", nitro: "rt" }
      : { gas: "rt", brake: "lt", handbrake: "a", nitro: "x" };

  return controls.map((c) => {
    const targetKey = mapById[c.id];
    return targetKey ? applyControlXboxBinding(c, targetKey) : { ...c };
  });
}

export function formatKeyCodeLabel(code: string): string {
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code === "Space") return "BOŞLUK";
  if (code === "Escape") return "ESC";
  if (code === "ShiftLeft" || code === "ShiftRight") return "SHIFT";
  if (code === "ControlLeft" || code === "ControlRight") return "CTRL";
  if (code === "AltLeft" || code === "AltRight") return "ALT";
  if (code === "ArrowUp") return "↑";
  if (code === "ArrowDown") return "↓";
  if (code === "ArrowLeft") return "←";
  if (code === "ArrowRight") return "→";
  return code.toUpperCase().slice(0, 8);
}

export function cloneProfile(profile: JoystickProfile): JoystickProfile {
  return {
    ...profile,
    controls: profile.controls.map((c) => ({ ...c })),
  };
}

export function createDefaultStore(): JoystickStore {
  return {
    activeProfileId: BUILTIN_PROFILES[0].id,
    profiles: BUILTIN_PROFILES.map(cloneProfile),
    settings: { ...DEFAULT_JOYSTICK_SETTINGS },
  };
}

export function clampPosition(x: number, y: number): { x: number; y: number } {
  return {
    x: Math.round(Math.min(96, Math.max(4, x)) * 10) / 10,
    y: Math.round(Math.min(94, Math.max(8, y)) * 10) / 10,
  };
}

export function resizeControl(control: JoystickControlDef, deltaPx: number): JoystickControlDef {
  const minW = control.shape === "stick" || control.shape === "dpad" ? 80 : control.shape === "wheel" ? 150 : 34;
  const maxW = control.shape === "wheel" ? 320 : 180;
  const minH = control.shape === "pedal" ? 110 : control.shape === "stick" || control.shape === "dpad" ? 80 : 28;
  const maxH = control.shape === "pedal" ? 260 : 200;

  if (control.shape === "circle" || control.shape === "stick" || control.shape === "dpad") {
    const next = Math.max(minW, Math.min(maxW, control.w + deltaPx));
    return { ...control, w: next, h: next };
  }
  const nextW = Math.max(minW, Math.min(maxW, control.w + deltaPx));
  const ratio = control.h / Math.max(1, control.w);
  const nextH = Math.max(minH, Math.min(maxH, Math.round(nextW * ratio)));
  return { ...control, w: nextW, h: nextH };
}

function controlSemanticKey(c: Pick<JoystickControlDef, "kind" | "buttonMask" | "trigger" | "stick" | "keyCode" | "mouseButton">): string {
  switch (c.kind) {
    case "gamepad-button":
      return `gb:${c.buttonMask ?? 0}`;
    case "gamepad-trigger":
      return `gt:${c.trigger ?? "rt"}`;
    case "gamepad-stick":
      return `gs:${c.stick ?? "left"}`;
    case "gamepad-dpad":
      return "dpad";
    case "steering-wheel":
      return "wheel";
    case "key":
      return `key:${c.keyCode ?? ""}`;
    case "mouse":
      return `mouse:${c.mouseButton ?? 0}`;
  }
}

export function makeUniqueControlId(existing: readonly JoystickControlDef[], base: string): string {
  const clean = base.toLowerCase().replace(/[^a-z0-9-]+/g, "-") || "btn";
  const used = new Set(existing.map((c) => c.id));
  if (!used.has(clean)) return clean;
  let i = 2;
  while (used.has(`${clean}-${i}`)) i++;
  return `${clean}-${i}`;
}

export function addControlToList(
  existing: readonly JoystickControlDef[],
  template: Omit<JoystickControlDef, "id">,
  preferredId?: string,
): { controls: JoystickControlDef[]; added: JoystickControlDef } {
  const id = makeUniqueControlId(existing, preferredId ?? template.label);
  // Slight stagger if another button sits near the exact same spot
  let x = template.x;
  let y = template.y;
  for (let tries = 0; tries < 8; tries++) {
    const collides = existing.some((c) => Math.hypot(c.x - x, c.y - y) < 5);
    if (!collides) break;
    x = clampPosition(x + ((tries % 2 === 0 ? 1 : -1) * (tries + 1) * 4), y).x;
    y = clampPosition(x, y + (tries % 3 === 0 ? 6 : -4)).y;
  }
  const pos = clampPosition(x, y);
  const added: JoystickControlDef = { ...template, id, x: pos.x, y: pos.y };
  return { controls: [...existing, added], added };
}

/**
 * Adds every standard Xbox 360 control (sticks, D-Pad, ABXY, LB/RB, LT/RT, L3/R3,
 * Back, Start, Guide) that is not already present on the screen.
 */
export function addAllXboxControls(existing: readonly JoystickControlDef[]): JoystickControlDef[] {
  const present = new Set(existing.map(controlSemanticKey));
  const next = existing.map((c) => ({ ...c }));
  for (const def of FULL_XBOX_CONTROLS) {
    const sem = controlSemanticKey(def);
    if (present.has(sem)) continue;
    present.add(sem);
    const id = makeUniqueControlId(next, def.id);
    next.push({ ...def, id });
  }
  return next;
}

export function removeControlFromList(
  existing: readonly JoystickControlDef[],
  id: string,
): JoystickControlDef[] {
  return existing.filter((c) => c.id !== id);
}

export function resetBuiltinProfile(
  profileId: string,
  xboxRacingMapping?: XboxRacingMapping,
): JoystickProfile | null {
  const match = BUILTIN_PROFILES.find((p) => p.id === profileId);
  if (!match) return null;
  const cloned = cloneProfile(match);
  if (cloned.steeringEnabled && xboxRacingMapping) {
    cloned.controls = applyXboxRacingMapping(cloned.controls, xboxRacingMapping);
  }
  return cloned;
}

export function createCustomProfile(
  store: JoystickStore,
  name: string,
  baseProfile?: JoystickProfile,
): JoystickStore {
  const cleanName = name.trim().slice(0, 28) || "Özel Profil";
  const usedIds = new Set(store.profiles.map((p) => p.id));
  let id = `custom-${Date.now().toString(36)}`;
  while (usedIds.has(id)) id += "x";

  const created: JoystickProfile = {
    id,
    name: cleanName,
    builtin: false,
    steeringEnabled: baseProfile ? baseProfile.steeringEnabled : false,
    controls: baseProfile ? baseProfile.controls.map((c) => ({ ...c })) : MINIMAL_CONTROLS.map((c) => ({ ...c })),
  };
  return {
    ...store,
    activeProfileId: created.id,
    profiles: [...store.profiles, created],
  };
}

export function deleteCustomProfile(store: JoystickStore, profileId: string): JoystickStore {
  const target = store.profiles.find((p) => p.id === profileId);
  if (!target || target.builtin) return store;
  const remaining = store.profiles.filter((p) => p.id !== profileId);
  if (remaining.length === 0) return createDefaultStore();
  const activeProfileId =
    store.activeProfileId === profileId ? remaining[0].id : store.activeProfileId;
  return { ...store, activeProfileId, profiles: remaining };
}

export function loadJoystickStore(): JoystickStore {
  try {
    const raw = localStorage.getItem(JOYSTICK_STORAGE_KEY);
    if (!raw) return createDefaultStore();
    const parsed = JSON.parse(raw) as Partial<JoystickStore>;
    const profiles = Array.isArray(parsed.profiles) && parsed.profiles.length > 0
      ? parsed.profiles.filter((p): p is JoystickProfile => Boolean(p && p.id && p.name && Array.isArray(p.controls)))
      : BUILTIN_PROFILES.map(cloneProfile);

    // Ensure builtin profiles always exist
    const ids = new Set(profiles.map((p) => p.id));
    for (const bp of BUILTIN_PROFILES) {
      if (!ids.has(bp.id)) profiles.push(cloneProfile(bp));
    }

    const activeProfileId =
      parsed.activeProfileId && profiles.some((p) => p.id === parsed.activeProfileId)
        ? parsed.activeProfileId
        : profiles[0].id;

    const settings: JoystickSettings = {
      ...DEFAULT_JOYSTICK_SETTINGS,
      ...(parsed.settings ?? {}),
    };
    return { activeProfileId, profiles, settings };
  } catch {
    return createDefaultStore();
  }
}

export function saveJoystickStore(store: JoystickStore): void {
  try {
    localStorage.setItem(JOYSTICK_STORAGE_KEY, JSON.stringify(store));
  } catch {}
}
