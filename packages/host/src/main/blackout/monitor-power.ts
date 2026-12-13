import { execFile } from "node:child_process";
import koffi from "koffi";

const user32 = koffi.load("user32.dll");
const dxva2 = koffi.load("dxva2.dll");

const MonitorEnumProc = koffi.proto(
  "int __stdcall RcMonitorEnumProc(void *hMonitor, void *hdc, void *rect, intptr_t data)",
);
const EnumDisplayMonitors = user32.func(
  "int __stdcall EnumDisplayMonitors(void *hdc, void *clip, RcMonitorEnumProc *callback, intptr_t data)",
);
const GetNumberOfPhysicalMonitorsFromHMONITOR = dxva2.func(
  "int __stdcall GetNumberOfPhysicalMonitorsFromHMONITOR(void *hMonitor, _Out_ uint32_t *count)",
);
const GetPhysicalMonitorsFromHMONITOR = dxva2.func(
  "int __stdcall GetPhysicalMonitorsFromHMONITOR(void *hMonitor, uint32_t count, _Out_ uint8_t *monitors)",
);
const DestroyPhysicalMonitors = dxva2.func(
  "int __stdcall DestroyPhysicalMonitors(uint32_t count, uint8_t *monitors)",
);
const GetVCPFeatureAndVCPFeatureReply = dxva2.func(
  "int __stdcall GetVCPFeatureAndVCPFeatureReply(intptr_t monitor, uint8_t code, void *type, _Out_ uint32_t *current, _Out_ uint32_t *maximum)",
);
const SetVCPFeature = dxva2.func(
  "int __stdcall SetVCPFeature(intptr_t monitor, uint8_t code, uint32_t value)",
);

const PHYSICAL_MONITOR_SIZE = 8 + 128 * 2;
const VCP_POWER = 0xd6;
const POWER_ON = 1;
const POWER_OFF = 4;

interface PhysicalMonitor {
  handle: bigint;
  name: string;
}

function enumeratePhysicalMonitors(): { monitors: PhysicalMonitor[]; release(): void } {
  const handles: unknown[] = [];
  EnumDisplayMonitors(null, null, (hMonitor: unknown) => (handles.push(hMonitor), 1), 0);
  const buffers: { count: number; buffer: Buffer }[] = [];
  const monitors: PhysicalMonitor[] = [];

  for (const hMonitor of handles) {
    const count = [0];
    if (!GetNumberOfPhysicalMonitorsFromHMONITOR(hMonitor, count) || !count[0]) continue;
    const buffer = Buffer.alloc(count[0] * PHYSICAL_MONITOR_SIZE);
    if (!GetPhysicalMonitorsFromHMONITOR(hMonitor, count[0], buffer)) continue;
    buffers.push({ count: count[0], buffer });
    for (let i = 0; i < count[0]; i++) {
      const at = i * PHYSICAL_MONITOR_SIZE;
      monitors.push({
        handle: buffer.readBigInt64LE(at),
        name: buffer
          .subarray(at + 8, at + PHYSICAL_MONITOR_SIZE)
          .toString("utf16le")
          .replace(/\0[\s\S]*$/, ""),
      });
    }
  }
  return {
    monitors,
    release: () => {
      for (const { count, buffer } of buffers) DestroyPhysicalMonitors(count, buffer);
    },
  };
}

function readPower(handle: bigint): Promise<number | undefined> {
  const current = [0];
  const maximum = [0];
  return new Promise((resolve) =>
    GetVCPFeatureAndVCPFeatureReply.async(
      handle,
      VCP_POWER,
      null,
      current,
      maximum,
      (err: unknown, ok: number) => resolve(!err && ok ? current[0] : undefined),
    ),
  );
}

function writePower(handle: bigint, value: number): Promise<boolean> {
  return new Promise((resolve) =>
    SetVCPFeature.async(handle, VCP_POWER, value, (err: unknown, ok: number) =>
      resolve(!err && Boolean(ok)),
    ),
  );
}

function laptopBrightness(set?: number): Promise<number | undefined> {
  const script =
    set === undefined
      ? "$b = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness -ErrorAction Stop | Where-Object Active | Select-Object -First 1; if ($b) { $b.CurrentBrightness }"
      : `$m = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Where-Object Active | Select-Object -First 1; if ($m) { Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]0; Brightness = [byte]${Math.round(set)} } | Out-Null; ${Math.round(set)} }`;
  return new Promise((resolve) =>
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 10_000 },
      (err, stdout) => {
        const value = Number.parseInt(String(stdout).trim(), 10);
        resolve(!err && Number.isFinite(value) ? value : undefined);
      },
    ),
  );
}

export class MonitorPower {
  private off?: { monitors: PhysicalMonitor[]; release(): void };
  private savedBrightness?: number;

  async powerOff(): Promise<number> {
    await this.restore();
    const all = enumeratePhysicalMonitors();
    const switched: PhysicalMonitor[] = [];
    let unanswered = 0;

    for (const monitor of all.monitors) {
      if ((await readPower(monitor.handle)) === undefined) {
        unanswered++;
        continue;
      }
      if (await writePower(monitor.handle, POWER_OFF)) switched.push(monitor);
    }

    this.off = { monitors: switched, release: all.release };
    let dimmed = 0;
    if (unanswered > 0) {
      const current = await laptopBrightness();
      if (current !== undefined) {
        this.savedBrightness = current;
        if ((await laptopBrightness(0)) !== undefined) dimmed = 1;
      }
    }
    return switched.length + dimmed;
  }

  async restore(): Promise<void> {
    const off = this.off;
    this.off = undefined;
    if (off) {
      for (const m of off.monitors) {
        await writePower(m.handle, POWER_ON);
      }
      off.release();
    }
    if (this.savedBrightness !== undefined) {
      const prev = this.savedBrightness;
      this.savedBrightness = undefined;
      await laptopBrightness(prev);
    }
  }

  restoreNow(): void {
    const off = this.off;
    this.off = undefined;
    if (off) {
      for (const m of off.monitors) {
        try {
          SetVCPFeature(m.handle, VCP_POWER, POWER_ON);
        } catch {}
      }
      off.release();
    }
  }
}
