import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { DEFAULT_STUN_SERVERS, GamepadButtonMask, SCANCODES } from "@remotecontrol/shared";
import { GamepadInjector, type DirectVigemClientLike } from "../src/main/gamepad.ts";
import {
  IOCTL_VIGEM_BASE,
  IOCTL_VIGEM_CHECK_VERSION,
  IOCTL_VIGEM_PLUGIN_TARGET,
  IOCTL_VIGEM_UNPLUG_TARGET,
  IOCTL_VIGEM_WAIT_DEVICE_READY,
  IOCTL_XUSB_SUBMIT_REPORT,
  buildXusbSubmitReportBuffer,
  isInvalidHandle,
  makeOverlapped,
} from "../src/main/vigem.ts";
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
import {
  instanceBridgePath,
  requestRunningInstanceFocus,
  startInstanceFocusServer,
} from "../src/main/instance-bridge.ts";
import { LanServer } from "../src/main/lan-server.ts";
import { WanSignalingClient } from "../src/main/signaling.ts";
import {
  NO_AUTO_ELEVATE_FLAG,
  RELAUNCH_WAIT_PID_FLAG,
  SHOW_DASHBOARD_FLAG,
  buildRelaunchArgs,
  parseRelaunchWaitPid,
} from "../src/main/uac.ts";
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

test("WanSignalingClient skips /api/ice for direct P2P and requests relay=1 only on TURN fallback", async () => {
  const iceCalls: string[] = [];
  const server = http.createServer((req, res) => {
    iceCalls.push(req.url ?? "");
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        iceServers: [{ urls: ["turn:turn.cloudflare.com:3478"], username: "u", credential: "c" }],
      }),
    );
  });
  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", (ws) => {
    ws.send("pong");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  const receivedMessages: unknown[] = [];
  const client = new WanSignalingClient({
    onStatus: () => {},
    onMessage: (m) => receivedMessages.push(m),
  });

  try {
    client.configure({
      enabled: true,
      signalUrl: `http://127.0.0.1:${port}`,
      deviceId: "RC7X-94KP",
      accessToken: "tok",
    });

    // Phase 1 (direct P2P): must return STUN locally without hitting /api/ice
    const directIce = await client.fetchIceServers(false);
    assert.deepEqual(directIce, DEFAULT_STUN_SERVERS);
    assert.equal(iceCalls.length, 0);

    // Phase 3 (TURN fallback): must hit /api/ice with relay=1
    const relayIce = await client.fetchIceServers(true);
    assert.equal(iceCalls.length, 1);
    assert.ok(iceCalls[0].includes("/api/ice"));
    assert.ok(iceCalls[0].includes("relay=1"));
    assert.ok(iceCalls[0].includes("deviceId=RC7X-94KP"));
    assert.equal(relayIce[0].username, "u");

    // Plain-text "pong" from DO Hibernation auto-response must be ignored cleanly
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(receivedMessages.length, 0);
  } finally {
    client.stop();
    wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("generated desktop, tray, and mobile PWA icons exist with valid headers and sizes", () => {
  const testDir = dirname(fileURLToPath(import.meta.url));
  const hostBuild = resolve(testDir, "../build");
  const webPublic = resolve(testDir, "../../web/public");

  const assertPng = (filePath: string, expectedSize: number) => {
    assert.equal(existsSync(filePath), true, `Missing PNG: ${filePath}`);
    const buf = readFileSync(filePath);
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(buf.readUInt32BE(16), expectedSize, `Width mismatch for ${filePath}`);
    assert.equal(buf.readUInt32BE(20), expectedSize, `Height mismatch for ${filePath}`);
  };

  const assertIco = (filePath: string, minFrames: number) => {
    assert.equal(existsSync(filePath), true, `Missing ICO: ${filePath}`);
    const buf = readFileSync(filePath);
    assert.equal(buf.readUInt16LE(0), 0);
    assert.equal(buf.readUInt16LE(2), 1);
    assert.ok(buf.readUInt16LE(4) >= minFrames, `Expected >=${minFrames} ICO frames in ${filePath}`);
  };

  assertIco(join(hostBuild, "icon.ico"), 7);
  assertPng(join(hostBuild, "icon.png"), 512);
  assertPng(join(hostBuild, "tray-16.png"), 16);
  assertPng(join(hostBuild, "tray-32.png"), 32);

  assertIco(join(webPublic, "favicon.ico"), 3);
  assertPng(join(webPublic, "favicon-32x32.png"), 32);
  assertPng(join(webPublic, "apple-touch-icon.png"), 180);
  assertPng(join(webPublic, "pwa-192x192.png"), 192);
  assertPng(join(webPublic, "pwa-512x512.png"), 512);
  assertPng(join(webPublic, "pwa-maskable-192x192.png"), 192);
  assertPng(join(webPublic, "pwa-maskable-512x512.png"), 512);

  const svg = readFileSync(join(webPublic, "icon.svg"), "utf-8");
  assert.ok(svg.includes("#245fce"), "icon.svg must use brand blue #245fce");
  assert.ok(svg.includes("M10 17H2V5h16v3"), "icon.svg must contain the devices glyph path");
});

test("ViGEmBus IOCTL codes and XUSB_SUBMIT_REPORT binary layout match BusShared.h", () => {
  assert.equal(IOCTL_VIGEM_BASE, 0x801);
  assert.equal(IOCTL_VIGEM_PLUGIN_TARGET, 0x002aa004);
  assert.equal(IOCTL_VIGEM_UNPLUG_TARGET, 0x002aa008);
  assert.equal(IOCTL_VIGEM_CHECK_VERSION, 0x002aa00c);
  assert.equal(IOCTL_VIGEM_WAIT_DEVICE_READY, 0x002aa010);
  // IOCTL_VIGEM_BASE (0x801) + 0x201 = 0xA02 -> CTL_CODE(0x2a, 0xa02, 0, 2) = 0x002aa808
  assert.equal(IOCTL_XUSB_SUBMIT_REPORT, 0x002aa808);

  // koffi intptr_t returns JS numbers for values within MAX_SAFE_INTEGER and bigint outside.
  assert.equal(isInvalidHandle(0), true);
  assert.equal(isInvalidHandle(-1), true);
  assert.equal(isInvalidHandle(0n), true);
  assert.equal(isInvalidHandle(-1n), true);
  assert.equal(isInvalidHandle(740), false);
  assert.equal(isInvalidHandle(740n), false);

  const ovNum = makeOverlapped(740);
  const ovBig = makeOverlapped(740n);
  assert.deepEqual(ovNum, ovBig);

  const buf = buildXusbSubmitReportBuffer(1, {
    wButtons: 0x1000,
    bLeftTrigger: 40,
    bRightTrigger: 255,
    sThumbLX: -16384,
    sThumbLY: 32767,
    sThumbRX: 0,
    sThumbRY: -500,
  });
  assert.equal(buf.byteLength, 20);
  const dv = new DataView(buf.buffer);
  assert.equal(dv.getUint32(0, true), 20);
  assert.equal(dv.getUint32(4, true), 1);
  assert.equal(dv.getUint16(8, true), 0x1000);
  assert.equal(dv.getUint8(10), 40);
  assert.equal(dv.getUint8(11), 255);
  assert.equal(dv.getInt16(12, true), -16384);
  assert.equal(dv.getInt16(14, true), 32767);
  assert.equal(dv.getInt16(16, true), 0);
  assert.equal(dv.getInt16(18, true), -500);
});

test("GamepadInjector keyboard fallback maps racing-arrows (NFS), racing-wasd, and fps profiles accurately", () => {
  const keys = new Map<string, boolean>();
  const mouse = new Map<string, boolean>();
  const scanToCode = new Map<string, string>(
    Object.entries(SCANCODES).map(([code, e]) => [`${e.scan}:${e.extended}`, code]),
  );

  const injector = new GamepadInjector({
    disableVigem: true,
    sink: {
      sendKeyScan(scan, extended, down) {
        const code = scanToCode.get(`${scan}:${extended}`) ?? `${scan}:${extended}`;
        keys.set(code, down);
      },
      sendMouseButton(btn, down) {
        mouse.set(btn, down);
      },
      sendMouseMoveRelative() {},
    },
  });

  const base = { type: "gamepad" as const, padIndex: 0, buttons: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 };

  // 1. Default racing-arrows (NFS Most Wanted): gentle GAZ (rt=40) -> ArrowUp (NOT LMB), steering -> ArrowLeft/Right
  injector.setKeyProfile("racing-arrows");
  injector.inject({ ...base, rt: 40, lx: -12000, buttons: GamepadButtonMask.A | GamepadButtonMask.X });
  assert.equal(keys.get("ArrowUp"), true);
  assert.equal(keys.get("ArrowLeft"), true);
  assert.equal(keys.get("ArrowRight") ?? false, false);
  assert.equal(keys.get("Space"), true);
  assert.equal(keys.get("AltLeft"), true);
  assert.equal(mouse.get("left") ?? false, false);

  // Switch profile -> previously held keys must be cleanly released
  injector.setKeyProfile("racing-wasd");
  assert.equal(keys.get("ArrowUp"), false);
  assert.equal(keys.get("ArrowLeft"), false);
  assert.equal(keys.get("Space"), false);
  assert.equal(keys.get("AltLeft"), false);

  // 2. racing-wasd (Forza/GTA/ETS2): GAZ -> KeyW, FREN -> KeyS, right steer -> KeyD
  injector.inject({ ...base, rt: 200, lx: 18000 });
  assert.equal(keys.get("KeyW"), true);
  assert.equal(keys.get("KeyD"), true);
  assert.equal(mouse.get("left") ?? false, false);

  injector.inject({ ...base, lt: 180, lx: 0 });
  assert.equal(keys.get("KeyW"), false);
  assert.equal(keys.get("KeyS"), true);
  assert.equal(keys.get("KeyD"), false);

  // 3. fps profile: RT -> left mouse, LT -> right mouse, LS -> WASD
  injector.setKeyProfile("fps");
  assert.equal(keys.get("KeyS"), false);
  injector.inject({ ...base, rt: 200, lt: 150, ly: -20000 });
  assert.equal(mouse.get("left"), true);
  assert.equal(mouse.get("right"), true);
  assert.equal(keys.get("KeyW"), true);

  injector.dispose();
  assert.equal(mouse.get("left"), false);
  assert.equal(mouse.get("right"), false);
  assert.equal(keys.get("KeyW"), false);
});

test("GamepadInjector setMode releases held inputs and switches cleanly between modes", () => {
  const keys = new Map<string, boolean>();
  const scanToCode = new Map<string, string>(
    Object.entries(SCANCODES).map(([code, e]) => [`${e.scan}:${e.extended}`, code]),
  );

  const injector = new GamepadInjector({
    disableVigem: true,
    sink: {
      sendKeyScan(scan, extended, down) {
        const code = scanToCode.get(`${scan}:${extended}`) ?? `${scan}:${extended}`;
        keys.set(code, down);
      },
      sendMouseButton() {},
      sendMouseMoveRelative() {},
    },
  });

  injector.setKeyProfile("racing-arrows");
  injector.inject({
    type: "gamepad",
    padIndex: 0,
    buttons: GamepadButtonMask.A,
    lx: 20000,
    ly: 0,
    rx: 0,
    ry: 0,
    lt: 0,
    rt: 255,
  });
  assert.equal(keys.get("ArrowUp"), true);
  assert.equal(keys.get("ArrowRight"), true);
  assert.equal(keys.get("Space"), true);

  // Switching mode must release all currently held keys
  assert.equal(injector.setMode("keyboard-mouse"), "keyboard-mouse");
  assert.equal(keys.get("ArrowUp"), false);
  assert.equal(keys.get("ArrowRight"), false);
  assert.equal(keys.get("Space"), false);

  // When ViGEm is disabled, requesting auto/vigem falls back gracefully to keyboard-mouse
  assert.equal(injector.setMode("vigem"), "keyboard-mouse");
  assert.equal(injector.setMode("auto"), "keyboard-mouse");
  injector.dispose();
});

test("GamepadInjector alwaysPlugVigem plugs on startup, preserves target in keyboard-mouse mode, and recovers only after consecutive failures", () => {
  let plugged = false;
  let plugCount = 0;
  let unplugCount = 0;
  let failReports = false;
  let lastErrorCode = 0;
  let failNextPlug = false;
  const submitted: Array<{ wButtons: number; bRightTrigger: number; sThumbLX: number }> = [];

  const mockVigem: DirectVigemClientLike = {
    get isTargetPlugged() {
      return plugged;
    },
    get targetSerial() {
      return plugged ? 1 : 0;
    },
    get lastErrorCode() {
      return lastErrorCode;
    },
    ensureXbox360Target() {
      if (plugged) return true;
      if (failNextPlug) {
        lastErrorCode = 1167;
        return false;
      }
      plugged = true;
      lastErrorCode = 0;
      plugCount++;
      return true;
    },
    updateXbox360(report) {
      if (failReports) {
        lastErrorCode = 21;
        return false;
      }
      lastErrorCode = 0;
      submitted.push({
        wButtons: report.wButtons,
        bRightTrigger: report.bRightTrigger,
        sThumbLX: report.sThumbLX,
      });
      return true;
    },
    unplugTarget() {
      if (plugged) {
        plugged = false;
        unplugCount++;
      }
    },
    dispose() {
      this.unplugTarget();
    },
  };

  const injector = new GamepadInjector({
    alwaysPlugVigem: true,
    directVigemFactory: () => mockVigem,
    sink: { sendKeyScan() {}, sendMouseButton() {}, sendMouseMoveRelative() {} },
  });

  // Plugged immediately on startup for DirectInput games (e.g. NFS MW 2005)
  assert.equal(injector.isTargetPlugged, true);
  assert.equal(plugCount, 1);
  assert.equal(injector.backend, "vigem");

  // Switching to keyboard-mouse keeps target plugged (neutral) when alwaysPlugVigem=true
  assert.equal(injector.setMode("keyboard-mouse"), "keyboard-mouse");
  assert.equal(injector.isTargetPlugged, true);
  assert.equal(unplugCount, 0);

  // Disabling alwaysPlugVigem unplugs target; re-enabling plugs it back
  assert.equal(injector.setAlwaysPlugVigem(false), false);
  assert.equal(unplugCount, 1);
  assert.equal(injector.setAlwaysPlugVigem(true), true);
  assert.equal(plugCount, 2);

  // Switch back to vigem and submit a valid report
  assert.equal(injector.setMode("vigem"), "vigem");
  const ev = {
    type: "gamepad" as const,
    padIndex: 0,
    buttons: GamepadButtonMask.A,
    lx: 12000,
    ly: 0,
    rx: 0,
    ry: 0,
    lt: 0,
    rt: 200,
  };
  injector.inject(ev);
  assert.equal(injector.getDiagnostics().reportsSubmitted, 1);
  assert.equal(injector.getDiagnostics().reportsFailed, 0);

  // 1-2 transient failures must NOT unplug the virtual target
  failReports = true;
  const unplugsBefore = unplugCount;
  injector.inject(ev);
  injector.inject(ev);
  assert.equal(unplugCount, unplugsBefore);
  assert.equal(injector.getDiagnostics().reportsFailed, 2);

  // 3rd consecutive failure triggers recovery
  injector.inject(ev);
  assert.ok(unplugCount > unplugsBefore);
  assert.equal(injector.getDiagnostics().reportsFailed, 3);
  assert.equal(injector.getDiagnostics().lastError, 21);

  // If plugging fails during setMode("vigem"), backend honestly falls back to keyboard-mouse
  failReports = false;
  injector.setAlwaysPlugVigem(false);
  failNextPlug = true;
  assert.equal(injector.setMode("vigem"), "keyboard-mouse");
  assert.equal(injector.isTargetPlugged, false);
  assert.equal(injector.getDiagnostics().lastError, 1167);

  injector.dispose();
});

test("config persists alwaysPlugXboxController defaulting to true", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-xbox-cfg-"));
  try {
    const def = createDefaultConfig();
    assert.equal(def.alwaysPlugXboxController, true);

    writeFileSync(join(dir, "config.json"), JSON.stringify({ alwaysPlugXboxController: false }), "utf8");
    const loaded = initConfigStore(dir);
    assert.equal(loaded.alwaysPlugXboxController, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("instance-bridge focuses running instance across loopback with token auth and cleans up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-inst-"));
  let focusCount = 0;
  const server = await startInstanceFocusServer(dir, () => {
    focusCount++;
  });
  try {
    assert.equal(existsSync(instanceBridgePath(dir)), true);

    const ok = await requestRunningInstanceFocus(dir);
    assert.equal(ok, true);
    assert.equal(focusCount, 1);

    // Wrong token must be rejected
    const badRes = await fetch(`http://127.0.0.1:${server.port}/focus`, {
      method: "POST",
      headers: { "X-RC-Token": "wrong-token" },
    });
    assert.equal(badRes.status, 403);
    assert.equal(focusCount, 1);
  } finally {
    await server.stop();
  }

  assert.equal(existsSync(instanceBridgePath(dir)), false);
  assert.equal(await requestRunningInstanceFocus(dir), false);
  rmSync(dir, { recursive: true, force: true });
});

test("uac relaunch arg helpers parse wait PID and strip internal/minimized flags", () => {
  assert.equal(parseRelaunchWaitPid(["exe", "--foo", `${RELAUNCH_WAIT_PID_FLAG}4321`]), 4321);
  assert.equal(parseRelaunchWaitPid(["exe", `${RELAUNCH_WAIT_PID_FLAG}bad`]), null);
  assert.equal(parseRelaunchWaitPid(["exe"]), null);

  const built = buildRelaunchArgs(
    ["RemoteControl.exe", "--minimized", `${RELAUNCH_WAIT_PID_FLAG}111`, SHOW_DASHBOARD_FLAG, NO_AUTO_ELEVATE_FLAG, "--custom"],
    { waitPid: 9876, forceShowDashboard: true },
  );
  assert.deepEqual(built, ["--custom", `${RELAUNCH_WAIT_PID_FLAG}9876`, SHOW_DASHBOARD_FLAG]);

  const preservedMin = buildRelaunchArgs(
    ["RemoteControl.exe", "--minimized"],
    { waitPid: 555, forceShowDashboard: false },
  );
  assert.deepEqual(preservedMin, ["--minimized", `${RELAUNCH_WAIT_PID_FLAG}555`]);
});

test("config persists runAsAdmin flag defaulting to false", () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-admin-cfg-"));
  try {
    const def = createDefaultConfig();
    assert.equal(def.runAsAdmin, false);

    writeFileSync(join(dir, "config.json"), JSON.stringify({ runAsAdmin: true }), "utf8");
    const loaded = initConfigStore(dir);
    assert.equal(loaded.runAsAdmin, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("LanServer sets no-cache on PWA shell/SW files and immutable cache on hashed assets", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-static-"));
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>RC</title>", "utf8");
  writeFileSync(join(dir, "sw.js"), "self.skipWaiting();", "utf8");
  writeFileSync(join(dir, "registerSW.js"), "// sw", "utf8");
  writeFileSync(join(dir, "manifest.webmanifest"), "{}", "utf8");
  writeFileSync(join(dir, "assets", "index-abc123.js"), "console.log(1);", "utf8");

  const server = new LanServer(
    dir,
    {
      getInfo: () => ({ deviceId: "TEST", hostName: "Test", screensCount: 1, maxRefreshRate: 60, lanPort: 0 }),
    },
    { onClientJoined() {}, onClientLeft() {}, onClientSignal() {} },
  );
  const port = await server.start(0);
  try {
    for (const p of ["/", "/index.html", "/sw.js", "/registerSW.js", "/manifest.webmanifest"]) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-cache, no-store, must-revalidate", `Wrong Cache-Control for ${p}`);
    }
    const assetRes = await fetch(`http://127.0.0.1:${port}/assets/index-abc123.js`);
    assert.equal(assetRes.status, 200);
    assert.equal(assetRes.headers.get("cache-control"), "public, max-age=31536000, immutable");
  } finally {
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
