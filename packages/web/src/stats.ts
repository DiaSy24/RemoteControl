export interface TelemetrySnapshot {
  transportLabel: string;
  renderFps: number;
  targetFps: number;
  bitrateMbps: number;
  rttMs: number;
  jitterMs: number;
  packetLossPct: number;
  droppedFrames: number;
  codec: string;
  width: number;
  height: number;
}

export class StreamStatsTracker {
  private renderedFrames = 0;
  private lastFpsAt = performance.now();
  private renderFps = 0;
  private lastBytes = 0;
  private lastBytesAt = performance.now();
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly getPc: () => RTCPeerConnection | null,
    private readonly getMeta: () => { lanDirect: boolean; targetFps: number },
    private readonly onUpdate: (snap: TelemetrySnapshot) => void,
  ) {
    this.hookVideoFrames();
  }

  private hookVideoFrames(): void {
    if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
      const tick = () => {
        this.renderedFrames++;
        const now = performance.now();
        if (now - this.lastFpsAt >= 1000) {
          this.renderFps = Math.round((this.renderedFrames * 1000) / (now - this.lastFpsAt));
          this.renderedFrames = 0;
          this.lastFpsAt = now;
        }
        (
          this.video as HTMLVideoElement & {
            requestVideoFrameCallback: (cb: () => void) => void;
          }
        ).requestVideoFrameCallback(tick);
      };
      (
        this.video as HTMLVideoElement & {
          requestVideoFrameCallback: (cb: () => void) => void;
        }
      ).requestVideoFrameCallback(tick);
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sample(), 1000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private async sample(): Promise<void> {
    const pc = this.getPc();
    const meta = this.getMeta();
    if (!pc) return;

    try {
      const report = await pc.getStats();
      let bitrateMbps = 0;
      let rttMs = 0;
      let jitterMs = 0;
      let packetLossPct = 0;
      let droppedFrames = 0;
      let codec = "H264";
      let transportLabel = meta.lanDirect ? "LAN Direct" : "WAN P2P";

      const codecs = new Map<string, string>();
      const candidates = new Map<string, { candidateType?: string; address?: string }>();

      report.forEach((s) => {
        if (s.type === "codec" && s.mimeType?.startsWith("video/")) {
          codecs.set(s.id, s.mimeType.replace("video/", ""));
        }
        if (s.type === "remote-candidate" || s.type === "local-candidate") {
          candidates.set(s.id, { candidateType: s.candidateType, address: s.address });
        }
      });

      report.forEach((s) => {
        if (s.type === "inbound-rtp" && s.kind === "video") {
          const now = performance.now();
          const dt = (now - this.lastBytesAt) / 1000;
          if (dt > 0 && this.lastBytes > 0) {
            bitrateMbps = ((s.bytesReceived - this.lastBytes) * 8) / dt / 1_000_000;
          }
          this.lastBytes = s.bytesReceived ?? 0;
          this.lastBytesAt = now;
          jitterMs = (s.jitter ?? 0) * 1000;
          const total = (s.packetsReceived ?? 0) + (s.packetsLost ?? 0);
          packetLossPct = total > 0 ? ((s.packetsLost ?? 0) / total) * 100 : 0;
          droppedFrames = s.framesDropped ?? 0;
          if (s.codecId && codecs.has(s.codecId)) codec = codecs.get(s.codecId)!;
          if (this.renderFps === 0 && typeof s.framesPerSecond === "number") {
            this.renderFps = Math.round(s.framesPerSecond);
          }
        }
        if (s.type === "candidate-pair" && s.state === "succeeded") {
          if (typeof s.currentRoundTripTime === "number") rttMs = s.currentRoundTripTime * 1000;
          const remote = candidates.get(s.remoteCandidateId);
          if (!meta.lanDirect) {
            if (remote?.candidateType === "relay") transportLabel = "Relay (TURN)";
            else if (remote?.candidateType === "host") transportLabel = "LAN P2P";
            else transportLabel = "WAN P2P";
          }
        }
      });

      this.onUpdate({
        transportLabel,
        renderFps: this.renderFps,
        targetFps: meta.targetFps,
        bitrateMbps,
        rttMs,
        jitterMs,
        packetLossPct,
        droppedFrames,
        codec,
        width: this.video.videoWidth,
        height: this.video.videoHeight,
      });
    } catch {}
  }
}
