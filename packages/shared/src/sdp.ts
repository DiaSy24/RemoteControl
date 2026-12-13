// WebRTC codec ordering & SDP bandwidth/audio tuning helpers.
// Pure functions so both host capture renderer and unit tests can share them.

import type { StreamCodec } from "./stream-config.ts";

export interface CodecCapabilityLike {
  mimeType: string;
  sdpFmtpLine?: string;
  clockRate?: number;
  channels?: number;
}

/**
 * Reorders RTCRtpSender/Transceiver video codecs according to the user's
 * preference while keeping RTX/RED/ULPFEC payloads intact right behind.
 *
 * When `preferred === "auto"`, hardware-accelerated H.264 profiles
 * (packetization-mode=1, Constrained Baseline / High) are prioritized first
 * for lowest encode/decode latency on Windows GPUs (NVENC / QSV / AMF),
 * followed by AV1, VP9, and VP8.
 */
export function orderVideoCodecs<T extends CodecCapabilityLike>(
  codecs: readonly T[],
  preferred: StreamCodec,
): T[] {
  const isSupport = (c: T) => {
    const m = c.mimeType.toLowerCase();
    return m.endsWith("/rtx") || m.endsWith("/red") || m.endsWith("/ulpfec");
  };

  const matchCodec = (c: T, kind: Exclude<StreamCodec, "auto">): boolean => {
    const m = c.mimeType.toLowerCase();
    return m === `video/${kind}`;
  };

  const h264Rank = (c: T): number => {
    const fmtp = (c.sdpFmtpLine ?? "").toLowerCase();
    const hasMode1 = fmtp.includes("packetization-mode=1");
    // 42e0 = Constrained Baseline (universal HW decode), 6400 = High Profile (sharp gaming)
    if (hasMode1 && fmtp.includes("profile-level-id=42e0")) return 0;
    if (hasMode1 && fmtp.includes("profile-level-id=6400")) return 1;
    if (hasMode1) return 2;
    return 3;
  };

  const order: Array<Exclude<StreamCodec, "auto">> =
    preferred === "auto"
      ? ["h264", "av1", "vp9", "vp8"]
      : [preferred, ...(["h264", "av1", "vp9", "vp8"] as const).filter((k) => k !== preferred)];

  const videoCodecs = codecs.filter((c) => !isSupport(c));
  const supportCodecs = codecs.filter((c) => isSupport(c));

  const sorted: T[] = [];
  const used = new Set<T>();

  for (const kind of order) {
    const group = videoCodecs.filter((c) => matchCodec(c, kind) && !used.has(c));
    if (kind === "h264") {
      group.sort((a, b) => h264Rank(a) - h264Rank(b));
    }
    for (const c of group) {
      sorted.push(c);
      used.add(c);
    }
  }

  for (const c of videoCodecs) {
    if (!used.has(c)) sorted.push(c);
  }

  return [...sorted, ...supportCodecs];
}

export interface VideoSdpBitrateOptions {
  startBitrateKbps: number;
  minBitrateKbps: number;
  maxBitrateKbps: number;
}

/**
 * Injects `x-google-start-bitrate`, `x-google-min-bitrate`, `x-google-max-bitrate`
 * into video fmtp lines and sets `b=AS` / `b=TIAS` on the video m-section so
 * LAN sessions ramp to crisp high bitrate immediately instead of starting at ~300 kbps.
 */
export function tuneVideoSdp(sdp: string, opts: VideoSdpBitrateOptions): string {
  const crlf = sdp.includes("\r\n") ? "\r\n" : "\n";
  const lines = sdp.split(/\r?\n/);
  const out: string[] = [];

  let inVideo = false;
  let injectedBandwidth = false;
  const videoPayloads = new Set<string>();

  // First pass: collect video codec payload types (excluding rtx/red/ulpfec).
  {
    let v = false;
    for (const line of lines) {
      if (line.startsWith("m=")) {
        v = line.startsWith("m=video ");
      } else if (v && line.startsWith("a=rtpmap:")) {
        const m = /^a=rtpmap:(\d+)\s+([^/\s]+)/i.exec(line);
        if (m) {
          const name = m[2].toLowerCase();
          if (name !== "rtx" && name !== "red" && name !== "ulpfec") {
            videoPayloads.add(m[1]);
          }
        }
      }
    }
  }

  const startK = Math.max(300, Math.round(opts.startBitrateKbps));
  const minK = Math.max(200, Math.round(opts.minBitrateKbps));
  const maxK = Math.max(startK, Math.round(opts.maxBitrateKbps));

  const touchedFmtp = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith("m=")) {
      // Before leaving video section, add fmtp lines for payloads that had none.
      if (inVideo) {
        for (const pt of videoPayloads) {
          if (!touchedFmtp.has(pt)) {
            out.push(
              `a=fmtp:${pt} x-google-start-bitrate=${startK};x-google-min-bitrate=${minK};x-google-max-bitrate=${maxK}`,
            );
          }
        }
      }
      inVideo = line.startsWith("m=video ");
      injectedBandwidth = false;
      out.push(line);
      continue;
    }

    if (inVideo) {
      // Strip existing b=AS / b=TIAS so we don't duplicate them.
      if (line.startsWith("b=AS:") || line.startsWith("b=TIAS:")) {
        continue;
      }

      if (line.startsWith("c=") && !injectedBandwidth) {
        out.push(line);
        out.push(`b=AS:${maxK}`);
        out.push(`b=TIAS:${maxK * 1000}`);
        injectedBandwidth = true;
        continue;
      }

      if (line.startsWith("a=fmtp:")) {
        const m = /^a=fmtp:(\d+)\s+(.*)$/.exec(line);
        if (m && videoPayloads.has(m[1])) {
          touchedFmtp.add(m[1]);
          const cleaned = m[2]
            .split(";")
            .map((p) => p.trim())
            .filter(
              (p) =>
                p.length > 0 &&
                !p.startsWith("x-google-start-bitrate=") &&
                !p.startsWith("x-google-min-bitrate=") &&
                !p.startsWith("x-google-max-bitrate="),
            );
          cleaned.push(
            `x-google-start-bitrate=${startK}`,
            `x-google-min-bitrate=${minK}`,
            `x-google-max-bitrate=${maxK}`,
          );
          out.push(`a=fmtp:${m[1]} ${cleaned.join(";")}`);
          continue;
        }
      }
    }

    out.push(line);
  }

  if (inVideo) {
    for (const pt of videoPayloads) {
      if (!touchedFmtp.has(pt)) {
        out.push(
          `a=fmtp:${pt} x-google-start-bitrate=${startK};x-google-min-bitrate=${minK};x-google-max-bitrate=${maxK}`,
        );
      }
    }
  }

  return out.join(crlf);
}

export interface AudioSdpOptions {
  bitrateKbps: number;
  stereo?: boolean;
}

/**
 * Configures Opus in the audio m-section for low-latency stereo game/system audio:
 * `stereo=1;sprop-stereo=1;useinbandfec=1;minptime=10;maxaveragebitrate=...`
 */
export function tuneAudioSdp(sdp: string, opts: AudioSdpOptions): string {
  const crlf = sdp.includes("\r\n") ? "\r\n" : "\n";
  const lines = sdp.split(/\r?\n/);

  let opusPayload: string | null = null;
  let inAudio = false;
  for (const line of lines) {
    if (line.startsWith("m=")) {
      inAudio = line.startsWith("m=audio ");
    } else if (inAudio && line.startsWith("a=rtpmap:")) {
      const m = /^a=rtpmap:(\d+)\s+opus\/48000/i.exec(line);
      if (m) {
        opusPayload = m[1];
        break;
      }
    }
  }

  if (!opusPayload) return sdp;

  const stereo = opts.stereo ?? true;
  const maxAvg = Math.max(32000, Math.round(opts.bitrateKbps * 1000));
  const prefix = `a=fmtp:${opusPayload} `;
  let replaced = false;

  const out = lines.map((line) => {
    if (!line.startsWith(prefix)) return line;
    replaced = true;
    const params = line
      .slice(prefix.length)
      .split(";")
      .map((p) => p.trim())
      .filter(
        (p) =>
          p.length > 0 &&
          !p.startsWith("stereo=") &&
          !p.startsWith("sprop-stereo=") &&
          !p.startsWith("maxaveragebitrate=") &&
          !p.startsWith("minptime=") &&
          !p.startsWith("useinbandfec="),
      );
    if (stereo) params.push("stereo=1", "sprop-stereo=1");
    params.push("useinbandfec=1", "minptime=10", `maxaveragebitrate=${maxAvg}`);
    return `${prefix}${params.join(";")}`;
  });

  if (!replaced) {
    const idx = out.findIndex((l) => l.startsWith(`a=rtpmap:${opusPayload} `));
    if (idx >= 0) {
      const params = stereo
        ? `stereo=1;sprop-stereo=1;useinbandfec=1;minptime=10;maxaveragebitrate=${maxAvg}`
        : `useinbandfec=1;minptime=10;maxaveragebitrate=${maxAvg}`;
      out.splice(idx + 1, 0, `${prefix}${params}`);
    }
  }

  return out.join(crlf);
}
