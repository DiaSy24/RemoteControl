import { foregroundInputBlock, isProcessElevated, type InputBlockReason } from "./win32.js";

export interface InputBlockStatus {
  blocked: boolean;
  reason?: InputBlockReason;
  elevated: boolean;
}

const POLL_MS = 1000;

export class InputGuard {
  private timer?: ReturnType<typeof setInterval>;
  private lastKey = "";

  constructor(private readonly onChange: (status: InputBlockStatus) => void) {}

  start(): void {
    if (process.platform !== "win32" || this.timer) return;
    this.poll();
    this.timer = setInterval(() => this.poll(), POLL_MS);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.lastKey = "";
  }

  private poll(): void {
    const res = foregroundInputBlock();
    const status: InputBlockStatus = {
      blocked: res.blocked,
      reason: res.reason,
      elevated: isProcessElevated(),
    };
    const key = `${status.blocked}:${status.reason ?? ""}:${status.elevated}`;
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.onChange(status);
    }
  }
}
