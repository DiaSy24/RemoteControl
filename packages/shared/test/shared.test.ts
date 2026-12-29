import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeInput,
  encodeInput,
  GamepadButtonMask,
  MouseButtonCode,
  normalizeDeviceId,
  orderVideoCodecs,
  resolveStreamProfile,
  sanitizeStreamConfig,
  tuneAudioSdp,
  tuneVideoSdp,
  DEFAULT_STREAM_CONFIG,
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
