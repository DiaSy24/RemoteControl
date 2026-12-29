// Unified physical + virtual/IME keyboard pipeline (ported from RemotePlay).
//
// Two strictly separated paths, never mixed:
// - Physical keyboard: document keydown/keyup -> scancode Key events (layout-independent).
// - Virtual/on-screen IME keyboard: hidden <textarea> pre-filled with U+001C
//   padding -> live diff of field contents -> Backspace taps + Unicode Text
//   events streamed immediately on every keystroke.

import type { InputEvent as RemoteInputEvent } from "@remotecontrol/shared";
import {
  LOW_WATER,
  PAD,
  PAD_LENGTH,
  SOFT_FIELD_MAX_LENGTH,
  computeSoftFieldDiff,
  splitField,
} from "./keyboard-diff.js";

export type SendInputFn = (event: RemoteInputEvent, reliable?: boolean) => void;

const STICKY_MODIFIERS = ["ControlLeft", "AltLeft", "ShiftLeft", "MetaLeft"];

const FIELD_KEYDOWN_TAPS: Record<string, string> = {
  Backspace: "Backspace",
  Delete: "Delete",
  Tab: "Tab",
  Escape: "Escape",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
};

export interface KeyboardInputHandles {
  toolbar: HTMLElement;
  softKeyboardInput: HTMLTextAreaElement;
  keyboardToggleButton: HTMLButtonElement;
  isReady?: () => boolean;
  onBeforeShowKeyboard?: () => Promise<void>;
  onSoftFocusChange?: (focused: boolean) => void;
}

export interface KeyboardInputController {
  releaseAll(): void;
  closeSoftKeyboard(): void;
  isSoftFocused(): boolean;
  detach(): void;
}

export function attachKeyboardInput(
  send: SendInputFn,
  handles: KeyboardInputHandles,
): KeyboardInputController {
  const heldModifiers = new Set<string>();
  const heldPhysicalKeys = new Set<string>();
  let lastPadCount = PAD_LENGTH;
  let lastText = "";
  let composing = false;
  let resetPending = false;

  function tapKey(code: string): void {
    send({ type: "key", code, down: true }, true);
    send({ type: "key", code, down: false }, true);
  }

  function isSoftFieldFocused(): boolean {
    return document.activeElement === handles.softKeyboardInput;
  }

  function isReady(): boolean {
    return handles.isReady ? handles.isReady() : true;
  }

  function isOtherFieldKey(ev: KeyboardEvent): boolean {
    for (const node of [ev.target, document.activeElement]) {
      if (!(node instanceof HTMLElement) || node === handles.softKeyboardInput) continue;
      if (node.isContentEditable || node.closest("input, textarea, select, [contenteditable]")) return true;
    }
    return false;
  }

  function onKeyDown(ev: KeyboardEvent): void {
    if (isSoftFieldFocused()) return;
    if (!isReady()) return;
    if (isOtherFieldKey(ev)) return;
    if (!ev.code || ev.code === "Unidentified") return;
    ev.preventDefault();
    heldPhysicalKeys.add(ev.code);
    send({ type: "key", code: ev.code, down: true }, true);
  }

  function onKeyUp(ev: KeyboardEvent): void {
    if (isSoftFieldFocused()) return;
    if (isOtherFieldKey(ev)) return;
    if (!ev.code || ev.code === "Unidentified") return;
    if (!heldPhysicalKeys.delete(ev.code) && !isReady()) return;
    ev.preventDefault();
    send({ type: "key", code: ev.code, down: false }, true);
  }

  function releasePhysicalKeys(): void {
    for (const code of heldPhysicalKeys) {
      send({ type: "key", code, down: false }, true);
    }
    heldPhysicalKeys.clear();
  }

  function onWindowBlur(): void {
    releasePhysicalKeys();
  }

  function onVisibilityChange(): void {
    if (document.hidden) releasePhysicalKeys();
  }

  function onFieldKeyDown(ev: KeyboardEvent): void {
    if (!isReady()) return;
    if (ev.key === "Unidentified" || ev.keyCode === 229 || ev.isComposing) return;
    if (ev.key === "Enter") {
      ev.preventDefault();
      tapKey("Enter");
      resetSoftField();
      return;
    }
    const code = FIELD_KEYDOWN_TAPS[ev.key];
    if (!code) return;
    ev.preventDefault();
    tapKey(code);
  }

  function resetSoftField(): void {
    if (composing) {
      resetPending = true;
      return;
    }
    handles.softKeyboardInput.value = PAD;
    handles.softKeyboardInput.setSelectionRange(PAD.length, PAD.length);
    lastPadCount = PAD_LENGTH;
    lastText = "";
  }

  function onCompositionStart(): void {
    composing = true;
  }

  function onCompositionUpdate(): void {
    composing = true;
  }

  function onFieldFocus(): void {
    handles.onSoftFocusChange?.(true);
  }

  function onFieldBlur(): void {
    composing = false;
    resetPending = false;
    releaseStickyModifiers();
    handles.onSoftFocusChange?.(false);
  }

  function repadIfLow(): void {
    if (splitField(handles.softKeyboardInput.value).padCount <= LOW_WATER) resetSoftField();
  }

  function syncFieldToRemote(inputType?: string): void {
    const diff = computeSoftFieldDiff(lastPadCount, lastText, handles.softKeyboardInput.value, inputType);

    if (diff.safetyResync) {
      lastPadCount = diff.padCount;
      lastText = diff.text;
      return;
    }

    for (let i = 0; i < diff.totalBackspaces; i++) tapKey("Backspace");
    if (diff.added) send({ type: "text", text: diff.added }, true);

    lastPadCount = diff.padCount;
    lastText = diff.text;
  }

  function onCompositionEnd(): void {
    composing = false;
    if (isReady()) syncFieldToRemote();
    if (resetPending) {
      resetPending = false;
      resetSoftField();
    } else {
      repadIfLow();
    }
  }

  function repinCaretToEnd(inputEvent: InputEvent): void {
    if (composing || inputEvent.isComposing) return;
    const field = handles.softKeyboardInput;
    const end = field.value.length;
    if (field.selectionStart === end && field.selectionEnd === end) return;
    field.setSelectionRange(end, end);
  }

  function onSoftInput(ev: Event): void {
    if (!isReady()) return;
    const inputEvent = ev as InputEvent;

    if (composing && inputEvent.isComposing === false) {
      composing = false;
      if (resetPending) {
        resetPending = false;
        resetSoftField();
        return;
      }
    }

    switch (inputEvent.inputType) {
      case "insertLineBreak":
      case "insertParagraph":
        tapKey("Enter");
        resetSoftField();
        if (composing) {
          const afterBreak = splitField(handles.softKeyboardInput.value);
          lastPadCount = afterBreak.padCount;
          lastText = afterBreak.text;
        }
        return;
      case "deleteContentForward": {
        tapKey("Delete");
        const { padCount, text } = splitField(handles.softKeyboardInput.value);
        lastPadCount = padCount;
        lastText = text;
        break;
      }
      default:
        syncFieldToRemote(inputEvent.inputType);
    }

    if (lastText.length > SOFT_FIELD_MAX_LENGTH) {
      resetSoftField();
    } else {
      repadIfLow();
    }

    repinCaretToEnd(inputEvent);
  }

  function onToolbarClick(ev: Event): void {
    if (!isReady()) return;
    const target = (ev.target as HTMLElement).closest("button");
    if (!target) return;

    const modKey = target.dataset.key;
    if (modKey && STICKY_MODIFIERS.includes(modKey)) {
      const isHeld = heldModifiers.has(modKey);
      send({ type: "key", code: modKey, down: !isHeld }, true);
      target.classList.toggle("active", !isHeld);
      target.setAttribute("aria-pressed", String(!isHeld));
      if (isHeld) heldModifiers.delete(modKey);
      else heldModifiers.add(modKey);
      return;
    }

    const tapKeyName = target.dataset.tap;
    if (tapKeyName) {
      tapKey(tapKeyName);
      releaseStickyModifiers();
    }
  }

  function releaseStickyModifiers(): void {
    for (const mod of heldModifiers) {
      send({ type: "key", code: mod, down: false }, true);
    }
    heldModifiers.clear();
    handles.toolbar.querySelectorAll(".mod-key.active").forEach((el) => {
      el.classList.remove("active");
      el.setAttribute("aria-pressed", "false");
    });
  }

  async function onKeyboardToggle(): Promise<void> {
    if (isSoftFieldFocused()) {
      handles.softKeyboardInput.blur();
    } else {
      releasePhysicalKeys();
      resetSoftField();
      await handles.onBeforeShowKeyboard?.();
      handles.softKeyboardInput.focus();
    }
  }

  /** Keeps the hidden textarea focused when tapping the video surface so the
   * user can move the cursor and click while the on-screen keyboard stays up. */
  function onOutsideTouchGuard(ev: Event): void {
    if (!isSoftFieldFocused()) return;
    const target = ev.target as HTMLElement | null;
    if (target?.closest("button, input, textarea, select")) return;
    ev.preventDefault();
  }

  /** Prevents control buttons from stealing focus from the hidden textarea
   * (never blocks the subsequent click event). */
  function onControlMouseDownGuard(ev: Event): void {
    if (!isSoftFieldFocused()) return;
    const target = ev.target as HTMLElement | null;
    if (target?.closest("input, textarea, select") && target !== handles.softKeyboardInput) return;
    ev.preventDefault();
  }

  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onWindowBlur);
  document.addEventListener("visibilitychange", onVisibilityChange);
  document.addEventListener("touchstart", onOutsideTouchGuard, { capture: true, passive: false });
  document.addEventListener("mousedown", onControlMouseDownGuard, { capture: true });
  handles.softKeyboardInput.addEventListener("keydown", onFieldKeyDown);
  handles.softKeyboardInput.addEventListener("input", onSoftInput);
  handles.softKeyboardInput.addEventListener("compositionend", onCompositionEnd);
  handles.softKeyboardInput.addEventListener("compositionstart", onCompositionStart);
  handles.softKeyboardInput.addEventListener("compositionupdate", onCompositionUpdate);
  handles.softKeyboardInput.addEventListener("focus", onFieldFocus);
  handles.softKeyboardInput.addEventListener("blur", onFieldBlur);
  handles.toolbar.addEventListener("click", onToolbarClick);
  handles.keyboardToggleButton.addEventListener("click", onKeyboardToggle);

  return {
    releaseAll() {
      releasePhysicalKeys();
      releaseStickyModifiers();
    },
    closeSoftKeyboard() {
      if (isSoftFieldFocused()) handles.softKeyboardInput.blur();
    },
    isSoftFocused: isSoftFieldFocused,
    detach() {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("touchstart", onOutsideTouchGuard, { capture: true });
      document.removeEventListener("mousedown", onControlMouseDownGuard, { capture: true });
      handles.softKeyboardInput.removeEventListener("keydown", onFieldKeyDown);
      handles.softKeyboardInput.removeEventListener("input", onSoftInput);
      handles.softKeyboardInput.removeEventListener("compositionend", onCompositionEnd);
      handles.softKeyboardInput.removeEventListener("compositionstart", onCompositionStart);
      handles.softKeyboardInput.removeEventListener("compositionupdate", onCompositionUpdate);
      handles.softKeyboardInput.removeEventListener("focus", onFieldFocus);
      handles.softKeyboardInput.removeEventListener("blur", onFieldBlur);
      handles.toolbar.removeEventListener("click", onToolbarClick);
      handles.keyboardToggleButton.removeEventListener("click", onKeyboardToggle);
      releasePhysicalKeys();
      releaseStickyModifiers();
    },
  };
}
