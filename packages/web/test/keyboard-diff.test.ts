import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_SANE_BACKSPACES,
  PAD,
  PAD_CHAR,
  PAD_LENGTH,
  computeSoftFieldDiff,
  splitField,
} from "../src/keyboard-diff.ts";

test("splitField separates U+001C padding from user text regardless of position", () => {
  const res = splitField(`${PAD_CHAR.repeat(10)}merhaba${PAD_CHAR.repeat(5)} dünya`);
  assert.equal(res.padCount, 15);
  assert.equal(res.text, "merhaba dünya");
});

test("Case A: normal append and backspace including Turkish characters", () => {
  const step1 = computeSoftFieldDiff(PAD_LENGTH, "", `${PAD}ğüşıöç`, "insertText");
  assert.equal(step1.diffCase, "A");
  assert.equal(step1.totalBackspaces, 0);
  assert.equal(step1.added, "ğüşıöç");
  assert.equal(step1.safetyResync, false);

  const step2 = computeSoftFieldDiff(step1.padCount, step1.text, `${PAD}ğüşı`, "deleteContentBackward");
  assert.equal(step2.diffCase, "A");
  assert.equal(step2.totalBackspaces, 2);
  assert.equal(step2.added, "");
});

test("Backspace on empty text consumes padding and emits Backspace only for delete inputTypes", () => {
  const del = computeSoftFieldDiff(PAD_LENGTH, "", PAD_CHAR.repeat(PAD_LENGTH - 1), "deleteContentBackward");
  assert.equal(del.diffCase, "A");
  assert.equal(del.totalBackspaces, 1);
  assert.equal(del.added, "");
  assert.equal(del.padCount, PAD_LENGTH - 1);

  // Insert-type IME rewrite shrinking padding must NOT emit spurious Backspaces
  const ins = computeSoftFieldDiff(PAD_LENGTH, "", `${PAD_CHAR.repeat(PAD_LENGTH - 4)}a`, "insertCompositionText");
  assert.equal(ins.totalBackspaces, 0);
  assert.equal(ins.added, "a");
});

test("Case B: Samsung Keyboard leading-edge insert sends only newly typed char with 0 Backspaces", () => {
  // User typed "r", then Samsung prepended "k" before "r" -> "kr"
  const step = computeSoftFieldDiff(PAD_LENGTH, "r", `${PAD}kr`, "insertText");
  assert.equal(step.diffCase, "B");
  assert.equal(step.totalBackspaces, 0);
  assert.equal(step.added, "k");
});

test("Case C: Gboard mid-word autocorrect deletes and replays surviving suffix", () => {
  const step = computeSoftFieldDiff(PAD_LENGTH, "merahba", `${PAD}merhaba`, "insertReplacementText");
  assert.equal(step.diffCase, "C");
  // Common prefix is "mer" (3), before length is 7 -> 4 Backspaces + "haba"
  assert.equal(step.totalBackspaces, 4);
  assert.equal(step.added, "haba");
});

test("Surrogate pair emoji are not split during diff", () => {
  const step1 = computeSoftFieldDiff(PAD_LENGTH, "", `${PAD}🚀`, "insertText");
  assert.equal(step1.totalBackspaces, 0);
  assert.equal(step1.added, "🚀");

  const step2 = computeSoftFieldDiff(step1.padCount, step1.text, `${PAD}🚀🔥`, "insertText");
  assert.equal(step2.totalBackspaces, 0);
  assert.equal(step2.added, "🔥");

  const step3 = computeSoftFieldDiff(step2.padCount, step2.text, `${PAD}🚀`, "deleteContentBackward");
  assert.equal(step3.totalBackspaces, 1);
  assert.equal(step3.added, "");
});

test("Safety valve triggers resync instead of Backspace storm", () => {
  const longText = "a".repeat(MAX_SANE_BACKSPACES + 10);
  const step = computeSoftFieldDiff(PAD_LENGTH, longText, PAD, "deleteContentBackward");
  assert.equal(step.safetyResync, true);
});
