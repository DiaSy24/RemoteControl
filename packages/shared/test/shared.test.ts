import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyIceCandidatePair,
  decodeInput,
  DEFAULT_STREAM_CONFIG,
  DEFAULT_STUN_SERVERS,
  encodeInput,
  formatTransportLabel,
  GamepadButtonMask,
  getTransportTone,
  isPrivateNetworkAddress,
  MouseButtonCode,
  normalizeDeviceId,
  orderVideoCodecs,
  resolveStreamProfile,
  sanitizeStreamConfig,
  tuneAudioSdp,
  tuneVideoSdp,
} from "../src/index.ts";

test("binary input roundtrip: mouse-move-relative, X1/X2 mouse buttons, gamepad", () => {
  const rel = encodeInput({ type: "mouse-move-relative", dx: -42, dy: 135 });
  assert.ok(rel);
  assert.equal(rel.byteLength, 5);
  assert.deepEqual(decodeInput(rel), { type: "mouse-move-relative", dx: -42, dy: 135 });

  const x1 = encodeInput({
    type: "mouse-button",
    button: MouseButtonCode.X1,
    down: true,
    x: 0.5,
    y: 0.25,
    relative: true,
  });
  assert.ok(x1);
  assert.equal(x1.byteLength, 11);
  const decodedX1 = decodeInput(x1);
  assert.equal(decodedX1?.type, "mouse-button");
  if (decodedX1?.type === "mouse-button") {
    assert.equal(decodedX1.button, MouseButtonCode.X1);
    assert.equal(decodedX1.down, true);
    assert.equal(decodedX1.relative, true);
  }

  const pad = encodeInput({
    type: "gamepad",
    padIndex: 0,
    buttons: GamepadButtonMask.A | GamepadButtonMask.RB | GamepadButtonMask.DpadUp,
    lx: -16384,
    ly: 32767,
    rx: 1200,
    ry: -800,
    lt: 0,
    rt: 255,
  });
  assert.ok(pad);
  assert.equal(pad.byteLength, 14);
  assert.deepEqual(decodeInput(pad), {
    type: "gamepad",
    padIndex: 0,
    buttons: GamepadButtonMask.A | GamepadButtonMask.RB | GamepadButtonMask.DpadUp,
    lx: -16384,
    ly: 32767,
    rx: 1200,
    ry: -800,
    lt: 0,
    rt: 255,
  });

  const txt = encodeInput({ type: "text", text: "Türkçe ğüşıöç!" });
  assert.ok(txt);
  assert.deepEqual(decodeInput(txt), { type: "text", text: "Türkçe ğüşıöç!" });

  // Extreme clamping for analog steering & triggers
  const clampedPad = encodeInput({
    type: "gamepad",
    padIndex: 0,
    buttons: GamepadButtonMask.Guide | GamepadButtonMask.LStick | GamepadButtonMask.RStick,
    lx: -50000,
    ly: 50000,
    rx: 0,
    ry: 0,
    lt: -10,
    rt: 300,
  });
  assert.ok(clampedPad);
  assert.deepEqual(decodeInput(clampedPad), {
    type: "gamepad",
    padIndex: 0,
    buttons: GamepadButtonMask.Guide | GamepadButtonMask.LStick | GamepadButtonMask.RStick,
    lx: -32768,
    ly: 32767,
    rx: 0,
    ry: 0,
    lt: 0,
    rt: 255,
  });
});

test("stream-config resolves LAN gaming profile vs WAN relay profile", () => {
  const cfg = sanitizeStreamConfig({
    fps: 120,
    preset: "auto",
    contentMode: "gaming",
    scale: "1080p",
  });
  const lan = resolveStreamProfile(cfg, { transport: "lan-direct", sourceHeight: 2160 });
  assert.equal(lan.fps, 120);
  assert.equal(lan.maxBitrateKbps, 40000);
  assert.ok(lan.startBitrateKbps >= 20000);
  assert.equal(lan.contentHint, "motion");
  assert.equal(lan.degradationPreference, "maintain-framerate");
  assert.equal(lan.scaleDownBy, 2);

  const relay = resolveStreamProfile(
    { ...DEFAULT_STREAM_CONFIG, contentMode: "desktop", preset: "auto" },
    { transport: "relay", sourceHeight: 1080 },
  );
  assert.equal(relay.maxBitrateKbps, 8000);
  assert.equal(relay.contentHint, "detail");
  assert.equal(relay.degradationPreference, "maintain-resolution");
});

test("orderVideoCodecs prioritizes hardware H.264 on auto and respects explicit AV1", () => {
  const sample = [
    { mimeType: "video/VP8" },
    { mimeType: "video/rtx" },
    { mimeType: "video/VP9" },
    { mimeType: "video/H264", sdpFmtpLine: "packetization-mode=0;profile-level-id=42001f" },
    { mimeType: "video/H264", sdpFmtpLine: "packetization-mode=1;profile-level-id=42e01f" },
    { mimeType: "video/AV1" },
  ];

  const auto = orderVideoCodecs(sample, "auto");
  assert.equal(auto[0].mimeType, "video/H264");
  assert.ok(auto[0].sdpFmtpLine?.includes("42e01f"));
  assert.equal(auto[auto.length - 1].mimeType, "video/rtx");

  const av1 = orderVideoCodecs(sample, "av1");
  assert.equal(av1[0].mimeType, "video/AV1");
});

test("tuneVideoSdp and tuneAudioSdp inject bitrate & low-latency Opus params", () => {
  const sdp = [
    "v=0",
    "m=video 9 UDP/TLS/RTP/SAVPF 96 97",
    "c=IN IP4 0.0.0.0",
    "a=rtpmap:96 H264/90000",
    "a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1",
    "a=rtpmap:97 rtx/90000",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111",
    "c=IN IP4 0.0.0.0",
    "a=rtpmap:111 opus/48000/2",
    "a=fmtp:111 minptime=10;useinbandfec=1",
  ].join("\r\n");

  const tunedVideo = tuneVideoSdp(sdp, {
    startBitrateKbps: 20000,
    minBitrateKbps: 5000,
    maxBitrateKbps: 35000,
  });
  assert.ok(tunedVideo.includes("b=AS:35000"));
  assert.ok(tunedVideo.includes("x-google-start-bitrate=20000"));
  assert.ok(tunedVideo.includes("x-google-max-bitrate=35000"));

  const tunedAll = tuneAudioSdp(tunedVideo, { bitrateKbps: 192, stereo: true });
  assert.ok(tunedAll.includes("stereo=1;sprop-stereo=1"));
  assert.ok(tunedAll.includes("maxaveragebitrate=192000"));
});

test("normalizeDeviceId formats codes and rejects invalid inputs", () => {
  assert.equal(normalizeDeviceId("rc7x94kp"), "RC7X-94KP");
  assert.equal(normalizeDeviceId("  rc7x-94kp  "), "RC7X-94KP");
  assert.equal(normalizeDeviceId("RC7X 94KP"), "RC7X-94KP");
  assert.equal(normalizeDeviceId("MYHOST123"), "MYHOST123");
  assert.equal(normalizeDeviceId("ab"), "");
  assert.equal(normalizeDeviceId("   "), "");
  assert.equal(normalizeDeviceId("A".repeat(40)), "");
});

test("network transport classification distinguishes LAN direct, LAN P2P, WAN P2P, and Cloudflare Relay", () => {
  assert.ok(DEFAULT_STUN_SERVERS.length > 0);
  assert.equal(isPrivateNetworkAddress("192.168.1.42"), true);
  assert.equal(isPrivateNetworkAddress("10.0.0.5"), true);
  assert.equal(isPrivateNetworkAddress("172.16.4.9"), true);
  assert.equal(isPrivateNetworkAddress("172.32.0.1"), false);
  assert.equal(isPrivateNetworkAddress("8.8.8.8"), false);
  assert.equal(isPrivateNetworkAddress("abcd-1234.local"), true);
  assert.equal(isPrivateNetworkAddress("fe80::1"), true);

  assert.equal(classifyIceCandidatePair(undefined, undefined, true), "lan-direct");
  assert.equal(
    classifyIceCandidatePair(
      { candidateType: "host", address: "192.168.1.42" },
      { candidateType: "prflx", address: "192.168.1.88" },
      false,
    ),
    "lan-p2p",
  );
  assert.equal(
    classifyIceCandidatePair(
      { candidateType: "host", address: "192.168.1.42" },
      { candidateType: "host", address: "peer.local" },
      false,
    ),
    "lan-p2p",
  );
  assert.equal(
    classifyIceCandidatePair(
      { candidateType: "srflx", address: "203.0.113.10" },
      { candidateType: "srflx", address: "198.51.100.22" },
      false,
    ),
    "wan-p2p",
  );
  assert.equal(
    classifyIceCandidatePair(
      { candidateType: "relay", address: "162.159.192.1" },
      { candidateType: "srflx", address: "198.51.100.22" },
      false,
    ),
    "relay",
  );

  assert.equal(formatTransportLabel("lan-direct"), "Yerel Ağ (Doğrudan)");
  assert.equal(formatTransportLabel("lan-p2p"), "Yerel Ağ (P2P)");
  assert.equal(formatTransportLabel("wan-p2p"), "İnternet (Doğrudan P2P)");
  assert.equal(formatTransportLabel("relay"), "Cloudflare Relay");
  assert.equal(getTransportTone("lan-p2p"), "green");
  assert.equal(getTransportTone("wan-p2p"), "cyan");
  assert.equal(getTransportTone("relay"), "amber");
});
