import {
  classifyIceCandidatePair,
  formatTransportLabel,
  type ConnectionTransport,
} from "@remotecontrol/shared";

export interface TelemetrySnapshot {
  transport: ConnectionTransport;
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
  private frame?: number;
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
        this.frame = this.video.requestVideoFrameCallback(tick);
      };
      this.frame = this.video.requestVideoFrameCallback(tick);
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.sample(), 1000);
  }

  stop(): void {
    if (this.frame !== undefined) this.video.cancelVideoFrameCallback(this.frame);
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
      let transport: ConnectionTransport = meta.lanDirect ? "lan-direct" : "wan-p2p";
      let selectedLocalId: string | undefined;
      let selectedRemoteId: string | undefined;
      let hasSelected = false;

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
        if (s.type === "candidate-pair" && s.state === "succeeded" && (s.nominated || !hasSelected)) {
          if (typeof s.currentRoundTripTime === "number") rttMs = s.currentRoundTripTime * 1000;
          hasSelected = true;
          selectedLocalId = s.localCandidateId;
          selectedRemoteId = s.remoteCandidateId;
        }
      });

      if (hasSelected) {
        const local = selectedLocalId ? candidates.get(selectedLocalId) : undefined;
        const remote = selectedRemoteId ? candidates.get(selectedRemoteId) : undefined;
        transport = classifyIceCandidatePair(local, remote, meta.lanDirect);
      }

      this.onUpdate({
        transport,
        transportLabel: formatTransportLabel(transport),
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
