// Maps browser KeyboardEvent.code values (physical keys, independent of layout)
// to PS/2 Set-1 scancodes for Win32 SendInput (KEYEVENTF_SCANCODE).
// Sending scancodes lets the host apply its own keyboard layout (e.g. Turkish Q/F).

export interface ScanCodeEntry {
  scan: number;
  extended: boolean;
}

export const SCANCODES: Record<string, ScanCodeEntry> = {
  Escape: { scan: 0x01, extended: false },
  Digit1: { scan: 0x02, extended: false },
  Digit2: { scan: 0x03, extended: false },
  Digit3: { scan: 0x04, extended: false },
  Digit4: { scan: 0x05, extended: false },
  Digit5: { scan: 0x06, extended: false },
  Digit6: { scan: 0x07, extended: false },
  Digit7: { scan: 0x08, extended: false },
  Digit8: { scan: 0x09, extended: false },
  Digit9: { scan: 0x0a, extended: false },
  Digit0: { scan: 0x0b, extended: false },
  Minus: { scan: 0x0c, extended: false },
  Equal: { scan: 0x0d, extended: false },
  Backspace: { scan: 0x0e, extended: false },
  Tab: { scan: 0x0f, extended: false },
  KeyQ: { scan: 0x10, extended: false },
  KeyW: { scan: 0x11, extended: false },
  KeyE: { scan: 0x12, extended: false },
  KeyR: { scan: 0x13, extended: false },
  KeyT: { scan: 0x14, extended: false },
  KeyY: { scan: 0x15, extended: false },
  KeyU: { scan: 0x16, extended: false },
  KeyI: { scan: 0x17, extended: false },
  KeyO: { scan: 0x18, extended: false },
  KeyP: { scan: 0x19, extended: false },
  BracketLeft: { scan: 0x1a, extended: false },
  BracketRight: { scan: 0x1b, extended: false },
  Enter: { scan: 0x1c, extended: false },
  ControlLeft: { scan: 0x1d, extended: false },
  KeyA: { scan: 0x1e, extended: false },
  KeyS: { scan: 0x1f, extended: false },
  KeyD: { scan: 0x20, extended: false },
  KeyF: { scan: 0x21, extended: false },
  KeyG: { scan: 0x22, extended: false },
  KeyH: { scan: 0x23, extended: false },
  KeyJ: { scan: 0x24, extended: false },
  KeyK: { scan: 0x25, extended: false },
  KeyL: { scan: 0x26, extended: false },
  Semicolon: { scan: 0x27, extended: false },
  Quote: { scan: 0x28, extended: false },
  Backquote: { scan: 0x29, extended: false },
  ShiftLeft: { scan: 0x2a, extended: false },
  Backslash: { scan: 0x2b, extended: false },
  KeyZ: { scan: 0x2c, extended: false },
  KeyX: { scan: 0x2d, extended: false },
  KeyC: { scan: 0x2e, extended: false },
  KeyV: { scan: 0x2f, extended: false },
  KeyB: { scan: 0x30, extended: false },
  KeyN: { scan: 0x31, extended: false },
  KeyM: { scan: 0x32, extended: false },
  Comma: { scan: 0x33, extended: false },
  Period: { scan: 0x34, extended: false },
  Slash: { scan: 0x35, extended: false },
  ShiftRight: { scan: 0x36, extended: false },
  NumpadMultiply: { scan: 0x37, extended: false },
  AltLeft: { scan: 0x38, extended: false },
  Space: { scan: 0x39, extended: false },
  CapsLock: { scan: 0x3a, extended: false },
  F1: { scan: 0x3b, extended: false },
  F2: { scan: 0x3c, extended: false },
  F3: { scan: 0x3d, extended: false },
  F4: { scan: 0x3e, extended: false },
  F5: { scan: 0x3f, extended: false },
  F6: { scan: 0x40, extended: false },
  F7: { scan: 0x41, extended: false },
  F8: { scan: 0x42, extended: false },
  F9: { scan: 0x43, extended: false },
  F10: { scan: 0x44, extended: false },
  NumLock: { scan: 0x45, extended: false },
  ScrollLock: { scan: 0x46, extended: false },
  Numpad7: { scan: 0x47, extended: false },
  Numpad8: { scan: 0x48, extended: false },
  Numpad9: { scan: 0x49, extended: false },
  NumpadSubtract: { scan: 0x4a, extended: false },
  Numpad4: { scan: 0x4b, extended: false },
  Numpad5: { scan: 0x4c, extended: false },
  Numpad6: { scan: 0x4d, extended: false },
  NumpadAdd: { scan: 0x4e, extended: false },
  Numpad1: { scan: 0x4f, extended: false },
  Numpad2: { scan: 0x50, extended: false },
  Numpad3: { scan: 0x51, extended: false },
  Numpad0: { scan: 0x52, extended: false },
  NumpadDecimal: { scan: 0x53, extended: false },
  IntlBackslash: { scan: 0x56, extended: false },
  F11: { scan: 0x57, extended: false },
  F12: { scan: 0x58, extended: false },

  // Extended (E0-prefixed) keys
  NumpadEnter: { scan: 0x1c, extended: true },
  ControlRight: { scan: 0x1d, extended: true },
  NumpadDivide: { scan: 0x35, extended: true },
  AltRight: { scan: 0x38, extended: true },
  Home: { scan: 0x47, extended: true },
  ArrowUp: { scan: 0x48, extended: true },
  PageUp: { scan: 0x49, extended: true },
  ArrowLeft: { scan: 0x4b, extended: true },
  ArrowRight: { scan: 0x4d, extended: true },
  End: { scan: 0x4f, extended: true },
  ArrowDown: { scan: 0x50, extended: true },
  PageDown: { scan: 0x51, extended: true },
  Insert: { scan: 0x52, extended: true },
  Delete: { scan: 0x53, extended: true },
  MetaLeft: { scan: 0x5b, extended: true },
  MetaRight: { scan: 0x5c, extended: true },
  ContextMenu: { scan: 0x5d, extended: true },
};

export const KEY_CODES: readonly string[] = Object.keys(SCANCODES);

const CODE_TO_INDEX = new Map<string, number>(
  KEY_CODES.map((code, index) => [code, index]),
);

export function keyCodeToIndex(code: string): number | undefined {
  return CODE_TO_INDEX.get(code);
}

export function indexToKeyCode(index: number): string | undefined {
  return KEY_CODES[index];
}
