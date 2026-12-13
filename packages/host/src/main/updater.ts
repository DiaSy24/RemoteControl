// Auto-updater backed by GitHub Releases (DiaSy24/RemoteControl).
// Found updates download silently in the background; installation happens when
// the user clicks "Kur ve Yeniden Başlat" or when the app quits normally.

import { app } from "electron";
import electronUpdater, { type AppUpdater, type UpdateInfo } from "electron-updater";
import { GitHubApiProvider, UPDATE_REPO } from "./update-provider.js";

export type UpdateState =
  | { status: "disabled"; reason: string }
  | { status: "idle" }
  | { status: "checking" }
  | { status: "up-to-date"; checkedAt: number }
  | {
      status: "downloading";
      version: string;
      percent: number;
      transferred?: number;
      total?: number;
      bytesPerSecond?: number;
    }
  | { status: "downloaded"; version: string; notes: string }
  | { status: "error"; message: string };

export interface UpdaterHooks {
  onChange(state: UpdateState): void;
  onReady(version: string): void;
  connectedClients(): string[];
}

const FIRST_CHECK_MS = 30_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const RETRY_WAIT_MS = [5_000, 20_000];
const RETRY_LATER_MS = 15 * 60 * 1000;

type Feed = "api" | "web";

function transient(err: unknown): boolean {
  const status = (err as { statusCode?: number } | null)?.statusCode;
  if (typeof status === "number") {
    return status >= 500 || status === 403 || status === 429 || status === 408;
  }
  const message = err instanceof Error ? err.message : String(err);
  return /\b(50[0-9]|429)\b|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|timed? ?out|net::ERR_/i.test(
    message,
  );
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function notesText(notes: UpdateInfo["releaseNotes"]): string {
  const raw = Array.isArray(notes) ? notes.map((n) => n.note ?? "").join("\n") : (notes ?? "");
  return raw
    .replace(/<br\s*\/?>|<\/(p|li|h\d)>/gi, "\n")
    .replace(/<li>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function shortError(err: unknown): string {
  const message = (err instanceof Error && err.message) || String(err);
  const status = (err as { statusCode?: number } | null)?.statusCode;
  if ((typeof status === "number" && status >= 500) || /\b50[0-9]\b/.test(message)) {
    return `GitHub şu an yanıt vermiyor (${status ?? "5xx"}); birazdan yeniden denenecek.`;
  }
  if (status === 403 || status === 429) {
    return "GitHub istek sınırına ulaşıldı; birazdan yeniden denenecek.";
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|net::ERR_/i.test(message)) {
    return "Güncelleme sunucusuna ulaşılamadı (internet bağlantısı?).";
  }
  if (status === 404 || /\b404\b/.test(message)) {
    return "Yayınlanmış bir sürüm bulunamadı.";
  }
  if (/sha512 checksum mismatch/i.test(message)) {
    return "İndirilen dosya doğrulanamadı; bir sonraki denetimde yeniden indirilecek.";
  }
  return message.split("\n")[0].slice(0, 200);
}

export class Updater {
  private state: UpdateState;
  private updater: AppUpdater | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private announced = new Set<string>();
  private busy = false;

  constructor(private readonly hooks: UpdaterHooks) {
    this.state = app.isPackaged
      ? { status: "idle" }
      : {
          status: "disabled",
          reason: "Geliştirme sürümü: otomatik güncelleme yalnızca kurulu uygulamada çalışır.",
        };
  }

  current(): UpdateState {
    return this.state;
  }

  start(autoCheck: boolean): void {
    if (!app.isPackaged) return;
    const updater = electronUpdater.autoUpdater;
    this.updater = updater;
    updater.logger = console;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.allowPrerelease = false;
    this.useFeed("api");

    updater.on("checking-for-update", () => this.set({ status: "checking" }));
    updater.on("update-not-available", () =>
      this.set({ status: "up-to-date", checkedAt: Date.now() }),
    );
    updater.on("update-available", (info: UpdateInfo) =>
      this.set({ status: "downloading", version: info.version, percent: 0 }),
    );
    updater.on(
      "download-progress",
      (progress: {
        percent: number;
        transferred?: number;
        total?: number;
        bytesPerSecond?: number;
      }) => {
        const version = this.state.status === "downloading" ? this.state.version : "";
        const percent = Number.isFinite(progress.percent)
          ? Math.min(100, Math.max(0, Math.round(progress.percent)))
          : 0;
        const total =
          typeof progress.total === "number" &&
          Number.isFinite(progress.total) &&
          progress.total > 0
            ? progress.total
            : undefined;
        const transferred =
          typeof progress.transferred === "number" &&
          Number.isFinite(progress.transferred) &&
          progress.transferred >= 0
            ? progress.transferred
            : undefined;
        const bytesPerSecond =
          typeof progress.bytesPerSecond === "number" &&
          Number.isFinite(progress.bytesPerSecond) &&
          progress.bytesPerSecond > 0
            ? Math.round(progress.bytesPerSecond)
            : undefined;
        this.set({ status: "downloading", version, percent, transferred, total, bytesPerSecond });
      },
    );
    updater.on("update-downloaded", (info: UpdateInfo) => {
      this.set({ status: "downloaded", version: info.version, notes: notesText(info.releaseNotes) });
      if (!this.announced.has(info.version)) {
        this.announced.add(info.version);
        this.hooks.onReady(info.version);
      }
    });
    updater.on("error", (err: Error) => {
      console.error("[remotecontrol] update failed:", err);
      if (this.busy) return;
      if (this.state.status !== "downloaded") {
        this.set({ status: "error", message: shortError(err) });
      }
    });

    setTimeout(() => {
      if (autoCheck) void this.check();
    }, FIRST_CHECK_MS);
    this.setAuto(autoCheck);
  }

  setAuto(on: boolean): void {
    clearInterval(this.timer);
    this.timer =
      on && this.updater ? setInterval(() => void this.check(), CHECK_EVERY_MS) : undefined;
  }

  async check(): Promise<void> {
    const updater = this.updater;
    if (
      !updater ||
      this.busy ||
      this.state.status === "checking" ||
      this.state.status === "downloading" ||
      this.state.status === "downloaded"
    ) {
      return;
    }
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.busy = true;
    let failure: unknown;
    try {
      for (let attempt = 0; attempt <= RETRY_WAIT_MS.length; attempt++) {
        this.useFeed(attempt === 1 ? "web" : "api");
        try {
          const result = await updater.checkForUpdates();
          await result?.downloadPromise;
          failure = undefined;
          break;
        } catch (err) {
          failure = err;
          if (!transient(err) || attempt === RETRY_WAIT_MS.length) break;
          console.warn(
            `[remotecontrol] update attempt ${attempt + 1} failed, retrying in ${RETRY_WAIT_MS[attempt] / 1000}s`,
          );
          await wait(RETRY_WAIT_MS[attempt]);
        }
      }
    } finally {
      this.useFeed("api");
      this.busy = false;
    }
    if (failure === undefined) return;
    if ((this.state as UpdateState).status !== "downloaded") {
      this.set({ status: "error", message: shortError(failure) });
    }
    if (transient(failure)) {
      this.retryTimer = setTimeout(() => void this.check(), RETRY_LATER_MS);
    }
  }

  private useFeed(feed: Feed): void {
    if (!this.updater) return;
    this.updater.setFeedURL(
      feed === "api"
        ? { provider: "custom", updateProvider: GitHubApiProvider, ...UPDATE_REPO }
        : { provider: "github", ...UPDATE_REPO, releaseType: "release" },
    );
  }

  install(force: boolean): { ok: boolean; clients?: string[] } {
    if (!this.updater || this.state.status !== "downloaded") return { ok: false };
    const clients = this.hooks.connectedClients();
    if (!force && clients.length > 0) {
      return { ok: false, clients };
    }
    this.updater.quitAndInstall(true, true);
    return { ok: true };
  }

  holdInstallOnQuit(): void {
    if (this.updater) this.updater.autoInstallOnAppQuit = false;
  }

  releaseInstallOnQuit(): void {
    if (this.updater) this.updater.autoInstallOnAppQuit = true;
  }

  private set(state: UpdateState): void {
    this.state = state;
    this.hooks.onChange(state);
  }
}
