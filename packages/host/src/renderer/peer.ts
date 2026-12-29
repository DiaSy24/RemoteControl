/**
 * Hidden Capture Renderer — manages DXGI screen+audio capture and WebRTC
 * RTCPeerConnections for both LAN-direct and WAN clients.
 */

import {
  DATA_CHANNEL_CONTROL,
  DATA_CHANNEL_INPUT_MOVE,
  DATA_CHANNEL_INPUT_STATE,
  DEFAULT_STREAM_CONFIG,
  classifyIceCandidatePair,
  decodeInput,
  orderVideoCodecs,
  resolveStreamProfile,
  tuneAudioSdp,
  tuneVideoSdp,
  type ClientControlMessage,
  type ConnectionTransport,
  type HostControlMessage,
  type SignalMessage,
  type StreamConfig,
} from "@remotecontrol/shared";

interface PeerEntry {
  peerId: string;
  lanDirect: boolean;
  transport: ConnectionTransport;
  relayRequested: boolean;
  pc: RTCPeerConnection;
  controlChannel: RTCDataChannel | null;
  authenticated: boolean;
  visible: boolean;
  mediaPaused: boolean;
  videoSender: RTCRtpSender | null;
  audioSender: RTCRtpSender | null;
  videoTransceiver: RTCRtpTransceiver | null;
  pendingCandidates: RTCIceCandidateInit[];
  remoteDescSet: boolean;
}

const peers = new Map<string, PeerEntry>();
let sharedStream: MediaStream | null = null;
let capturedFps = DEFAULT_STREAM_CONFIG.fps;
let capturedAudio = DEFAULT_STREAM_CONFIG.audio;
let currentConfig: StreamConfig = { ...DEFAULT_STREAM_CONFIG };

function peerNeedsMedia(peer: PeerEntry): boolean {
  return peer.authenticated && !peer.mediaPaused;
}

async function initConfig(): Promise<void> {
  try {
    const snap = await window.rc.getSnapshot();
    currentConfig = { ...snap.stream };
  } catch {}
}

async function acquireCaptureStream(config: StreamConfig): Promise<MediaStream> {
  const videoConstraint: MediaTrackConstraints = {
    frameRate: { ideal: config.fps, max: config.fps },
  };
  let stream: MediaStream;

  if (config.audio) {
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: videoConstraint,
        audio: true,
      });
    } catch (audioErr) {
      console.warn("[capture] audio loopback failed, falling back to video-only:", audioErr);
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: videoConstraint,
          audio: false,
        });
      } catch (videoErr) {
        console.warn("[capture] constrained video failed, retrying basic video-only:", videoErr);
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: false,
        });
      }
    }
  } else {
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: videoConstraint,
        audio: false,
      });
    } catch (videoErr) {
      console.warn("[capture] constrained video failed, retrying basic video-only:", videoErr);
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
    }
  }

  const videoTrack = stream.getVideoTracks()[0];
  if (videoTrack) {
    applyTrackHints(videoTrack, config);
    videoTrack.onended = () => {
      if (sharedStream === stream) {
        sharedStream = null;
        if ([...peers.values()].some(peerNeedsMedia)) {
          void recaptureAndReplace(currentConfig);
        }
      }
    };
  }

  capturedFps = config.fps;
  capturedAudio = config.audio;
  return stream;
}

function applyTrackHints(track: MediaStreamTrack, config: StreamConfig): void {
  const hint =
    config.contentMode === "gaming"
      ? "motion"
      : config.contentMode === "desktop"
        ? "detail"
        : "";
  try {
    (track as MediaStreamTrack & { contentHint: string }).contentHint = hint;
  } catch {}
}

let capturePending: Promise<MediaStream> | null = null;
async function ensureStream(config: StreamConfig): Promise<MediaStream> {
  if (sharedStream && sharedStream.getVideoTracks()[0]?.readyState === "live") {
    return sharedStream;
  }
  capturePending ??= acquireCaptureStream(config).finally(() => { capturePending = null; });
  sharedStream = await capturePending;
  return sharedStream;
}

function stopSharedStreamIfIdle(): void {
  if ([...peers.values()].some(peerNeedsMedia) || !sharedStream) return;
  for (const t of sharedStream.getTracks()) {
    try {
      t.stop();
    } catch {}
  }
  sharedStream = null;
}

function getSourceHeight(stream: MediaStream | null): number {
  const track = stream?.getVideoTracks()[0];
  const settings = track?.getSettings?.();
  return typeof settings?.height === "number" && settings.height > 0 ? settings.height : 1080;
}

async function applySenderParams(peer: PeerEntry, config: StreamConfig): Promise<void> {
  if (!peer.videoSender) return;
  const profile = resolveStreamProfile(config, {
    transport: peer.transport,
    sourceHeight: getSourceHeight(sharedStream),
  });

  try {
    const params = peer.videoSender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = profile.maxBitrateBps;
    params.encodings[0].maxFramerate = profile.fps;
    params.encodings[0].scaleResolutionDownBy = profile.scaleDownBy;
    params.degradationPreference = profile.degradationPreference;
    await peer.videoSender.setParameters(params);
  } catch (err) {
    console.warn("[capture] setParameters failed:", err);
  }
}

async function detectPeerTransport(peer: PeerEntry): Promise<void> {
  if (peers.get(peer.peerId) !== peer) return;
  if (peer.lanDirect) {
    peer.transport = "lan-direct";
    window.rc.updatePeerTransport(peer.peerId, "lan-direct");
    return;
  }

  try {
    const report = await peer.pc.getStats();
    const candidates = new Map<string, { candidateType?: string; address?: string }>();
    let selectedLocalId: string | undefined;
    let selectedRemoteId: string | undefined;
    let hasSelected = false;

    report.forEach((s) => {
      if (s.type === "local-candidate" || s.type === "remote-candidate") {
        candidates.set(s.id, { candidateType: s.candidateType, address: s.address });
      } else if (s.type === "candidate-pair" && s.state === "succeeded" && (s.nominated || !hasSelected)) {
        hasSelected = true;
        selectedLocalId = s.localCandidateId;
        selectedRemoteId = s.remoteCandidateId;
      }
    });

    if (!hasSelected || peers.get(peer.peerId) !== peer) return;
    const local = selectedLocalId ? candidates.get(selectedLocalId) : undefined;
    const remote = selectedRemoteId ? candidates.get(selectedRemoteId) : undefined;
    const detected = classifyIceCandidatePair(local, remote, peer.lanDirect);

    const changed = peer.transport !== detected;
    peer.transport = detected;
    window.rc.updatePeerTransport(peer.peerId, detected);
    if (changed) {
      await applySenderParams(peer, currentConfig);
      if (peer.authenticated) {
        sendControl(peer, { type: "transport-update", transport: detected });
      }
    }
  } catch {}
}

async function recaptureAndReplace(config: StreamConfig): Promise<void> {
  const oldStream = sharedStream;
  try {
    const nextStream = await acquireCaptureStream(config);
    sharedStream = nextStream;
    stopSharedStreamIfIdle();

    const nextVideo = nextStream.getVideoTracks()[0] ?? null;
    const nextAudio = nextStream.getAudioTracks()[0] ?? null;

    for (const peer of peers.values()) {
      if (!peerNeedsMedia(peer)) continue;
      if (peer.videoSender && nextVideo) {
        await peer.videoSender.replaceTrack(nextVideo).catch(() => {});
      }
      if (peer.audioSender) {
        await peer.audioSender.replaceTrack(nextAudio).catch(() => {});
      }
      await applySenderParams(peer, config);
    }

    if (oldStream) {
      for (const t of oldStream.getTracks()) t.stop();
    }
  } catch (err) {
    console.error("[capture] recapture failed:", err);
  }
}

async function applyStreamConfigLive(config: StreamConfig): Promise<void> {
  currentConfig = { ...config };
  if (!sharedStream) return;

  const videoTrack = sharedStream.getVideoTracks()[0];
  if (videoTrack) applyTrackHints(videoTrack, config);

  // If audio toggled or requested FPS exceeds the stream's capture FPS, recapture cleanly.
  if (config.audio !== capturedAudio || config.fps !== capturedFps) {
    if (config.audio === capturedAudio && videoTrack) {
      try {
        await videoTrack.applyConstraints({
          frameRate: { ideal: config.fps, max: config.fps },
        });
        capturedFps = config.fps;
      } catch {
        await recaptureAndReplace(config);
        return;
      }
    } else {
      await recaptureAndReplace(config);
      return;
    }
  }

  for (const peer of peers.values()) {
    await applySenderParams(peer, config);
  }
}

function sendControl(peer: PeerEntry, msg: HostControlMessage): void {
  if (peer.controlChannel && peer.controlChannel.readyState === "open") {
    try {
      peer.controlChannel.send(JSON.stringify(msg));
    } catch {}
  }
}

function attachInputChannel(peer: PeerEntry, channel: RTCDataChannel): void {
  channel.binaryType = "arraybuffer";
  channel.onmessage = (ev) => {
    if (!peer.authenticated) return;
    if (!(ev.data instanceof ArrayBuffer)) return;
    const decoded = decodeInput(ev.data);
    if (decoded) window.rc.injectInput(decoded);
  };
}

function attachControlChannel(peer: PeerEntry, channel: RTCDataChannel): void {
  peer.controlChannel = channel;
  channel.onmessage = async (ev) => {
    if (typeof ev.data !== "string") return;
    let msg: ClientControlMessage;
    try {
      msg = JSON.parse(ev.data) as ClientControlMessage;
    } catch {
      return;
    }

    if (msg.type === "auth") {
      if (peer.authenticated) return;
      const res = await window.rc.authenticatePeer(peer.peerId, peer.lanDirect, msg);
      if (peers.get(peer.peerId) !== peer) return;
      if (res.type === "auth-result" && res.ok) {
        peer.authenticated = true;
        await detectPeerTransport(peer);
        res.transport = peer.transport;
        try {
          const stream = await ensureStream(currentConfig);
          if (peers.get(peer.peerId) !== peer) return stopSharedStreamIfIdle();
          await Promise.all([
            peer.videoSender!.replaceTrack(stream.getVideoTracks()[0] ?? null),
            peer.audioSender!.replaceTrack(stream.getAudioTracks()[0] ?? null),
          ]);
          await applySenderParams(peer, currentConfig);
        } catch (err) {
          console.error("[capture] failed to start display capture after auth:", err);
          if (peers.get(peer.peerId) === peer) {
            sendControl(peer, {
              type: "auth-result",
              ok: false,
              error: "Bilgisayarda ekran yakalama başlatılamadı.",
            });
            setTimeout(() => {
              if (peers.get(peer.peerId) === peer) closePeer(peer.peerId);
            }, 150);
          }
          return;
        }
      }
      sendControl(peer, res);
      return;
    }

    if (!peer.authenticated) {
      sendControl(peer, { type: "auth-result", ok: false, error: "Önce kimlik doğrulaması gerekli." });
      return;
    }

    if (msg.type === "presence") {
      peer.visible = msg.visible;
      // Pause video bitrate while phone screen is off / tab backgrounded
      if (!peer.mediaPaused && peer.videoSender) {
        try {
          const params = peer.videoSender.getParameters();
          if (params.encodings?.[0]) {
            params.encodings[0].active = msg.visible;
            await peer.videoSender.setParameters(params);
          }
        } catch {}
      }
      return;
    }

    if (msg.type === "media-pause") {
      peer.mediaPaused = msg.paused;
      if (msg.paused) {
        await Promise.all([
          peer.videoSender?.replaceTrack(null).catch(() => {}),
          peer.audioSender?.replaceTrack(null).catch(() => {}),
        ]);
        stopSharedStreamIfIdle();
      } else {
        try {
          const stream = await ensureStream(currentConfig);
          if (peers.get(peer.peerId) !== peer || peer.mediaPaused) {
            stopSharedStreamIfIdle();
            return;
          }
          await Promise.all([
            peer.videoSender?.replaceTrack(stream.getVideoTracks()[0] ?? null).catch(() => {}),
            peer.audioSender?.replaceTrack(stream.getAudioTracks()[0] ?? null).catch(() => {}),
          ]);
          await applySenderParams(peer, currentConfig);
          if (peer.videoSender && !peer.visible) {
            try {
              const params = peer.videoSender.getParameters();
              if (params.encodings?.[0]) {
                params.encodings[0].active = false;
                await peer.videoSender.setParameters(params);
              }
            } catch {}
          }
        } catch (err) {
          console.error("[capture] resume media after media-pause failed:", err);
        }
      }
      return;
    }

    if (msg.type === "disconnect") {
      closePeer(peer.peerId);
      return;
    }

    const reply = await window.rc.handleControlMessage(peer.peerId, msg);
    if (reply) sendControl(peer, reply);
  };
}

function closePeer(peerId: string): void {
  const peer = peers.get(peerId);
  if (!peer) return;
  peers.delete(peerId);
  try {
    peer.pc.close();
  } catch {}
  window.rc.peerDisconnected(peerId);
  stopSharedStreamIfIdle();
}

async function startPeer(
  peerId: string,
  lanDirect: boolean,
  includeRelay = false,
): Promise<void> {
  closePeer(peerId);

  const iceServers = await window.rc.getIceServers(lanDirect, includeRelay);
  const lanHints = !lanDirect && !includeRelay ? await window.rc.getLanHints().catch(() => []) : [];
  const pc = new RTCPeerConnection({
    iceServers,
    bundlePolicy: "max-bundle",
    rtcpMuxPolicy: "require",
  });

  const peer: PeerEntry = {
    peerId,
    lanDirect,
    transport: lanDirect ? "lan-direct" : includeRelay ? "relay" : "wan-p2p",
    relayRequested: includeRelay,
    pc,
    controlChannel: null,
    authenticated: false,
    visible: true,
    mediaPaused: false,
    videoSender: null,
    audioSender: null,
    videoTransceiver: null,
    pendingCandidates: [],
    remoteDescSet: false,
  };
  peers.set(peerId, peer);

  pc.onicecandidate = (ev) => {
    if (ev.candidate) {
      window.rc.sendSignalToMain(peerId, lanDirect, {
        type: "candidate",
        peerId,
        candidate: ev.candidate.toJSON(),
      });
    }
  };

  pc.onconnectionstatechange = () => {
    if (peers.get(peerId) !== peer) return;
    const st = pc.connectionState;
    if (st === "connected") {
      void detectPeerTransport(peer);
    } else if (st === "failed" || st === "closed") {
      closePeer(peerId);
    }
  };

  // Host creates the 3 channels so the client receives them on ondatachannel.
  const controlCh = pc.createDataChannel(DATA_CHANNEL_CONTROL, { ordered: true });
  attachControlChannel(peer, controlCh);

  const moveCh = pc.createDataChannel(DATA_CHANNEL_INPUT_MOVE, {
    ordered: false,
    maxRetransmits: 0,
  });
  attachInputChannel(peer, moveCh);

  const stateCh = pc.createDataChannel(DATA_CHANNEL_INPUT_STATE, { ordered: true });
  attachInputChannel(peer, stateCh);

  // Negotiate both media sections without exposing any capture tracks.
  const stream = new MediaStream();
  {
    const tx = pc.addTransceiver("video", { direction: "sendonly", streams: [stream] });
    peer.videoTransceiver = tx;
    peer.videoSender = tx.sender;

    // Prioritize hardware H.264 / user-selected codec
    if (typeof tx.setCodecPreferences === "function" && RTCRtpSender.getCapabilities) {
      const caps = RTCRtpSender.getCapabilities("video");
      if (caps?.codecs?.length) {
        const ordered = orderVideoCodecs(caps.codecs, currentConfig.codec);
        try {
          tx.setCodecPreferences(ordered);
        } catch {}
      }
    }
  }

  peer.audioSender = pc.addTransceiver("audio", { direction: "sendonly", streams: [stream] }).sender;

  const profile = resolveStreamProfile(currentConfig, {
    transport: peer.transport,
    sourceHeight: getSourceHeight(sharedStream),
  });

  const offer = await pc.createOffer();
  let sdp = offer.sdp ?? "";
  sdp = tuneVideoSdp(sdp, {
    startBitrateKbps: profile.startBitrateKbps,
    minBitrateKbps: profile.minBitrateKbps,
    maxBitrateKbps: profile.maxBitrateKbps,
  });
  sdp = tuneAudioSdp(sdp, {
    bitrateKbps: profile.audioBitrateKbps,
    stereo: true,
  });

  await pc.setLocalDescription({ type: "offer", sdp });
  await applySenderParams(peer, currentConfig);

  window.rc.sendSignalToMain(peerId, lanDirect, {
    type: "offer",
    peerId,
    sdp,
    lanDirect,
    relayFallback: includeRelay || undefined,
    lanHints: lanHints.length > 0 ? lanHints : undefined,
  });
}

async function handleSignal(peerId: string, lanDirect: boolean, msg: SignalMessage): Promise<void> {
  switch (msg.type) {
    case "peer-joined":
      await startPeer(peerId, lanDirect, false);
      break;
    case "request-relay": {
      const peer = peers.get(peerId);
      if (peer && !peer.lanDirect && !peer.relayRequested) {
        await startPeer(peerId, false, true);
      }
      break;
    }
    case "peer-left": {
      const peer = peers.get(peerId);
      // Ignore signaling WS close if WebRTC P2P is already established (client closed Cloudflare WS to save quota).
      if (peer && (peer.authenticated || peer.pc.connectionState === "connected")) {
        return;
      }
      closePeer(peerId);
      break;
    }
    case "bye":
      closePeer(peerId);
      break;
    case "answer": {
      const peer = peers.get(peerId);
      if (!peer) return;
      await peer.pc.setRemoteDescription({ type: "answer", sdp: msg.sdp });
      peer.remoteDescSet = true;
      for (const c of peer.pendingCandidates) {
        await peer.pc.addIceCandidate(c).catch(() => {});
      }
      peer.pendingCandidates = [];
      break;
    }
    case "candidate": {
      const peer = peers.get(peerId);
      if (!peer) return;
      if (peer.remoteDescSet) {
        await peer.pc.addIceCandidate(msg.candidate).catch(() => {});
      } else {
        peer.pendingCandidates.push(msg.candidate);
      }
      break;
    }
  }
}

void initConfig().then(() => {
  window.rc.onSignalFromMain(({ peerId, lanDirect, msg }) => {
    void handleSignal(peerId, lanDirect, msg);
  });

  window.rc.onHostBroadcastControl(({ peerId, msg }) => {
    if (peerId) {
      const p = peers.get(peerId);
      if (p && p.authenticated) sendControl(p, msg);
      return;
    }
    for (const p of peers.values()) {
      if (p.authenticated) sendControl(p, msg);
    }
  });

  window.rc.onCaptureCommand((cmd) => {
    if (cmd.type === "apply-stream") {
      void applyStreamConfigLive(cmd.config);
    } else if (cmd.type === "select-screen") {
      if ([...peers.values()].some(peerNeedsMedia)) void recaptureAndReplace(currentConfig);
    } else if (cmd.type === "disconnect-peer") {
      closePeer(cmd.peerId);
    } else if (cmd.type === "disconnect-all") {
      for (const id of [...peers.keys()]) closePeer(id);
    }
  });

  window.rc.captureReady();
});
