import { keepSystemAwake, releaseSystemAwake, wakeDisplay } from "./win32.js";

let activeClients = 0;
let blackoutActive = false;

function refreshAwake(): void {
  if (process.platform !== "win32") return;
  if (activeClients > 0 || blackoutActive) {
    // Keep display on while a client is watching (unless blackout handles monitor power).
    keepSystemAwake(!blackoutActive);
  } else {
    releaseSystemAwake();
  }
}

export function setActiveClientCount(count: number): void {
  const prev = activeClients;
  activeClients = Math.max(0, count);
  if (prev === 0 && activeClients > 0 && !blackoutActive && process.platform === "win32") {
    wakeDisplay();
  }
  refreshAwake();
}

export function setBlackoutPowerMode(active: boolean): void {
  blackoutActive = active;
  refreshAwake();
}
