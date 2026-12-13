import type { RemoteControlApi } from "../preload/index.js";

declare global {
  interface Window {
    rc: RemoteControlApi;
  }
}
