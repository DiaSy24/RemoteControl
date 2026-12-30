/**
 * Direct Win32 DeviceIoControl client for the ViGEmBus kernel driver (ViGEmBus.sys).
 *
 * Communicates directly with the ViGEmBus device interface GUID without requiring
 * an external ViGEmClient.dll on disk. Uses the exact IOCTL codes and struct
 * layouts from Nefarius's ViGEmClient (BusShared.h / ViGEmClient.cpp).
 */

import { spawn } from "node:child_process";
import { createWriteStream, existsSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import koffi from "koffi";

export interface XusbReportData {
  wButtons: number;
  bLeftTrigger: number;
  bRightTrigger: number;
  sThumbLX: number;
  sThumbLY: number;
  sThumbRX: number;
  sThumbRY: number;
}

// {96E42B22-F5E9-42F8-B043-ED0F932F014F}
const GUID_DEVINTERFACE_BUSENUM_VIGEM = new Uint8Array([
  0x22, 0x2b, 0xe4, 0x96, // Data1: 0x96E42B22 (LE)
  0xe9, 0xf5,             // Data2: 0xF5E9 (LE)
  0xf8, 0x42,             // Data3: 0x42F8 (LE)
  0xb0, 0x43, 0xed, 0x0f, 0x93, 0x2f, 0x01, 0x4f, // Data4
]);

const VIGEM_COMMON_VERSION = 0x0001;
const VIGEM_TARGET_XBOX360_WIRED = 0;
const VIGEM_TARGETS_MAX = 128;

// CTL_CODE(FILE_DEVICE_BUS_EXTENDER (0x2a), func, METHOD_BUFFERED (0), FILE_WRITE_DATA (2))
function busWriteIoctl(func: number): number {
  return ((0x2a << 16) | (2 << 14) | (func << 2)) >>> 0;
}

// Official ViGEmBusShared.h base and offsets:
//   IOCTL_VIGEM_BASE                = 0x801
//   IOCTL_VIGEM_PLUGIN_TARGET       = BUSENUM_W_IOCTL (IOCTL_VIGEM_BASE + 0x000) -> 0x002AA004
//   IOCTL_VIGEM_UNPLUG_TARGET       = BUSENUM_W_IOCTL (IOCTL_VIGEM_BASE + 0x001) -> 0x002AA008
//   IOCTL_VIGEM_CHECK_VERSION       = BUSENUM_W_IOCTL (IOCTL_VIGEM_BASE + 0x002) -> 0x002AA00C
//   IOCTL_VIGEM_WAIT_DEVICE_READY   = BUSENUM_W_IOCTL (IOCTL_VIGEM_BASE + 0x003) -> 0x002AA010
//   IOCTL_XUSB_REQUEST_NOTIFICATION = BUSENUM_RW_IOCTL(IOCTL_VIGEM_BASE + 0x200) -> 0x002AE804
//   IOCTL_XUSB_SUBMIT_REPORT        = BUSENUM_W_IOCTL (IOCTL_VIGEM_BASE + 0x201) -> 0x002AA808
export const IOCTL_VIGEM_BASE = 0x801;
export const IOCTL_VIGEM_PLUGIN_TARGET = busWriteIoctl(IOCTL_VIGEM_BASE + 0x000);
export const IOCTL_VIGEM_UNPLUG_TARGET = busWriteIoctl(IOCTL_VIGEM_BASE + 0x001);
export const IOCTL_VIGEM_CHECK_VERSION = busWriteIoctl(IOCTL_VIGEM_BASE + 0x002);
export const IOCTL_VIGEM_WAIT_DEVICE_READY = busWriteIoctl(IOCTL_VIGEM_BASE + 0x003);
export const IOCTL_XUSB_SUBMIT_REPORT = busWriteIoctl(IOCTL_VIGEM_BASE + 0x201);

const DIGCF_PRESENT = 0x00000002;
const DIGCF_DEVICEINTERFACE = 0x00000010;
const GENERIC_READ = 0x80000000;
const GENERIC_WRITE = 0x40000000;
const FILE_SHARE_READ = 0x00000001;
const FILE_SHARE_WRITE = 0x00000002;
const OPEN_EXISTING = 3;
const FILE_ATTRIBUTE_NORMAL = 0x00000080;
const FILE_FLAG_OVERLAPPED = 0x40000000;
const FILE_FLAG_NO_BUFFERING = 0x20000000;
const FILE_FLAG_WRITE_THROUGH = 0x80000000;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_IO_PENDING = 997;

export type NativeHandle = bigint | number;

const IS_64BIT = process.arch === "x64" || process.arch === "arm64";
const SP_DEV_IFACE_DATA_SIZE = IS_64BIT ? 32 : 28;
const SP_DEV_IFACE_DETAIL_CBSIZE = IS_64BIT ? 8 : 6;
const OVERLAPPED_SIZE = IS_64BIT ? 32 : 20;
const OVERLAPPED_HEVENT_OFFSET = IS_64BIT ? 24 : 16;

interface Win32VigemBindings {
  SetupDiGetClassDevsW: (
    guid: Uint8Array,
    enumerator: null,
    hwndParent: null,
    flags: number,
  ) => NativeHandle;
  SetupDiEnumDeviceInterfaces: (
    devInfoSet: NativeHandle,
    devInfoData: null,
    guid: Uint8Array,
    memberIndex: number,
    deviceInterfaceData: Uint8Array,
  ) => number;
  SetupDiGetDeviceInterfaceDetailW: (
    devInfoSet: NativeHandle,
    deviceInterfaceData: Uint8Array,
    detailData: Uint8Array | null,
    detailDataSize: number,
    requiredSize: Uint32Array,
    devInfoData: null,
  ) => number;
  SetupDiDestroyDeviceInfoList: (devInfoSet: NativeHandle) => number;
  CreateFileW: (
    fileName: Uint16Array,
    desiredAccess: number,
    shareMode: number,
    securityAttributes: null,
    creationDisposition: number,
    flagsAndAttributes: number,
    templateFile: null,
  ) => NativeHandle;
  CreateEventW: (
    securityAttributes: null,
    manualReset: number,
    initialState: number,
    name: null,
  ) => NativeHandle;
  ResetEvent: (hEvent: NativeHandle) => number;
  DeviceIoControl: (
    device: NativeHandle,
    ioControlCode: number,
    inBuffer: Uint8Array | null,
    inBufferSize: number,
    outBuffer: Uint8Array | null,
    outBufferSize: number,
    bytesReturned: Uint32Array,
    overlapped: Uint8Array | null,
  ) => number;
  GetOverlappedResult: (
    file: NativeHandle,
    overlapped: Uint8Array,
    bytesTransferred: Uint32Array,
    wait: number,
  ) => number;
  CloseHandle: (handle: NativeHandle) => number;
  GetLastError: () => number;
}

let cachedWin32: Win32VigemBindings | null | undefined;

function loadWin32Bindings(): Win32VigemBindings | null {
  if (process.platform !== "win32") return null;
  if (cachedWin32 !== undefined) return cachedWin32;
  try {
    const setupapi = koffi.load("setupapi.dll");
    const kernel32 = koffi.load("kernel32.dll");
    cachedWin32 = {
      SetupDiGetClassDevsW: setupapi.func(
        "intptr_t __stdcall SetupDiGetClassDevsW(const uint8_t *ClassGuid, void *Enumerator, void *hwndParent, uint32_t Flags)",
      ),
      SetupDiEnumDeviceInterfaces: setupapi.func(
        "int __stdcall SetupDiEnumDeviceInterfaces(intptr_t DeviceInfoSet, void *DeviceInfoData, const uint8_t *InterfaceClassGuid, uint32_t MemberIndex, uint8_t *DeviceInterfaceData)",
      ),
      SetupDiGetDeviceInterfaceDetailW: setupapi.func(
        "int __stdcall SetupDiGetDeviceInterfaceDetailW(intptr_t DeviceInfoSet, uint8_t *DeviceInterfaceData, uint8_t *DeviceInterfaceDetailData, uint32_t DeviceInterfaceDetailDataSize, uint32_t *RequiredSize, void *DeviceInfoData)",
      ),
      SetupDiDestroyDeviceInfoList: setupapi.func(
        "int __stdcall SetupDiDestroyDeviceInfoList(intptr_t DeviceInfoSet)",
      ),
      CreateFileW: kernel32.func(
        "intptr_t __stdcall CreateFileW(const uint16_t *lpFileName, uint32_t dwDesiredAccess, uint32_t dwShareMode, void *lpSecurityAttributes, uint32_t dwCreationDisposition, uint32_t dwFlagsAndAttributes, void *hTemplateFile)",
      ),
      CreateEventW: kernel32.func(
        "intptr_t __stdcall CreateEventW(void *lpEventAttributes, int bManualReset, int bInitialState, void *lpName)",
      ),
      ResetEvent: kernel32.func("int __stdcall ResetEvent(intptr_t hEvent)"),
      DeviceIoControl: kernel32.func(
        "int __stdcall DeviceIoControl(intptr_t hDevice, uint32_t dwIoControlCode, const uint8_t *lpInBuffer, uint32_t nInBufferSize, uint8_t *lpOutBuffer, uint32_t nOutBufferSize, uint32_t *lpBytesReturned, uint8_t *lpOverlapped)",
      ),
      GetOverlappedResult: kernel32.func(
        "int __stdcall GetOverlappedResult(intptr_t hFile, uint8_t *lpOverlapped, uint32_t *lpNumberOfBytesTransferred, int bWait)",
      ),
      CloseHandle: kernel32.func("int __stdcall CloseHandle(intptr_t hObject)"),
      GetLastError: kernel32.func("uint32_t __stdcall GetLastError()"),
    };
  } catch {
    cachedWin32 = null;
  }
  return cachedWin32;
}

function toHandleBigInt(h: NativeHandle | null | undefined): bigint {
  if (h === null || h === undefined) return 0n;
  return typeof h === "bigint" ? h : BigInt(Math.trunc(h));
}

export function isInvalidHandle(h: NativeHandle | null | undefined): boolean {
  const v = toHandleBigInt(h);
  return v === 0n || v === -1n || v === 0xffffffffffffffffn;
}

export function makeOverlapped(hEvent: NativeHandle): Uint8Array {
  const buf = new Uint8Array(OVERLAPPED_SIZE);
  const view = new DataView(buf.buffer);
  const val = toHandleBigInt(hEvent);
  if (IS_64BIT) {
    view.setBigInt64(OVERLAPPED_HEVENT_OFFSET, val, true);
  } else {
    view.setInt32(OVERLAPPED_HEVENT_OFFSET, Number(val), true);
  }
  return buf;
}

function sendIoctl(
  w32: Win32VigemBindings,
  busHandle: NativeHandle,
  ioctlCode: number,
  inBuf: Uint8Array,
): { ok: boolean; lastError: number } {
  const hEvent = w32.CreateEventW(null, 1, 0, null);
  if (isInvalidHandle(hEvent)) return { ok: false, lastError: w32.GetLastError() };
  try {
    const overlapped = makeOverlapped(hEvent);
    const transferred = new Uint32Array(1);
    const immediate = w32.DeviceIoControl(
      busHandle,
      ioctlCode,
      inBuf,
      inBuf.byteLength,
      null,
      0,
      transferred,
      overlapped,
    );
    if (immediate !== 0) return { ok: true, lastError: 0 };
    const err = w32.GetLastError();
    if (err !== ERROR_IO_PENDING) return { ok: false, lastError: err };
    const res = w32.GetOverlappedResult(busHandle, overlapped, transferred, 1);
    return { ok: res !== 0, lastError: res !== 0 ? 0 : w32.GetLastError() };
  } finally {
    w32.CloseHandle(hEvent);
  }
}

export function writeXusbSubmitReportBuffer(
  view: DataView,
  serialNo: number,
  report: XusbReportData,
): void {
  view.setUint32(0, 20, true); // Size
  view.setUint32(4, serialNo >>> 0, true); // SerialNo
  view.setUint16(8, report.wButtons & 0xffff, true);
  view.setUint8(10, Math.max(0, Math.min(255, Math.round(report.bLeftTrigger))));
  view.setUint8(11, Math.max(0, Math.min(255, Math.round(report.bRightTrigger))));
  view.setInt16(12, Math.max(-32768, Math.min(32767, Math.round(report.sThumbLX))), true);
  view.setInt16(14, Math.max(-32768, Math.min(32767, Math.round(report.sThumbLY))), true);
  view.setInt16(16, Math.max(-32768, Math.min(32767, Math.round(report.sThumbRX))), true);
  view.setInt16(18, Math.max(-32768, Math.min(32767, Math.round(report.sThumbRY))), true);
}

export function buildXusbSubmitReportBuffer(serialNo: number, report: XusbReportData): Uint8Array {
  const buf = new Uint8Array(20);
  writeXusbSubmitReportBuffer(new DataView(buf.buffer), serialNo, report);
  return buf;
}

/**
 * Pure Win32 direct driver client for ViGEmBus (zero ViGEmClient.dll dependency).
 */
export class DirectVigemClient {
  private readonly w32: Win32VigemBindings;
  private busHandle: NativeHandle;
  private targetSerialNo = 0;
  private reportEvent: NativeHandle = 0n;
  private lastError = 0;
  private lastWarnAt = 0;
  private userReportReceived = false;
  private settleNeutralTimer?: ReturnType<typeof setTimeout>;
  // Pre-allocated hot-path buffers for zero-GC 60-200Hz XUSB report submission
  private readonly reportBuf = new Uint8Array(20);
  private readonly reportView = new DataView(this.reportBuf.buffer);
  private readonly reportOverlapped = new Uint8Array(OVERLAPPED_SIZE);
  private readonly reportOverlappedView = new DataView(this.reportOverlapped.buffer);
  private readonly reportTransferred = new Uint32Array(1);

  private constructor(w32: Win32VigemBindings, busHandle: NativeHandle) {
    this.w32 = w32;
    this.busHandle = busHandle;
    // Manual-reset event is required by Win32 GetOverlappedResult for OVERLAPPED I/O.
    this.reportEvent = w32.CreateEventW(null, 1, 0, null);
  }

  get isTargetPlugged(): boolean {
    return this.targetSerialNo > 0;
  }

  get targetSerial(): number {
    return this.targetSerialNo;
  }

  get lastErrorCode(): number {
    return this.lastError;
  }

  static connect(): DirectVigemClient | null {
    try {
      const w32 = loadWin32Bindings();
      if (!w32) return null;

      const devInfoSet = w32.SetupDiGetClassDevsW(
        GUID_DEVINTERFACE_BUSENUM_VIGEM,
        null,
        null,
        DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
      );
      if (isInvalidHandle(devInfoSet)) return null;

      try {
        const ifaceData = new Uint8Array(SP_DEV_IFACE_DATA_SIZE);
        const ifaceView = new DataView(ifaceData.buffer);

        for (let idx = 0; idx < 16; idx++) {
          ifaceData.fill(0);
          ifaceView.setUint32(0, SP_DEV_IFACE_DATA_SIZE, true);

          const enumerated = w32.SetupDiEnumDeviceInterfaces(
            devInfoSet,
            null,
            GUID_DEVINTERFACE_BUSENUM_VIGEM,
            idx,
            ifaceData,
          );
          if (!enumerated) break;

          const requiredSize = new Uint32Array(1);
          w32.SetupDiGetDeviceInterfaceDetailW(devInfoSet, ifaceData, null, 0, requiredSize, null);
          const detailBytes = requiredSize[0];
          if (detailBytes <= 4 || detailBytes > 16384) continue;

          const detailBuf = new Uint8Array(detailBytes);
          new DataView(detailBuf.buffer).setUint32(0, SP_DEV_IFACE_DETAIL_CBSIZE, true);

          const gotDetail = w32.SetupDiGetDeviceInterfaceDetailW(
            devInfoSet,
            ifaceData,
            detailBuf,
            detailBytes,
            requiredSize,
            null,
          );
          if (!gotDetail) continue;

          // DevicePath UTF-16LE starts at byte offset 4
          const pathChars = Math.floor((detailBytes - 4) / 2);
          const pathWide = new Uint16Array(pathChars);
          const dv = new DataView(detailBuf.buffer, 4, pathChars * 2);
          for (let i = 0; i < pathChars; i++) pathWide[i] = dv.getUint16(i * 2, true);

          const handle = w32.CreateFileW(
            pathWide,
            (GENERIC_READ | GENERIC_WRITE) >>> 0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            null,
            OPEN_EXISTING,
            (FILE_ATTRIBUTE_NORMAL | FILE_FLAG_NO_BUFFERING | FILE_FLAG_WRITE_THROUGH | FILE_FLAG_OVERLAPPED) >>> 0,
            null,
          );
          if (isInvalidHandle(handle)) continue;

          // Verify ViGEmBus common protocol version
          const verBuf = new Uint8Array(8);
          const verView = new DataView(verBuf.buffer);
          verView.setUint32(0, 8, true);
          verView.setUint32(4, VIGEM_COMMON_VERSION, true);

          const verCheck = sendIoctl(w32, handle, IOCTL_VIGEM_CHECK_VERSION, verBuf);
          if (verCheck.ok) {
            return new DirectVigemClient(w32, handle);
          }
          w32.CloseHandle(handle);
        }
      } finally {
        w32.SetupDiDestroyDeviceInfoList(devInfoSet);
      }

      return null;
    } catch (err) {
      console.warn("[remotecontrol] ViGEmBus connect failed:", err);
      return null;
    }
  }

  ensureXbox360Target(): boolean {
    if (isInvalidHandle(this.busHandle)) return false;
    if (this.targetSerialNo > 0) return true;

    const pluginBuf = new Uint8Array(16);
    const pluginView = new DataView(pluginBuf.buffer);
    const waitBuf = new Uint8Array(8);
    const waitView = new DataView(waitBuf.buffer);

    let lastPlugError = 0;
    for (let serial = 1; serial <= VIGEM_TARGETS_MAX; serial++) {
      pluginBuf.fill(0);
      pluginView.setUint32(0, 16, true); // Size
      pluginView.setUint32(4, serial, true); // SerialNo
      pluginView.setUint32(8, VIGEM_TARGET_XBOX360_WIRED, true); // TargetType
      pluginView.setUint16(12, 0x045e, true); // Microsoft VID
      pluginView.setUint16(14, 0x028e, true); // Xbox 360 PID

      const plugged = sendIoctl(this.w32, this.busHandle, IOCTL_VIGEM_PLUGIN_TARGET, pluginBuf);
      if (!plugged.ok) {
        lastPlugError = plugged.lastError;
        continue;
      }

      waitBuf.fill(0);
      waitView.setUint32(0, 8, true);
      waitView.setUint32(4, serial, true);
      const ready = sendIoctl(this.w32, this.busHandle, IOCTL_VIGEM_WAIT_DEVICE_READY, waitBuf);
      if (ready.ok || ready.lastError === ERROR_INVALID_PARAMETER) {
        this.targetSerialNo = serial;
        this.lastError = 0;
        this.userReportReceived = false;
        // ViGEmBus initializes new XUSB PDOs with non-zero raw stick bytes until
        // the first report arrives; immediately submit a clean neutral report and
        // follow up once after PDO settles if no real input arrived yet.
        const neutral: XusbReportData = {
          wButtons: 0,
          bLeftTrigger: 0,
          bRightTrigger: 0,
          sThumbLX: 0,
          sThumbLY: 0,
          sThumbRX: 0,
          sThumbRY: 0,
        };
        this.submitReportInternal(neutral);
        this.clearSettleNeutralTimer();
        this.settleNeutralTimer = setTimeout(() => {
          this.settleNeutralTimer = undefined;
          if (this.targetSerialNo === serial && !this.userReportReceived) {
            this.submitReportInternal(neutral);
          }
        }, 180);
        this.settleNeutralTimer.unref?.();
        return true;
      }

      this.lastError = ready.lastError;
      console.warn(
        `[remotecontrol] ViGEmBus WAIT_DEVICE_READY failed for serial ${serial} (Win32 error ${ready.lastError})`,
      );
      // Cleanup half-plugged slot
      this.unplugSerial(serial);
      break;
    }

    if (lastPlugError !== 0 && this.lastError === 0) {
      this.lastError = lastPlugError;
      console.warn(
        `[remotecontrol] ViGEmBus PLUGIN_TARGET failed across slots (Win32 error ${lastPlugError})`,
      );
    }
    return false;
  }

  updateXbox360(report: XusbReportData): boolean {
    this.userReportReceived = true;
    this.clearSettleNeutralTimer();
    return this.submitReportInternal(report);
  }

  private clearSettleNeutralTimer(): void {
    if (this.settleNeutralTimer) {
      clearTimeout(this.settleNeutralTimer);
      this.settleNeutralTimer = undefined;
    }
  }

  private submitReportInternal(report: XusbReportData): boolean {
    if (isInvalidHandle(this.busHandle) || this.targetSerialNo <= 0) return false;
    writeXusbSubmitReportBuffer(this.reportView, this.targetSerialNo, report);
    if (!isInvalidHandle(this.reportEvent)) {
      this.w32.ResetEvent(this.reportEvent);
      this.reportOverlapped.fill(0);
      const evVal = toHandleBigInt(this.reportEvent);
      if (IS_64BIT) {
        this.reportOverlappedView.setBigInt64(OVERLAPPED_HEVENT_OFFSET, evVal, true);
      } else {
        this.reportOverlappedView.setInt32(OVERLAPPED_HEVENT_OFFSET, Number(evVal), true);
      }
      this.reportTransferred[0] = 0;
      const immediate = this.w32.DeviceIoControl(
        this.busHandle,
        IOCTL_XUSB_SUBMIT_REPORT,
        this.reportBuf,
        20,
        null,
        0,
        this.reportTransferred,
        this.reportOverlapped,
      );
      if (immediate !== 0) {
        this.lastError = 0;
        return true;
      }
      const err = this.w32.GetLastError();
      if (err !== ERROR_IO_PENDING) {
        this.lastError = err;
        this.warnReportFailure(err);
        return false;
      }
      const ok =
        this.w32.GetOverlappedResult(
          this.busHandle,
          this.reportOverlapped,
          this.reportTransferred,
          1,
        ) !== 0;
      if (!ok) {
        const ovErr = this.w32.GetLastError();
        this.lastError = ovErr;
        this.warnReportFailure(ovErr);
      } else {
        this.lastError = 0;
      }
      return ok;
    }
    const res = sendIoctl(this.w32, this.busHandle, IOCTL_XUSB_SUBMIT_REPORT, this.reportBuf);
    this.lastError = res.lastError;
    if (!res.ok) this.warnReportFailure(res.lastError);
    return res.ok;
  }

  private warnReportFailure(errCode: number): void {
    const now = Date.now();
    if (now - this.lastWarnAt >= 5000) {
      this.lastWarnAt = now;
      console.warn(`[remotecontrol] ViGEmBus XUSB report failed (Win32 error ${errCode})`);
    }
  }

  unplugTarget(): void {
    this.clearSettleNeutralTimer();
    if (this.targetSerialNo > 0) {
      try {
        this.unplugSerial(this.targetSerialNo);
      } catch {}
      this.targetSerialNo = 0;
    }
  }

  private unplugSerial(serialNo: number): void {
    if (isInvalidHandle(this.busHandle) || serialNo <= 0) return;
    const unplugBuf = new Uint8Array(8);
    const dv = new DataView(unplugBuf.buffer);
    dv.setUint32(0, 8, true);
    dv.setUint32(4, serialNo, true);
    sendIoctl(this.w32, this.busHandle, IOCTL_VIGEM_UNPLUG_TARGET, unplugBuf);
  }

  dispose(): void {
    this.unplugTarget();
    if (!isInvalidHandle(this.reportEvent)) {
      try {
        this.w32.CloseHandle(this.reportEvent);
      } catch {}
      this.reportEvent = 0n;
    }
    if (!isInvalidHandle(this.busHandle)) {
      try {
        this.w32.CloseHandle(this.busHandle);
      } catch {}
      this.busHandle = 0n;
    }
  }
}

const VIGEM_BUS_INSTALLER_URL =
  "https://github.com/nefarius/ViGEmBus/releases/download/v1.22.0/ViGEmBus_1.22.0_x64_x86_arm64.exe";

/**
 * Downloads the official signed Nefarius ViGEmBus v1.22.0 installer to temp
 * and runs it (prompting Windows UAC) so the user gets native Xbox 360 emulation
 * in one click.
 */
export async function installVigemBusDriver(): Promise<{ ok: boolean; error?: string }> {
  if (process.platform !== "win32") {
    return { ok: false, error: "ViGEmBus yalnızca Windows'ta desteklenir." };
  }

  const installerPath = join(tmpdir(), "RemoteControl-ViGEmBus-1.22.0.exe");
  try {
    const res = await fetch(VIGEM_BUS_INSTALLER_URL, { redirect: "follow" });
    if (!res.ok || !res.body) {
      return { ok: false, error: `ViGEmBus indirilemedi (HTTP ${res.status}).` };
    }
    const bodyStream = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
    await pipeline(bodyStream, createWriteStream(installerPath));
  } catch (err) {
    return {
      ok: false,
      error: `ViGEmBus indirilemedi: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  try {
    const exitCode = await new Promise<number>((resolve, reject) => {
      // Use PowerShell Start-Process -Verb RunAs -Wait so Windows UAC prompt appears cleanly
      const escaped = installerPath.replace(/'/g, "''");
      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$p = Start-Process -FilePath '${escaped}' -Verb RunAs -Wait -PassThru; exit $p.ExitCode`,
        ],
        { windowsHide: true },
      );
      child.on("error", reject);
      child.on("close", (code) => resolve(code ?? 1));
    });

    if (exitCode !== 0 && exitCode !== 3010) {
      return { ok: false, error: `Kurulum tamamlanmadı veya iptal edildi (kod ${exitCode}).` };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: `Kurulum başlatılamadı: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    try {
      if (existsSync(installerPath)) unlinkSync(installerPath);
    } catch {}
  }
}
