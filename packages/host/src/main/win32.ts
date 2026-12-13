// Thin Win32 bindings via koffi (prebuilt binaries, zero native compilation).
// Strictly focused on high-performance remote input, UIPI detection, display
// wake, and capture exclusion.

import koffi from "koffi";

const user32 = koffi.load("user32.dll");
const kernel32 = koffi.load("kernel32.dll");
const advapi32 = koffi.load("advapi32.dll");

const MOUSEINPUT = koffi.struct("RC_MOUSEINPUT", {
  dx: "long",
  dy: "long",
  mouseData: "uint32_t",
  dwFlags: "uint32_t",
  time: "uint32_t",
  dwExtraInfo: "uintptr_t",
});

const KEYBDINPUT = koffi.struct("RC_KEYBDINPUT", {
  wVk: "uint16_t",
  wScan: "uint16_t",
  dwFlags: "uint32_t",
  time: "uint32_t",
  dwExtraInfo: "uintptr_t",
});

const HARDWAREINPUT = koffi.struct("RC_HARDWAREINPUT", {
  uMsg: "uint32_t",
  wParamL: "uint16_t",
  wParamH: "uint16_t",
});

const INPUT = koffi.struct("RC_INPUT", {
  type: "uint32_t",
  u: koffi.union({ mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT }),
});

const SendInput = user32.func(
  "unsigned int __stdcall SendInput(unsigned int cInputs, RC_INPUT *pInputs, int cbSize)",
);
const GetSystemMetrics = user32.func("int __stdcall GetSystemMetrics(int nIndex)");
const SetThreadExecutionState = kernel32.func(
  "uint32_t __stdcall SetThreadExecutionState(uint32_t esFlags)",
);
const GetForegroundWindow = user32.func("void * __stdcall GetForegroundWindow()");
const GetWindowThreadProcessId = user32.func(
  "uint32_t __stdcall GetWindowThreadProcessId(void *hWnd, _Out_ uint32_t *lpdwProcessId)",
);
const OpenProcess = kernel32.func(
  "void * __stdcall OpenProcess(uint32_t dwDesiredAccess, int bInheritHandle, uint32_t dwProcessId)",
);
const CloseHandle = kernel32.func("int __stdcall CloseHandle(void *hObject)");
const GetCurrentProcess = kernel32.func("void * __stdcall GetCurrentProcess()");
const GetCurrentProcessId = kernel32.func("uint32_t __stdcall GetCurrentProcessId()");
const OpenProcessToken = advapi32.func(
  "int __stdcall OpenProcessToken(void *ProcessHandle, uint32_t DesiredAccess, _Out_ void **TokenHandle)",
);
const GetTokenInformation = advapi32.func(
  "int __stdcall GetTokenInformation(void *TokenHandle, int TokenInformationClass, _Out_ uint8_t *TokenInformation, uint32_t TokenInformationLength, _Out_ uint32_t *ReturnLength)",
);
const SetWindowDisplayAffinity = user32.func(
  "int __stdcall SetWindowDisplayAffinity(intptr_t hWnd, uint32_t dwAffinity)",
);
const AllowSetForegroundWindow = user32.func(
  "int __stdcall AllowSetForegroundWindow(uint32_t dwProcessId)",
);

const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;

const MOUSEEVENTF_MOVE = 0x0001;
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTDOWN = 0x0008;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
const MOUSEEVENTF_MIDDLEUP = 0x0040;
const MOUSEEVENTF_XDOWN = 0x0080;
const MOUSEEVENTF_XUP = 0x0100;
const MOUSEEVENTF_WHEEL = 0x0800;
const MOUSEEVENTF_HWHEEL = 0x1000;
const MOUSEEVENTF_VIRTUALDESK = 0x4000;
const MOUSEEVENTF_ABSOLUTE = 0x8000;

const XBUTTON1 = 0x0001;
const XBUTTON2 = 0x0002;
const WHEEL_DELTA = 120;

const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const KEYEVENTF_UNICODE = 0x0004;
const KEYEVENTF_SCANCODE = 0x0008;

const SM_XVIRTUALSCREEN = 76;
const SM_YVIRTUALSCREEN = 77;
const SM_CXVIRTUALSCREEN = 78;
const SM_CYVIRTUALSCREEN = 79;

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TOKEN_QUERY = 0x0008;
const TOKEN_ELEVATION_TYPE = 18;
const TOKEN_ELEVATION = 20;
const TOKEN_INTEGRITY_LEVEL = 25;
const TokenElevationTypeLimited = 3;

const WDA_EXCLUDEFROMCAPTURE = 0x11;
const ASFW_ANY = 0xffffffff;

export const ES_CONTINUOUS = 0x80000000;
export const ES_SYSTEM_REQUIRED = 0x00000001;
export const ES_DISPLAY_REQUIRED = 0x00000002;

export type Win32MouseButton = "left" | "right" | "middle" | "x1" | "x2";

interface RawInput {
  type: number;
  u: { mi?: object; ki?: object; hi?: object };
}

const INPUT_SIZE = koffi.sizeof(INPUT);

function send(inputs: RawInput[]): void {
  if (inputs.length > 0) SendInput(inputs.length, inputs, INPUT_SIZE);
}

export function getVirtualScreenBounds(): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  return {
    x: GetSystemMetrics(SM_XVIRTUALSCREEN),
    y: GetSystemMetrics(SM_YVIRTUALSCREEN),
    width: GetSystemMetrics(SM_CXVIRTUALSCREEN),
    height: GetSystemMetrics(SM_CYVIRTUALSCREEN),
  };
}

/** Moves the cursor to an absolute virtual-desktop physical pixel coordinate. */
export function sendMouseMoveAbsolute(absX: number, absY: number): void {
  const bounds = getVirtualScreenBounds();
  const nx = Math.round(((absX - bounds.x) * 65535) / Math.max(1, bounds.width - 1));
  const ny = Math.round(((absY - bounds.y) * 65535) / Math.max(1, bounds.height - 1));
  send([
    {
      type: INPUT_MOUSE,
      u: {
        mi: {
          dx: nx,
          dy: ny,
          mouseData: 0,
          dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
          time: 0,
          dwExtraInfo: 0,
        },
      },
    },
  ]);
}

/**
 * Raw relative mouse delta (no MOUSEEVENTF_ABSOLUTE) — required for 3D / FPS
 * games where camera rotation reads relative WM_INPUT / DirectInput deltas.
 */
export function sendMouseMoveRelative(dx: number, dy: number): void {
  const ix = Math.round(dx);
  const iy = Math.round(dy);
  if (ix === 0 && iy === 0) return;
  send([
    {
      type: INPUT_MOUSE,
      u: {
        mi: {
          dx: ix,
          dy: iy,
          mouseData: 0,
          dwFlags: MOUSEEVENTF_MOVE,
          time: 0,
          dwExtraInfo: 0,
        },
      },
    },
  ]);
}

export function sendMouseButton(button: Win32MouseButton, down: boolean): void {
  let dwFlags = 0;
  let mouseData = 0;

  switch (button) {
    case "left":
      dwFlags = down ? MOUSEEVENTF_LEFTDOWN : MOUSEEVENTF_LEFTUP;
      break;
    case "right":
      dwFlags = down ? MOUSEEVENTF_RIGHTDOWN : MOUSEEVENTF_RIGHTUP;
      break;
    case "middle":
      dwFlags = down ? MOUSEEVENTF_MIDDLEDOWN : MOUSEEVENTF_MIDDLEUP;
      break;
    case "x1":
      dwFlags = down ? MOUSEEVENTF_XDOWN : MOUSEEVENTF_XUP;
      mouseData = XBUTTON1;
      break;
    case "x2":
      dwFlags = down ? MOUSEEVENTF_XDOWN : MOUSEEVENTF_XUP;
      mouseData = XBUTTON2;
      break;
  }

  send([
    {
      type: INPUT_MOUSE,
      u: { mi: { dx: 0, dy: 0, mouseData, dwFlags, time: 0, dwExtraInfo: 0 } },
    },
  ]);
}

export function sendMouseWheel(deltaX: number, deltaY: number): void {
  const inputs: RawInput[] = [];
  if (deltaY !== 0) {
    const amount = Math.round((-deltaY * WHEEL_DELTA) / 100);
    if (amount !== 0) {
      inputs.push({
        type: INPUT_MOUSE,
        u: { mi: { dx: 0, dy: 0, mouseData: amount, dwFlags: MOUSEEVENTF_WHEEL, time: 0, dwExtraInfo: 0 } },
      });
    }
  }
  if (deltaX !== 0) {
    const amount = Math.round((deltaX * WHEEL_DELTA) / 100);
    if (amount !== 0) {
      inputs.push({
        type: INPUT_MOUSE,
        u: { mi: { dx: 0, dy: 0, mouseData: amount, dwFlags: MOUSEEVENTF_HWHEEL, time: 0, dwExtraInfo: 0 } },
      });
    }
  }
  send(inputs);
}

export function sendKeyScan(scan: number, extended: boolean, down: boolean): void {
  let flags = KEYEVENTF_SCANCODE;
  if (extended) flags |= KEYEVENTF_EXTENDEDKEY;
  if (!down) flags |= KEYEVENTF_KEYUP;
  send([
    {
      type: INPUT_KEYBOARD,
      u: { ki: { wVk: 0, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    },
  ]);
}

export function sendUnicodeText(text: string): void {
  const inputs: RawInput[] = [];
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    inputs.push({
      type: INPUT_KEYBOARD,
      u: { ki: { wVk: 0, wScan: unit, dwFlags: KEYEVENTF_UNICODE, time: 0, dwExtraInfo: 0 } },
    });
    inputs.push({
      type: INPUT_KEYBOARD,
      u: {
        ki: { wVk: 0, wScan: unit, dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time: 0, dwExtraInfo: 0 },
      },
    });
  }
  send(inputs);
}

function withProcessToken<T>(processHandle: unknown, read: (token: unknown) => T): T | undefined {
  const tokenOut: unknown[] = [null];
  if (!OpenProcessToken(processHandle, TOKEN_QUERY, tokenOut)) return undefined;
  const token = tokenOut[0];
  if (!token) return undefined;
  try {
    return read(token);
  } finally {
    CloseHandle(token);
  }
}

function tokenIntegrityLevel(token: unknown): number | undefined {
  const buffer = new Uint8Array(128);
  const returnLength = [0];
  if (!GetTokenInformation(token, TOKEN_INTEGRITY_LEVEL, buffer, buffer.length, returnLength)) {
    return undefined;
  }
  const sid = 16;
  const subAuthorityCount = buffer[sid + 1];
  if (!subAuthorityCount) return undefined;
  const rid = sid + 8 + (subAuthorityCount - 1) * 4;
  return (
    (buffer[rid] | (buffer[rid + 1] << 8) | (buffer[rid + 2] << 16) | (buffer[rid + 3] << 24)) >>> 0
  );
}

let ownIntegrityLevel: number | undefined;
function getOwnIntegrityLevel(): number {
  if (ownIntegrityLevel === undefined) {
    ownIntegrityLevel = withProcessToken(GetCurrentProcess(), tokenIntegrityLevel) ?? 0x2000;
  }
  return ownIntegrityLevel;
}

export type InputBlockReason = "secure-desktop" | "higher-window";

export interface ForegroundInputBlock {
  blocked: boolean;
  reason?: InputBlockReason;
  pid?: number;
}

export function foregroundInputBlock(): ForegroundInputBlock {
  const hwnd = GetForegroundWindow();
  if (!hwnd) return { blocked: true, reason: "secure-desktop" };

  const pidOut = [0];
  GetWindowThreadProcessId(hwnd, pidOut);
  const pid = pidOut[0];
  if (!pid || pid === GetCurrentProcessId()) return { blocked: false };

  const higher: ForegroundInputBlock = { blocked: true, reason: "higher-window", pid };
  const handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return higher;
  try {
    const level = withProcessToken(handle, tokenIntegrityLevel);
    if (level === undefined) return higher;
    return level > getOwnIntegrityLevel() ? higher : { blocked: false };
  } finally {
    CloseHandle(handle);
  }
}

export function isProcessElevated(): boolean {
  return (
    withProcessToken(GetCurrentProcess(), (token) => {
      const buffer = new Uint8Array(4);
      const returnLength = [0];
      if (!GetTokenInformation(token, TOKEN_ELEVATION, buffer, buffer.length, returnLength)) {
        return false;
      }
      return buffer[0] !== 0 || buffer[1] !== 0 || buffer[2] !== 0 || buffer[3] !== 0;
    }) ?? false
  );
}

export function isAdminAccount(): boolean {
  if (isProcessElevated()) return true;
  return (
    withProcessToken(GetCurrentProcess(), (token) => {
      const buffer = new Uint8Array(4);
      const returnLength = [0];
      if (!GetTokenInformation(token, TOKEN_ELEVATION_TYPE, buffer, buffer.length, returnLength)) {
        return false;
      }
      return new DataView(buffer.buffer).getUint32(0, true) === TokenElevationTypeLimited;
    }) ?? false
  );
}

export function keepSystemAwake(keepDisplayOn: boolean): void {
  let flags = ES_CONTINUOUS | ES_SYSTEM_REQUIRED;
  if (keepDisplayOn) flags |= ES_DISPLAY_REQUIRED;
  SetThreadExecutionState(flags);
}

export function releaseSystemAwake(): void {
  SetThreadExecutionState(ES_CONTINUOUS);
}

export function wakeDisplay(): void {
  const nudge = (dx: number): RawInput => ({
    type: INPUT_MOUSE,
    u: { mi: { dx, dy: 0, mouseData: 0, dwFlags: MOUSEEVENTF_MOVE, time: 0, dwExtraInfo: 0 } },
  });
  send([nudge(1), nudge(-1)]);
  SetThreadExecutionState(ES_DISPLAY_REQUIRED);
}

export function excludeFromCapture(handle: Buffer): boolean {
  const hwnd = handle.length >= 8 ? handle.readBigInt64LE(0) : BigInt(handle.readInt32LE(0));
  return Boolean(SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE));
}

export function allowAnyForeground(): void {
  AllowSetForegroundWindow(ASFW_ANY);
}
