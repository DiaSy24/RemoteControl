import { Menu, Tray, nativeImage } from "electron";

export interface TrayCallbacks {
  onOpenDashboard: () => void;
  onToggleBlackout: () => void;
  onDisconnectAll: () => void;
  onInstallUpdate: () => void;
  onQuit: () => void;
}

function createTrayIcon(): Electron.NativeImage {
  // Crisp 16x16 cyan/slate vector-rendered PNG via SVG data URL
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <rect x="2" y="2" width="28" height="28" rx="7" fill="#0f172a" stroke="#38bdf8" stroke-width="2.5"/>
    <rect x="7" y="8" width="18" height="12" rx="2" fill="none" stroke="#38bdf8" stroke-width="2"/>
    <path d="M12 24h8M16 20v4" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/>
    <circle cx="22" cy="11" r="2" fill="#22c55e"/>
  </svg>`;
  const img = nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
  );
  return img.resize({ width: 16, height: 16 });
}

export class AppTray {
  private tray: Tray;

  constructor(private readonly callbacks: TrayCallbacks) {
    this.tray = new Tray(createTrayIcon());
    this.tray.setToolTip("RemoteControl");
    this.tray.on("click", () => this.callbacks.onOpenDashboard());
    this.update({ clientCount: 0, lanPort: 0, blackoutActive: false });
  }

  update(state: {
    clientCount: number;
    lanPort: number;
    blackoutActive: boolean;
    updateReadyVersion?: string;
  }): void {
    const statusLabel =
      state.clientCount > 0
        ? `Bağlı istemci: ${state.clientCount}`
        : state.lanPort > 0
          ? `LAN hazır (:${state.lanPort})`
          : "Hazır";

    const items: Electron.MenuItemConstructorOptions[] = [
      { label: `RemoteControl — ${statusLabel}`, enabled: false },
      { type: "separator" },
      { label: "Kontrol Merkezini Aç", click: () => this.callbacks.onOpenDashboard() },
    ];

    if (state.updateReadyVersion) {
      items.push({
        label: `Güncelleme Hazır (v${state.updateReadyVersion}) — Kur ve Yeniden Başlat`,
        click: () => this.callbacks.onInstallUpdate(),
      });
    }

    items.push(
      {
        label: state.blackoutActive ? "Gizlilik Karartmasını Kapat" : "Gizlilik Karartmasını Aç",
        click: () => this.callbacks.onToggleBlackout(),
      },
      {
        label: "Tüm Bağlantıları Kes",
        enabled: state.clientCount > 0,
        click: () => this.callbacks.onDisconnectAll(),
      },
      { type: "separator" },
      { label: "Çıkış", click: () => this.callbacks.onQuit() },
    );

    const menu = Menu.buildFromTemplate(items);
    this.tray.setContextMenu(menu);
  }

  destroy(): void {
    this.tray.destroy();
  }
}
