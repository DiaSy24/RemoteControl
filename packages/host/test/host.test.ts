import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import {
  CURRENT_CONFIG_VERSION,
  createDefaultConfig,
  hashSecret,
  initConfigStore,
  issueResumeToken,
  resolveEffectiveSignalUrl,
  verifyPassword,
  verifyResumeToken,
  verifySecret,
} from "../src/main/config.ts";
import { parseDiscoveryBeacon } from "../src/main/lan-discovery.ts";
import { LanServer } from "../src/main/lan-server.ts";
import { buildMagicPacket } from "../src/main/wol.ts";

test("config scrypt secret hashing, password verification, and resume tokens", () => {
  const { hash, salt } = hashSecret("SuperSecret123");
  assert.equal(verifySecret("SuperSecret123", hash, salt), true);
  assert.equal(verifySecret("WrongPass", hash, salt), false);

  const cfg = createDefaultConfig();
  assert.ok(cfg.initialPasswordHint);
  assert.equal(verifyPassword(cfg.initialPasswordHint!, cfg), true);
  assert.equal(verifyPassword("wrong", cfg), false);

  const token = issueResumeToken("Pixel 9", cfg);
  assert.equal(verifyResumeToken(token, cfg), true);
  assert.equal(verifyResumeToken("invalid-token", cfg), false);
});

test("LanDiscovery beacon parser validates and rejects malformed packets", () => {
  const valid = parseDiscoveryBeacon(
    JSON.stringify({
      v: 1,
      deviceId: "RC7X-94KP",
      hostName: "GAMING-PC",
      lanPort: 48210,
      screensCount: 2,
      maxRefreshRate: 144,
      ts: Date.now(),
    }),
  );
  assert.ok(valid);
  assert.equal(valid.hostName, "GAMING-PC");
  assert.equal(valid.maxRefreshRate, 144);

  assert.equal(parseDiscoveryBeacon("not-json"), null);
  assert.equal(parseDiscoveryBeacon(JSON.stringify({ v: 2, deviceId: "X" })), null);
});

test("buildMagicPacket creates valid 102-byte WoL packet", () => {
  const pkt = buildMagicPacket("AA:BB:CC:11:22:33");
  assert.equal(pkt.length, 102);
  for (let i = 0; i < 6; i++) assert.equal(pkt[i], 0xff);
  assert.equal(pkt[6], 0xaa);
  assert.equal(pkt[11], 0x33);
  assert.equal(pkt[96], 0xaa);
  assert.equal(pkt[101], 0x33);
});

test("LanServer serves /api/info, /api/ice, and performs direct WebSocket signaling", async () => {
  let joinedPeer = "";
  let receivedPing = false;

  const server = new LanServer(
    null,
    {
      getInfo: () => ({
        deviceId: "TEST-1234",
        hostName: "TEST-HOST",
        screensCount: 1,
        maxRefreshRate: 120,
        lanPort: 0,
      }),
    },
    {
      onClientJoined: (peerId) => {
        joinedPeer = peerId;
      },
      onClientLeft: () => {},
      onClientSignal: (_peerId, msg) => {
        if (msg.type === "answer") receivedPing = true;
      },
    },
  );

  const port = await server.start(0);
  try {
    const infoRes = await fetch(`http://127.0.0.1:${port}/api/info`);
    assert.equal(infoRes.status, 200);
    const info = (await infoRes.json()) as { deviceId: string; lanDirect: boolean };
    assert.equal(info.deviceId, "TEST-1234");
    assert.equal(info.lanDirect, true);

    const iceRes = await fetch(`http://127.0.0.1:${port}/api/ice`);
    const ice = (await iceRes.json()) as { iceServers: unknown[] };
    assert.deepEqual(ice.iceServers, []);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client`);
    const firstMsg = await new Promise<string>((resolve, reject) => {
      ws.once("message", (data) => resolve(String(data)));
      ws.once("error", reject);
    });
    assert.equal(JSON.parse(firstMsg).type, "host-online");
    assert.ok(joinedPeer.startsWith("lan-"));

    ws.send(JSON.stringify({ type: "answer", peerId: joinedPeer, sdp: "v=0" }));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(receivedPing, true);
    ws.close();
  } finally {
    await server.stop();
  }
});

test("LanServer remains offline after a port conflict and can retry", async () => {
  const createServer = () => new LanServer(null, {
    getInfo: () => ({ deviceId: "TEST", hostName: "Test", screensCount: 1, maxRefreshRate: 60, lanPort: 0 }),
  }, {
    onClientJoined() {},
    onClientLeft() {},
    onClientSignal() {},
  });
  const occupied = createServer();
  const server = createServer();
  const port = await occupied.start(0);
  try {
    await assert.rejects(server.start(port), { code: "EADDRINUSE" });
    assert.equal(server.port, 0);
    await occupied.stop();
    await server.start(port);
    assert.equal(server.port, port);
  } finally {
    await occupied.stop();
    await server.stop();
  }
});

test("config enables WAN by default, migrates v1 configs, and never persists embedded URL", () => {
  const prevEnv = process.env.RC_SIGNAL_URL;
  process.env.RC_SIGNAL_URL = "https://signal.example.test/";
  const dir = mkdtempSync(join(tmpdir(), "rc-cfg-"));
  try {
    const def = createDefaultConfig();
    assert.equal(def.configVersion, CURRENT_CONFIG_VERSION);
    assert.equal(def.wan.enabled, true);
    assert.equal(def.wan.signalUrl, "");
    assert.equal(resolveEffectiveSignalUrl(def), "https://signal.example.test");

    // Simulate legacy v1 config on disk with wan.enabled = false
    const cfgPath = join(dir, "config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        deviceId: "ABCD-1234",
        wan: { enabled: false, signalUrl: "", accessToken: "" },
      }),
      "utf8",
    );

    const migrated = initConfigStore(dir);
    assert.equal(migrated.configVersion, CURRENT_CONFIG_VERSION);
    assert.equal(migrated.wan.enabled, true);
    assert.equal(migrated.wan.signalUrl, "");
    assert.equal(resolveEffectiveSignalUrl(migrated), "https://signal.example.test");

    // Ensure embedded signal URL is never written to disk
    const onDisk = readFileSync(cfgPath, "utf8");
    assert.equal(onDisk.includes("signal.example.test"), false);
  } finally {
    if (prevEnv === undefined) delete process.env.RC_SIGNAL_URL;
    else process.env.RC_SIGNAL_URL = prevEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});
