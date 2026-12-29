import {
  MouseButtonCode,
  SCANCODES,
  type InputEvent,
} from "@remotecontrol/shared";
import { getActiveScreenPhysicalBounds } from "./displays.js";
import {
  sendKeyScan,
  sendMouseButton,
  sendMouseMoveAbsolute,
  sendMouseMoveRelative,
  sendMouseWheel,
  sendUnicodeText,
  type Win32MouseButton,
} from "./win32.js";

function mapButton(code: MouseButtonCode): Win32MouseButton {
  switch (code) {
    case MouseButtonCode.Left:
      return "left";
    case MouseButtonCode.Right:
      return "right";
    case MouseButtonCode.Middle:
      return "middle";
    case MouseButtonCode.X1:
      return "x1";
    case MouseButtonCode.X2:
      return "x2";
    default:
      return "left";
  }
}

export class InputInjector {
  private heldKeys = new Set<string>();
  private heldButtons = new Set<Win32MouseButton>();
  /** Sub-pixel accumulators so slow relative camera turns are never lost to truncation. */
  private relRemX = 0;
  private relRemY = 0;

  constructor(private readonly getActiveScreenId: () => string) {}

  inject(event: InputEvent): void {
    switch (event.type) {
      case "mouse-move": {
        const bounds = getActiveScreenPhysicalBounds(this.getActiveScreenId());
        const cx = Math.min(1, Math.max(0, event.x));
        const cy = Math.min(1, Math.max(0, event.y));
        const absX = bounds.x + cx * (bounds.width - 1);
        const absY = bounds.y + cy * (bounds.height - 1);
        sendMouseMoveAbsolute(absX, absY);
        break;
      }
      case "mouse-move-relative": {
        if (!Number.isFinite(event.dx) || !Number.isFinite(event.dy)) break;
        this.relRemX += event.dx;
        this.relRemY += event.dy;
        const mx = Math.trunc(this.relRemX);
        const my = Math.trunc(this.relRemY);
        this.relRemX -= mx;
        this.relRemY -= my;
        if (mx !== 0 || my !== 0) sendMouseMoveRelative(mx, my);
        break;
      }
      case "mouse-button": {
        if (!event.relative) {
          const bounds = getActiveScreenPhysicalBounds(this.getActiveScreenId());
          const cx = Math.min(1, Math.max(0, event.x));
          const cy = Math.min(1, Math.max(0, event.y));
          sendMouseMoveAbsolute(
            bounds.x + cx * (bounds.width - 1),
            bounds.y + cy * (bounds.height - 1),
          );
        }
        const btn = mapButton(event.button);
        if (event.down) this.heldButtons.add(btn);
        else this.heldButtons.delete(btn);
        sendMouseButton(btn, event.down);
        break;
      }
      case "wheel": {
        sendMouseWheel(event.deltaX, event.deltaY);
        break;
      }
      case "key": {
        const entry = SCANCODES[event.code];
        if (!entry) return;
        if (event.down) this.heldKeys.add(event.code);
        else this.heldKeys.delete(event.code);
        sendKeyScan(entry.scan, entry.extended, event.down);
        break;
      }
      case "text": {
        if (event.text.length > 0) sendUnicodeText(event.text);
        break;
      }
      case "gamepad": {
        // Handled by GamepadInjector.
        break;
      }
    }
  }

  /** Releases every tracked key/button (called when client disconnects). */
  releaseAll(): void {
    for (const btn of this.heldButtons) {
      sendMouseButton(btn, false);
    }
    this.heldButtons.clear();

    for (const code of this.heldKeys) {
      const entry = SCANCODES[code];
      if (entry) sendKeyScan(entry.scan, entry.extended, false);
    }
    this.heldKeys.clear();
    this.relRemX = 0;
    this.relRemY = 0;
  }

  /** Releases tracked keys plus all common modifiers in case OS state drifted. */
  forceReleaseAll(): void {
    this.releaseAll();
    const modifiers = [
      "ShiftLeft",
      "ShiftRight",
      "ControlLeft",
      "ControlRight",
      "AltLeft",
      "AltRight",
      "MetaLeft",
      "MetaRight",
    ];
    for (const code of modifiers) {
      const entry = SCANCODES[code];
      if (entry) sendKeyScan(entry.scan, entry.extended, false);
    }
    for (const btn of ["left", "right", "middle", "x1", "x2"] as const) {
      sendMouseButton(btn, false);
    }
  }
}
