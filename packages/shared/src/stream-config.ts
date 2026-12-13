/**
 * Stream configuration & profile resolution for high-FPS, low-latency remote
 * control and LAN game streaming.
 */

export type StreamFps = 30 | 60 | 90 | 120;
export type StreamPreset = "auto" | "low" | "medium" | "high" | "ultra" | "custom";
export type StreamScale = "native" | "1440p" | "1080p" | "720p";
export type StreamCodec = "auto" | "h264" | "av1" | "vp9" | "vp8";
export type StreamContentMode = "gaming" | "balanced" | "desktop";
export type AudioBitrateKbps = 64 | 128 | 192;
export type ConnectionTransport = "lan-direct" | "lan-p2p" | "wan-p2p" | "relay";

export interface StreamConfig {
  fps: StreamFps;
  preset: StreamPreset;
  /** Target maximum video bitrate in Mbps (2..60). Used directly when preset="custom". */
  maxBitrateMbps: number;
  scale: StreamScale;
  codec: StreamCodec;
  contentMode: StreamContentMode;
  audio: boolean;
  muteLocalAudio: boolean;
  audioBitrateKbps: AudioBitrateKbps;
  /** Sets RTCRtpReceiver.playoutDelayHint = 0 & jitterBufferTarget = 0 on the client. */
  lowLatencyPlayout: boolean;
}

export interface ResolvedStreamProfile {
  fps: StreamFps;
  maxBitrateBps: number;
  startBitrateKbps: number;
  minBitrateKbps: number;
  maxBitrateKbps: number;
  contentHint: "motion" | "detail" | "";
  degradationPreference: "maintain-framerate" | "balanced" | "maintain-resolution";
  scaleDownBy: number;
  codec: StreamCodec;
  audio: boolean;
  audioBitrateKbps: AudioBitrateKbps;
  lowLatencyPlayout: boolean;
}

export const DEFAULT_STREAM_CONFIG: StreamConfig = {
  fps: 60,
  preset: "auto",
  maxBitrateMbps: 25,
  scale: "native",
  codec: "auto",
  contentMode: "gaming",
  audio: true,
  muteLocalAudio: false,
  audioBitrateKbps: 128,
  lowLatencyPlayout: true,
};

export const STREAM_FPS_OPTIONS: readonly StreamFps[] = [30, 60, 90, 120];
export const STREAM_SCALE_OPTIONS: readonly StreamScale[] = ["native", "1440p", "1080p", "720p"];
export const STREAM_CODEC_OPTIONS: readonly StreamCodec[] = ["auto", "h264", "av1", "vp9", "vp8"];

const PRESET_BITRATE_MBPS: Record<Exclude<StreamPreset, "auto" | "custom">, number> = {
  low: 4,
  medium: 10,
  high: 20,
  ultra: 35,
};

export function clampBitrateMbps(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_STREAM_CONFIG.maxBitrateMbps;
  return Math.min(60, Math.max(2, Math.round(value)));
}

export function sanitizeStreamConfig(partial?: Partial<StreamConfig> | null): StreamConfig {
  const base = { ...DEFAULT_STREAM_CONFIG };
  if (!partial) return base;

  if (partial.fps === 30 || partial.fps === 60 || partial.fps === 90 || partial.fps === 120) {
    base.fps = partial.fps;
  }
  if (
    partial.preset === "auto" ||
    partial.preset === "low" ||
    partial.preset === "medium" ||
    partial.preset === "high" ||
    partial.preset === "ultra" ||
    partial.preset === "custom"
  ) {
    base.preset = partial.preset;
  }
  if (typeof partial.maxBitrateMbps === "number") {
    base.maxBitrateMbps = clampBitrateMbps(partial.maxBitrateMbps);
  }
  if (
    partial.scale === "native" ||
    partial.scale === "1440p" ||
    partial.scale === "1080p" ||
    partial.scale === "720p"
  ) {
    base.scale = partial.scale;
  }
  if (
    partial.codec === "auto" ||
    partial.codec === "h264" ||
    partial.codec === "av1" ||
    partial.codec === "vp9" ||
    partial.codec === "vp8"
  ) {
    base.codec = partial.codec;
  }
  if (
    partial.contentMode === "gaming" ||
    partial.contentMode === "balanced" ||
    partial.contentMode === "desktop"
  ) {
    base.contentMode = partial.contentMode;
  }
  if (typeof partial.audio === "boolean") base.audio = partial.audio;
  if (typeof partial.muteLocalAudio === "boolean") base.muteLocalAudio = partial.muteLocalAudio;
  if (partial.audioBitrateKbps === 64 || partial.audioBitrateKbps === 128 || partial.audioBitrateKbps === 192) {
    base.audioBitrateKbps = partial.audioBitrateKbps;
  }
  if (typeof partial.lowLatencyPlayout === "boolean") {
    base.lowLatencyPlayout = partial.lowLatencyPlayout;
  }

  return base;
}

/**
 * Computes WebRTC `scaleResolutionDownBy` from the captured screen's physical
 * height and the requested target scale. Never upscales (minimum 1.0).
 */
export function computeScaleDownBy(sourceHeight: number, scale: StreamScale): number {
  if (scale === "native" || !Number.isFinite(sourceHeight) || sourceHeight <= 0) return 1;
  const targetHeight = scale === "1440p" ? 1440 : scale === "1080p" ? 1080 : 720;
  if (sourceHeight <= targetHeight) return 1;
  return Math.max(1, Number((sourceHeight / targetHeight).toFixed(3)));
}

/**
 * Resolves high-level user stream config + current transport + source height
 * into concrete WebRTC encoder and SDP parameters.
 */
export function resolveStreamProfile(
  config: StreamConfig,
  opts: {
    transport: ConnectionTransport;
    sourceHeight?: number;
    displayFrequency?: number;
  },
): ResolvedStreamProfile {
  const isLan = opts.transport === "lan-direct" || opts.transport === "lan-p2p";
  const isRelay = opts.transport === "relay";

  let targetMbps: number;
  if (config.preset === "custom") {
    targetMbps = clampBitrateMbps(config.maxBitrateMbps);
  } else if (config.preset === "auto") {
    if (isLan) {
      // On LAN, scale bitrate generously with FPS so 60-120fps gaming stays crisp.
      targetMbps = config.fps >= 90 ? 40 : config.fps >= 60 ? 30 : 20;
    } else if (isRelay) {
      targetMbps = 8;
    } else {
      targetMbps = config.fps >= 60 ? 16 : 12;
    }
  } else {
    targetMbps = PRESET_BITRATE_MBPS[config.preset];
  }

  const maxBitrateKbps = Math.round(targetMbps * 1000);
  // On LAN start close to target bitrate immediately so WebRTC doesn't crawl from 300 kbps.
  const startBitrateKbps = isLan
    ? Math.max(4000, Math.round(maxBitrateKbps * 0.65))
    : isRelay
      ? Math.min(3000, Math.round(maxBitrateKbps * 0.4))
      : Math.max(2500, Math.round(maxBitrateKbps * 0.45));
  const minBitrateKbps = isLan ? Math.min(4000, Math.round(maxBitrateKbps * 0.25)) : 800;

  const contentHint: ResolvedStreamProfile["contentHint"] =
    config.contentMode === "gaming"
      ? "motion"
      : config.contentMode === "desktop"
        ? "detail"
        : "";

  const degradationPreference: ResolvedStreamProfile["degradationPreference"] =
    config.contentMode === "gaming"
      ? "maintain-framerate"
      : config.contentMode === "desktop"
        ? "maintain-resolution"
        : "balanced";

  const scaleDownBy = computeScaleDownBy(opts.sourceHeight ?? 1080, config.scale);

  return {
    fps: config.fps,
    maxBitrateBps: maxBitrateKbps * 1000,
    startBitrateKbps,
    minBitrateKbps,
    maxBitrateKbps,
    contentHint,
    degradationPreference,
    scaleDownBy,
    codec: config.codec,
    audio: config.audio,
    audioBitrateKbps: config.audioBitrateKbps,
    lowLatencyPlayout: config.lowLatencyPlayout,
  };
}
