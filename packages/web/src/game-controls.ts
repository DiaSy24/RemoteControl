/**
 * Customizable Mobile Game Overlay:
 * - Left virtual WASD analog stick
 * - Action buttons (Fire/LMB, Aim/RMB, Space, Shift, Ctrl, E, R, F, Esc, Tab)
 * - Preset switcher (FPS / Aksiyon) + Drag-to-reposition edit mode saved to localStorage.
 */

import { MouseButtonCode, type InputEvent } from "@remotecontrol/shared";

interface GameButtonDef {
  id: string;
  label: string;
  kind: "key" | "mouse";
  code?: string;
  mouseButton?: MouseButtonCode;
  /** Percentage coordinates (0..100) */
  x: number;
  y: number;
  size: number;
}

const DEFAULT_FPS_LAYOUT: GameButtonDef[] = [
  { id: "fire", label: "ATEŞ", kind: "mouse", mouseButton: MouseButtonCode.Left, x: 88, y: 61, size: 68 },
  { id: "aim", label: "NİŞAN", kind: "mouse", mouseButton: MouseButtonCode.Right, x: 69, y: 58, size: 58 },
  { id: "jump", label: "ZIPLA", kind: "key", code: "Space", x: 88, y: 40, size: 56 },
  { id: "sprint", label: "KOŞ", kind: "key", code: "ShiftLeft", x: 14, y: 39, size: 50 },
  { id: "crouch", label: "EĞİL", kind: "key", code: "ControlLeft", x: 79, y: 77, size: 50 },
  { id: "reload", label: "R", kind: "key", code: "KeyR", x: 61, y: 74, size: 46 },
  { id: "use", label: "E", kind: "key", code: "KeyE", x: 65, y: 38, size: 46 },
  { id: "esc", label: "ESC", kind: "key", code: "Escape", x: 90, y: 14, size: 42 },
];

const STORAGE_KEY = "rc:game-layout-v1";

export class MobileGameOverlay {
  private visible = false;
  private editMode = false;
  private layout: GameButtonDef[] = this.loadLayout();
  private heldStickKeys = new Set<string>();
  private stickTouchId: number | null = null;
  private stickOrigin = { x: 0, y: 0 };

  constructor(
    private readonly container: HTMLElement,
    private readonly send: (ev: InputEvent, reliable?: boolean) => void,
  ) {}

  get isVisible(): boolean {
    return this.visible;
  }

  toggle(): boolean {
    this.visible = !this.visible;
    this.render();
    return this.visible;
  }

  setEditMode(on: boolean): void {
    this.editMode = on;
    this.render();
  }

  resetLayout(): void {
    this.layout = DEFAULT_FPS_LAYOUT.map((b) => ({ ...b }));
    this.saveLayout();
    this.render();
  }

  private loadLayout(): GameButtonDef[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as GameButtonDef[];
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return DEFAULT_FPS_LAYOUT.map((b) => ({ ...b }));
  }

  private saveLayout(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.layout));
    } catch {}
  }

  private setStickKey(code: string, down: boolean): void {
    if (this.heldStickKeys.has(code) === down) return;
    if (down) this.heldStickKeys.add(code);
    else this.heldStickKeys.delete(code);
    this.send({ type: "key", code, down }, true);
  }

  private releaseStick(): void {
    for (const code of [...this.heldStickKeys]) {
      this.setStickKey(code, false);
    }
  }

  render(): void {
    this.container.classList.toggle("hidden", !this.visible);
    if (!this.visible) {
      this.releaseStick();
      this.container.innerHTML = "";
      return;
    }

    this.container.innerHTML = `
      <div class="game-stick" id="rc-stick">
        <div class="game-stick-knob" id="rc-stick-knob">WASD</div>
      </div>
      ${this.layout
        .map(
          (b) => `
        <button class="game-btn ${this.editMode ? "editing" : ""}" data-btn-id="${b.id}"
          style="left:${b.x}%;top:${b.y}%;width:${b.size}px;height:${b.size}px">
          ${b.label}
        </button>`,
        )
        .join("")}
      ${
        this.editMode
          ? `<div class="game-edit-banner">
              Düzenleme Modu: Tuşları sürükleyin
              <button id="rc-game-reset">Sıfırla</button>
              <button id="rc-game-done">Bitti</button>
            </div>`
          : ""
      }
    `;

    this.bindStick();
    this.bindButtons();

    const btnReset = this.container.querySelector<HTMLButtonElement>("#rc-game-reset");
    if (btnReset) btnReset.onclick = () => this.resetLayout();
    const btnDone = this.container.querySelector<HTMLButtonElement>("#rc-game-done");
    if (btnDone) btnDone.onclick = () => this.setEditMode(false);
  }

  private bindStick(): void {
    const stick = this.container.querySelector<HTMLElement>("#rc-stick");
    const knob = this.container.querySelector<HTMLElement>("#rc-stick-knob");
    if (!stick || !knob) return;

    const updateStick = (clientX: number, clientY: number) => {
      const dx = clientX - this.stickOrigin.x;
      const dy = clientY - this.stickOrigin.y;
      const maxR = 46;
      const dist = Math.hypot(dx, dy);
      const clampedX = dist > maxR ? (dx / dist) * maxR : dx;
      const clampedY = dist > maxR ? (dy / dist) * maxR : dy;
      knob.style.transform = `translate(${clampedX}px, ${clampedY}px)`;

      this.setStickKey("KeyW", clampedY < -14);
      this.setStickKey("KeyS", clampedY > 14);
      this.setStickKey("KeyA", clampedX < -14);
      this.setStickKey("KeyD", clampedX > 14);
    };

    stick.addEventListener("pointerdown", (e) => {
      if (this.editMode) return;
      e.preventDefault();
      e.stopPropagation();
      stick.setPointerCapture(e.pointerId);
      this.stickTouchId = e.pointerId;
      const r = stick.getBoundingClientRect();
      this.stickOrigin = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      updateStick(e.clientX, e.clientY);
    });

    stick.addEventListener("pointermove", (e) => {
      if (e.pointerId !== this.stickTouchId) return;
      e.preventDefault();
      updateStick(e.clientX, e.clientY);
    });

    const endStick = (e: PointerEvent) => {
      if (e.pointerId !== this.stickTouchId) return;
      this.stickTouchId = null;
      knob.style.transform = "translate(0px, 0px)";
      this.releaseStick();
    };
    stick.addEventListener("pointerup", endStick);
    stick.addEventListener("pointercancel", endStick);
  }

  private bindButtons(): void {
    this.container.querySelectorAll<HTMLButtonElement>(".game-btn").forEach((el) => {
      const def = this.layout.find((b) => b.id === el.dataset.btnId);
      if (!def) return;

      el.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.setPointerCapture(e.pointerId);

        if (this.editMode) {
          const onMove = (me: PointerEvent) => {
            const rect = this.container.getBoundingClientRect();
            def.x = Math.min(96, Math.max(4, ((me.clientX - rect.left) / rect.width) * 100));
            def.y = Math.min(92, Math.max(8, ((me.clientY - rect.top) / rect.height) * 100));
            el.style.left = `${def.x}%`;
            el.style.top = `${def.y}%`;
          };
          const onUp = () => {
            el.removeEventListener("pointermove", onMove);
            el.removeEventListener("pointerup", onUp);
            this.saveLayout();
          };
          el.addEventListener("pointermove", onMove);
          el.addEventListener("pointerup", onUp);
          return;
        }

        el.classList.add("pressed");
        if (def.kind === "key" && def.code) {
          this.send({ type: "key", code: def.code, down: true }, true);
        } else if (def.kind === "mouse" && def.mouseButton !== undefined) {
          this.send(
            { type: "mouse-button", button: def.mouseButton, down: true, x: 0, y: 0, relative: true },
            true,
          );
        }
      });

      const release = (e: PointerEvent) => {
        if (this.editMode) return;
        e.preventDefault();
        el.classList.remove("pressed");
        if (def.kind === "key" && def.code) {
          this.send({ type: "key", code: def.code, down: false }, true);
        } else if (def.kind === "mouse" && def.mouseButton !== undefined) {
          this.send(
            { type: "mouse-button", button: def.mouseButton, down: false, x: 0, y: 0, relative: true },
            true,
          );
        }
      };
      el.addEventListener("pointerup", release);
      el.addEventListener("pointercancel", release);
    });
  }
}
