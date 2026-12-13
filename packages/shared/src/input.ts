// Compact binary encoding for remote input over WebRTC data channels.
//
// Frame layouts (little-endian):
//   MouseMove         (0): [type:1][x:f32][y:f32]                                         = 9 bytes
//   MouseButton       (1): [type:1][button:u8][flags:u8][x:f32][y:f32]                    = 11 bytes
//                          flags bit 0 = down, bit 1 = relative (skip absolute move)
//   Wheel             (2): [type:1][deltaX:f32][deltaY:f32]                               = 9 bytes
//   Key               (3): [type:1][keyIndex:u16][down:u8]                                = 4 bytes
//   Text              (4): [type:1][byteLen:u16][utf8...]                                 = 3+N bytes
//   MouseMoveRelative (5): [type:1][dx:i16][dy:i16]                                       = 5 bytes
//   GamepadState      (6): [type:1][pad:u8][buttons:u16][lx:i16][ly:i16][rx:i16][ry:i16][lt:u8][rt:u8] = 14 bytes

import { indexToKeyCode, keyCodeToIndex } from "./keymap.ts";

export const InputFrameType = {
  MouseMove: 0,
  MouseButton: 1,
  Wheel: 2,
  Key: 3,
  Text: 4,
  MouseMoveRelative: 5,
  GamepadState: 6,
} as const;
export type InputFrameType = (typeof InputFrameType)[keyof typeof InputFrameType];

export const MouseButtonCode = {
  Left: 0,
  Right: 1,
  Middle: 2,
  X1: 3,
  X2: 4,
} as const;
export type MouseButtonCode = (typeof MouseButtonCode)[keyof typeof MouseButtonCode];

/** Standard XInput button bitmask for GamepadState.buttons (uint16). */
export const GamepadButtonMask = {
  A: 1 << 0,
  B: 1 << 1,
  X: 1 << 2,
  Y: 1 << 3,
  LB: 1 << 4,
  RB: 1 << 5,
  Back: 1 << 6,
  Start: 1 << 7,
  LStick: 1 << 8,
  RStick: 1 << 9,
  DpadUp: 1 << 10,
  DpadDown: 1 << 11,
  DpadLeft: 1 << 12,
  DpadRight: 1 << 13,
  Guide: 1 << 14,
} as const;
export type GamepadButtonMask = (typeof GamepadButtonMask)[keyof typeof GamepadButtonMask];

export type InputEvent =
  | { type: "mouse-move"; x: number; y: number }
  | {
      type: "mouse-button";
      button: MouseButtonCode;
      down: boolean;
      x: number;
      y: number;
      /** True when sent in Pointer Lock / FPS relative mode (host does not warp cursor). */
      relative?: boolean;
    }
  | { type: "wheel"; deltaX: number; deltaY: number }
  | { type: "key"; code: string; down: boolean }
  | { type: "text"; text: string }
  | { type: "mouse-move-relative"; dx: number; dy: number }
  | {
      type: "gamepad";
      padIndex: number;
      buttons: number;
      /** Signed 16-bit axes (-32768..32767) */
      lx: number;
      ly: number;
      rx: number;
      ry: number;
      /** Unsigned 8-bit triggers (0..255) */
      lt: number;
      rt: number;
    };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function clampInt16(v: number): number {
  const n = Math.round(v);
  if (n > 32767) return 32767;
  if (n < -32768) return -32768;
  return n;
}

function clampUint8(v: number): number {
  const n = Math.round(v);
  if (n > 255) return 255;
  if (n < 0) return 0;
  return n;
}

export function encodeInput(event: InputEvent): Uint8Array | null {
  switch (event.type) {
    case "mouse-move": {
      const buf = new ArrayBuffer(9);
      const view = new DataView(buf);
      view.setUint8(0, InputFrameType.MouseMove);
      view.setFloat32(1, event.x, true);
      view.setFloat32(5, event.y, true);
      return new Uint8Array(buf);
    }
    case "mouse-button": {
      const buf = new ArrayBuffer(11);
      const view = new DataView(buf);
      const flags = (event.down ? 1 : 0) | (event.relative ? 2 : 0);
      view.setUint8(0, InputFrameType.MouseButton);
      view.setUint8(1, event.button);
      view.setUint8(2, flags);
      view.setFloat32(3, event.x, true);
      view.setFloat32(7, event.y, true);
      return new Uint8Array(buf);
    }
    case "wheel": {
      const buf = new ArrayBuffer(9);
      const view = new DataView(buf);
      view.setUint8(0, InputFrameType.Wheel);
      view.setFloat32(1, event.deltaX, true);
      view.setFloat32(5, event.deltaY, true);
      return new Uint8Array(buf);
    }
    case "key": {
      const idx = keyCodeToIndex(event.code);
      if (idx === undefined) return null;
      const buf = new ArrayBuffer(4);
      const view = new DataView(buf);
      view.setUint8(0, InputFrameType.Key);
      view.setUint16(1, idx, true);
      view.setUint8(3, event.down ? 1 : 0);
      return new Uint8Array(buf);
    }
    case "text": {
      const bytes = encoder.encode(event.text);
      if (bytes.length === 0 || bytes.length > 0xffff) return null;
      const buf = new Uint8Array(3 + bytes.length);
      const view = new DataView(buf.buffer);
      view.setUint8(0, InputFrameType.Text);
      view.setUint16(1, bytes.length, true);
      buf.set(bytes, 3);
      return buf;
    }
    case "mouse-move-relative": {
      const buf = new ArrayBuffer(5);
      const view = new DataView(buf);
      view.setUint8(0, InputFrameType.MouseMoveRelative);
      view.setInt16(1, clampInt16(event.dx), true);
      view.setInt16(3, clampInt16(event.dy), true);
      return new Uint8Array(buf);
    }
    case "gamepad": {
      const buf = new ArrayBuffer(14);
      const view = new DataView(buf);
      view.setUint8(0, InputFrameType.GamepadState);
      view.setUint8(1, clampUint8(event.padIndex));
      view.setUint16(2, event.buttons & 0xffff, true);
      view.setInt16(4, clampInt16(event.lx), true);
      view.setInt16(6, clampInt16(event.ly), true);
      view.setInt16(8, clampInt16(event.rx), true);
      view.setInt16(10, clampInt16(event.ry), true);
      view.setUint8(12, clampUint8(event.lt));
      view.setUint8(13, clampUint8(event.rt));
      return new Uint8Array(buf);
    }
  }
}

export function decodeInput(data: ArrayBuffer | Uint8Array): InputEvent | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < 1) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = view.getUint8(0) as InputFrameType;

  switch (type) {
    case InputFrameType.MouseMove: {
      if (bytes.byteLength < 9) return null;
      return {
        type: "mouse-move",
        x: view.getFloat32(1, true),
        y: view.getFloat32(5, true),
      };
    }
    case InputFrameType.MouseButton: {
      if (bytes.byteLength < 11) return null;
      const flags = view.getUint8(2);
      return {
        type: "mouse-button",
        button: view.getUint8(1) as MouseButtonCode,
        down: (flags & 1) !== 0,
        relative: (flags & 2) !== 0,
        x: view.getFloat32(3, true),
        y: view.getFloat32(7, true),
      };
    }
    case InputFrameType.Wheel: {
      if (bytes.byteLength < 9) return null;
      return {
        type: "wheel",
        deltaX: view.getFloat32(1, true),
        deltaY: view.getFloat32(5, true),
      };
    }
    case InputFrameType.Key: {
      if (bytes.byteLength < 4) return null;
      const code = indexToKeyCode(view.getUint16(1, true));
      if (!code) return null;
      return { type: "key", code, down: view.getUint8(3) !== 0 };
    }
    case InputFrameType.Text: {
      if (bytes.byteLength < 3) return null;
      const len = view.getUint16(1, true);
      if (bytes.byteLength < 3 + len) return null;
      return { type: "text", text: decoder.decode(bytes.subarray(3, 3 + len)) };
    }
    case InputFrameType.MouseMoveRelative: {
      if (bytes.byteLength < 5) return null;
      return {
        type: "mouse-move-relative",
        dx: view.getInt16(1, true),
        dy: view.getInt16(3, true),
      };
    }
    case InputFrameType.GamepadState: {
      if (bytes.byteLength < 14) return null;
      return {
        type: "gamepad",
        padIndex: view.getUint8(1),
        buttons: view.getUint16(2, true),
        lx: view.getInt16(4, true),
        ly: view.getInt16(6, true),
        rx: view.getInt16(8, true),
        ry: view.getInt16(10, true),
        lt: view.getUint8(12),
        rt: view.getUint8(13),
      };
    }
    default:
      return null;
  }
}
