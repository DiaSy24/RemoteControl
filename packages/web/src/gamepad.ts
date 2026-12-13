import { GamepadButtonMask, type InputEvent } from "@remotecontrol/shared";

export class WebGamepadPoller {
  private rafId = 0;
  private lastSig = "";
  private connectedName: string | null = null;

  constructor(
    private readonly send: (ev: InputEvent, reliable?: boolean) => void,
    private readonly isReady: () => boolean,
    private readonly onStatusChange: (name: string | null) => void,
  ) {}

  start(): void {
    if (this.rafId) return;
    const loop = () => {
      const pads = navigator.getGamepads?.() ?? [];
      const active = pads.find((p) => p && p.connected) ?? null;
      const name = active ? active.id : null;
      if (name !== this.connectedName) {
        this.connectedName = name;
        this.onStatusChange(name);
      }

      if (active && this.isReady()) {
        const b = active.buttons;
        let buttons = 0;
        if (b[0]?.pressed) buttons |= GamepadButtonMask.A;
        if (b[1]?.pressed) buttons |= GamepadButtonMask.B;
        if (b[2]?.pressed) buttons |= GamepadButtonMask.X;
        if (b[3]?.pressed) buttons |= GamepadButtonMask.Y;
        if (b[4]?.pressed) buttons |= GamepadButtonMask.LB;
        if (b[5]?.pressed) buttons |= GamepadButtonMask.RB;
        if (b[8]?.pressed) buttons |= GamepadButtonMask.Back;
        if (b[9]?.pressed) buttons |= GamepadButtonMask.Start;
        if (b[10]?.pressed) buttons |= GamepadButtonMask.LStick;
        if (b[11]?.pressed) buttons |= GamepadButtonMask.RStick;
        if (b[12]?.pressed) buttons |= GamepadButtonMask.DpadUp;
        if (b[13]?.pressed) buttons |= GamepadButtonMask.DpadDown;
        if (b[14]?.pressed) buttons |= GamepadButtonMask.DpadLeft;
        if (b[15]?.pressed) buttons |= GamepadButtonMask.DpadRight;
        if (b[16]?.pressed) buttons |= GamepadButtonMask.Guide;

        const lx = Math.round((active.axes[0] ?? 0) * 32767);
        const ly = Math.round((active.axes[1] ?? 0) * 32767);
        const rx = Math.round((active.axes[2] ?? 0) * 32767);
        const ry = Math.round((active.axes[3] ?? 0) * 32767);
        const lt = Math.round((b[6]?.value ?? 0) * 255);
        const rt = Math.round((b[7]?.value ?? 0) * 255);

        const sig = `${buttons}:${lx}:${ly}:${rx}:${ry}:${lt}:${rt}`;
        if (sig !== this.lastSig) {
          this.lastSig = sig;
          this.send(
            { type: "gamepad", padIndex: active.index, buttons, lx, ly, rx, ry, lt, rt },
            false,
          );
        }
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }
}
