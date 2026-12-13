import type { BlackoutState } from "@remotecontrol/shared";
import {
  DEFAULT_BLACKOUT_HOTKEY,
  hasBlackoutPin,
  loadConfig,
  verifyBlackoutPin,
} from "../config.js";
import { setBlackoutPowerMode } from "../power.js";
import { InputLock } from "./input-lock.js";
import { parseHotkey, type InputLockEvent } from "./input-lock-protocol.js";
import { MonitorPower } from "./monitor-power.js";
import { BlackoutOverlay } from "./overlay.js";

export class BlackoutController {
  private overlay = new BlackoutOverlay();
  private monitors = new MonitorPower();
  private lock = new InputLock((ev) => this.onLockEvent(ev));
  private active = false;
  private mode: BlackoutState["mode"] = "overlay";
  private pinEntry: string | null = null;
  private pinTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly onStateChange: (state: BlackoutState) => void) {}

  get isActive(): boolean {
    return this.active;
  }

  getState(): BlackoutState {
    const cfg = loadConfig();
    return {
      active: this.active,
      mode: this.mode,
      inputLocked: this.lock.running,
      hasPin: hasBlackoutPin(cfg),
      vddAvailable: false,
    };
  }

  async enable(lockInput = true): Promise<BlackoutState> {
    if (this.active) return this.getState();
    const cfg = loadConfig();

    if (lockInput && process.platform === "win32") {
      const hotkey = parseHotkey(cfg.blackout.hotkey || DEFAULT_BLACKOUT_HOTKEY);
      const res = await this.lock.start(hotkey);
      if (!res.ok) {
        console.warn("[remotecontrol] blackout input lock failed:", res.error);
      }
    }

    this.active = true;
    this.overlay.show();
    setBlackoutPowerMode(true);

    if (process.platform === "win32") {
      const offCount = await this.monitors.powerOff();
      this.mode = offCount > 0 ? "ddc" : "overlay";
    } else {
      this.mode = "overlay";
    }

    const state = this.getState();
    this.onStateChange(state);
    return state;
  }

  async disable(): Promise<BlackoutState> {
    if (!this.active) return this.getState();
    this.active = false;
    this.endPin();
    this.lock.stop();
    this.overlay.hide();
    await this.monitors.restore();
    setBlackoutPowerMode(false);
    this.mode = "overlay";
    const state = this.getState();
    this.onStateChange(state);
    return state;
  }

  shutdown(): void {
    this.endPin();
    this.lock.stop();
    this.overlay.hide();
    this.monitors.restoreNow();
    setBlackoutPowerMode(false);
    this.active = false;
  }

  private onLockEvent(ev: InputLockEvent): void {
    if (!this.active) return;
    if (ev.type === "hotkey") {
      if (!hasBlackoutPin()) {
        void this.disable();
        return;
      }
      this.pinEntry = "";
      this.lock.setPinMode(true);
      void this.monitors.restore();
      this.overlay.setPinPrompt("Kilidi açmak için PIN girin (Esc: iptal)", 0);
      this.resetPinTimer();
      return;
    }

    if (ev.type === "key" && this.pinEntry !== null) {
      this.resetPinTimer();
      if (ev.key === "escape") {
        this.endPin();
        this.overlay.setPinPrompt("", 0);
        void this.monitors.powerOff();
        return;
      }
      if (ev.key === "back") {
        this.pinEntry = this.pinEntry.slice(0, -1);
        this.overlay.setPinPrompt("PIN girin", this.pinEntry.length);
        return;
      }
      if (ev.key === "digit" && this.pinEntry.length < 12) {
        this.pinEntry += ev.digit;
        this.overlay.setPinPrompt("PIN girin", this.pinEntry.length);
        return;
      }
      if (ev.key === "enter") {
        if (verifyBlackoutPin(this.pinEntry)) {
          void this.disable();
        } else {
          this.pinEntry = "";
          this.overlay.setPinPrompt("Hatalı PIN — tekrar deneyin", 0);
        }
      }
    }
  }

  private resetPinTimer(): void {
    clearTimeout(this.pinTimer);
    this.pinTimer = setTimeout(() => {
      this.endPin();
      this.overlay.setPinPrompt("", 0);
      void this.monitors.powerOff();
    }, 30_000);
  }

  private endPin(): void {
    clearTimeout(this.pinTimer);
    this.pinTimer = undefined;
    this.pinEntry = null;
    this.lock.setPinMode(false);
  }
}
