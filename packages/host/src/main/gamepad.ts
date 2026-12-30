/**
 * Dual-layer Gamepad Injector:
 * 1. If ViGEmBus is installed on the Windows host, creates a real virtual
 *    Xbox 360 (XInput) controller directly via Win32 DeviceIoControl (no external
 *    ViGEmClient.dll required; also falls back to ViGEmClient.dll if present).
 * 2. Otherwise (or when user selects "keyboard-mouse"), maps inputs using the
 *    selected keyboard profile:
 *    - "racing-arrows": RT/LS↑ -> ArrowUp, LT/LS↓ -> ArrowDown, LX -> ArrowLeft/Right,
 *      A -> Space (handbrake), X -> AltLeft (nitro), LB/RB -> Ctrl/Shift (shift-/+)
 *    - "racing-wasd": RT/LS↑ -> KeyW, LT/LS↓ -> KeyS, LX -> KeyA/D, A -> Space,
 *      X -> ShiftLeft, LB/RB -> KeyQ/KeyE
 *    - "fps": LS -> WASD, RS -> smooth relative mouse look, RT/LT -> LMB/RMB,
 *      face/shoulder buttons -> standard PC FPS keys.
 */

import koffi from "koffi";
import {
  GamepadButtonMask,
  SCANCODES,
  type GamepadBackend,
  type GamepadKeyProfile,
  type InputEvent,
} from "@remotecontrol/shared";
import { DirectVigemClient, type XusbReportData } from "./vigem.ts";
import { sendKeyScan, sendMouseButton, sendMouseMoveRelative } from "./win32.ts";

export type GamepadEvent = Extract<InputEvent, { type: "gamepad" }>;

const XUSB_REPORT = koffi.struct("RC_XUSB_REPORT", {
  wButtons: "uint16_t",
  bLeftTrigger: "uint8_t",
  bRightTrigger: "uint8_t",
  sThumbLX: "int16_t",
  sThumbLY: "int16_t",
  sThumbRX: "int16_t",
  sThumbRY: "int16_t",
});

// XUSB_REPORT button bitmask (matches Windows XINPUT_GAMEPAD)
const XUSB_DPAD_UP = 0x0001;
const XUSB_DPAD_DOWN = 0x0002;
const XUSB_DPAD_LEFT = 0x0004;
const XUSB_DPAD_RIGHT = 0x0008;
const XUSB_START = 0x0010;
const XUSB_BACK = 0x0020;
const XUSB_LEFT_THUMB = 0x0040;
const XUSB_RIGHT_THUMB = 0x0080;
const XUSB_LEFT_SHOULDER = 0x0100;
const XUSB_RIGHT_SHOULDER = 0x0200;
const XUSB_GUIDE = 0x0400;
const XUSB_A = 0x1000;
const XUSB_B = 0x2000;
const XUSB_X = 0x4000;
const XUSB_Y = 0x8000;

interface VigemDllApi {
  alloc: () => unknown;
  connect: (client: unknown) => number;
  disconnect: (client: unknown) => void;
  free: (client: unknown) => void;
  targetX360Alloc: () => unknown;
  targetAdd: (client: unknown, target: unknown) => number;
  targetRemove: (client: unknown, target: unknown) => number;
  targetFree: (target: unknown) => void;
  targetX360Update: (client: unknown, target: unknown, report: object) => number;
}

function tryLoadVigemDll(): VigemDllApi | null {
  if (process.platform !== "win32") return null;
  const candidates = [
    "ViGEmClient.dll",
    "C:\\Program Files\\Nefarius Software Solutions\\ViGEm Bus Driver\\ViGEmClient.dll",
  ];
  for (const dllPath of candidates) {
    try {
      const lib = koffi.load(dllPath);
      return {
        alloc: lib.func("void * __stdcall vigem_alloc()"),
        connect: lib.func("uint32_t __stdcall vigem_connect(void *vigem)"),
        disconnect: lib.func("void __stdcall vigem_disconnect(void *vigem)"),
        free: lib.func("void __stdcall vigem_free(void *vigem)"),
        targetX360Alloc: lib.func("void * __stdcall vigem_target_x360_alloc()"),
        targetAdd: lib.func("uint32_t __stdcall vigem_target_add(void *vigem, void *target)"),
        targetRemove: lib.func("uint32_t __stdcall vigem_target_remove(void *vigem, void *target)"),
        targetFree: lib.func("void __stdcall vigem_target_free(void *target)"),
        targetX360Update: lib.func(
          "uint32_t __stdcall vigem_target_x360_update(void *vigem, void *target, RC_XUSB_REPORT report)",
        ),
      };
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export function toXusbButtons(mask: number): number {
  let out = 0;
  if (mask & GamepadButtonMask.DpadUp) out |= XUSB_DPAD_UP;
  if (mask & GamepadButtonMask.DpadDown) out |= XUSB_DPAD_DOWN;
  if (mask & GamepadButtonMask.DpadLeft) out |= XUSB_DPAD_LEFT;
  if (mask & GamepadButtonMask.DpadRight) out |= XUSB_DPAD_RIGHT;
  if (mask & GamepadButtonMask.Start) out |= XUSB_START;
  if (mask & GamepadButtonMask.Back) out |= XUSB_BACK;
  if (mask & GamepadButtonMask.LStick) out |= XUSB_LEFT_THUMB;
  if (mask & GamepadButtonMask.RStick) out |= XUSB_RIGHT_THUMB;
  if (mask & GamepadButtonMask.LB) out |= XUSB_LEFT_SHOULDER;
  if (mask & GamepadButtonMask.RB) out |= XUSB_RIGHT_SHOULDER;
  if (mask & GamepadButtonMask.Guide) out |= XUSB_GUIDE;
  if (mask & GamepadButtonMask.A) out |= XUSB_A;
  if (mask & GamepadButtonMask.B) out |= XUSB_B;
  if (mask & GamepadButtonMask.X) out |= XUSB_X;
  if (mask & GamepadButtonMask.Y) out |= XUSB_Y;
  return out;
}

export interface GamepadInputSink {
  sendKeyScan: (scan: number, extended: boolean, down: boolean) => void;
  sendMouseButton: (button: "left" | "right", down: boolean) => void;
  sendMouseMoveRelative: (dx: number, dy: number) => void;
}

export interface DirectVigemClientLike {
  readonly isTargetPlugged: boolean;
  readonly targetSerial: number;
  readonly lastErrorCode: number;
  ensureXbox360Target(): boolean;
  updateXbox360(report: XusbReportData): boolean;
  unplugTarget(): void;
  dispose(): void;
}

export interface GamepadDiagnostics {
  vigemAvailable: boolean;
  targetPlugged: boolean;
  serialNo: number;
  lastError: number;
  reportsSubmitted: number;
  reportsFailed: number;
  lastInputAt: number;
  alwaysPlugVigem: boolean;
  backend: GamepadBackend;
}

export interface GamepadInjectorOptions {
  sink?: GamepadInputSink;
  disableVigem?: boolean;
  /** Keep virtual Xbox 360 target plugged in from startup for DirectInput games (e.g. NFS MW 2005). Defaults to true. */
  alwaysPlugVigem?: boolean;
  /** Optional factory for testing ViGEm target lifecycle without native Win32 handles. */
  directVigemFactory?: () => DirectVigemClientLike | null;
}

const STICK_DEADZONE = 4500;
const TRIGGER_THRESHOLD = 25;
const LOOK_SPEED_PX_PER_TICK = 18;
const CONSECUTIVE_FAILURE_RECOVERY_THRESHOLD = 3;

export class GamepadInjector {
  private readonly sink: GamepadInputSink;
  private readonly disableVigem: boolean;
  private readonly directVigemFactory: () => DirectVigemClientLike | null;
  private alwaysPlugVigem: boolean;

  private directVigem: DirectVigemClientLike | null = null;
  private vigemDll: VigemDllApi | null = null;
  private vigemDllClient: unknown = null;
  private vigemDllTarget: unknown = null;

  private mode: "auto" | "vigem" | "keyboard-mouse" = "auto";
  private keyProfile: GamepadKeyProfile = "racing-arrows";
  private lastRecoveryAt = 0;
  private consecutiveFailures = 0;
  private reportsSubmitted = 0;
  private reportsFailed = 0;
  private lastInputAt = 0;
  private vigemPlugFailed = false;
  private testPulseTimer?: ReturnType<typeof setTimeout>;

  // Keyboard/mouse emulation state
  private heldKeys = new Set<string>();
  private heldLmb = false;
  private heldRmb = false;
  private rxNorm = 0;
  private ryNorm = 0;
  private lookTimer?: ReturnType<typeof setInterval>;

  constructor(opts: GamepadInjectorOptions = {}) {
    this.sink = opts.sink ?? { sendKeyScan, sendMouseButton, sendMouseMoveRelative };
    this.disableVigem = Boolean(opts.disableVigem);
    this.alwaysPlugVigem = opts.alwaysPlugVigem ?? true;
    this.directVigemFactory = opts.directVigemFactory ?? (() => DirectVigemClient.connect());
    if (!this.disableVigem) {
      this.initVigem();
    }
  }

  private initVigem(): void {
    try {
      // 1. Prefer direct Win32 DeviceIoControl client (zero external DLL needed)
      const direct = this.directVigemFactory();
      if (direct) {
        this.directVigem = direct;
        this.vigemPlugFailed = false;
        if (this.alwaysPlugVigem) {
          this.ensureVigemTarget();
        }
        return;
      }

      // 2. Fallback to ViGEmClient.dll if present on PATH
      const api = tryLoadVigemDll();
      if (!api) return;
      const client = api.alloc();
      if (!client) return;
      // VIGEM_ERROR_NONE = 0x20000000
      const res = api.connect(client);
      if (res !== 0x20000000) {
        api.free(client);
        return;
      }
      this.vigemDll = api;
      this.vigemDllClient = client;
      this.vigemPlugFailed = false;
      if (this.alwaysPlugVigem) {
        this.ensureVigemTarget();
      }
    } catch (err) {
      console.warn("[remotecontrol] initVigem failed, falling back to keyboard-mouse:", err);
    }
  }

  private disposeVigemHandles(): void {
    if (this.directVigem) {
      this.directVigem.dispose();
      this.directVigem = null;
    }
    if (this.vigemDll && this.vigemDllClient) {
      if (this.vigemDllTarget) {
        try {
          this.vigemDll.targetRemove(this.vigemDllClient, this.vigemDllTarget);
          this.vigemDll.targetFree(this.vigemDllTarget);
        } catch {}
        this.vigemDllTarget = null;
      }
      try {
        this.vigemDll.disconnect(this.vigemDllClient);
        this.vigemDll.free(this.vigemDllClient);
      } catch {}
      this.vigemDllClient = null;
      this.vigemDll = null;
    }
  }

  get isVigemAvailable(): boolean {
    return Boolean(this.directVigem || (this.vigemDll && this.vigemDllClient));
  }

  get isTargetPlugged(): boolean {
    return this.hasPluggedVigemTarget;
  }

  get lastVigemError(): number {
    return this.directVigem?.lastErrorCode ?? 0;
  }

  get alwaysPlugVigemEnabled(): boolean {
    return this.alwaysPlugVigem;
  }

  get backend(): GamepadBackend {
    if (this.mode === "keyboard-mouse") return "keyboard-mouse";
    if (this.isVigemAvailable && (!this.vigemPlugFailed || this.hasPluggedVigemTarget)) return "vigem";
    return "keyboard-mouse";
  }

  get currentKeyProfile(): GamepadKeyProfile {
    return this.keyProfile;
  }

  getDiagnostics(): GamepadDiagnostics {
    return {
      vigemAvailable: this.isVigemAvailable,
      targetPlugged: this.hasPluggedVigemTarget,
      serialNo: this.directVigem?.targetSerial ?? (this.vigemDllTarget ? 1 : 0),
      lastError: this.lastVigemError,
      reportsSubmitted: this.reportsSubmitted,
      reportsFailed: this.reportsFailed,
      lastInputAt: this.lastInputAt,
      alwaysPlugVigem: this.alwaysPlugVigem,
      backend: this.backend,
    };
  }

  setAlwaysPlugVigem(enabled: boolean): boolean {
    this.alwaysPlugVigem = Boolean(enabled);
    if (this.alwaysPlugVigem) {
      if (!this.isVigemAvailable && !this.disableVigem) {
        this.initVigem();
      }
      if (this.isVigemAvailable) {
        this.ensureVigemTarget();
      }
    } else {
      this.releaseAll();
      this.unplugVigemTarget();
    }
    return this.hasPluggedVigemTarget;
  }

  sendTestPulse(): boolean {
    if (!this.isVigemAvailable && !this.disableVigem) {
      this.initVigem();
    }
    if (!this.ensureVigemTarget()) return false;
    if (this.testPulseTimer) {
      clearTimeout(this.testPulseTimer);
      this.testPulseTimer = undefined;
    }
    const ok = this.submitVigemReport({
      wButtons: XUSB_A,
      bLeftTrigger: 0,
      bRightTrigger: 128,
      sThumbLX: 12000,
      sThumbLY: 0,
      sThumbRX: 0,
      sThumbRY: 0,
    });
    if (ok) {
      this.reportsSubmitted++;
      this.lastInputAt = Date.now();
      this.testPulseTimer = setTimeout(() => {
        this.testPulseTimer = undefined;
        if (this.hasPluggedVigemTarget) {
          this.submitVigemReport({
            wButtons: 0,
            bLeftTrigger: 0,
            bRightTrigger: 0,
            sThumbLX: 0,
            sThumbLY: 0,
            sThumbRX: 0,
            sThumbRY: 0,
          });
        }
      }, 140);
      this.testPulseTimer.unref?.();
    } else {
      this.reportsFailed++;
    }
    return ok;
  }

  /** Re-probes ViGEmBus driver (e.g. immediately after user installs ViGEmBus). */
  reconnectVigem(): GamepadBackend {
    this.releaseAll();
    this.disposeVigemHandles();
    this.consecutiveFailures = 0;
    this.vigemPlugFailed = false;
    if (!this.disableVigem) {
      this.initVigem();
    }
    return this.backend;
  }

  private get hasPluggedVigemTarget(): boolean {
    if (this.directVigem) return this.directVigem.isTargetPlugged;
    return Boolean(this.vigemDll && this.vigemDllClient && this.vigemDllTarget);
  }

  private unplugVigemTarget(): void {
    if (this.directVigem) {
      this.directVigem.unplugTarget();
    }
    if (this.vigemDll && this.vigemDllClient && this.vigemDllTarget) {
      try {
        this.vigemDll.targetRemove(this.vigemDllClient, this.vigemDllTarget);
        this.vigemDll.targetFree(this.vigemDllTarget);
      } catch {}
      this.vigemDllTarget = null;
    }
  }

  setMode(mode: "auto" | "vigem" | "keyboard-mouse"): GamepadBackend {
    this.releaseAll();
    this.mode = mode;
    if (mode === "keyboard-mouse") {
      // Keep virtual Xbox 360 target plugged (neutral) when alwaysPlugVigem is enabled
      // so DirectInput games (e.g. NFS Most Wanted 2005) don't lose the controller handle.
      if (!this.alwaysPlugVigem) {
        this.unplugVigemTarget();
      }
      return this.backend;
    }
    if (!this.isVigemAvailable && !this.disableVigem) {
      this.initVigem();
    }
    // Eagerly plug in the virtual Xbox 360 target and reflect actual success/failure.
    if (this.isVigemAvailable) {
      const plugged = this.ensureVigemTarget();
      this.vigemPlugFailed = !plugged;
    }
    return this.backend;
  }

  setKeyProfile(profile: GamepadKeyProfile): GamepadKeyProfile {
    if (this.keyProfile !== profile) {
      this.releaseAll();
      this.keyProfile = profile;
    }
    return this.keyProfile;
  }

  private ensureVigemTarget(): boolean {
    if (this.directVigem) {
      const ok = this.directVigem.ensureXbox360Target();
      this.vigemPlugFailed = !ok;
      return ok;
    }
    if (!this.vigemDll || !this.vigemDllClient) return false;
    if (this.vigemDllTarget) {
      this.vigemPlugFailed = false;
      return true;
    }
    const target = this.vigemDll.targetX360Alloc();
    if (!target) {
      this.vigemPlugFailed = true;
      return false;
    }
    const res = this.vigemDll.targetAdd(this.vigemDllClient, target);
    if (res !== 0x20000000) {
      this.vigemDll.targetFree(target);
      this.vigemPlugFailed = true;
      return false;
    }
    this.vigemDllTarget = target;
    this.vigemPlugFailed = false;
    return true;
  }

  private submitVigemReport(report: XusbReportData): boolean {
    if (this.directVigem) {
      return this.directVigem.updateXbox360(report);
    }
    if (this.vigemDll && this.vigemDllClient && this.vigemDllTarget) {
      return this.vigemDll.targetX360Update(this.vigemDllClient, this.vigemDllTarget, report) === 0x20000000;
    }
    return false;
  }

  inject(event: GamepadEvent): void {
    this.lastInputAt = Date.now();
    if (this.mode !== "keyboard-mouse" && this.isVigemAvailable && this.ensureVigemTarget()) {
      const report: XusbReportData = {
        wButtons: toXusbButtons(event.buttons),
        bLeftTrigger: event.lt,
        bRightTrigger: event.rt,
        sThumbLX: event.lx,
        // HTML5 Gamepad Y is down-positive; XInput Y is up-positive.
        sThumbLY: Math.max(-32768, Math.min(32767, -event.ly)),
        sThumbRX: event.rx,
        sThumbRY: Math.max(-32768, Math.min(32767, -event.ry)),
      };
      if (this.submitVigemReport(report)) {
        this.reportsSubmitted++;
        this.consecutiveFailures = 0;
        return;
      }

      this.reportsFailed++;
      this.consecutiveFailures++;

      // Avoid unplugging on a single transient failure (unplugging breaks DirectInput games).
      // Only recover after consecutive failures and with rate limiting.
      const now = Date.now();
      if (
        this.consecutiveFailures >= CONSECUTIVE_FAILURE_RECOVERY_THRESHOLD &&
        now - this.lastRecoveryAt >= 3000
      ) {
        this.lastRecoveryAt = now;
        this.consecutiveFailures = 0;
        this.unplugVigemTarget();
        if (this.ensureVigemTarget() && this.submitVigemReport(report)) {
          this.reportsSubmitted++;
          return;
        }
        this.disposeVigemHandles();
        if (!this.disableVigem) {
          this.initVigem();
          if (this.ensureVigemTarget() && this.submitVigemReport(report)) {
            this.reportsSubmitted++;
          }
        }
      }
      return;
    }

    this.injectKeyboardMouse(event);
  }

  private setKey(code: string, down: boolean): void {
    const already = this.heldKeys.has(code);
    if (already === down) return;
    const entry = SCANCODES[code];
    if (!entry) return;
    if (down) this.heldKeys.add(code);
    else this.heldKeys.delete(code);
    this.sink.sendKeyScan(entry.scan, entry.extended, down);
  }

  private stopLookTimer(): void {
    if (this.lookTimer) {
      clearInterval(this.lookTimer);
      this.lookTimer = undefined;
    }
    this.rxNorm = 0;
    this.ryNorm = 0;
  }

  private injectKeyboardMouse(e: GamepadEvent): void {
    if (this.keyProfile === "racing-arrows") {
      this.stopLookTimer();
      const gas = e.rt > TRIGGER_THRESHOLD || e.ly < -STICK_DEADZONE || Boolean(e.buttons & GamepadButtonMask.DpadUp);
      const brake = e.lt > TRIGGER_THRESHOLD || e.ly > STICK_DEADZONE || Boolean(e.buttons & GamepadButtonMask.DpadDown);
      const left = e.lx < -STICK_DEADZONE || Boolean(e.buttons & GamepadButtonMask.DpadLeft);
      const right = e.lx > STICK_DEADZONE || Boolean(e.buttons & GamepadButtonMask.DpadRight);

      this.setKey("ArrowUp", gas);
      this.setKey("ArrowDown", brake);
      this.setKey("ArrowLeft", left);
      this.setKey("ArrowRight", right);

      this.setKey("Space", Boolean(e.buttons & GamepadButtonMask.A));        // Handbrake
      this.setKey("KeyB", Boolean(e.buttons & GamepadButtonMask.B));         // Look back
      this.setKey("AltLeft", Boolean(e.buttons & GamepadButtonMask.X));      // Nitro (NFS default)
      this.setKey("KeyC", Boolean(e.buttons & GamepadButtonMask.Y));         // Camera
      this.setKey("ControlLeft", Boolean(e.buttons & GamepadButtonMask.LB)); // Shift -
      this.setKey("ShiftLeft", Boolean(e.buttons & GamepadButtonMask.RB));   // Shift +
      this.setKey("Escape", Boolean(e.buttons & GamepadButtonMask.Start));
      this.setKey("Tab", Boolean(e.buttons & GamepadButtonMask.Back));
      return;
    }

    if (this.keyProfile === "racing-wasd") {
      this.stopLookTimer();
      const gas = e.rt > TRIGGER_THRESHOLD || e.ly < -STICK_DEADZONE;
      const brake = e.lt > TRIGGER_THRESHOLD || e.ly > STICK_DEADZONE;
      const left = e.lx < -STICK_DEADZONE;
      const right = e.lx > STICK_DEADZONE;

      this.setKey("KeyW", gas);
      this.setKey("KeyS", brake);
      this.setKey("KeyA", left);
      this.setKey("KeyD", right);

      this.setKey("Space", Boolean(e.buttons & GamepadButtonMask.A));        // Handbrake
      this.setKey("KeyC", Boolean(e.buttons & GamepadButtonMask.B));
      this.setKey("ShiftLeft", Boolean(e.buttons & GamepadButtonMask.X));    // Nitro / Boost
      this.setKey("KeyV", Boolean(e.buttons & GamepadButtonMask.Y));         // Camera
      this.setKey("KeyQ", Boolean(e.buttons & GamepadButtonMask.LB));        // Shift -
      this.setKey("KeyE", Boolean(e.buttons & GamepadButtonMask.RB));        // Shift +
      this.setKey("Escape", Boolean(e.buttons & GamepadButtonMask.Start));
      this.setKey("Tab", Boolean(e.buttons & GamepadButtonMask.Back));
      this.setKey("ArrowUp", Boolean(e.buttons & GamepadButtonMask.DpadUp));
      this.setKey("ArrowDown", Boolean(e.buttons & GamepadButtonMask.DpadDown));
      this.setKey("ArrowLeft", Boolean(e.buttons & GamepadButtonMask.DpadLeft));
      this.setKey("ArrowRight", Boolean(e.buttons & GamepadButtonMask.DpadRight));
      return;
    }

    // Default "fps" profile: Left stick -> WASD, Right stick -> Mouse look, Triggers -> LMB/RMB
    this.setKey("KeyW", e.ly < -STICK_DEADZONE);
    this.setKey("KeyS", e.ly > STICK_DEADZONE);
    this.setKey("KeyA", e.lx < -STICK_DEADZONE);
    this.setKey("KeyD", e.lx > STICK_DEADZONE);

    this.setKey("Space", Boolean(e.buttons & GamepadButtonMask.A));
    this.setKey("ControlLeft", Boolean(e.buttons & GamepadButtonMask.B));
    this.setKey("KeyR", Boolean(e.buttons & GamepadButtonMask.X));
    this.setKey("KeyE", Boolean(e.buttons & GamepadButtonMask.Y));
    this.setKey("ShiftLeft", Boolean(e.buttons & GamepadButtonMask.LStick));
    this.setKey("KeyQ", Boolean(e.buttons & GamepadButtonMask.LB));
    this.setKey("KeyF", Boolean(e.buttons & GamepadButtonMask.RB));
    this.setKey("Escape", Boolean(e.buttons & GamepadButtonMask.Start));
    this.setKey("Tab", Boolean(e.buttons & GamepadButtonMask.Back));
    this.setKey("ArrowUp", Boolean(e.buttons & GamepadButtonMask.DpadUp));
    this.setKey("ArrowDown", Boolean(e.buttons & GamepadButtonMask.DpadDown));
    this.setKey("ArrowLeft", Boolean(e.buttons & GamepadButtonMask.DpadLeft));
    this.setKey("ArrowRight", Boolean(e.buttons & GamepadButtonMask.DpadRight));

    const rmb = e.lt > TRIGGER_THRESHOLD;
    const lmb = e.rt > TRIGGER_THRESHOLD;
    if (lmb !== this.heldLmb) {
      this.heldLmb = lmb;
      this.sink.sendMouseButton("left", lmb);
    }
    if (rmb !== this.heldRmb) {
      this.heldRmb = rmb;
      this.sink.sendMouseButton("right", rmb);
    }

    // Right stick -> smooth 60 Hz relative mouse look
    this.rxNorm = Math.abs(e.rx) > STICK_DEADZONE ? e.rx / 32767 : 0;
    this.ryNorm = Math.abs(e.ry) > STICK_DEADZONE ? e.ry / 32767 : 0;

    if (this.rxNorm !== 0 || this.ryNorm !== 0) {
      if (!this.lookTimer) {
        this.lookTimer = setInterval(() => {
          if (this.rxNorm === 0 && this.ryNorm === 0) {
            this.stopLookTimer();
            return;
          }
          const dx = Math.sign(this.rxNorm) * Math.pow(Math.abs(this.rxNorm), 1.6) * LOOK_SPEED_PX_PER_TICK;
          const dy = Math.sign(this.ryNorm) * Math.pow(Math.abs(this.ryNorm), 1.6) * LOOK_SPEED_PX_PER_TICK;
          this.sink.sendMouseMoveRelative(dx, dy);
        }, 16);
      }
    } else if (this.lookTimer) {
      this.stopLookTimer();
    }
  }

  releaseAll(): void {
    this.stopLookTimer();

    for (const code of this.heldKeys) {
      const entry = SCANCODES[code];
      if (entry) this.sink.sendKeyScan(entry.scan, entry.extended, false);
    }
    this.heldKeys.clear();
    if (this.heldLmb) {
      this.heldLmb = false;
      this.sink.sendMouseButton("left", false);
    }
    if (this.heldRmb) {
      this.heldRmb = false;
      this.sink.sendMouseButton("right", false);
    }

    if (this.hasPluggedVigemTarget) {
      this.submitVigemReport({
        wButtons: 0,
        bLeftTrigger: 0,
        bRightTrigger: 0,
        sThumbLX: 0,
        sThumbLY: 0,
        sThumbRX: 0,
        sThumbRY: 0,
      });
    }
  }

  dispose(): void {
    if (this.testPulseTimer) {
      clearTimeout(this.testPulseTimer);
      this.testPulseTimer = undefined;
    }
    this.releaseAll();
    this.disposeVigemHandles();
  }
}
