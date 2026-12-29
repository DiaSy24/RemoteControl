// Pure diff engine for the hidden soft-keyboard <textarea> (ported from RemotePlay).
//
// Keeps the field pre-filled with inert U+001C padding so Android IMEs still
// fire `input` events on Backspace when no user text is in the field, and
// computes minimal Backspace + Unicode text diffs supporting normal typing
// (Case A), Samsung Keyboard leading-edge inserts (Case B), and Gboard
// mid-word autocorrect rewrites (Case C).

export const PAD_CHAR = "\u001C";
export const PAD_LENGTH = 48;
export const PAD = PAD_CHAR.repeat(PAD_LENGTH);
export const LOW_WATER = 8;
export const SOFT_FIELD_MAX_LENGTH = 200;
export const MAX_SANE_BACKSPACES = 24;
export const MAX_SANE_INSERT_LENGTH = 120;

export function splitField(value: string): { padCount: number; text: string } {
  let padCount = 0;
  let text = "";
  for (const ch of value) {
    if (ch === PAD_CHAR) padCount++;
    else text += ch;
  }
  return { padCount, text };
}

export interface SoftFieldDiff {
  padCount: number;
  text: string;
  totalBackspaces: number;
  added: string;
  prefix: number;
  suffix: number;
  diffCase: "A" | "B" | "C";
  safetyResync: boolean;
}

export function computeSoftFieldDiff(
  lastPadCount: number,
  lastText: string,
  rawValue: string,
  inputType?: string,
): SoftFieldDiff {
  const { padCount, text } = splitField(rawValue);

  const inputIsDelete = inputType?.startsWith("delete") ?? false;
  const padDeleted = inputIsDelete ? Math.max(0, lastPadCount - padCount) : 0;

  // Code-point arrays prevent splitting UTF-16 surrogate pairs (e.g. emoji).
  const before = [...lastText];
  const after = [...text];

  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix++;
  }

  const suffixBudget = Math.min(before.length, after.length) - prefix;
  let suffix = 0;
  while (suffix < suffixBudget && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) {
    suffix++;
  }

  const delMid = before.length - prefix - suffix;

  let textBackspaces: number;
  let added: string;
  let diffCase: "A" | "B" | "C";
  if (suffix === 0) {
    // A — change reaches the tail; exact Backspace-from-end replay.
    textBackspaces = delMid;
    added = after.slice(prefix).join("");
    diffCase = "A";
  } else if (delMid === 0) {
    // B — pure leading-edge/mid insertion ahead of unchanged tail (Samsung IME).
    textBackspaces = 0;
    added = after.slice(prefix, after.length - suffix).join("");
    diffCase = "B";
  } else {
    // C — deletion with surviving suffix (Gboard mid-word rewrite); exact prefix replay.
    textBackspaces = before.length - prefix;
    added = after.slice(prefix).join("");
    diffCase = "C";
  }

  const totalBackspaces = padDeleted + textBackspaces;
  const safetyResync = totalBackspaces > MAX_SANE_BACKSPACES || added.length > MAX_SANE_INSERT_LENGTH;

  return {
    padCount,
    text,
    totalBackspaces,
    added,
    prefix,
    suffix,
    diffCase,
    safetyResync,
  };
}
