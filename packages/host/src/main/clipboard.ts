import { clipboard } from "electron";
import { createHash, randomUUID } from "node:crypto";

const POLL_MS = 700;
const MAX_CLIPBOARD_CHARS = 64 * 1024;

function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Bidirectional clipboard sync with hash-based echo suppression so writing
 * text from a remote client never bounces back to the client.
 */
export class ClipboardSync {
  readonly hostOriginId = `host-${randomUUID()}`;
  private timer?: ReturnType<typeof setInterval>;
  private lastHash = "";
  private enabled = true;

  constructor(private readonly onHostClipboardChange: (text: string, originId: string) => void) {}

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) this.start();
    else this.stop();
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    try {
      const initial = clipboard.readText();
      this.lastHash = initial ? hashText(initial) : "";
    } catch {}

    this.timer = setInterval(() => {
      if (!this.enabled) return;
      try {
        const text = clipboard.readText();
        if (!text || text.length > MAX_CLIPBOARD_CHARS) return;
        const h = hashText(text);
        if (h === this.lastHash) return;
        this.lastHash = h;
        this.onHostClipboardChange(text, this.hostOriginId);
      } catch {}
    }, POLL_MS);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  applyFromRemote(text: string, originId: string): void {
    if (!this.enabled || originId === this.hostOriginId) return;
    if (!text || text.length > MAX_CLIPBOARD_CHARS) return;
    try {
      this.lastHash = hashText(text);
      clipboard.writeText(text);
    } catch {}
  }
}
