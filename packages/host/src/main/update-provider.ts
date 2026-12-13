// Updates through api.github.com instead of github.com's release pages,
// with differential (.blockmap) download support and public-repo access
// (no GitHub token required).

import { CancellationToken, type CustomPublishOptions, type GithubOptions } from "builder-util-runtime";
import type { AppUpdater } from "electron-updater";
import type { ElectronHttpExecutor } from "electron-updater/out/electronHttpExecutor.js";
import type { ProviderRuntimeOptions } from "electron-updater/out/providers/Provider.js";
import { existsSync } from "node:fs";
import type { OutgoingHttpHeaders } from "node:http";
import { join } from "node:path";
import {
  PrivateGitHubProvider,
  type Asset,
  type PrivateGitHubUpdateInfo,
} from "electron-updater/out/providers/PrivateGitHubProvider.js";

interface ReleaseJson {
  body?: string | null;
  name?: string | null;
  assets?: Asset[];
}

type Internals = {
  configureHeaders(accept: string): OutgoingHttpHeaders;
  getLatestVersionInfo(cancellationToken: CancellationToken): Promise<ReleaseJson>;
};

export const UPDATE_REPO = { owner: "DiaSy24", repo: "RemoteControl" } as const;

const ASSET_API_PATH_RE = /^\/repos\/[^/]+\/[^/]+\/releases\/assets\/\d+$/;
const patchedExecutors = new WeakSet<ElectronHttpExecutor>();

function ensureOctetStreamForAssetApi(executor: ElectronHttpExecutor): void {
  if (patchedExecutors.has(executor)) return;
  patchedExecutors.add(executor);
  const original = executor.createRequest.bind(executor);
  executor.createRequest = (
    options: Record<string, unknown>,
    callback: (response: unknown) => void,
  ) => {
    if (
      options?.hostname === "api.github.com" &&
      typeof options.path === "string" &&
      ASSET_API_PATH_RE.test(options.path)
    ) {
      const headers: OutgoingHttpHeaders = {};
      if (options.headers && typeof options.headers === "object") {
        for (const [key, value] of Object.entries(options.headers as OutgoingHttpHeaders)) {
          if (key.toLowerCase() !== "accept") headers[key] = value;
        }
      }
      headers.accept = "application/octet-stream";
      return original({ ...options, headers }, callback);
    }
    return original(options, callback);
  };
}

export class GitHubApiProvider extends PrivateGitHubProvider {
  private lastRelease: ReleaseJson | undefined;
  private readonly appUpdater: AppUpdater;
  private readonly repo: { owner: string; repo: string };

  constructor(
    options: CustomPublishOptions,
    updater: AppUpdater,
    runtimeOptions: ProviderRuntimeOptions,
  ) {
    const gh = options as unknown as GithubOptions;
    super({ ...gh, provider: "github" }, updater, "", runtimeOptions);
    this.appUpdater = updater;
    this.repo = { owner: gh.owner ?? UPDATE_REPO.owner, repo: gh.repo ?? UPDATE_REPO.repo };
    ensureOctetStreamForAssetApi(runtimeOptions.executor);
  }

  override async getLatestVersion(): Promise<PrivateGitHubUpdateInfo> {
    this.lastRelease = undefined;
    const info = await super.getLatestVersion();
    const release = this.lastRelease as ReleaseJson | undefined;
    if (!info.releaseNotes && release?.body) info.releaseNotes = release.body;
    return info;
  }

  override async getBlockMapFiles(
    baseUrl: URL,
    oldVersion: string,
    newVersion: string,
    oldBlockMapFileBaseUrl?: string | null,
  ): Promise<URL[]> {
    const assets = this.lastRelease?.assets ?? [];
    const installerAsset = assets.find((a) => a.url === baseUrl.href);
    if (!installerAsset) {
      throw new Error(`Cannot locate installer asset for ${baseUrl.href}`);
    }
    const newBlockMapName = `${installerAsset.name}.blockmap`;
    const newBlockMapAsset = assets.find((a) => a.name === newBlockMapName);
    if (!newBlockMapAsset) {
      throw new Error(`Cannot locate blockmap asset "${newBlockMapName}" in release`);
    }
    const newBlockMapUrl = new URL(newBlockMapAsset.url);

    const oldBlockMapName = newVersion
      ? `${installerAsset.name.replaceAll(newVersion, oldVersion)}.blockmap`
      : newBlockMapName;
    const webOldFallback = oldBlockMapFileBaseUrl
      ? new URL(oldBlockMapName, oldBlockMapFileBaseUrl)
      : new URL(
          `https://github.com/${this.repo.owner}/${this.repo.repo}/releases/download/v${oldVersion}/${oldBlockMapName}`,
        );

    if (this.hasCachedOldBlockMap()) {
      return [webOldFallback, newBlockMapUrl];
    }

    const oldBlockMapUrl =
      (await this.findTagAssetUrl(`v${oldVersion}`, oldBlockMapName)) ?? webOldFallback;
    return [oldBlockMapUrl, newBlockMapUrl];
  }

  private hasCachedOldBlockMap(): boolean {
    const helper = (
      this.appUpdater as unknown as { downloadedUpdateHelper?: { cacheDir?: string } }
    ).downloadedUpdateHelper;
    return Boolean(helper?.cacheDir && existsSync(join(helper.cacheDir, "current.blockmap")));
  }

  private async findTagAssetUrl(tag: string, assetName: string): Promise<URL | undefined> {
    try {
      const url = new URL(
        `https://api.github.com/repos/${this.repo.owner}/${this.repo.repo}/releases/tags/${encodeURIComponent(tag)}`,
      );
      const raw = await this.httpRequest(
        url,
        { accept: "application/vnd.github.v3+json" },
        new CancellationToken(),
      );
      if (!raw) return undefined;
      const release = JSON.parse(raw) as ReleaseJson;
      const asset = release.assets?.find((a) => a.name === assetName);
      return asset ? new URL(asset.url) : undefined;
    } catch {
      return undefined;
    }
  }
}

const proto = GitHubApiProvider.prototype as unknown as Internals & {
  lastRelease?: ReleaseJson;
};
const baseInternals = PrivateGitHubProvider.prototype as unknown as Internals;

proto.configureHeaders = function configureHeaders(accept: string): OutgoingHttpHeaders {
  return { accept };
};

proto.getLatestVersionInfo = async function getLatestVersionInfo(
  this: Internals & { lastRelease?: ReleaseJson },
  cancellationToken: CancellationToken,
) {
  const release = await baseInternals.getLatestVersionInfo.call(this, cancellationToken);
  this.lastRelease = release;
  return release;
};
