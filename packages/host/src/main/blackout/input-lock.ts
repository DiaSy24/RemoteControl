import koffi from "koffi";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import {
  MODE_LOCKED,
  MODE_PIN,
  SLOT_HEARTBEAT,
  SLOT_MODE,
  type InputLockEvent,
  type InputLockHotkey,
  type InputLockWorkerData,
} from "./input-lock-protocol.js";

const user32 = koffi.load("user32.dll");
const PostThreadMessageW = user32.func(
  "int __stdcall PostThreadMessageW(uint32_t idThread, uint32_t Msg, uintptr_t wParam, intptr_t lParam)",
);
const WM_QUIT = 0x0012;

function workerPath(): string {
  const path = fileURLToPath(new URL("./input-lock-worker.mjs", import.meta.url));
  return path.replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
}

export class InputLock {
  private worker?: Worker;
  private threadId = 0;
  private shared = new Int32Array(new SharedArrayBuffer(8));
  private beat?: ReturnType<typeof setInterval>;

  constructor(private readonly onEvent: (event: InputLockEvent) => void) {}

  get running(): boolean {
    return Boolean(this.worker);
  }

  start(hotkey: InputLockHotkey): Promise<{ ok: boolean; error?: string }> {
    this.stop();
    this.heartbeat();
    Atomics.store(this.shared, SLOT_MODE, MODE_LOCKED);
    this.beat = setInterval(() => this.heartbeat(), 1000);
    const workerData: InputLockWorkerData = {
      shared: this.shared.buffer as SharedArrayBuffer,
      hotkey,
    };
    const worker = new Worker(workerPath(), { workerData });
    this.worker = worker;

    return new Promise((resolve) => {
      let settled = false;
      const settle = (res: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      worker.on("message", (event: InputLockEvent) => {
        if (event.type === "ready") {
          this.threadId = event.threadId;
          settle({ ok: true });
        } else if (event.type === "failed") {
          settle({ ok: false, error: event.error });
        } else {
          this.onEvent(event);
        }
      });
      worker.on("error", (err) => settle({ ok: false, error: err.message }));
      worker.on("exit", () => {
        if (this.worker === worker) this.cleanup();
        settle({ ok: false, error: "Girdi kilidi başlatılamadı." });
      });
    });
  }

  setPinMode(on: boolean): void {
    Atomics.store(this.shared, SLOT_MODE, on ? MODE_PIN : MODE_LOCKED);
  }

  stop(): void {
    const worker = this.worker;
    if (!worker) return;
    if (this.threadId) PostThreadMessageW(this.threadId, WM_QUIT, 0, 0);
    setTimeout(() => void worker.terminate(), 1000);
    this.cleanup();
  }

  private cleanup(): void {
    clearInterval(this.beat);
    this.beat = undefined;
    this.worker = undefined;
    this.threadId = 0;
  }

  private heartbeat(): void {
    Atomics.store(this.shared, SLOT_HEARTBEAT, Math.floor(Date.now() / 1000));
  }
}
