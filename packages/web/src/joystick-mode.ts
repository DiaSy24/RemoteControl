/**
 * OLED Battery-Saving Phone Joystick & 90° Steering Wheel Mode.
 *
 * - True #000000 OLED black background; video & audio streams are paused on the host.
 * - Unpressed buttons dim to minimal/zero OLED power; pressed buttons glow vividly.
 * - Multi-touch Xbox 360 + PC keyboard/mouse controls, analog sticks, D-Pad, analog
 *   pedals, and landscape 90° gyroscope steering wheel (with touch fallback).
 * - Full Edit Mode: drag, resize, delete, add individual Xbox/keyboard/mouse buttons,
 *   one-tap "Add All Xbox Buttons", clear all, and multiple saved profiles.
 */

import {
  GamepadButtonMask,
  type GamepadBackend,
  type GamepadKeyProfile,
  type InputEvent,
} from "@remotecontrol/shared";
import { escapeHtml, icon } from "../../shared/src/ui.js";
import {
  ALL_KEYBOARD_CODES,
  CONTROL_CATALOG,
  XBOX_BINDING_OPTIONS,
  addAllXboxControls,
  addControlToList,
  applyControlXboxBinding,
  applyXboxRacingMapping,
  clampPosition,
  createCustomProfile,
  deleteCustomProfile,
  formatControlBindingBadge,
  formatKeyCodeLabel,
  getControlXboxBindingKey,
  loadJoystickStore,
  removeControlFromList,
  resetBuiltinProfile,
  resizeControl,
  saveJoystickStore,
  type JoystickControlDef,
  type JoystickProfile,
  type JoystickStore,
  type OledDimLevel,
  type XboxRacingMapping,
} from "./joystick-layout.js";
import { lockOrientation } from "./orientation.js";
import {
  SteeringGyroController,
  type GyroResponseMode,
  type GyroStatus,
} from "./steering-gyro.js";

export interface JoystickModeCallbacks {
  sendInput: (ev: InputEvent, reliable?: boolean) => void;
  setMediaPaused: (paused: boolean) => void;
  releaseAllInput: () => void;
  setGamepadMode: (
    mode: "auto" | "vigem" | "keyboard-mouse",
    keyProfile?: GamepadKeyProfile,
  ) => void;
  onActiveChange: (active: boolean) => void;
  onExitOrientation?: () => void;
}

interface StickState {
  x: number; // -32768..32767
  y: number; // -32768..32767
}

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

type AddCategory = "xbox" | "analog" | "racing-keys" | "game-keys" | "all-keys" | "mouse";

const DIM_LABELS: Record<OledDimLevel, string> = {
  stealth: "Tam Siyah (%0)",
  low: "Çok Kısık (%10)",
  medium: "Orta (%25)",
};

export class PhoneJoystickMode {
  private active = false;
  private editMode = false;
  private addDrawerOpen = false;
  private settingsOpen = false;
  private topBarExpanded = false;
  private addCategory: AddCategory = "xbox";
  private selectedControlId: string | null = null;
  private store: JoystickStore = loadJoystickStore();
  private hostBackend: GamepadBackend = "keyboard-mouse";
  private hostVigemAvailable = false;
  private hostTargetPlugged = false;
  private hostLastError = 0;
  private requestedBackendMode: "auto" | "vigem" | "keyboard-mouse" = "auto";
  private inputBlocked = false;
  private inputBlockedReason?: string;

  // Live input aggregation
  private heldButtonPointers = new Map<number, { controlId: string; mask: number }>();
  private heldTriggerValues = new Map<number, { controlId: string; side: "lt" | "rt"; value: number }>();
  private heldKeyPointers = new Map<number, { controlId: string; code: string }>();
  private heldMousePointers = new Map<number, { controlId: string; button: number }>();
  private heldDpadMasks = new Map<number, number>();
  private leftStick: StickState = { x: 0, y: 0 };
  private rightStick: StickState = { x: 0, y: 0 };
  private leftStickActive = false;
  private gyroSteeringAxis = 0;
  private gyroSteeringNorm = 0;
  private touchSteeringNorm = 0;
  private touchSteeringActive = false;
  private lastGamepadSig = "";
  private lastDigitalStateSig = "";
  private lastZeroAxisSig = "";
  private lastSentPad = { buttons: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 };

  // Cached wheel DOM elements & rAF handle for zero-layout-thrashing 60-120Hz visuals
  private wheelVisualNodes: Array<{
    el: HTMLElement;
    ring: HTMLElement | null;
    readout: HTMLElement | null;
    fill: HTMLElement | null;
  }> = [];
  private wheelVisualRaf = 0;

  // Hardware & browser lifecycle
  private gyro: SteeringGyroController;
  private gyroStatus: GyroStatus = "idle";
  private wakeLock: WakeLockSentinelLike | null = null;
  private prevThemeColorMetas: Array<{ el: HTMLMetaElement; content: string }> = [];

  constructor(
    private readonly container: HTMLElement,
    private readonly stageEl: HTMLElement,
    private readonly callbacks: JoystickModeCallbacks,
  ) {
    this.gyro = new SteeringGyroController(
      {
        maxAngleDeg: this.store.settings.steeringMaxAngle,
        deadzoneDeg: this.store.settings.steeringDeadzone,
        antiDeadzone: this.store.settings.steeringAntiDeadzone / 100,
        responseMode: this.store.settings.steeringResponseMode,
        invert: this.store.settings.steeringInvert,
      },
      (sample) => {
        this.gyroSteeringAxis = sample.axis;
        this.gyroSteeringNorm = sample.norm;
        // Send packet FIRST on the critical path before scheduling any DOM paint.
        this.flushGamepadState(false);
        this.scheduleWheelVisual();
      },
      (status) => {
        this.gyroStatus = status;
        this.updateGyroStatusUi();
      },
    );
  }

  get isActive(): boolean {
    return this.active;
  }

  setHostBackend(
    backend: GamepadBackend,
    vigemAvailable?: boolean,
    targetPlugged?: boolean,
    lastError?: number,
  ): void {
    this.hostBackend = backend;
    if (vigemAvailable !== undefined) {
      this.hostVigemAvailable = vigemAvailable;
    } else if (backend === "vigem") {
      this.hostVigemAvailable = true;
    }
    if (targetPlugged !== undefined) {
      this.hostTargetPlugged = targetPlugged;
    } else if (backend === "vigem") {
      this.hostTargetPlugged = true;
    }
    if (lastError !== undefined) {
      this.hostLastError = lastError;
    }
    if (this.active) {
      this.updateGyroStatusUi();
      if (this.settingsOpen) this.render();
      else this.updateBackendBadge();
    }
  }

  setInputBlocked(blocked: boolean, reason?: string): void {
    this.inputBlocked = blocked;
    this.inputBlockedReason = reason;
    if (this.active) {
      this.updateGyroStatusUi();
    }
  }

  private desiredKeyProfile(): GamepadKeyProfile {
    return this.activeProfile.steeringEnabled
      ? this.store.settings.racingKeyProfile
      : this.store.settings.gamepadKeyProfile;
  }

  private syncHostGamepadConfig(): void {
    this.callbacks.setGamepadMode(this.requestedBackendMode, this.desiredKeyProfile());
  }

  private get isXboxReady(): boolean {
    return this.hostBackend === "vigem" && this.hostTargetPlugged;
  }

  private get isVigemPlugWarning(): boolean {
    return (
      this.requestedBackendMode !== "keyboard-mouse" &&
      this.hostVigemAvailable &&
      !this.hostTargetPlugged
    );
  }

  private backendBadgeText(): string {
    if (this.isXboxReady) return "Xbox";
    if (this.isVigemPlugWarning) return "Xbox !";
    const kp = this.desiredKeyProfile();
    if (kp === "racing-arrows") return "Oklar";
    if (kp === "racing-wasd") return "WASD";
    return "FPS";
  }

  private updateBackendBadge(): void {
    const el = this.container.querySelector<HTMLElement>("#joy-backend-pill");
    if (el) {
      el.textContent = this.backendBadgeText();
      el.classList.toggle("vigem", this.isXboxReady);
    }
  }

  private get activeProfile(): JoystickProfile {
    return (
      this.store.profiles.find((p) => p.id === this.store.activeProfileId) ??
      this.store.profiles[0]
    );
  }

  private mutateActiveProfile(fn: (profile: JoystickProfile) => JoystickProfile): void {
    const id = this.activeProfile.id;
    this.store = {
      ...this.store,
      profiles: this.store.profiles.map((p) => (p.id === id ? fn(p) : p)),
    };
    saveJoystickStore(this.store);
  }

  async enter(opts?: { steering?: boolean }): Promise<void> {
    if (this.active) {
      if (opts?.steering !== undefined) this.switchMode(opts.steering);
      return;
    }

    if (opts?.steering) {
      const wheelProfile = this.store.profiles.find((p) => p.steeringEnabled);
      if (wheelProfile) {
        this.store.activeProfileId = wheelProfile.id;
        saveJoystickStore(this.store);
      }
    }

    this.active = true;
    this.editMode = false;
    this.addDrawerOpen = false;
    this.settingsOpen = false;
    this.topBarExpanded = false;
    this.selectedControlId = null;

    this.callbacks.releaseAllInput();
    this.callbacks.setMediaPaused(true);
    this.callbacks.onActiveChange(true);

    this.stageEl.classList.add("joystick-mode");
    this.container.classList.remove("hidden");
    this.applyOledThemeColor(true);

    // Tell host the matching keyboard fallback profile (racing arrows/WASD vs FPS) immediately.
    this.syncHostGamepadConfig();

    // Request gyro permission while still inside the user's click gesture (important for iOS).
    this.syncGyroWithProfile();
    if (this.activeProfile.steeringEnabled) {
      void this.gyro.requestPermissionAndStart();
    }

    this.render();
    void this.acquireWakeLock();
    // Properly await fullscreen BEFORE locking landscape (Android Chrome requires fullscreen first).
    await lockOrientation("landscape", { requestFullscreen: true });
  }

  exit(): void {
    if (!this.active) return;
    this.active = false;
    this.editMode = false;
    this.addDrawerOpen = false;
    this.settingsOpen = false;
    this.selectedControlId = null;

    this.releaseAllVirtualInputs();
    this.gyro.stop();
    if (this.wheelVisualRaf) {
      cancelAnimationFrame(this.wheelVisualRaf);
      this.wheelVisualRaf = 0;
    }
    this.wheelVisualNodes = [];
    void this.releaseWakeLock();
    this.applyOledThemeColor(false);

    this.stageEl.classList.remove("joystick-mode");
    this.container.classList.add("hidden");
    this.container.innerHTML = "";

    this.callbacks.releaseAllInput();
    this.callbacks.setMediaPaused(false);
    this.callbacks.onActiveChange(false);
    this.callbacks.onExitOrientation?.();
  }

  onVisibilityChange(visible: boolean): void {
    if (!this.active) return;
    if (visible) {
      void this.acquireWakeLock();
      this.syncGyroWithProfile();
    } else {
      this.releaseAllVirtualInputs();
    }
  }

  dispose(): void {
    if (this.active) this.exit();
    else {
      this.gyro.stop();
      void this.releaseWakeLock();
    }
  }

  private switchMode(steering: boolean): void {
    const profile = this.activeProfile;
    if (steering && !profile.steeringEnabled) {
      const wheelProfile = this.store.profiles.find((p) => p.steeringEnabled);
      if (wheelProfile) {
        this.store.activeProfileId = wheelProfile.id;
      } else {
        this.mutateActiveProfile((p) => ({ ...p, steeringEnabled: true }));
      }
    } else if (!steering && profile.steeringEnabled) {
      const padProfile = this.store.profiles.find((p) => !p.steeringEnabled);
      if (padProfile) {
        this.store.activeProfileId = padProfile.id;
      } else {
        this.mutateActiveProfile((p) => ({ ...p, steeringEnabled: false }));
      }
    }
    saveJoystickStore(this.store);
    this.releaseAllVirtualInputs();
    this.syncHostGamepadConfig();
    this.syncGyroWithProfile();
    this.render();
  }

  private syncGyroWithProfile(): void {
    if (!this.active || this.editMode || !this.activeProfile.steeringEnabled) {
      this.gyro.stop();
      this.gyroSteeringAxis = 0;
      this.gyroSteeringNorm = 0;
      return;
    }
    this.gyro.updateConfig({
      maxAngleDeg: this.store.settings.steeringMaxAngle,
      deadzoneDeg: this.store.settings.steeringDeadzone,
      antiDeadzone: this.store.settings.steeringAntiDeadzone / 100,
      responseMode: this.store.settings.steeringResponseMode,
      invert: this.store.settings.steeringInvert,
    });
    this.gyro.start();
  }

  private async acquireWakeLock(): Promise<void> {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
      };
      if (!nav.wakeLock || this.wakeLock) return;
      this.wakeLock = await nav.wakeLock.request("screen");
    } catch {
      /* unsupported or non-HTTPS */
    }
  }

  private async releaseWakeLock(): Promise<void> {
    const wl = this.wakeLock;
    this.wakeLock = null;
    if (wl) {
      try {
        await wl.release();
      } catch {}
    }
  }

  private applyOledThemeColor(black: boolean): void {
    if (black) {
      this.prevThemeColorMetas = [];
      document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((el) => {
        this.prevThemeColorMetas.push({ el, content: el.content });
        el.content = "#000000";
      });
    } else {
      for (const item of this.prevThemeColorMetas) {
        item.el.content = item.content;
      }
      this.prevThemeColorMetas = [];
    }
  }

  private haptic(ms = 10): void {
    if (!this.store.settings.haptics) return;
    try {
      navigator.vibrate?.(ms);
    } catch {}
  }

  private releaseAllVirtualInputs(): void {
    for (const entry of this.heldKeyPointers.values()) {
      this.callbacks.sendInput({ type: "key", code: entry.code, down: false }, true);
    }
    for (const entry of this.heldMousePointers.values()) {
      this.callbacks.sendInput(
        { type: "mouse-button", button: entry.button as 0 | 1 | 2 | 3 | 4, down: false, x: 0, y: 0, relative: true },
        true,
      );
    }
    this.heldButtonPointers.clear();
    this.heldTriggerValues.clear();
    this.heldKeyPointers.clear();
    this.heldMousePointers.clear();
    this.heldDpadMasks.clear();
    this.leftStick = { x: 0, y: 0 };
    this.rightStick = { x: 0, y: 0 };
    this.leftStickActive = false;
    this.gyroSteeringAxis = 0;
    this.gyroSteeringNorm = 0;
    this.touchSteeringNorm = 0;
    this.touchSteeringActive = false;

    this.lastGamepadSig = "";
    this.lastDigitalStateSig = "";
    this.lastZeroAxisSig = "";
    this.lastSentPad = { buttons: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 };
    this.callbacks.sendInput(
      { type: "gamepad", padIndex: 0, buttons: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 },
      true,
    );
  }

  private flushGamepadState(reliable: boolean): void {
    if (!this.active || this.editMode) return;
    let buttons = 0;
    for (const b of this.heldButtonPointers.values()) buttons |= b.mask;
    for (const d of this.heldDpadMasks.values()) buttons |= d;

    let lt = 0;
    let rt = 0;
    for (const t of this.heldTriggerValues.values()) {
      if (t.side === "lt") lt = Math.max(lt, t.value);
      else rt = Math.max(rt, t.value);
    }

    let lx = this.leftStick.x;
    const ly = this.leftStick.y;
    if (this.activeProfile.steeringEnabled && !this.leftStickActive) {
      if (this.touchSteeringActive) {
        lx = Math.max(-32768, Math.min(32767, Math.round(this.touchSteeringNorm * 32767)));
      } else {
        lx = this.gyroSteeringAxis;
      }
    }

    const rx = this.rightStick.x;
    const ry = this.rightStick.y;

    const prev = this.lastSentPad;
    const buttonsChanged = buttons !== prev.buttons;
    const returnedToZero =
      (lx === 0 && prev.lx !== 0) ||
      (ly === 0 && prev.ly !== 0) ||
      (rx === 0 && prev.rx !== 0) ||
      (ry === 0 && prev.ry !== 0) ||
      (lt === 0 && prev.lt !== 0) ||
      (rt === 0 && prev.rt !== 0);

    // In Xbox (ViGEm) mode keep analog steering strictly on the unordered zero-retransmit
    // `moveCh` channel (upgrading only digital buttons & return-to-zero) to prevent
    // SCTP reliable/unreliable cross-channel reordering jitter.
    // In keyboard-mouse fallback mode also upgrade digital threshold crossings (±4500 / 25).
    let mustReliable = reliable || buttonsChanged || returnedToZero;
    if (this.hostBackend !== "vigem") {
      const digitalSig = `${lx < -4500 ? -1 : lx > 4500 ? 1 : 0}:${ly < -4500 ? -1 : ly > 4500 ? 1 : 0}:${lt > 25 ? 1 : 0}:${rt > 25 ? 1 : 0}:${buttons}`;
      const digitalChanged = digitalSig !== this.lastDigitalStateSig;
      this.lastDigitalStateSig = digitalSig;
      if (digitalChanged) mustReliable = true;
    }

    const zeroAxisSig = `${lx === 0 ? 0 : 1}:${ly === 0 ? 0 : 1}:${rx === 0 ? 0 : 1}:${ry === 0 ? 0 : 1}:${lt === 0 ? 0 : 1}:${rt === 0 ? 0 : 1}`;
    const zeroTransition = zeroAxisSig !== this.lastZeroAxisSig;
    this.lastZeroAxisSig = zeroAxisSig;

    const sig = `${buttons}:${lx}:${ly}:${rx}:${ry}:${lt}:${rt}`;
    if (!mustReliable && !zeroTransition) {
      if (sig === this.lastGamepadSig) return;
      // Suppress sub-0.08% micro-noise when stationary to avoid saturating Wi-Fi queues
      const atExtreme =
        Math.abs(lx) >= 32767 || Math.abs(ly) >= 32767 || lt === 255 || rt === 255;
      if (
        !atExtreme &&
        lt === prev.lt &&
        rt === prev.rt &&
        Math.abs(lx - prev.lx) < 24 &&
        Math.abs(ly - prev.ly) < 24 &&
        Math.abs(rx - prev.rx) < 24 &&
        Math.abs(ry - prev.ry) < 24
      ) {
        return;
      }
    }

    this.lastGamepadSig = sig;
    this.lastSentPad = { buttons, lx, ly, rx, ry, lt, rt };

    this.callbacks.sendInput(
      { type: "gamepad", padIndex: 0, buttons, lx, ly, rx, ry, lt, rt },
      mustReliable,
    );
  }

  private effectiveSteeringNorm(): number {
    return this.touchSteeringActive ? this.touchSteeringNorm : this.gyroSteeringNorm;
  }

  private scheduleWheelVisual(): void {
    if (this.wheelVisualRaf || this.wheelVisualNodes.length === 0) return;
    this.wheelVisualRaf = requestAnimationFrame(() => {
      this.wheelVisualRaf = 0;
      this.updateWheelVisual();
    });
  }

  private updateWheelVisual(): void {
    if (this.wheelVisualNodes.length === 0) return;
    const norm = this.effectiveSteeringNorm();
    const angleDeg = Math.round(norm * this.store.settings.steeringMaxAngle);
    const engaged = Math.abs(norm) > 0.04 || this.touchSteeringActive;
    const rotDeg = Math.round(norm * 90);
    const degText = `${angleDeg > 0 ? "+" : ""}${angleDeg}°`;
    const scaleX = Math.abs(norm);
    const originX = norm >= 0 ? "0% 50%" : "100% 50%";
    const barTransform =
      norm >= 0 ? `scaleX(${scaleX.toFixed(3)})` : `translateX(-100%) scaleX(${scaleX.toFixed(3)})`;

    for (const node of this.wheelVisualNodes) {
      node.el.classList.toggle("pressed", engaged);
      if (node.ring) {
        node.ring.style.transform = `rotate(${rotDeg}deg)`;
      }
      if (node.readout) {
        node.readout.textContent = degText;
      }
      if (node.fill) {
        node.fill.style.transformOrigin = originX;
        node.fill.style.transform = barTransform;
      }
    }
  }

  private updateGyroStatusUi(): void {
    const banner = this.container.querySelector<HTMLElement>("#joy-gyro-banner");
    if (!banner) return;
    if (this.editMode) {
      banner.classList.add("hidden");
      return;
    }
    if (this.isVigemPlugWarning) {
      banner.classList.remove("hidden");
      const errSuffix = this.hostLastError ? ` (Hata ${this.hostLastError})` : "";
      banner.innerHTML = `<span>Sanal Xbox 360 kolu PC'de takılamadı${escapeHtml(errSuffix)} · PC'de Ayarlar → Kolu Yenile deneyin</span>`;
      return;
    }
    if (this.inputBlocked && this.hostBackend !== "vigem") {
      banner.classList.remove("hidden");
      const msg =
        this.inputBlockedReason === "secure-desktop"
          ? "Windows güvenli ekranı klavye girişini engelliyor."
          : "Oyun Yönetici yetkisiyle çalışıyor · PC'de RemoteControl'ü Yönetici başlatın veya Ayarlar'dan ViGEmBus kurun";
      banner.innerHTML = `<span>${escapeHtml(msg)}</span>`;
      return;
    }
    if (!this.activeProfile.steeringEnabled) {
      banner.classList.add("hidden");
      return;
    }
    if (this.gyroStatus === "permission-needed") {
      banner.classList.remove("hidden");
      banner.innerHTML = `<span>Direksiyon sensörü izni gerekli</span><button id="joy-btn-gyro-perm">Sensörü Aç</button>`;
      banner.querySelector<HTMLButtonElement>("#joy-btn-gyro-perm")!.onclick = () => {
        void this.gyro.requestPermissionAndStart();
      };
    } else if (this.gyroStatus === "unavailable") {
      banner.classList.remove("hidden");
      banner.innerHTML = `<span>Jiroskop algılanmadı (HTTPS gerekli) · Direksiyonu parmakla çevirebilirsiniz</span>`;
    } else {
      banner.classList.add("hidden");
    }
  }

  render(): void {
    if (!this.active) return;
    const profile = this.activeProfile;
    const { dimLevel } = this.store.settings;

    this.container.dataset.dim = this.editMode ? "medium" : dimLevel;

    const selected = this.selectedControlId
      ? profile.controls.find((c) => c.id === this.selectedControlId) ?? null
      : null;

    this.container.innerHTML = `
      <div class="joy-surface ${this.editMode ? "editing" : ""}" id="joy-surface">
        ${profile.controls.map((c) => this.renderControlHtml(c)).join("")}
      </div>

      <div class="joy-gyro-banner hidden" id="joy-gyro-banner"></div>

      <div class="joy-topbar ${this.topBarExpanded || this.editMode ? "expanded" : ""}" id="joy-topbar">
        <button class="joy-top-btn joy-handle" id="joy-toggle-bar" title="Menüyü aç/gizle">
          ${icon(profile.steeringEnabled ? "wheel" : "pad")}
          <span>${escapeHtml(profile.name)}</span>
          <em class="joy-backend-pill ${this.isXboxReady ? "vigem" : ""}" id="joy-backend-pill">${escapeHtml(this.backendBadgeText())}</em>
        </button>
        <div class="joy-top-actions">
          <button class="joy-top-btn ${!profile.steeringEnabled ? "active" : ""}" id="joy-mode-pad" title="Joystick Modu">
            ${icon("pad")}<span>Kol</span>
          </button>
          <button class="joy-top-btn ${profile.steeringEnabled ? "active" : ""}" id="joy-mode-wheel" title="90° Direksiyon Modu">
            ${icon("wheel")}<span>Direksiyon</span>
          </button>
          ${
            profile.steeringEnabled && !this.editMode
              ? `<button class="joy-top-btn" id="joy-calibrate" title="Direksiyonu Merkezle">
                  ${icon("target")}<span>Merkezle</span>
                </button>`
              : ""
          }
          <button class="joy-top-btn ${this.editMode ? "active" : ""}" id="joy-edit-toggle" title="Tuşları Düzenle">
            ${icon("edit")}<span>${this.editMode ? "Bitti" : "Düzenle"}</span>
          </button>
          <button class="joy-top-btn ${this.settingsOpen ? "active" : ""}" id="joy-settings-toggle" title="OLED & Direksiyon Ayarları">
            ${icon("moon")}<span>Ayarlar</span>
          </button>
          <button class="joy-top-btn danger" id="joy-exit" title="Ekrana Dön">
            ${icon("exit")}<span>Ekran</span>
          </button>
        </div>
      </div>

      ${this.editMode ? this.renderEditBarHtml(selected) : ""}
      ${this.editMode && this.addDrawerOpen ? this.renderAddDrawerHtml() : ""}
      ${this.settingsOpen ? this.renderSettingsDrawerHtml() : ""}
    `;

    if (this.wheelVisualRaf) {
      cancelAnimationFrame(this.wheelVisualRaf);
      this.wheelVisualRaf = 0;
    }
    this.wheelVisualNodes = [...this.container.querySelectorAll<HTMLElement>(".joy-wheel")].map(
      (el) => ({
        el,
        ring: el.querySelector<HTMLElement>(".joy-wheel-ring"),
        readout: el.querySelector<HTMLElement>(".joy-wheel-deg"),
        fill: el.querySelector<HTMLElement>(".joy-wheel-bar-fill"),
      }),
    );

    this.bindTopBar();
    this.bindControls();
    if (this.editMode) this.bindEditBar(selected);
    if (this.editMode && this.addDrawerOpen) this.bindAddDrawer();
    if (this.settingsOpen) this.bindSettingsDrawer();
    this.updateWheelVisual();
    this.updateGyroStatusUi();
  }

  private renderControlHtml(c: JoystickControlDef): string {
    const selectedCls = this.editMode && this.selectedControlId === c.id ? "selected" : "";
    const editCls = this.editMode ? "editing" : "";
    const accent = c.accent ?? "cyan";
    const style = `left:${c.x}%;top:${c.y}%;width:${c.w}px;height:${c.h}px;`;
    const delBadge = this.editMode
      ? `<span class="joy-del-badge" data-del-id="${escapeHtml(c.id)}" title="Tuşu Kaldır">✕</span>`
      : "";

    if (c.kind === "gamepad-stick") {
      return `
        <div class="joy-ctrl joy-stick accent-${accent} ${editCls} ${selectedCls}" data-ctrl-id="${escapeHtml(c.id)}" style="${style}">
          <div class="joy-stick-knob">${escapeHtml(c.label)}</div>
          ${delBadge}
        </div>`;
    }

    if (c.kind === "gamepad-dpad") {
      return `
        <div class="joy-ctrl joy-dpad accent-${accent} ${editCls} ${selectedCls}" data-ctrl-id="${escapeHtml(c.id)}" style="${style}">
          <span class="joy-dpad-arm up">▲</span>
          <span class="joy-dpad-arm down">▼</span>
          <span class="joy-dpad-arm left">◀</span>
          <span class="joy-dpad-arm right">▶</span>
          <span class="joy-dpad-center"></span>
          ${delBadge}
        </div>`;
    }

    if (c.kind === "steering-wheel") {
      return `
        <div class="joy-ctrl joy-wheel accent-${accent} ${editCls} ${selectedCls}" data-ctrl-id="${escapeHtml(c.id)}" style="${style}">
          <div class="joy-wheel-ring">
            <span class="joy-wheel-spoke-top"></span>
            <span class="joy-wheel-spoke-l"></span>
            <span class="joy-wheel-spoke-r"></span>
            <span class="joy-wheel-hub"></span>
          </div>
          <div class="joy-wheel-meta">
            <span class="joy-wheel-deg">0°</span>
            <div class="joy-wheel-bar"><div class="joy-wheel-bar-fill"></div></div>
          </div>
          ${delBadge}
        </div>`;
    }

    const bindBadge = formatControlBindingBadge(c);
    const bindTagHtml = bindBadge ? `<em class="joy-bind-tag">${escapeHtml(bindBadge)}</em>` : "";

    if (c.shape === "pedal" && (c.kind === "gamepad-trigger" || c.kind === "gamepad-button")) {
      return `
        <div class="joy-ctrl joy-pedal accent-${accent} ${editCls} ${selectedCls}" data-ctrl-id="${escapeHtml(c.id)}" style="${style}">
          <div class="joy-pedal-fill"></div>
          <span class="joy-pedal-label">${escapeHtml(c.label)}</span>
          ${bindTagHtml}
          <span class="joy-pedal-pct">${c.kind === "gamepad-trigger" ? "0%" : "—"}</span>
          ${delBadge}
        </div>`;
    }

    return `
      <div class="joy-ctrl joy-btn shape-${c.shape} accent-${accent} ${editCls} ${selectedCls}" data-ctrl-id="${escapeHtml(c.id)}" style="${style}">
        <span>${escapeHtml(c.label)}</span>
        ${bindTagHtml}
        ${delBadge}
      </div>`;
  }

  private renderEditBarHtml(selected: JoystickControlDef | null): string {
    const profile = this.activeProfile;
    return `
      <div class="joy-edit-bar" id="joy-edit-bar">
        <select id="joy-profile-select" aria-label="Profil seç">
          ${this.store.profiles
            .map(
              (p) =>
                `<option value="${escapeHtml(p.id)}" ${p.id === profile.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`,
            )
            .join("")}
        </select>
        <button class="joy-eb-btn primary" id="joy-btn-open-add">${icon("plus")}<span>Tuş Ekle</span></button>
        <button class="joy-eb-btn" id="joy-btn-add-all">Tüm Tuşlar</button>
        <button class="joy-eb-btn" id="joy-btn-clear">Temizle</button>
        <button class="joy-eb-btn" id="joy-btn-new-profile">+ Profil</button>
        ${
          profile.builtin
            ? `<button class="joy-eb-btn" id="joy-btn-reset-profile">Sıfırla</button>`
            : `<button class="joy-eb-btn danger" id="joy-btn-del-profile">${icon("trash")}</button>`
        }
        ${
          selected
            ? `<div class="joy-sel-tools">
                <span class="joy-sel-name">${escapeHtml(selected.label)}</span>
                ${(() => {
                  const bindKey = getControlXboxBindingKey(selected);
                  if (!bindKey) return "";
                  return `<select id="joy-sel-bind" class="joy-sel-bind" aria-label="Xbox tuş ataması" title="Xbox Tuşu">
                    ${XBOX_BINDING_OPTIONS.map(
                      (opt) =>
                        `<option value="${opt.key}" ${opt.key === bindKey ? "selected" : ""}>${opt.label}</option>`,
                    ).join("")}
                  </select>`;
                })()}
                <button class="joy-eb-btn" id="joy-size-dec" title="Küçült">−</button>
                <button class="joy-eb-btn" id="joy-size-inc" title="Büyüt">+</button>
                <button class="joy-eb-btn danger" id="joy-sel-del" title="Sil">✕</button>
              </div>`
            : `<span class="joy-edit-hint">Sürükle · Seç · Ekle/Çıkar</span>`
        }
      </div>
    `;
  }

  private renderAddDrawerHtml(): string {
    const tabs: Array<{ id: AddCategory; label: string }> = [
      { id: "xbox", label: "Xbox Tuşları" },
      { id: "analog", label: "Analog & Pedal" },
      { id: "racing-keys", label: "Yarış Tuşları" },
      { id: "game-keys", label: "Klavye" },
      { id: "all-keys", label: "Tüm Klavye" },
      { id: "mouse", label: "Fare" },
    ];

    let itemsHtml = "";
    if (this.addCategory === "all-keys") {
      itemsHtml = ALL_KEYBOARD_CODES.map(
        (code) =>
          `<button class="joy-cat-item" data-add-keycode="${escapeHtml(code)}">
            <strong>${escapeHtml(formatKeyCodeLabel(code))}</strong>
            <small>${escapeHtml(code)}</small>
          </button>`,
      ).join("");
    } else {
      itemsHtml = CONTROL_CATALOG.map((item, idx) => ({ item, idx }))
        .filter(({ item }) => item.category === this.addCategory)
        .map(
          ({ item, idx }) =>
            `<button class="joy-cat-item" data-add-idx="${idx}">
              <strong>${escapeHtml(item.template.label)}</strong>
              ${item.hint ? `<small>${escapeHtml(item.hint)}</small>` : ""}
            </button>`,
        )
        .join("");
    }

    return `
      <div class="joy-drawer" id="joy-add-drawer">
        <div class="joy-drawer-head">
          <h4>Tuş Ekle</h4>
          <div class="joy-drawer-head-actions">
            <button class="joy-eb-btn primary" id="joy-drawer-add-all">Tüm Xbox Tuşlarını Ekle</button>
            <button class="joy-eb-btn" id="joy-drawer-close">✕</button>
          </div>
        </div>
        <div class="joy-cat-tabs">
          ${tabs
            .map(
              (t) =>
                `<button class="joy-cat-tab ${this.addCategory === t.id ? "active" : ""}" data-cat="${t.id}">${t.label}</button>`,
            )
            .join("")}
        </div>
        <div class="joy-cat-grid">${itemsHtml}</div>
      </div>
    `;
  }

  private renderSettingsDrawerHtml(): string {
    const s = this.store.settings;
    const profile = this.activeProfile;
    const backendLabel = this.isXboxReady
      ? "Xbox 360 Sanal Kol Takılı (ViGEmBus Aktif — Tam Analog Gaz & Direksiyon)"
      : this.isVigemPlugWarning
        ? `ViGEmBus var ancak sanal Xbox 360 kolu takılamadı${this.hostLastError ? ` (Win32 hata ${this.hostLastError})` : ""} — PC'de Ayarlar → Kolu Yenile'ye basın.`
        : this.hostVigemAvailable
          ? "Klavye/Fare modu seçili (ViGEmBus hazır — Otomatik veya Xbox'a geçebilirsiniz)"
          : "Klavye Modu (Gerçek analog Xbox kolu için PC'de Ayarlar → ViGEmBus Kur)";
    const activeKeyProfile = this.desiredKeyProfile();

    return `
      <div class="joy-drawer joy-settings-drawer" id="joy-settings-drawer">
        <div class="joy-drawer-head">
          <h4>OLED ve Direksiyon Ayarları</h4>
          <button class="joy-eb-btn" id="joy-settings-close">✕</button>
        </div>

        <div class="joy-set-group">
          <label>OLED Boşta Kararma (Pil Tasarrufu)</label>
          <div class="joy-seg">
            ${(["stealth", "low", "medium"] as const)
              .map(
                (lvl) =>
                  `<button data-dim="${lvl}" class="${s.dimLevel === lvl ? "active" : ""}">${DIM_LABELS[lvl]}</button>`,
              )
              .join("")}
          </div>
        </div>

        <div class="joy-set-group">
          <label>Jiroskop Tepki Hızı (Gecikme Optimizasyonu)</label>
          <div class="joy-seg">
            ${(
              [
                ["instant", "Anlık (0ms)"],
                ["balanced", "Dengeli"],
                ["smooth", "Yumuşak"],
              ] as const
            )
              .map(
                ([rm, lbl]) =>
                  `<button data-respmode="${rm}" class="${s.steeringResponseMode === rm ? "active" : ""}">${lbl}</button>`,
              )
              .join("")}
          </div>
          <small class="joy-backend-note">Anlık mod: adaptif One-Euro filtresi + 18ms hız öngörüsü ile minimum gecikme.</small>
        </div>

        <div class="joy-set-group">
          <label>Direksiyon Maksimum Dönüş Açısı: <strong>${s.steeringMaxAngle}°</strong></label>
          <input id="joy-set-maxangle" type="range" min="25" max="90" step="5" value="${s.steeringMaxAngle}" />
        </div>

        <div class="joy-set-group">
          <label>Direksiyon Ölü Bölge: <strong>${s.steeringDeadzone}°</strong></label>
          <input id="joy-set-deadzone" type="range" min="0" max="12" step="1" value="${s.steeringDeadzone}" />
        </div>

        <div class="joy-set-group">
          <label>Oyun Ölü Bölge Telafisi (Anti-Deadzone): <strong>%${s.steeringAntiDeadzone}</strong></label>
          <input id="joy-set-antideadzone" type="range" min="0" max="25" step="1" value="${s.steeringAntiDeadzone}" />
          <small class="joy-backend-note">Oyunların %10–20'lik analog boşluğunu atlayıp ilk derecede tepki verir (NFS MW için %10 önerilir).</small>
        </div>

        <div class="joy-set-group">
          <label>Xbox Direksiyon Tuş Düzeni (Gaz / Fren / Nitro)</label>
          <div class="joy-seg">
            ${(
              [
                ["modern", "Modern (RT/LT Gaz)"],
                ["classic-nfs", "Klasik NFS (A/X Gaz)"],
              ] as const
            )
              .map(
                ([xm, lbl]) =>
                  `<button data-xboxmap="${xm}" class="${s.xboxRacingMapping === xm ? "active" : ""}">${lbl}</button>`,
              )
              .join("")}
          </div>
          <small class="joy-backend-note">Modern: RT Gaz, LT Fren, A El Freni, X Nitro · Klasik NFS: A Gaz, X Fren, LT El Freni, RT Nitro. NFS MW 2005'te oyun içi Options → Controls → Controller (Xbox 360 For Windows) seçili olmalı; tetikler atanmamışsa Klasik NFS (A/X Gaz) seçin.</small>
        </div>

        <label class="joy-set-row">
          <span>Bu profilde Jiroskop Direksiyon aktif</span>
          <input id="joy-set-steering-on" type="checkbox" ${profile.steeringEnabled ? "checked" : ""} />
        </label>

        <label class="joy-set-row">
          <span>Direksiyon yönünü ters çevir</span>
          <input id="joy-set-invert" type="checkbox" ${s.steeringInvert ? "checked" : ""} />
        </label>

        <label class="joy-set-row">
          <span>Kademeli analog pedallar (kaydırarak gaz/fren)</span>
          <input id="joy-set-analog-pedals" type="checkbox" ${s.analogPedals ? "checked" : ""} />
        </label>

        <label class="joy-set-row">
          <span>Dokunma titreşimi (Haptik)</span>
          <input id="joy-set-haptics" type="checkbox" ${s.haptics ? "checked" : ""} />
        </label>

        <div class="joy-set-group">
          <label>PC Kol Arka Ucu</label>
          <div class="joy-seg">
            ${(
              [
                ["auto", "Otomatik"],
                ["vigem", "Xbox (ViGEm)"],
                ["keyboard-mouse", "Klavye/Fare"],
              ] as const
            )
              .map(
                ([m, lbl]) =>
                  `<button data-backend="${m}" class="${this.requestedBackendMode === m ? "active" : ""}">${lbl}</button>`,
              )
              .join("")}
          </div>
          <small class="joy-backend-note">${escapeHtml(backendLabel)}</small>
        </div>

        <div class="joy-set-group">
          <label>Klavye Eşlemesi (ViGEmBus yokken)</label>
          <div class="joy-seg">
            ${(
              [
                ["racing-arrows", "Oklar (NFS)"],
                ["racing-wasd", "WASD (Yarış)"],
                ["fps", "FPS / Fare"],
              ] as const
            )
              .map(
                ([kp, lbl]) =>
                  `<button data-keyprofile="${kp}" class="${activeKeyProfile === kp ? "active" : ""}">${lbl}</button>`,
              )
              .join("")}
          </div>
          <small class="joy-backend-note">NFS Most Wanted için "Oklar (NFS)", Forza/GTA/ETS2 için "WASD (Yarış)" seçin.</small>
        </div>
      </div>
    `;
  }

  private bindTopBar(): void {
    this.container.querySelector<HTMLButtonElement>("#joy-toggle-bar")!.onclick = () => {
      this.topBarExpanded = !this.topBarExpanded;
      this.container.querySelector("#joy-topbar")?.classList.toggle("expanded", this.topBarExpanded || this.editMode);
    };
    this.container.querySelector<HTMLButtonElement>("#joy-mode-pad")!.onclick = () => {
      this.settingsOpen = false;
      this.switchMode(false);
    };
    this.container.querySelector<HTMLButtonElement>("#joy-mode-wheel")!.onclick = () => {
      this.settingsOpen = false;
      this.switchMode(true);
      // Request iOS orientation permission right inside the click gesture
      if (this.activeProfile.steeringEnabled) {
        void this.gyro.requestPermissionAndStart();
      }
    };
    const calBtn = this.container.querySelector<HTMLButtonElement>("#joy-calibrate");
    if (calBtn) {
      calBtn.onclick = () => {
        this.gyro.calibrate();
        this.haptic(18);
      };
    }
    this.container.querySelector<HTMLButtonElement>("#joy-edit-toggle")!.onclick = () => {
      this.editMode = !this.editMode;
      this.addDrawerOpen = false;
      this.settingsOpen = false;
      this.selectedControlId = null;
      if (this.editMode) this.releaseAllVirtualInputs();
      this.syncGyroWithProfile();
      this.render();
    };
    this.container.querySelector<HTMLButtonElement>("#joy-settings-toggle")!.onclick = () => {
      this.settingsOpen = !this.settingsOpen;
      if (this.settingsOpen) this.addDrawerOpen = false;
      this.render();
    };
    this.container.querySelector<HTMLButtonElement>("#joy-exit")!.onclick = () => {
      this.exit();
    };
  }

  private bindEditBar(selected: JoystickControlDef | null): void {
    const sel = this.container.querySelector<HTMLSelectElement>("#joy-profile-select");
    if (sel) {
      sel.onchange = () => {
        this.store.activeProfileId = sel.value;
        saveJoystickStore(this.store);
        this.selectedControlId = null;
        this.render();
      };
    }
    this.container.querySelector<HTMLButtonElement>("#joy-btn-open-add")!.onclick = () => {
      this.addDrawerOpen = !this.addDrawerOpen;
      this.settingsOpen = false;
      this.render();
    };
    this.container.querySelector<HTMLButtonElement>("#joy-btn-add-all")!.onclick = () => {
      this.mutateActiveProfile((p) => ({ ...p, controls: addAllXboxControls(p.controls) }));
      this.render();
    };
    this.container.querySelector<HTMLButtonElement>("#joy-btn-clear")!.onclick = () => {
      this.mutateActiveProfile((p) => ({ ...p, controls: [] }));
      this.selectedControlId = null;
      this.render();
    };
    this.container.querySelector<HTMLButtonElement>("#joy-btn-new-profile")!.onclick = () => {
      const name = prompt("Yeni profil adı:", `${this.activeProfile.name} Kopya`);
      if (!name) return;
      this.store = createCustomProfile(this.store, name, this.activeProfile);
      saveJoystickStore(this.store);
      this.selectedControlId = null;
      this.render();
    };
    const btnReset = this.container.querySelector<HTMLButtonElement>("#joy-btn-reset-profile");
    if (btnReset) {
      btnReset.onclick = () => {
        const fresh = resetBuiltinProfile(
          this.activeProfile.id,
          this.store.settings.xboxRacingMapping,
        );
        if (!fresh) return;
        this.mutateActiveProfile(() => fresh);
        this.selectedControlId = null;
        this.render();
      };
    }
    const btnDelProf = this.container.querySelector<HTMLButtonElement>("#joy-btn-del-profile");
    if (btnDelProf) {
      btnDelProf.onclick = () => {
        this.store = deleteCustomProfile(this.store, this.activeProfile.id);
        saveJoystickStore(this.store);
        this.selectedControlId = null;
        this.render();
      };
    }

    if (selected) {
      const selBind = this.container.querySelector<HTMLSelectElement>("#joy-sel-bind");
      if (selBind) {
        selBind.onchange = () => {
          const nextKey = selBind.value;
          this.mutateActiveProfile((p) => ({
            ...p,
            controls: p.controls.map((c) =>
              c.id === selected.id ? applyControlXboxBinding(c, nextKey) : c,
            ),
          }));
          this.render();
        };
      }
      this.container.querySelector<HTMLButtonElement>("#joy-size-dec")!.onclick = () => {
        this.mutateActiveProfile((p) => ({
          ...p,
          controls: p.controls.map((c) => (c.id === selected.id ? resizeControl(c, -8) : c)),
        }));
        this.render();
      };
      this.container.querySelector<HTMLButtonElement>("#joy-size-inc")!.onclick = () => {
        this.mutateActiveProfile((p) => ({
          ...p,
          controls: p.controls.map((c) => (c.id === selected.id ? resizeControl(c, 8) : c)),
        }));
        this.render();
      };
      this.container.querySelector<HTMLButtonElement>("#joy-sel-del")!.onclick = () => {
        this.mutateActiveProfile((p) => ({
          ...p,
          controls: removeControlFromList(p.controls, selected.id),
        }));
        this.selectedControlId = null;
        this.render();
      };
    }
  }

  private bindAddDrawer(): void {
    this.container.querySelector<HTMLButtonElement>("#joy-drawer-close")!.onclick = () => {
      this.addDrawerOpen = false;
      this.render();
    };
    this.container.querySelector<HTMLButtonElement>("#joy-drawer-add-all")!.onclick = () => {
      this.mutateActiveProfile((p) => ({ ...p, controls: addAllXboxControls(p.controls) }));
      this.addDrawerOpen = false;
      this.render();
    };
    this.container.querySelectorAll<HTMLButtonElement>("[data-cat]").forEach((btn) => {
      btn.onclick = () => {
        this.addCategory = btn.dataset.cat as AddCategory;
        this.render();
      };
    });
    this.container.querySelectorAll<HTMLButtonElement>("[data-add-idx]").forEach((btn) => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.addIdx);
        const item = CONTROL_CATALOG[idx];
        if (!item) return;
        let addedId = "";
        this.mutateActiveProfile((p) => {
          const res = addControlToList(p.controls, item.template);
          addedId = res.added.id;
          return { ...p, controls: res.controls };
        });
        this.selectedControlId = addedId;
        this.render();
      };
    });
    this.container.querySelectorAll<HTMLButtonElement>("[data-add-keycode]").forEach((btn) => {
      btn.onclick = () => {
        const code = btn.dataset.addKeycode;
        if (!code) return;
        let addedId = "";
        this.mutateActiveProfile((p) => {
          const res = addControlToList(
            p.controls,
            {
              label: formatKeyCodeLabel(code),
              kind: "key",
              keyCode: code,
              x: 50,
              y: 50,
              w: 56,
              h: 46,
              shape: "rect",
              accent: "cyan",
            },
            code,
          );
          addedId = res.added.id;
          return { ...p, controls: res.controls };
        });
        this.selectedControlId = addedId;
        this.render();
      };
    });
  }

  private bindSettingsDrawer(): void {
    this.container.querySelector<HTMLButtonElement>("#joy-settings-close")!.onclick = () => {
      this.settingsOpen = false;
      this.render();
    };
    this.container.querySelectorAll<HTMLButtonElement>("[data-dim]").forEach((btn) => {
      btn.onclick = () => {
        this.store.settings.dimLevel = btn.dataset.dim as OledDimLevel;
        saveJoystickStore(this.store);
        this.render();
      };
    });
    this.container.querySelectorAll<HTMLButtonElement>("[data-respmode]").forEach((btn) => {
      btn.onclick = () => {
        const rm = btn.dataset.respmode as GyroResponseMode;
        this.store.settings.steeringResponseMode = rm;
        this.gyro.updateConfig({ responseMode: rm });
        saveJoystickStore(this.store);
        this.render();
      };
    });
    this.container.querySelector<HTMLInputElement>("#joy-set-maxangle")!.oninput = (e) => {
      this.store.settings.steeringMaxAngle = Number((e.target as HTMLInputElement).value);
      this.gyro.updateConfig({ maxAngleDeg: this.store.settings.steeringMaxAngle });
      saveJoystickStore(this.store);
      const strong = (e.target as HTMLInputElement).previousElementSibling?.querySelector("strong");
      if (strong) strong.textContent = `${this.store.settings.steeringMaxAngle}°`;
    };
    this.container.querySelector<HTMLInputElement>("#joy-set-deadzone")!.oninput = (e) => {
      this.store.settings.steeringDeadzone = Number((e.target as HTMLInputElement).value);
      this.gyro.updateConfig({ deadzoneDeg: this.store.settings.steeringDeadzone });
      saveJoystickStore(this.store);
      const strong = (e.target as HTMLInputElement).previousElementSibling?.querySelector("strong");
      if (strong) strong.textContent = `${this.store.settings.steeringDeadzone}°`;
    };
    this.container.querySelector<HTMLInputElement>("#joy-set-antideadzone")!.oninput = (e) => {
      this.store.settings.steeringAntiDeadzone = Number((e.target as HTMLInputElement).value);
      this.gyro.updateConfig({ antiDeadzone: this.store.settings.steeringAntiDeadzone / 100 });
      saveJoystickStore(this.store);
      const strong = (e.target as HTMLInputElement).previousElementSibling?.querySelector("strong");
      if (strong) strong.textContent = `%${this.store.settings.steeringAntiDeadzone}`;
    };
    this.container.querySelectorAll<HTMLButtonElement>("[data-xboxmap]").forEach((btn) => {
      btn.onclick = () => {
        const xm = btn.dataset.xboxmap as XboxRacingMapping;
        this.store.settings.xboxRacingMapping = xm;
        this.mutateActiveProfile((p) => ({
          ...p,
          controls: applyXboxRacingMapping(p.controls, xm),
        }));
        saveJoystickStore(this.store);
        this.releaseAllVirtualInputs();
        this.render();
      };
    });
    this.container.querySelector<HTMLInputElement>("#joy-set-steering-on")!.onchange = (e) => {
      const checked = (e.target as HTMLInputElement).checked;
      this.mutateActiveProfile((p) => ({ ...p, steeringEnabled: checked }));
      this.syncGyroWithProfile();
      if (checked) void this.gyro.requestPermissionAndStart();
      this.render();
    };
    this.container.querySelector<HTMLInputElement>("#joy-set-invert")!.onchange = (e) => {
      this.store.settings.steeringInvert = (e.target as HTMLInputElement).checked;
      this.gyro.updateConfig({ invert: this.store.settings.steeringInvert });
      saveJoystickStore(this.store);
    };
    this.container.querySelector<HTMLInputElement>("#joy-set-analog-pedals")!.onchange = (e) => {
      this.store.settings.analogPedals = (e.target as HTMLInputElement).checked;
      saveJoystickStore(this.store);
    };
    this.container.querySelector<HTMLInputElement>("#joy-set-haptics")!.onchange = (e) => {
      this.store.settings.haptics = (e.target as HTMLInputElement).checked;
      saveJoystickStore(this.store);
    };
    this.container.querySelectorAll<HTMLButtonElement>("[data-backend]").forEach((btn) => {
      btn.onclick = () => {
        const mode = btn.dataset.backend as "auto" | "vigem" | "keyboard-mouse";
        this.requestedBackendMode = mode;
        this.syncHostGamepadConfig();
        this.render();
      };
    });
    this.container.querySelectorAll<HTMLButtonElement>("[data-keyprofile]").forEach((btn) => {
      btn.onclick = () => {
        const kp = btn.dataset.keyprofile as GamepadKeyProfile;
        if (this.activeProfile.steeringEnabled) {
          if (kp === "racing-arrows" || kp === "racing-wasd") {
            this.store.settings.racingKeyProfile = kp;
          } else {
            this.store.settings.gamepadKeyProfile = kp;
          }
        } else {
          this.store.settings.gamepadKeyProfile = kp;
        }
        saveJoystickStore(this.store);
        this.callbacks.setGamepadMode(this.requestedBackendMode, kp);
        this.render();
      };
    });
  }

  private bindControls(): void {
    const surface = this.container.querySelector<HTMLElement>("#joy-surface");
    if (!surface) return;

    const controls = this.activeProfile.controls;

    surface.querySelectorAll<HTMLElement>(".joy-ctrl").forEach((el) => {
      const def = controls.find((c) => c.id === el.dataset.ctrlId);
      if (!def) return;

      if (this.editMode) {
        this.bindEditDrag(el, def, surface);
        return;
      }

      if (def.kind === "gamepad-stick") {
        this.bindStick(el, def);
      } else if (def.kind === "gamepad-dpad") {
        this.bindDpad(el);
      } else if (def.kind === "steering-wheel") {
        this.bindTouchWheel(el);
      } else if (def.shape === "pedal" && (def.kind === "gamepad-trigger" || def.kind === "gamepad-button")) {
        this.bindPedal(el, def);
      } else {
        this.bindButton(el, def);
      }
    });
  }

  private bindEditDrag(el: HTMLElement, def: JoystickControlDef, surface: HTMLElement): void {
    const delBadge = el.querySelector<HTMLElement>(".joy-del-badge");
    if (delBadge) {
      delBadge.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.mutateActiveProfile((p) => ({
          ...p,
          controls: removeControlFromList(p.controls, def.id),
        }));
        if (this.selectedControlId === def.id) this.selectedControlId = null;
        this.render();
      });
    }

    el.addEventListener("pointerdown", (e) => {
      if ((e.target as HTMLElement).closest(".joy-del-badge")) return;
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);

      const wasSelected = this.selectedControlId === def.id;
      this.selectedControlId = def.id;
      surface.querySelectorAll(".joy-ctrl.selected").forEach((n) => n.classList.remove("selected"));
      el.classList.add("selected");

      let moved = false;
      const startX = e.clientX;
      const startY = e.clientY;
      const rect = surface.getBoundingClientRect();

      const onMove = (me: PointerEvent) => {
        if (Math.hypot(me.clientX - startX, me.clientY - startY) > 4) moved = true;
        if (!moved) return;
        const pos = clampPosition(
          ((me.clientX - rect.left) / Math.max(1, rect.width)) * 100,
          ((me.clientY - rect.top) / Math.max(1, rect.height)) * 100,
        );
        def.x = pos.x;
        def.y = pos.y;
        el.style.left = `${pos.x}%`;
        el.style.top = `${pos.y}%`;
      };

      const onUp = () => {
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointercancel", onUp);
        saveJoystickStore(this.store);
        if (!wasSelected) this.render();
      };

      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerup", onUp);
      el.addEventListener("pointercancel", onUp);
    });
  }

  private bindButton(el: HTMLElement, def: JoystickControlDef): void {
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      el.classList.add("pressed");
      this.haptic(10);

      if (def.kind === "gamepad-button" && def.buttonMask) {
        this.heldButtonPointers.set(e.pointerId, { controlId: def.id, mask: def.buttonMask });
        this.flushGamepadState(true);
      } else if (def.kind === "gamepad-trigger" && def.trigger) {
        this.heldTriggerValues.set(e.pointerId, { controlId: def.id, side: def.trigger, value: 255 });
        this.flushGamepadState(true);
      } else if (def.kind === "key" && def.keyCode) {
        this.heldKeyPointers.set(e.pointerId, { controlId: def.id, code: def.keyCode });
        this.callbacks.sendInput({ type: "key", code: def.keyCode, down: true }, true);
      } else if (def.kind === "mouse" && def.mouseButton !== undefined) {
        this.heldMousePointers.set(e.pointerId, { controlId: def.id, button: def.mouseButton });
        this.callbacks.sendInput(
          { type: "mouse-button", button: def.mouseButton, down: true, x: 0, y: 0, relative: true },
          true,
        );
      }
    });

    const release = (e: PointerEvent) => {
      e.preventDefault();
      const btnEntry = this.heldButtonPointers.get(e.pointerId);
      if (btnEntry) {
        this.heldButtonPointers.delete(e.pointerId);
        this.flushGamepadState(true);
      }
      const trigEntry = this.heldTriggerValues.get(e.pointerId);
      if (trigEntry) {
        this.heldTriggerValues.delete(e.pointerId);
        this.flushGamepadState(true);
      }
      const keyEntry = this.heldKeyPointers.get(e.pointerId);
      if (keyEntry) {
        this.heldKeyPointers.delete(e.pointerId);
        this.callbacks.sendInput({ type: "key", code: keyEntry.code, down: false }, true);
      }
      const mouseEntry = this.heldMousePointers.get(e.pointerId);
      if (mouseEntry) {
        this.heldMousePointers.delete(e.pointerId);
        this.callbacks.sendInput(
          { type: "mouse-button", button: mouseEntry.button as 0 | 1 | 2 | 3 | 4, down: false, x: 0, y: 0, relative: true },
          true,
        );
      }

      // Only remove pressed glow if no other pointer holds the same control
      const stillHeld =
        [...this.heldButtonPointers.values()].some((v) => v.controlId === def.id) ||
        [...this.heldTriggerValues.values()].some((v) => v.controlId === def.id) ||
        [...this.heldKeyPointers.values()].some((v) => v.controlId === def.id) ||
        [...this.heldMousePointers.values()].some((v) => v.controlId === def.id);
      if (!stillHeld) el.classList.remove("pressed");
    };

    el.addEventListener("pointerup", release);
    el.addEventListener("pointercancel", release);
  }

  private bindPedal(el: HTMLElement, def: JoystickControlDef): void {
    const fillEl = el.querySelector<HTMLElement>(".joy-pedal-fill");
    const pctEl = el.querySelector<HTMLElement>(".joy-pedal-pct");
    let activePointerId: number | null = null;

    if (def.kind === "gamepad-button" && def.buttonMask) {
      const mask = def.buttonMask;
      el.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.setPointerCapture(e.pointerId);
        activePointerId = e.pointerId;
        this.heldButtonPointers.set(e.pointerId, { controlId: def.id, mask });
        this.flushGamepadState(true);
        el.classList.add("pressed");
        if (fillEl) fillEl.style.height = "100%";
        if (pctEl) pctEl.textContent = "100%";
        this.haptic(10);
      });

      const releaseBtn = (e: PointerEvent) => {
        if (e.pointerId !== activePointerId) return;
        e.preventDefault();
        this.heldButtonPointers.delete(e.pointerId);
        activePointerId = null;
        this.flushGamepadState(true);
        el.classList.remove("pressed");
        if (fillEl) fillEl.style.height = "0%";
        if (pctEl) pctEl.textContent = "—";
      };

      el.addEventListener("pointerup", releaseBtn);
      el.addEventListener("pointercancel", releaseBtn);
      return;
    }

    const side = def.trigger ?? "rt";

    const updatePedal = (clientY: number, reliable: boolean) => {
      let ratio = 1;
      if (this.store.settings.analogPedals) {
        const rect = el.getBoundingClientRect();
        // Bottom = 15% minimum gentle press, top = 100% full throttle
        const raw = 1 - (clientY - rect.top) / Math.max(1, rect.height);
        ratio = Math.max(0.15, Math.min(1, raw));
      }
      const value = Math.round(ratio * 255);
      if (activePointerId !== null) {
        this.heldTriggerValues.set(activePointerId, { controlId: def.id, side, value });
      }
      // Flush network packet BEFORE DOM style writes for minimum input latency.
      this.flushGamepadState(reliable);
      if (fillEl) fillEl.style.height = `${Math.round(ratio * 100)}%`;
      if (pctEl) pctEl.textContent = `${Math.round(ratio * 100)}%`;
    };

    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      activePointerId = e.pointerId;
      updatePedal(e.clientY, true);
      el.classList.add("pressed");
      this.haptic(10);
    });

    el.addEventListener("pointermove", (e) => {
      if (e.pointerId !== activePointerId) return;
      e.preventDefault();
      updatePedal(e.clientY, false);
    });

    const release = (e: PointerEvent) => {
      if (e.pointerId !== activePointerId) return;
      e.preventDefault();
      this.heldTriggerValues.delete(e.pointerId);
      activePointerId = null;
      this.flushGamepadState(true);
      el.classList.remove("pressed");
      if (fillEl) fillEl.style.height = "0%";
      if (pctEl) pctEl.textContent = "0%";
    };

    el.addEventListener("pointerup", release);
    el.addEventListener("pointercancel", release);
  }

  private bindStick(el: HTMLElement, def: JoystickControlDef): void {
    const knob = el.querySelector<HTMLElement>(".joy-stick-knob");
    const side = def.stick ?? "left";
    let pointerId: number | null = null;
    let origin = { x: 0, y: 0 };
    let maxR = 44;

    const updateStick = (clientX: number, clientY: number) => {
      const dx = clientX - origin.x;
      const dy = clientY - origin.y;
      const dist = Math.hypot(dx, dy);
      const clampedX = dist > maxR ? (dx / dist) * maxR : dx;
      const clampedY = dist > maxR ? (dy / dist) * maxR : dy;
      const normX = Math.max(-1, Math.min(1, clampedX / maxR));
      const normY = Math.max(-1, Math.min(1, clampedY / maxR));
      const next: StickState = {
        x: Math.round(normX * 32767),
        y: Math.round(normY * 32767),
      };
      if (side === "left") this.leftStick = next;
      else this.rightStick = next;
      this.flushGamepadState(false);
      if (knob) {
        knob.style.transform = `translate(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px)`;
      }
    };

    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      pointerId = e.pointerId;
      const rect = el.getBoundingClientRect();
      origin = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      maxR = Math.max(24, rect.width * 0.36);
      el.classList.add("pressed");
      if (side === "left") this.leftStickActive = true;
      updateStick(e.clientX, e.clientY);
    });

    el.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pointerId) return;
      e.preventDefault();
      updateStick(e.clientX, e.clientY);
    });

    const release = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      e.preventDefault();
      pointerId = null;
      el.classList.remove("pressed");
      if (knob) knob.style.transform = "translate(0px, 0px)";
      if (side === "left") {
        this.leftStickActive = false;
        this.leftStick = { x: 0, y: 0 };
      } else {
        this.rightStick = { x: 0, y: 0 };
      }
      this.flushGamepadState(true);
    };

    el.addEventListener("pointerup", release);
    el.addEventListener("pointercancel", release);
  }

  private bindDpad(el: HTMLElement): void {
    let pointerId: number | null = null;
    const armUp = el.querySelector<HTMLElement>(".joy-dpad-arm.up");
    const armDown = el.querySelector<HTMLElement>(".joy-dpad-arm.down");
    const armLeft = el.querySelector<HTMLElement>(".joy-dpad-arm.left");
    const armRight = el.querySelector<HTMLElement>(".joy-dpad-arm.right");

    const computeMask = (clientX: number, clientY: number): number => {
      const rect = el.getBoundingClientRect();
      const nx = (clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
      const ny = (clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
      let mask = 0;
      if (ny < -0.22) mask |= GamepadButtonMask.DpadUp;
      if (ny > 0.22) mask |= GamepadButtonMask.DpadDown;
      if (nx < -0.22) mask |= GamepadButtonMask.DpadLeft;
      if (nx > 0.22) mask |= GamepadButtonMask.DpadRight;
      return mask;
    };

    const applyMask = (mask: number, reliable: boolean) => {
      if (pointerId !== null) this.heldDpadMasks.set(pointerId, mask);
      el.classList.toggle("pressed", mask !== 0);
      armUp?.classList.toggle("lit", Boolean(mask & GamepadButtonMask.DpadUp));
      armDown?.classList.toggle("lit", Boolean(mask & GamepadButtonMask.DpadDown));
      armLeft?.classList.toggle("lit", Boolean(mask & GamepadButtonMask.DpadLeft));
      armRight?.classList.toggle("lit", Boolean(mask & GamepadButtonMask.DpadRight));
      this.flushGamepadState(reliable);
    };

    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      pointerId = e.pointerId;
      this.haptic(8);
      applyMask(computeMask(e.clientX, e.clientY), true);
    });

    el.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pointerId) return;
      e.preventDefault();
      applyMask(computeMask(e.clientX, e.clientY), false);
    });

    const release = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      e.preventDefault();
      this.heldDpadMasks.delete(e.pointerId);
      pointerId = null;
      applyMask(0, true);
    };

    el.addEventListener("pointerup", release);
    el.addEventListener("pointercancel", release);
  }

  private bindTouchWheel(el: HTMLElement): void {
    let pointerId: number | null = null;

    const updateTouchSteering = (clientX: number) => {
      const rect = el.getBoundingClientRect();
      const nx = (clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
      this.touchSteeringNorm = Math.max(-1, Math.min(1, nx));
      this.flushGamepadState(false);
      this.scheduleWheelVisual();
    };

    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      pointerId = e.pointerId;
      this.touchSteeringActive = true;
      updateTouchSteering(e.clientX);
    });

    el.addEventListener("pointermove", (e) => {
      if (e.pointerId !== pointerId) return;
      e.preventDefault();
      updateTouchSteering(e.clientX);
    });

    const release = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      e.preventDefault();
      pointerId = null;
      this.touchSteeringActive = false;
      this.touchSteeringNorm = 0;
      this.updateWheelVisual();
      this.flushGamepadState(true);
    };

    el.addEventListener("pointerup", release);
    el.addEventListener("pointercancel", release);
  }
}
