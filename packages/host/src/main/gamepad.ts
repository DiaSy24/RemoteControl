/**
 * Dual-layer Gamepad Injector:
 * 1. If ViGEmBus (`ViGEmClient.dll`) is installed on the Windows host, creates
 *    a real virtual Xbox 360 (XInput) controller and feeds analog axes/triggers.
 * 2. Otherwise (or when user selects "keyboard-mouse"), seamlessly maps
 *    Left Stick -> WASD, Right Stick -> smooth relative mouse look, Triggers ->
 *    LMB/RMB, and face/shoulder buttons -> standard gaming keys so games work
 *    immediately with zero extra drivers.
 */

import koffi from "koffi";
import {
  GamepadButtonMask,
  SCANCODES,
  type GamepadBackend,
  type InputEvent,
} from "@remotecontrol/shared";
import { sendKeyScan, sendMouseButton, sendMouseMoveRelative } from "./win32.js";

type GamepadEvent = Extract<InputEvent, { type: "gamepad" }>;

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

interface VigemApi {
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

function tryLoadVigem(): VigemApi | null {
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

function toXusbButtons(mask: number): number {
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

const STICK_DEADZONE = 6500;
const LOOK_SPEED_PX_PER_TICK = 18;

export class GamepadInjector {
  private vigem: VigemApi | null = null;
  private vigemClient: unknown = null;
  private vigemTarget: unknown = null;
  private mode: "auto" | "vigem" | "keyboard-mouse" = "auto";

  // Keyboard/mouse emulation state
  private heldKeys = new Set<string>();
  private heldLmb = false;
  private heldRmb = false;
  private rxNorm = 0;
  private ryNorm = 0;
  private lookTimer?: ReturnType<typeof setInterval>;

  constructor() {
    this.initVigem();
  }

  private initVigem(): void {
    const api = tryLoadVigem();
    if (!api) return;
    const client = api.alloc();
    if (!client) return;
    // VIGEM_ERROR_NONE = 0x20000000
    const res = api.connect(client);
    if (res !== 0x20000000) {
      api.free(client);
      return;
    }
    this.vigem = api;
    this.vigemClient = client;
  }

  get backend(): GamepadBackend {
    if (this.mode === "keyboard-mouse") return "keyboard-mouse";
    if (this.vigem && this.vigemClient) return "vigem";
    return "keyboard-mouse";
  }

  setMode(mode: "auto" | "vigem" | "keyboard-mouse"): GamepadBackend {
    this.releaseAll();
    this.mode = mode;
    return this.backend;
  }

  private ensureVigemTarget(): boolean {
    if (!this.vigem || !this.vigemClient) return false;
    if (this.vigemTarget) return true;
    const target = this.vigem.targetX360Alloc();
    if (!target) return false;
    const res = this.vigem.targetAdd(this.vigemClient, target);
    if (res !== 0x20000000) {
      this.vigem.targetFree(target);
      return false;
    }
    this.vigemTarget = target;
    return true;
  }

  inject(event: GamepadEvent): void {
    if (this.backend === "vigem" && this.ensureVigemTarget()) {
      this.vigem!.targetX360Update(this.vigemClient, this.vigemTarget, {
        wButtons: toXusbButtons(event.buttons),
        bLeftTrigger: event.lt,
        bRightTrigger: event.rt,
        sThumbLX: event.lx,
        // HTML5 Gamepad Y is down-positive; XInput Y is up-positive.
        sThumbLY: Math.max(-32768, Math.min(32767, -event.ly)),
        sThumbRX: event.rx,
        sThumbRY: Math.max(-32768, Math.min(32767, -event.ry)),
      });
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
    sendKeyScan(entry.scan, entry.extended, down);
  }

  private injectKeyboardMouse(e: GamepadEvent): void {
    // Left stick -> WASD
    this.setKey("KeyW", e.ly < -STICK_DEADZONE);
    this.setKey("KeyS", e.ly > STICK_DEADZONE);
    this.setKey("KeyA", e.lx < -STICK_DEADZONE);
    this.setKey("KeyD", e.lx > STICK_DEADZONE);

    // Face & shoulder buttons -> common PC game controls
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

    // Triggers -> Left/Right mouse buttons
    const rmb = e.lt > 80;
    const lmb = e.rt > 80;
    if (lmb !== this.heldLmb) {
      this.heldLmb = lmb;
      sendMouseButton("left", lmb);
    }
    if (rmb !== this.heldRmb) {
      this.heldRmb = rmb;
      sendMouseButton("right", rmb);
    }

    // Right stick -> smooth 60 Hz relative mouse look
    this.rxNorm = Math.abs(e.rx) > STICK_DEADZONE ? e.rx / 32767 : 0;
    this.ryNorm = Math.abs(e.ry) > STICK_DEADZONE ? e.ry / 32767 : 0;

    if (this.rxNorm !== 0 || this.ryNorm !== 0) {
      if (!this.lookTimer) {
        this.lookTimer = setInterval(() => {
          if (this.rxNorm === 0 && this.ryNorm === 0) {
            clearInterval(this.lookTimer);
            this.lookTimer = undefined;
            return;
          }
          // Non-linear response curve for precision aiming + fast turns
          const dx = Math.sign(this.rxNorm) * Math.pow(Math.abs(this.rxNorm), 1.6) * LOOK_SPEED_PX_PER_TICK;
          const dy = Math.sign(this.ryNorm) * Math.pow(Math.abs(this.ryNorm), 1.6) * LOOK_SPEED_PX_PER_TICK;
          sendMouseMoveRelative(dx, dy);
        }, 16);
      }
    } else if (this.lookTimer) {
      clearInterval(this.lookTimer);
      this.lookTimer = undefined;
    }
  }

  releaseAll(): void {
    if (this.lookTimer) {
      clearInterval(this.lookTimer);
      this.lookTimer = undefined;
    }
    this.rxNorm = 0;
    this.ryNorm = 0;

    for (const code of this.heldKeys) {
      const entry = SCANCODES[code];
      if (entry) sendKeyScan(entry.scan, entry.extended, false);
    }
    this.heldKeys.clear();
    if (this.heldLmb) {
      this.heldLmb = false;
      sendMouseButton("left", false);
    }
    if (this.heldRmb) {
      this.heldRmb = false;
      sendMouseButton("right", false);
    }

    if (this.vigem && this.vigemClient && this.vigemTarget) {
      this.vigem.targetX360Update(this.vigemClient, this.vigemTarget, {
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
    this.releaseAll();
    if (this.vigem && this.vigemClient) {
      if (this.vigemTarget) {
        try {
          this.vigem.targetRemove(this.vigemClient, this.vigemTarget);
          this.vigem.targetFree(this.vigemTarget);
        } catch {}
        this.vigemTarget = null;
      }
      try {
        this.vigem.disconnect(this.vigemClient);
        this.vigem.free(this.vigemClient);
      } catch {}
      this.vigemClient = null;
    }
  }
}
