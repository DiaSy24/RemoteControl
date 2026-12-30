import test from "node:test";
import assert from "node:assert/strict";
import { GamepadButtonMask } from "@remotecontrol/shared";
import {
  BUILTIN_PROFILES,
  FULL_XBOX_CONTROLS,
  STEERING_WHEEL_CONTROLS,
  addAllXboxControls,
  addControlToList,
  applyControlXboxBinding,
  applyXboxRacingMapping,
  clampPosition,
  createCustomProfile,
  createDefaultStore,
  deleteCustomProfile,
  formatControlBindingBadge,
  getControlXboxBindingKey,
  removeControlFromList,
  resetBuiltinProfile,
  resizeControl,
} from "../src/joystick-layout.ts";
import {
  DEFAULT_STEERING_CONFIG,
  OneEuroSteeringFilter,
  computeRawSteeringDeg,
  computeSteeringAngle,
  mapSteeringToAxis,
} from "../src/steering-gyro.ts";
import { resolveScreenOrientation } from "../src/orientation.ts";

test("steering gyro computes landscape-primary (90°) and landscape-secondary (270°) signs", () => {
  assert.ok(Math.abs(computeRawSteeringDeg(30, 90) - 30) < 0.01);
  assert.ok(Math.abs(computeRawSteeringDeg(-25, 90) - -25) < 0.01);
  // Flipping phone 180° to landscape-secondary (270°) reverses raw beta sign so right turn stays positive
  assert.ok(Math.abs(computeRawSteeringDeg(-30, 270) - 30) < 0.01);
  assert.ok(Math.abs(computeRawSteeringDeg(25, 270) - -25) < 0.01);
});

test("steering gyro stays continuous when phone tilts past vertical (beta > 90°)", () => {
  // Beta crossing 90° (e.g. 150° corresponds to 30° elevation on opposite side of vertical)
  const near = computeRawSteeringDeg(30, 90);
  const pastVertical = computeRawSteeringDeg(150, 90);
  assert.ok(Math.abs(near - pastVertical) < 0.01);
});

test("steering gyro calibration offset, invert, deadzone, and axis clamping", () => {
  const centered = computeSteeringAngle(10, 90, 10, false);
  assert.ok(Math.abs(centered) < 0.01);

  const inverted = computeSteeringAngle(35, 90, 5, true);
  assert.ok(Math.abs(inverted - -30) < 0.01);

  // Inside deadzone -> exact 0
  assert.deepEqual(mapSteeringToAxis(1.8, DEFAULT_STEERING_CONFIG), { norm: 0, axis: 0 });
  assert.deepEqual(mapSteeringToAxis(-2, DEFAULT_STEERING_CONFIG), { norm: 0, axis: 0 });

  // Beyond maxAngleDeg -> clamped to full ±32767
  const fullRight = mapSteeringToAxis(85, DEFAULT_STEERING_CONFIG);
  assert.equal(fullRight.norm, 1);
  assert.equal(fullRight.axis, 32767);

  const fullLeft = mapSteeringToAxis(-85, DEFAULT_STEERING_CONFIG);
  assert.equal(fullLeft.norm, -1);
  assert.equal(fullLeft.axis, -32767);

  // Mid angle without anti-deadzone -> monotonic partial deflection
  const half = mapSteeringToAxis(29, { maxAngleDeg: 55, deadzoneDeg: 3, linearity: 1, antiDeadzone: 0 });
  assert.ok(half.norm > 0.45 && half.norm < 0.55);

  // Anti-deadzone lifts small tilts past game XInput deadzone immediately
  const justPastDz = mapSteeringToAxis(3, { maxAngleDeg: 45, deadzoneDeg: 2, linearity: 1, antiDeadzone: 0.12 });
  assert.ok(justPastDz.norm >= 0.12 && justPastDz.norm < 0.18);
});

test("OneEuroSteeringFilter responds rapidly to fast turns with bounded prediction", () => {
  const f = new OneEuroSteeringFilter();
  f.filter(0, 0, "instant", 2);
  // Rapid 30° steering turn over 33ms (2 frames at 60Hz)
  const step1 = f.filter(15, 16.6, "instant", 2);
  const step2 = f.filter(30, 33.3, "instant", 2);
  // Must track aggressively (far faster than legacy 0.35 EMA which only reached ~14.7° at step2)
  assert.ok(step1 > 8, `expected fast response on step1, got ${step1}`);
  assert.ok(step2 > 24, `expected near-instant tracking on step2, got ${step2}`);
  // Bounded clamping: never exceeds ±90°
  assert.ok(step2 <= 36, `prediction lead must stay tightly bounded, got ${step2}`);
});

test("applyXboxRacingMapping switches between Modern (RT/LT) and Classic NFS (A/X) and supports per-control rebinding", () => {
  const classic = applyXboxRacingMapping(STEERING_WHEEL_CONTROLS, "classic-nfs");
  const gasC = classic.find((c) => c.id === "gas")!;
  const brakeC = classic.find((c) => c.id === "brake")!;
  const hbC = classic.find((c) => c.id === "handbrake")!;
  const nitroC = classic.find((c) => c.id === "nitro")!;

  assert.equal(getControlXboxBindingKey(gasC), "a");
  assert.equal(gasC.kind, "gamepad-button");
  assert.equal(gasC.shape, "pedal");
  assert.equal(formatControlBindingBadge(gasC), "A");

  assert.equal(getControlXboxBindingKey(brakeC), "x");
  assert.equal(getControlXboxBindingKey(hbC), "lt");
  assert.equal(getControlXboxBindingKey(nitroC), "rt");

  const modern = applyXboxRacingMapping(classic, "modern");
  assert.equal(getControlXboxBindingKey(modern.find((c) => c.id === "gas")!), "rt");
  assert.equal(getControlXboxBindingKey(modern.find((c) => c.id === "brake")!), "lt");
  assert.equal(getControlXboxBindingKey(modern.find((c) => c.id === "handbrake")!), "a");
  assert.equal(getControlXboxBindingKey(modern.find((c) => c.id === "nitro")!), "x");

  // Single-control rebinding (e.g. rebind Nitro to B)
  const rebound = applyControlXboxBinding(nitroC, "b");
  assert.equal(getControlXboxBindingKey(rebound), "b");
  assert.equal(rebound.kind, "gamepad-button");
  assert.equal(rebound.buttonMask, GamepadButtonMask.B);

  // resetBuiltinProfile preserves selected xboxRacingMapping for steering-wheel
  const resetClassic = resetBuiltinProfile("steering-wheel", "classic-nfs")!;
  assert.equal(getControlXboxBindingKey(resetClassic.controls.find((c) => c.id === "gas")!), "a");
  assert.equal(getControlXboxBindingKey(resetClassic.controls.find((c) => c.id === "brake")!), "x");
  assert.equal(getControlXboxBindingKey(resetClassic.controls.find((c) => c.id === "handbrake")!), "lt");
  assert.equal(getControlXboxBindingKey(resetClassic.controls.find((c) => c.id === "nitro")!), "rt");

  const resetModern = resetBuiltinProfile("steering-wheel", "modern")!;
  assert.equal(getControlXboxBindingKey(resetModern.controls.find((c) => c.id === "gas")!), "rt");
  assert.equal(getControlXboxBindingKey(resetModern.controls.find((c) => c.id === "brake")!), "lt");
});

test("joystick layout addAllXboxControls adds missing Xbox buttons without duplicating existing ones", () => {
  const fromEmpty = addAllXboxControls([]);
  assert.equal(fromEmpty.length, FULL_XBOX_CONTROLS.length);

  // Running again on full set adds zero duplicates
  const idempotent = addAllXboxControls(fromEmpty);
  assert.equal(idempotent.length, FULL_XBOX_CONTROLS.length);

  // Starting from steering wheel (which already has LT/RT pedals + A/X/Y/LB/RB/Start/Back)
  const wheelProfile = BUILTIN_PROFILES.find((p) => p.id === "steering-wheel")!;
  const expanded = addAllXboxControls(wheelProfile.controls);
  // Existing LT/RT pedals should not be duplicated with pill LT/RT
  const rtControls = expanded.filter((c) => c.kind === "gamepad-trigger" && c.trigger === "rt");
  assert.equal(rtControls.length, 1);
  // Missing sticks, D-Pad, B, L3, R3, Guide must now be present
  assert.ok(expanded.some((c) => c.kind === "gamepad-stick" && c.stick === "left"));
  assert.ok(expanded.some((c) => c.kind === "gamepad-stick" && c.stick === "right"));
  assert.ok(expanded.some((c) => c.kind === "gamepad-dpad"));
  assert.ok(expanded.some((c) => c.buttonMask === GamepadButtonMask.B));
  assert.ok(expanded.some((c) => c.buttonMask === GamepadButtonMask.Guide));
});

test("joystick layout add/remove/resize/clamp and custom profile management", () => {
  const { controls: c1, added } = addControlToList([], {
    label: "H",
    kind: "key",
    keyCode: "KeyH",
    x: 150,
    y: -10,
    w: 50,
    h: 50,
    shape: "circle",
  });
  assert.equal(c1.length, 1);
  assert.deepEqual(clampPosition(added.x, added.y), { x: 96, y: 8 });

  const resized = resizeControl(added, 20);
  assert.equal(resized.w, 70);
  assert.equal(resized.h, 70);

  const afterRemove = removeControlFromList(c1, added.id);
  assert.equal(afterRemove.length, 0);

  // Profiles: create custom, cannot delete builtin, can delete custom
  let store = createDefaultStore();
  const initialCount = store.profiles.length;
  store = createCustomProfile(store, "ETS2 Özel", store.profiles[1]);
  assert.equal(store.profiles.length, initialCount + 1);
  const customId = store.activeProfileId;

  // Builtin deletion is ignored
  const afterBuiltinDel = deleteCustomProfile(store, "full-xbox");
  assert.equal(afterBuiltinDel.profiles.length, initialCount + 1);

  // Custom deletion works and switches activeProfileId safely
  const afterCustomDel = deleteCustomProfile(store, customId);
  assert.equal(afterCustomDel.profiles.length, initialCount);
  assert.notEqual(afterCustomDel.activeProfileId, customId);
});

test("resolveScreenOrientation matches connected remote screen aspect ratio with video fallback", () => {
  // Landscape remote monitor -> landscape
  assert.equal(resolveScreenOrientation({ width: 2560, height: 1440 }, null), "landscape");
  assert.equal(resolveScreenOrientation({ width: 1920, height: 1080 }, { videoWidth: 1080, videoHeight: 1920 }), "landscape");

  // Portrait (vertical) remote monitor -> portrait
  assert.equal(resolveScreenOrientation({ width: 1080, height: 1920 }, null), "portrait");
  assert.equal(resolveScreenOrientation({ width: 1080, height: 1080 }, null), "portrait");

  // Fallback to decoded video dimensions when screen metadata is absent
  assert.equal(resolveScreenOrientation(null, { videoWidth: 1920, videoHeight: 1080 }), "landscape");
  assert.equal(resolveScreenOrientation(null, { videoWidth: 720, videoHeight: 1280 }), "portrait");
  assert.equal(resolveScreenOrientation(null, null), null);
  assert.equal(resolveScreenOrientation({ width: 0, height: 0 }, { videoWidth: 0, videoHeight: 0 }), null);
});

test("steering gyro portrait fallback uses gamma roll when landscape lock is unavailable", () => {
  assert.ok(Math.abs(computeRawSteeringDeg(85, 0, 28) - 28) < 0.01);
  assert.ok(Math.abs(computeRawSteeringDeg(85, 0, -35) - -35) < 0.01);
  assert.ok(Math.abs(computeRawSteeringDeg(85, 180, 25) - -25) < 0.01);
});
