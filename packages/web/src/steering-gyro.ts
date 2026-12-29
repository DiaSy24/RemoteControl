/**
 * Steering Wheel Gyroscope Engine for 90-degree landscape phone driving.
 *
 * Uses W3C DeviceOrientation `beta` elevation math:
 * In intrinsic Z-X'-Y'' Euler angles, the vertical (world-up) projection of the
 * device's long axis (+Y) is `sin(beta)`, completely independent of compass
 * heading (`alpha`) and how steeply the user tilts the phone toward themselves
 * (`gamma`). Folding through `asin(sin(beta))` also eliminates jumps if `gamma`
 * crosses ±90°.
 */

export interface SteeringConfig {
  /** Rotation angle in degrees for 100% full lock (default 55°). */
  maxAngleDeg: number;
  /** Center deadzone in degrees (default 3°). */
  deadzoneDeg: number;
  /** Response curve exponent (1.0 = linear, >1.0 = softer center precision). */
  linearity: number;
  /** Exponential moving average factor (0..1, higher = faster response). */
  smoothing: number;
  /** Invert steering left/right sign. */
  invert: boolean;
}

export const DEFAULT_STEERING_CONFIG: SteeringConfig = {
  maxAngleDeg: 55,
  deadzoneDeg: 3,
  linearity: 1.25,
  smoothing: 0.35,
  invert: false,
};

export type GyroStatus = "idle" | "waiting" | "active" | "permission-needed" | "unavailable";

export interface SteeringSample {
  /** Centered steering angle in degrees (-90..+90). */
  angleDeg: number;
  /** Normalized steering value (-1..+1). */
  norm: number;
  /** Signed 16-bit XInput Left Stick X value (-32768..32767). */
  axis: number;
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

/**
 * Computes raw steering tilt angle in degrees from DeviceOrientation `beta`/`gamma`
 * and current `screen.orientation.angle` (0, 90, 270, 180).
 */
export function computeRawSteeringDeg(beta: number, screenAngle: number, gamma?: number): number {
  const normalizedScreenAngle = ((screenAngle % 360) + 360) % 360;
  // If browser couldn't lock landscape (portrait 0° or 180°), fall back to gamma roll
  // when available so left/right tilt still steers instead of reading pitch.
  if ((normalizedScreenAngle === 0 || normalizedScreenAngle === 180) && typeof gamma === "number" && !Number.isNaN(gamma)) {
    const sign = normalizedScreenAngle === 180 ? -1 : 1;
    return Math.max(-90, Math.min(90, gamma)) * sign;
  }

  const sinVal = Math.max(-1, Math.min(1, Math.sin(beta * DEG2RAD)));
  const elevatedDeg = Math.asin(sinVal) * RAD2DEG;
  // In landscape-primary (90°), top of phone (+Y) is on the left:
  // turning clockwise (right) raises +Y -> positive beta -> positive steering.
  // In landscape-secondary (270°), top of phone (+Y) is on the right: sign flips.
  const orientationSign = normalizedScreenAngle === 270 ? -1 : 1;
  return elevatedDeg * orientationSign;
}

export function computeSteeringAngle(
  beta: number,
  screenAngle: number,
  zeroOffsetDeg: number,
  invert: boolean,
  gamma?: number,
): number {
  const raw = computeRawSteeringDeg(beta, screenAngle, gamma);
  const centered = raw - zeroOffsetDeg;
  return invert ? -centered : centered;
}

export function mapSteeringToAxis(
  angleDeg: number,
  cfg: Pick<SteeringConfig, "maxAngleDeg" | "deadzoneDeg" | "linearity">,
): { norm: number; axis: number } {
  const maxAngle = Math.max(15, Math.min(90, cfg.maxAngleDeg));
  const dz = Math.max(0, Math.min(maxAngle - 5, cfg.deadzoneDeg));
  const abs = Math.abs(angleDeg);
  if (abs <= dz) {
    return { norm: 0, axis: 0 };
  }
  const linear = Math.min(1, (abs - dz) / Math.max(1, maxAngle - dz));
  const curved = Math.pow(linear, Math.max(0.5, cfg.linearity));
  const norm = Math.sign(angleDeg) * curved;
  const axis = Math.max(-32768, Math.min(32767, Math.round(norm * 32767)));
  return { norm, axis };
}

function currentScreenAngle(): number {
  if (typeof screen !== "undefined" && typeof screen.orientation?.angle === "number") {
    return screen.orientation.angle;
  }
  const winAngle = (globalThis as { orientation?: number }).orientation;
  return typeof winAngle === "number" ? winAngle : 90;
}

interface DeviceOrientationEventWithPermission {
  requestPermission?: () => Promise<"granted" | "denied">;
}

export class SteeringGyroController {
  private config: SteeringConfig;
  private status: GyroStatus = "idle";
  private zeroOffsetDeg = 0;
  private lastRawDeg = 0;
  private filteredDeg = 0;
  private hasReading = false;
  private running = false;
  private listener?: (ev: DeviceOrientationEvent) => void;
  private watchdog?: ReturnType<typeof setTimeout>;
  private readonly onSample: (sample: SteeringSample) => void;
  private readonly onStatus: (status: GyroStatus) => void;

  constructor(
    config: Partial<SteeringConfig>,
    onSample: (sample: SteeringSample) => void,
    onStatus: (status: GyroStatus) => void,
  ) {
    this.config = { ...DEFAULT_STEERING_CONFIG, ...config };
    this.onSample = onSample;
    this.onStatus = onStatus;
  }

  get currentStatus(): GyroStatus {
    return this.status;
  }

  updateConfig(partial: Partial<SteeringConfig>): void {
    this.config = { ...this.config, ...partial };
  }

  calibrate(): void {
    this.zeroOffsetDeg = this.lastRawDeg;
    this.filteredDeg = 0;
    this.onSample({ angleDeg: 0, norm: 0, axis: 0 });
  }

  private setStatus(next: GyroStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.onStatus(next);
  }

  async requestPermissionAndStart(): Promise<boolean> {
    if (typeof window === "undefined" || !("DeviceOrientationEvent" in window)) {
      this.setStatus("unavailable");
      return false;
    }
    const ctor = window.DeviceOrientationEvent as unknown as DeviceOrientationEventWithPermission;
    if (typeof ctor.requestPermission === "function") {
      try {
        const res = await ctor.requestPermission();
        if (res !== "granted") {
          this.setStatus("permission-needed");
          return false;
        }
      } catch {
        this.setStatus("permission-needed");
        return false;
      }
    }
    this.startListening();
    return true;
  }

  start(): void {
    if (this.running) return;
    if (typeof window === "undefined" || !("DeviceOrientationEvent" in window)) {
      this.setStatus("unavailable");
      return;
    }
    if (typeof window.isSecureContext === "boolean" && !window.isSecureContext) {
      this.setStatus("unavailable");
      return;
    }
    const ctor = window.DeviceOrientationEvent as unknown as DeviceOrientationEventWithPermission;
    if (typeof ctor.requestPermission === "function") {
      this.setStatus("permission-needed");
      return;
    }
    this.startListening();
  }

  private startListening(): void {
    if (this.running) return;
    this.running = true;
    this.hasReading = false;
    this.filteredDeg = 0;
    this.setStatus("waiting");

    this.listener = (ev: DeviceOrientationEvent) => {
      if (typeof ev.beta !== "number" || Number.isNaN(ev.beta)) return;
      const gamma = typeof ev.gamma === "number" && !Number.isNaN(ev.gamma) ? ev.gamma : undefined;
      const angle = currentScreenAngle();
      const raw = computeRawSteeringDeg(ev.beta, angle, gamma);
      this.lastRawDeg = raw;

      if (!this.hasReading) {
        this.hasReading = true;
        clearTimeout(this.watchdog);
        this.watchdog = undefined;
        // Start centered from the user's comfortable initial hold if almost level,
        // otherwise keep horizon (0°) so holding it angled immediately reflects steering.
        if (Math.abs(raw) < 12) {
          this.zeroOffsetDeg = raw;
        } else {
          this.zeroOffsetDeg = 0;
        }
        this.setStatus("active");
      }

      const targetDeg = computeSteeringAngle(ev.beta, angle, this.zeroOffsetDeg, this.config.invert, gamma);
      const alpha = Math.max(0.1, Math.min(1, this.config.smoothing));
      this.filteredDeg += alpha * (targetDeg - this.filteredDeg);

      const { norm, axis } = mapSteeringToAxis(this.filteredDeg, this.config);
      this.onSample({ angleDeg: this.filteredDeg, norm, axis });
    };

    window.addEventListener("deviceorientation", this.listener);
    window.addEventListener("deviceorientationabsolute" as keyof WindowEventMap, this.listener as EventListener);
    this.watchdog = setTimeout(() => {
      if (this.running && !this.hasReading) {
        this.setStatus("unavailable");
      }
    }, 1800);
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.watchdog);
    this.watchdog = undefined;
    if (this.listener && typeof window !== "undefined") {
      window.removeEventListener("deviceorientation", this.listener);
      window.removeEventListener("deviceorientationabsolute" as keyof WindowEventMap, this.listener as EventListener);
    }
    this.listener = undefined;
    this.hasReading = false;
    this.filteredDeg = 0;
    this.setStatus("idle");
  }
}
