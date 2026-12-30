import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import {
  DEFAULT_LAN_PORT,
  DEFAULT_STREAM_CONFIG,
  sanitizeStreamConfig,
  type StreamConfig,
} from "@remotecontrol/shared";

export interface SavedDevice {
  id: string;
  name: string;
  deviceId?: string;
  lanAddress?: string;
  lanPort?: number;
  mac?: string;
  signalUrl?: string;
  lastConnectedAt?: number;
}

export interface ResumeTokenEntry {
  token: string;
  label: string;
  createdAt: number;
}

export interface HostConfig {
  configVersion?: number;
  deviceId: string;
  hostName: string;
  passwordHash: string;
  passwordSalt: string;
  /** Default password shown only before the user changes it, or empty once custom. */
  initialPasswordHint?: string;
  resumeTokens: ResumeTokenEntry[];
  activeScreenId: string;
  stream: StreamConfig;
  lan: {
    enabled: boolean;
    port: number;
    discoveryEnabled: boolean;
  };
  wan: {
    enabled: boolean;
    signalUrl: string;
    accessToken: string;
  };
  clipboardSync: boolean;
  blackout: {
    pinHash: string;
    pinSalt: string;
    hotkey: string;
    lockInput: boolean;
  };
  autostart: boolean;
  startMinimized: boolean;
  runAsAdmin: boolean;
  alwaysPlugXboxController: boolean;
  update: {
    autoCheck: boolean;
  };
  savedDevices: SavedDevice[];
}

export const DEFAULT_BLACKOUT_HOTKEY = "Ctrl+Alt+B";
export const CURRENT_CONFIG_VERSION = 2;

declare const __EMBEDDED_SIGNAL_URL__: string | undefined;

export function getEmbeddedSignalUrl(): string {
  const fromDefine =
    typeof __EMBEDDED_SIGNAL_URL__ === "string" ? __EMBEDDED_SIGNAL_URL__ : "";
  const fromEnv = process.env.RC_SIGNAL_URL ?? "";
  return (fromDefine || fromEnv).trim().replace(/\/+$/, "");
}

export function resolveEffectiveSignalUrl(cfg: HostConfig = loadConfig()): string {
  const custom = cfg.wan.signalUrl.trim().replace(/\/+$/, "");
  return custom || getEmbeddedSignalUrl();
}

const DEVICE_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function generateDeviceId(): string {
  const bytes = randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i++) {
    out += DEVICE_CODE_ALPHABET[bytes[i] % DEVICE_CODE_ALPHABET.length];
    if (i === 3) out += "-";
  }
  return out;
}

export function generateRandomPassword(): string {
  const bytes = randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) {
    out += DEVICE_CODE_ALPHABET[bytes[i] % DEVICE_CODE_ALPHABET.length];
  }
  return out;
}

export function hashSecret(secret: string, salt?: string): { hash: string; salt: string } {
  const s = salt ?? randomBytes(16).toString("hex");
  const derived = scryptSync(secret, s, 32).toString("hex");
  return { hash: derived, salt: s };
}

export function verifySecret(secret: string, hash: string, salt: string): boolean {
  if (!secret || !hash || !salt) return false;
  try {
    const derived = scryptSync(secret, salt, 32);
    const stored = Buffer.from(hash, "hex");
    if (derived.length !== stored.length) return false;
    return timingSafeEqual(derived, stored);
  } catch {
    return false;
  }
}

export function createDefaultConfig(): HostConfig {
  const initialPassword = generateRandomPassword();
  const { hash, salt } = hashSecret(initialPassword);
  return {
    configVersion: CURRENT_CONFIG_VERSION,
    deviceId: generateDeviceId(),
    hostName: hostname(),
    passwordHash: hash,
    passwordSalt: salt,
    initialPasswordHint: initialPassword,
    resumeTokens: [],
    activeScreenId: "",
    stream: { ...DEFAULT_STREAM_CONFIG },
    lan: {
      enabled: true,
      port: DEFAULT_LAN_PORT,
      discoveryEnabled: true,
    },
    wan: {
      enabled: true,
      signalUrl: "",
      accessToken: "",
    },
    clipboardSync: true,
    blackout: {
      pinHash: "",
      pinSalt: "",
      hotkey: DEFAULT_BLACKOUT_HOTKEY,
      lockInput: true,
    },
    autostart: false,
    startMinimized: false,
    runAsAdmin: false,
    alwaysPlugXboxController: true,
    update: {
      autoCheck: true,
    },
    savedDevices: [],
  };
}

let cachedConfig: HostConfig | null = null;
let configFilePath = "";

export function initConfigStore(userDataDir: string): HostConfig {
  cachedConfig = null;
  configFilePath = join(userDataDir, "config.json");
  return loadConfig();
}

export function loadConfig(): HostConfig {
  if (cachedConfig) return cachedConfig;
  const fallback = createDefaultConfig();
  if (!configFilePath) {
    cachedConfig = fallback;
    return cachedConfig;
  }
  if (!existsSync(configFilePath)) {
    cachedConfig = fallback;
    saveConfig(cachedConfig);
    return cachedConfig;
  }
  try {
    const raw = JSON.parse(readFileSync(configFilePath, "utf8")) as Partial<HostConfig>;
    const prevVersion = typeof raw.configVersion === "number" ? raw.configVersion : 1;
    const mergedWan = { ...fallback.wan, ...(raw.wan ?? {}) };
    let migrated = false;
    if (prevVersion < CURRENT_CONFIG_VERSION) {
      // Auto-enable built-in Cloudflare signaling for existing installs with no custom server.
      if (!mergedWan.signalUrl.trim()) {
        mergedWan.enabled = true;
      }
      migrated = true;
    }
    cachedConfig = {
      ...fallback,
      ...raw,
      configVersion: CURRENT_CONFIG_VERSION,
      stream: sanitizeStreamConfig(raw.stream),
      lan: { ...fallback.lan, ...(raw.lan ?? {}) },
      wan: mergedWan,
      blackout: { ...fallback.blackout, ...(raw.blackout ?? {}) },
      update: { ...fallback.update, ...(raw.update ?? {}) },
      resumeTokens: Array.isArray(raw.resumeTokens) ? raw.resumeTokens : [],
      savedDevices: Array.isArray(raw.savedDevices) ? raw.savedDevices : [],
    };
    if (migrated) saveConfig(cachedConfig);
  } catch {
    cachedConfig = fallback;
    saveConfig(cachedConfig);
  }
  return cachedConfig;
}

export function saveConfig(next: HostConfig): void {
  cachedConfig = next;
  if (!configFilePath) return;
  mkdirSync(dirname(configFilePath), { recursive: true });
  writeFileSync(configFilePath, JSON.stringify(next, null, 2), "utf8");
}

export function updateConfig(mutator: (cfg: HostConfig) => void): HostConfig {
  const cfg = loadConfig();
  mutator(cfg);
  saveConfig(cfg);
  return cfg;
}

export function setPassword(newPassword: string): void {
  const { hash, salt } = hashSecret(newPassword);
  updateConfig((cfg) => {
    cfg.passwordHash = hash;
    cfg.passwordSalt = salt;
    cfg.initialPasswordHint = undefined;
    // Invalidate previous resume tokens when password changes.
    cfg.resumeTokens = [];
  });
}

export function verifyPassword(password: string, cfg: HostConfig = loadConfig()): boolean {
  return verifySecret(password, cfg.passwordHash, cfg.passwordSalt);
}

export function issueResumeToken(label: string, cfg: HostConfig = loadConfig()): string {
  const token = randomBytes(24).toString("hex");
  cfg.resumeTokens.push({ token, label, createdAt: Date.now() });
  if (cfg.resumeTokens.length > 20) {
    cfg.resumeTokens = cfg.resumeTokens.slice(-20);
  }
  saveConfig(cfg);
  return token;
}

export function verifyResumeToken(token: string, cfg: HostConfig = loadConfig()): boolean {
  if (!token) return false;
  return cfg.resumeTokens.some((entry) => entry.token === token);
}

export function hasBlackoutPin(cfg: HostConfig = loadConfig()): boolean {
  return Boolean(cfg.blackout.pinHash && cfg.blackout.pinSalt);
}

export function setBlackoutPin(pin: string): void {
  const { hash, salt } = hashSecret(pin);
  updateConfig((cfg) => {
    cfg.blackout.pinHash = hash;
    cfg.blackout.pinSalt = salt;
  });
}

export function verifyBlackoutPin(pin: string, cfg: HostConfig = loadConfig()): boolean {
  return verifySecret(pin, cfg.blackout.pinHash, cfg.blackout.pinSalt);
}
