// Portrait keyboard mode (ported from RemotePlay):
// When the hidden soft-keyboard field gets focus on a phone, lock the screen
// to portrait and shrink the video area to visualViewport.height (above the
// on-screen keyboard), so the whole remote desktop stays visible while typing.
// Reverts to landscape as soon as the keyboard closes (via blur or Android
// back-button dismissal detected from settled visualViewport resize).

import {
  currentOrientationType,
  isOrientationSettling,
  lockOrientation,
  unlockOrientation,
  type OrientationType,
} from "./orientation.js";

const STORAGE_KEY = "rc.portraitKeyboard";
const KEYBOARD_VISIBLE_THRESHOLD_PX = 120;
const RESIZE_SETTLE_MS = 350;

function loadEnabled(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === null ? true : raw === "1";
  } catch {
    return true;
  }
}

function saveEnabled(value: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, value ? "1" : "0");
  } catch {
    /* private browsing / storage full */
  }
}

export interface KeyboardModeHandle {
  isEnabled(): boolean;
  setEnabled(next: boolean): void;
  /** Awaited before focusing the soft-keyboard field so portrait rotation
   * settles before Android opens the on-screen keyboard. */
  prepareForKeyboard(): Promise<void>;
  destroy(): void;
}

export function attachKeyboardMode(
  sessionEl: HTMLElement,
  softKeyboardInput: HTMLTextAreaElement,
  onEnabledChange?: (enabled: boolean) => void,
  getRestoreOrientation?: () => OrientationType | null,
): KeyboardModeHandle {
  let enabled = loadEnabled();
  let keyboardVisible = false;
  let resizeSettleTimer: ReturnType<typeof setTimeout> | undefined;

  function restoreOrientation(): void {
    const target = getRestoreOrientation ? getRestoreOrientation() : "landscape";
    if (target === "landscape") {
      void lockOrientation("landscape");
    } else {
      void unlockOrientation();
    }
  }

  function isFocused(): boolean {
    return document.activeElement === softKeyboardInput;
  }

  function applyLayout(): void {
    const vv = window.visualViewport;
    if (enabled && vv && isFocused()) {
      sessionEl.style.setProperty("--kb-area-height", `${vv.height}px`);
      sessionEl.classList.add("keyboard-mode");
    } else {
      sessionEl.classList.remove("keyboard-mode");
      sessionEl.style.removeProperty("--kb-area-height");
    }
  }

  async function prepareForKeyboard(): Promise<void> {
    if (!enabled) return;
    if (currentOrientationType() === "portrait") return;
    await lockOrientation("portrait");
    // Give the visual rotation animation a moment to settle before focusing.
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  function onFocus(): void {
    applyLayout();
  }

  function onBlur(): void {
    keyboardVisible = false;
    clearTimeout(resizeSettleTimer);
    applyLayout();
    if (enabled) restoreOrientation();
  }

  function onViewportResize(): void {
    applyLayout();
    clearTimeout(resizeSettleTimer);
    resizeSettleTimer = setTimeout(checkForBackButtonDismissal, RESIZE_SETTLE_MS);
  }

  function checkForBackButtonDismissal(): void {
    if (isOrientationSettling()) {
      resizeSettleTimer = setTimeout(checkForBackButtonDismissal, RESIZE_SETTLE_MS);
      return;
    }
    const vv = window.visualViewport;
    if (!enabled || !vv || !isFocused()) {
      keyboardVisible = false;
      return;
    }
    const wasVisible = keyboardVisible;
    keyboardVisible = window.innerHeight - vv.height > KEYBOARD_VISIBLE_THRESHOLD_PX;
    if (wasVisible && !keyboardVisible) {
      softKeyboardInput.blur();
    }
  }

  function setEnabled(next: boolean): void {
    enabled = next;
    saveEnabled(enabled);
    if (isFocused() && !enabled) {
      restoreOrientation();
    }
    applyLayout();
    onEnabledChange?.(enabled);
  }

  softKeyboardInput.addEventListener("focus", onFocus);
  softKeyboardInput.addEventListener("blur", onBlur);
  window.visualViewport?.addEventListener("resize", onViewportResize);

  return {
    isEnabled: () => enabled,
    setEnabled,
    prepareForKeyboard,
    destroy() {
      clearTimeout(resizeSettleTimer);
      softKeyboardInput.removeEventListener("focus", onFocus);
      softKeyboardInput.removeEventListener("blur", onBlur);
      window.visualViewport?.removeEventListener("resize", onViewportResize);
      sessionEl.classList.remove("keyboard-mode");
      sessionEl.style.removeProperty("--kb-area-height");
    },
  };
}
