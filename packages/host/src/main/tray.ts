import { Menu, Tray } from "electron";
import { getTrayIcon } from "./icon.js";

export interface TrayCallbacks {
  onOpenDashboard: () => void;
  onToggleBlackout: () => void;
  onDisconnectAll: () => void;
  onInstallUpdate: () => void;
  onQuit: () => void;
}

export class AppTray {
  private tray: Tray;

  constructor(private readonly callbacks: TrayCallbacks) {
    this.tray = new Tray(getTrayIcon());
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
