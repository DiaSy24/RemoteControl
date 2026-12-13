import koffi from "koffi";
import { parentPort, workerData } from "node:worker_threads";
import type { InputLockEvent, InputLockWorkerData } from "./input-lock-protocol.js";

const SLOT_MODE = 0;
const SLOT_HEARTBEAT = 1;
const MODE_PIN = 1;
const HEARTBEAT_STALE_S = 15;

const user32 = koffi.load("user32.dll");
const kernel32 = koffi.load("kernel32.dll");

const KBDLLHOOKSTRUCT = koffi.struct("RC_KBDLLHOOKSTRUCT", {
  vkCode: "uint32_t",
  scanCode: "uint32_t",
  flags: "uint32_t",
  time: "uint32_t",
  dwExtraInfo: "uintptr_t",
});
const MSLLHOOKSTRUCT = koffi.struct("RC_MSLLHOOKSTRUCT", {
  x: "int32_t",
  y: "int32_t",
  mouseData: "uint32_t",
  flags: "uint32_t",
  time: "uint32_t",
  dwExtraInfo: "uintptr_t",
});
const MSG = koffi.struct("RC_MSG", {
  hwnd: "void *",
  message: "uint32_t",
  wParam: "uintptr_t",
  lParam: "intptr_t",
  time: "uint32_t",
  x: "int32_t",
  y: "int32_t",
  lPrivate: "uint32_t",
});
const HOOKPROC = koffi.proto(
  "intptr_t __stdcall RcInputLockHookProc(int nCode, uintptr_t wParam, void *lParam)",
);

const SetWindowsHookExW = user32.func(
  "void * __stdcall SetWindowsHookExW(int idHook, RcInputLockHookProc *lpfn, void *hmod, uint32_t dwThreadId)",
);
const UnhookWindowsHookEx = user32.func("int __stdcall UnhookWindowsHookEx(void *hhk)");
const CallNextHookEx = user32.func(
  "intptr_t __stdcall CallNextHookEx(void *hhk, int nCode, uintptr_t wParam, void *lParam)",
);
const GetMessageW = user32.func(
  "int __stdcall GetMessageW(_Out_ RC_MSG *lpMsg, void *hWnd, uint32_t wMsgFilterMin, uint32_t wMsgFilterMax)",
);
const GetModuleHandleW = kernel32.func("void * __stdcall GetModuleHandleW(str16 lpModuleName)");
const GetCurrentThreadId = kernel32.func("uint32_t __stdcall GetCurrentThreadId()");
const GetLastError = kernel32.func("uint32_t __stdcall GetLastError()");

const WH_KEYBOARD_LL = 13;
const WH_MOUSE_LL = 14;
const WM_KEYDOWN = 0x100;
const WM_SYSKEYDOWN = 0x104;
const LLKHF_INJECTED = 0x10;
const LLMHF_INJECTED = 0x01;

const VK_SHIFT = new Set([0x10, 0xa0, 0xa1]);
const VK_CONTROL = new Set([0x11, 0xa2, 0xa3]);
const VK_MENU = new Set([0x12, 0xa4, 0xa5]);
const VK_WIN = new Set([0x5b, 0x5c]);

const data = workerData as InputLockWorkerData;
const shared = new Int32Array(data.shared);
const post = (event: InputLockEvent) => parentPort?.postMessage(event);

const held = new Set<number>();
const anyHeld = (set: Set<number>) => [...set].some((vk) => held.has(vk));

let keyboardHook: unknown = null;
let mouseHook: unknown = null;

function stale(): boolean {
  return Math.floor(Date.now() / 1000) - Atomics.load(shared, SLOT_HEARTBEAT) > HEARTBEAT_STALE_S;
}

function onKey(vk: number, down: boolean): void {
  if (down) held.add(vk);
  else held.delete(vk);
  if (!down) return;

  if (Atomics.load(shared, SLOT_MODE) === MODE_PIN) {
    if (vk >= 0x30 && vk <= 0x39) post({ type: "key", key: "digit", digit: String(vk - 0x30) });
    else if (vk >= 0x60 && vk <= 0x69) post({ type: "key", key: "digit", digit: String(vk - 0x60) });
    else if (vk === 0x08) post({ type: "key", key: "back" });
    else if (vk === 0x0d) post({ type: "key", key: "enter" });
    else if (vk === 0x1b) post({ type: "key", key: "escape" });
    return;
  }

  const h = data.hotkey;
  if (
    vk === h.vk &&
    anyHeld(VK_CONTROL) === h.ctrl &&
    anyHeld(VK_MENU) === h.alt &&
    anyHeld(VK_SHIFT) === h.shift &&
    anyHeld(VK_WIN) === h.win
  ) {
    post({ type: "hotkey" });
  }
}

const kbCallback = koffi.register((nCode: number, wParam: number, lParam: unknown) => {
  if (nCode >= 0 && !stale()) {
    const info = koffi.decode(lParam, KBDLLHOOKSTRUCT) as { vkCode: number; flags: number };
    // Let RemoteControl's own SendInput events pass through untouched.
    if ((info.flags & LLKHF_INJECTED) === 0) {
      const down = wParam === WM_KEYDOWN || wParam === WM_SYSKEYDOWN;
      onKey(info.vkCode, down);
      return 1;
    }
  }
  return CallNextHookEx(keyboardHook, nCode, wParam, lParam);
}, koffi.pointer(HOOKPROC));

const mouseCallback = koffi.register((nCode: number, wParam: number, lParam: unknown) => {
  if (nCode >= 0 && !stale()) {
    const info = koffi.decode(lParam, MSLLHOOKSTRUCT) as { flags: number };
    if ((info.flags & LLMHF_INJECTED) === 0) {
      return 1;
    }
  }
  return CallNextHookEx(mouseHook, nCode, wParam, lParam);
}, koffi.pointer(HOOKPROC));

const hMod = GetModuleHandleW(null);
keyboardHook = SetWindowsHookExW(WH_KEYBOARD_LL, kbCallback, hMod, 0);
mouseHook = SetWindowsHookExW(WH_MOUSE_LL, mouseCallback, hMod, 0);

if (!keyboardHook || !mouseHook) {
  const err = GetLastError();
  if (keyboardHook) UnhookWindowsHookEx(keyboardHook);
  if (mouseHook) UnhookWindowsHookEx(mouseHook);
  post({ type: "failed", error: `Win32 hook hatası (${err})` });
} else {
  post({ type: "ready", threadId: GetCurrentThreadId() });
  const msg: Record<string, unknown> = {};
  while (GetMessageW(msg, null, 0, 0) > 0) {
    // Low-level hooks run during GetMessageW dispatch.
  }
  UnhookWindowsHookEx(keyboardHook);
  UnhookWindowsHookEx(mouseHook);
}
koffi.unregister(kbCallback);
koffi.unregister(mouseCallback);
