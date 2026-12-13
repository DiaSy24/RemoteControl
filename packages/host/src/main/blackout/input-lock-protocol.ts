export const SLOT_MODE = 0;
export const SLOT_HEARTBEAT = 1;

export const MODE_LOCKED = 0;
export const MODE_PIN = 1;

export interface InputLockHotkey {
  vk: number;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  win: boolean;
}

export interface InputLockWorkerData {
  shared: SharedArrayBuffer;
  hotkey: InputLockHotkey;
}

export type InputLockEvent =
  | { type: "ready"; threadId: number }
  | { type: "failed"; error: string }
  | { type: "hotkey" }
  | { type: "key"; key: "digit"; digit: string }
  | { type: "key"; key: "back" | "enter" | "escape" };

export function parseHotkey(spec: string): InputLockHotkey {
  const parts = spec
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  let ctrl = false;
  let alt = false;
  let shift = false;
  let win = false;
  let vk = 0x42; // 'B'

  for (const p of parts) {
    if (p === "ctrl" || p === "control") ctrl = true;
    else if (p === "alt" || p === "menu") alt = true;
    else if (p === "shift") shift = true;
    else if (p === "win" || p === "meta" || p === "super") win = true;
    else if (p.length === 1 && p >= "a" && p <= "z") vk = p.toUpperCase().charCodeAt(0);
    else if (p.length === 1 && p >= "0" && p <= "9") vk = p.charCodeAt(0);
    else if (/^f(\d+)$/.test(p)) {
      const n = Number(p.slice(1));
      if (n >= 1 && n <= 12) vk = 0x6f + n;
    }
  }
  return { vk, ctrl, alt, shift, win };
}
