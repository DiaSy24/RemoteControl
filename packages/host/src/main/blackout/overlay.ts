import { BrowserWindow, screen } from "electron";
import { escapeHtml, icon } from "../../../../shared/src/ui.js";
import { excludeFromCapture, isProcessElevated } from "../win32.js";

function overlayHtml(message: string, pinDots: number): string {
  const dots = "•".repeat(pinDots);
  const body = message || pinDots > 0
    ? `<div class="card">
        ${icon("lock")}
        <div class="title">Ekran kilitli</div>
        <div class="dots">${dots || "—"}</div>
        <div class="msg">${escapeHtml(message)}</div>
      </div>`
    : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:100%;height:100%;background:#000;color:#e2e8f0;font-family:"Segoe UI",system-ui,sans-serif;display:flex;align-items:center;justify-content:center;user-select:none;overflow:hidden}
    .card{background:#202329;border:1px solid #363b44;border-radius:14px;padding:24px 32px;text-align:center;min-width:280px}
    .icon{width:30px;color:#90b7ff}
    .title{font-size:21px;font-weight:600;margin:12px}

    .dots{font-size:20px;letter-spacing:2px;background:#14171c;border:1px solid #464d59;border-radius:9px;padding:10px}
    .msg{font-size:14px;color:${/hatalı|yanlış/i.test(message) ? "#ff999f" : "#b5becc"};margin-top:12px}
  </style></head><body>${body}</body></html>`;
}

export class BlackoutOverlay {
  private windows = new Map<number, BrowserWindow>();
  private raiseTimer?: ReturnType<typeof setInterval>;
  private shown = false;

  show(): void {
    if (this.shown) return;
    this.shown = true;
    this.build("", 0);
    this.raiseTimer = setInterval(() => {
      for (const win of this.windows.values()) {
        if (!win.isDestroyed()) win.setAlwaysOnTop(true, "screen-saver");
      }
    }, 2000);
  }

  hide(): void {
    clearInterval(this.raiseTimer);
    this.raiseTimer = undefined;
    for (const win of this.windows.values()) {
      if (!win.isDestroyed()) win.destroy();
    }
    this.windows.clear();
    this.shown = false;
  }

  setPinPrompt(message: string, pinDots: number): void {
    const url = `data:text/html;charset=utf-8,${encodeURIComponent(overlayHtml(message, pinDots))}`;
    for (const win of this.windows.values()) {
      if (!win.isDestroyed()) void win.loadURL(url);
    }
  }

  private build(message: string, pinDots: number): void {
    const url = `data:text/html;charset=utf-8,${encodeURIComponent(overlayHtml(message, pinDots))}`;
    for (const display of screen.getAllDisplays()) {
      const { x, y, width, height } = display.bounds;
      const win = new BrowserWindow({
        x,
        y,
        width,
        height,
        show: false,
        frame: false,
        backgroundColor: "#000000",
        skipTaskbar: true,
        focusable: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        hasShadow: false,
        alwaysOnTop: true,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: !(process.platform === "win32" && isProcessElevated()),
        },
      });
      win.setAlwaysOnTop(true, "screen-saver");
      win.setIgnoreMouseEvents(true);
      if (process.platform === "win32") {
        excludeFromCapture(win.getNativeWindowHandle());
      }
      void win.loadURL(url);
      win.once("ready-to-show", () => {
        if (!win.isDestroyed()) win.showInactive();
      });
      this.windows.set(display.id, win);
    }
  }
}
