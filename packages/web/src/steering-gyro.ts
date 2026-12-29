/**
 * Ultra-Low-Latency Steering Wheel Gyroscope Engine for 90-degree landscape phone driving.
 *
 * Uses W3C DeviceOrientation `beta` elevation math (independent of compass heading `alpha`
 * and pitch `gamma`) combined with:
 * 1. Single-source sensor listening (prefers low-latency gyro-fused `deviceorientation`;
 *    falls back to `deviceorientationabsolute` ONLY if the primary event doesn't fire,
 *    eliminating magnetometer jitter and double-packet floods on Android Chrome).
 * 2. One-Euro adaptive low-pass filter (Casiez et al., CHI 2012): suppresses tiny hand
 *    tremor when holding straight while raising cutoff frequency dynamically on fast
 *    turns for near-zero filter lag (<3 ms instead of 100+ ms fixed EMA lag).
 * 3. Optional clamped velocity phase-lead prediction (`predictionMs`) to actively cancel
 *    OS sensor fusion + Wi-Fi transport latency.
 * 4. Game Anti-Deadzone compensation (`antiDeadzone`) so XInput racing games with
 *    built-in 10-20% Left Stick deadzones respond on the very first degree of tilt.
 */

export type GyroResponseMode = "instant" | "balanced" | "smooth";

export interface SteeringConfig {
  /** Rotation angle in degrees for 100% full lock (default 45°). */
  maxAngleDeg: number;
  /** Center deadzone in degrees (default 2°). */
  deadzoneDeg: number;
  /** Response curve exponent (1.0 = linear, >1.0 = softer center precision). */
  linearity: number;
  /** Fraction of full stick (0..0.30) added outside deadzone to overcome game XInput deadzones. */
  antiDeadzone: number;
  /** Filter / latency responsiveness preset. */
  responseMode: GyroResponseMode;
  /** Invert steering left/right sign. */
  invert: boolean;
}

export const DEFAULT_STEERING_CONFIG: SteeringConfig = {
  maxAngleDeg: 45,
  deadzoneDeg: 2,
  linearity: 1.0,
  antiDeadzone: 0.1,
  responseMode: "instant",
  invert: false,
};

export interface FilterPresetParams {
  minCutoffHz: number;
  beta: number;
  dCutoffHz: number;
  predictionMs: number;
  maxLeadDeg: number;
}

export const GYRO_RESPONSE_PRESETS: Record<GyroResponseMode, FilterPresetParams> = {
  // Near-zero lag on turns + 18ms velocity lead to cancel OS/Wi-Fi pipeline latency
  instant: { minCutoffHz: 4.5, beta: 0.14, dCutoffHz: 2.5, predictionMs: 18, maxLeadDeg: 6 },
  // Light smoothing with mild lead
  balanced: { minCutoffHz: 3.0, beta: 0.08, dCutoffHz: 2.0, predictionMs: 8, maxLeadDeg: 4 },
  // Extra steady hands with zero prediction
  smooth: { minCutoffHz: 2.0, beta: 0.04, dCutoffHz: 1.5, predictionMs: 0, maxLeadDeg: 0 },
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
const TWO_PI = Math.PI * 2;

function smoothingAlpha(dtSec: number, cutoffHz: number): number {
  const tau = 1 / (TWO_PI * Math.max(0.05, cutoffHz));
  return 1 / (1 + tau / dtSec);
}

/**
 * Adaptive One-Euro filter with clamped angular-velocity phase-lead prediction.
 * Pure & deterministic for unit testing and frame-rate-independent real-time execution.
 */
export class OneEuroSteeringFilter {
  private initialized = false;
  private lastTsMs = 0;
  private filteredVal = 0;
  private prevRawVal = 0;
  private filteredDeriv = 0;

  reset(initialValue = 0): void {
    this.initialized = false;
    this.lastTsMs = 0;
    this.filteredVal = initialValue;
    this.prevRawVal = initialValue;
    this.filteredDeriv = 0;
  }

  filter(rawDeg: number, timestampMs: number, mode: GyroResponseMode, deadzoneDeg = 0): number {
    if (!this.initialized) {
      this.initialized = true;
      this.lastTsMs = timestampMs;
      this.filteredVal = rawDeg;
      this.prevRawVal = rawDeg;
      this.filteredDeriv = 0;
      return rawDeg;
    }

    const params = GYRO_RESPONSE_PRESETS[mode] ?? GYRO_RESPONSE_PRESETS.instant;
    const rawDtSec = (timestampMs - this.lastTsMs) / 1000;
    this.lastTsMs = timestampMs;
    // Clamp dt to [4ms, 50ms] (20Hz..250Hz) to guard against duplicate timestamps or tab pauses
    const dtSec = Math.max(0.004, Math.min(0.05, Number.isFinite(rawDtSec) && rawDtSec > 0 ? rawDtSec : 1 / 60));

    // Estimate smoothed angular velocity (deg/s)
    const rawDeriv = (rawDeg - this.prevRawVal) / dtSec;
    this.prevRawVal = rawDeg;
    const dAlpha = smoothingAlpha(dtSec, params.dCutoffHz);
    this.filteredDeriv += dAlpha * (rawDeriv - this.filteredDeriv);

    // Raise cutoff frequency proportionally to turning speed -> near-zero lag during turns
    const adaptiveCutoff = params.minCutoffHz + params.beta * Math.abs(this.filteredDeriv);
    const alpha = smoothingAlpha(dtSec, adaptiveCutoff);
    this.filteredVal += alpha * (rawDeg - this.filteredVal);

    if (params.predictionMs <= 0 || params.maxLeadDeg <= 0) {
      return this.filteredVal;
    }

    // Apply clamped velocity lead only when actively turning (suppress jitter near rest/deadzone)
    const speed = Math.abs(this.filteredDeriv);
    if (speed < 12 || Math.abs(this.filteredVal) < deadzoneDeg * 0.6) {
      return this.filteredVal;
    }
    const leadRamp = Math.min(1, (speed - 12) / 35);
    const rawLead = this.filteredDeriv * (params.predictionMs / 1000) * leadRamp;
    const clampedLead = Math.max(-params.maxLeadDeg, Math.min(params.maxLeadDeg, rawLead));
    return Math.max(-90, Math.min(90, this.filteredVal + clampedLead));
  }
}

/**
 * Computes raw steering tilt angle in degrees from DeviceOrientation `beta`/`gamma`
 * and current `screen.orientation.angle` (0, 90, 270, 180).
 */
export function computeRawSteeringDeg(beta: number, screenAngle: number, gamma?: number): number {
  const normalizedScreenAngle = ((screenAngle % 360) + 360) % 360;
  // If browser couldn't lock landscape (portrait 0° or 180°), fall back to gamma roll
  // when available so left/right tilt still steers instead of reading pitch.
  if (
    (normalizedScreenAngle === 0 || normalizedScreenAngle === 180) &&
    typeof gamma === "number" &&
    !Number.isNaN(gamma)
  ) {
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
  cfg: Pick<SteeringConfig, "maxAngleDeg" | "deadzoneDeg" | "linearity"> & {
    antiDeadzone?: number;
  },
): { norm: number; axis: number } {
  const maxAngle = Math.max(15, Math.min(90, cfg.maxAngleDeg));
  const dz = Math.max(0, Math.min(maxAngle - 5, cfg.deadzoneDeg));
  const abs = Math.abs(angleDeg);
  if (abs <= dz) {
    return { norm: 0, axis: 0 };
  }
  const linear = Math.min(1, (abs - dz) / Math.max(1, maxAngle - dz));
  const curved = Math.pow(linear, Math.max(0.5, cfg.linearity));
  const adz = Math.max(0, Math.min(0.3, cfg.antiDeadzone ?? 0));
  const boosted = adz + (1 - adz) * curved;
  const norm = Math.sign(angleDeg) * boosted;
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
  private hasReading = false;
  private running = false;
  private usingAbsoluteFallback = false;
  private readonly filter = new OneEuroSteeringFilter();
  private primaryListener?: (ev: DeviceOrientationEvent) => void;
  private absoluteListener?: EventListener;
  private fallbackTimer?: ReturnType<typeof setTimeout>;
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
    this.filter.reset(0);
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

  private handleOrientationEvent(ev: DeviceOrientationEvent): void {
    if (typeof ev.beta !== "number" || Number.isNaN(ev.beta)) return;
    const gamma = typeof ev.gamma === "number" && !Number.isNaN(ev.gamma) ? ev.gamma : undefined;
    const angle = currentScreenAngle();
    const raw = computeRawSteeringDeg(ev.beta, angle, gamma);
    this.lastRawDeg = raw;

    if (!this.hasReading) {
      this.hasReading = true;
      clearTimeout(this.watchdog);
      this.watchdog = undefined;
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = undefined;
      // Start centered from the user's comfortable initial hold if almost level,
      // otherwise keep horizon (0°) so holding it angled immediately reflects steering.
      if (Math.abs(raw) < 12) {
        this.zeroOffsetDeg = raw;
      } else {
        this.zeroOffsetDeg = 0;
      }
      this.filter.reset(0);
      this.setStatus("active");
    }

    const targetDeg = computeSteeringAngle(
      ev.beta,
      angle,
      this.zeroOffsetDeg,
      this.config.invert,
      gamma,
    );
    const nowMs =
      typeof ev.timeStamp === "number" && ev.timeStamp > 0
        ? ev.timeStamp
        : typeof performance !== "undefined"
          ? performance.now()
          : Date.now();
    const filteredDeg = this.filter.filter(
      targetDeg,
      nowMs,
      this.config.responseMode,
      this.config.deadzoneDeg,
    );

    const { norm, axis } = mapSteeringToAxis(filteredDeg, this.config);
    this.onSample({ angleDeg: filteredDeg, norm, axis });
  }

  private startListening(): void {
    if (this.running) return;
    this.running = true;
    this.hasReading = false;
    this.usingAbsoluteFallback = false;
    this.filter.reset(0);
    this.setStatus("waiting");

    // Primary: standard gyro-fused `deviceorientation` (lowest latency, no compass interference).
    this.primaryListener = (ev: DeviceOrientationEvent) => {
      if (this.usingAbsoluteFallback) {
        // Primary arrived later — detach noisy magnetometer fallback immediately.
        this.usingAbsoluteFallback = false;
        if (this.absoluteListener) {
          window.removeEventListener(
            "deviceorientationabsolute" as keyof WindowEventMap,
            this.absoluteListener,
          );
          this.absoluteListener = undefined;
        }
      }
      this.handleOrientationEvent(ev);
    };
    window.addEventListener("deviceorientation", this.primaryListener);

    // Fallback: only subscribe to `deviceorientationabsolute` if primary hasn't fired after 350ms.
    this.fallbackTimer = setTimeout(() => {
      if (!this.running || this.hasReading) return;
      this.usingAbsoluteFallback = true;
      this.absoluteListener = ((ev: Event) => {
        if (!this.usingAbsoluteFallback) return;
        this.handleOrientationEvent(ev as DeviceOrientationEvent);
      }) as EventListener;
      window.addEventListener(
        "deviceorientationabsolute" as keyof WindowEventMap,
        this.absoluteListener,
      );
    }, 350);

    this.watchdog = setTimeout(() => {
      if (this.running && !this.hasReading) {
        this.setStatus("unavailable");
      }
    }, 1800);
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.fallbackTimer);
    this.fallbackTimer = undefined;
    clearTimeout(this.watchdog);
    this.watchdog = undefined;
    if (typeof window !== "undefined") {
      if (this.primaryListener) {
        window.removeEventListener("deviceorientation", this.primaryListener);
      }
      if (this.absoluteListener) {
        window.removeEventListener(
          "deviceorientationabsolute" as keyof WindowEventMap,
          this.absoluteListener,
        );
      }
    }
    this.primaryListener = undefined;
    this.absoluteListener = undefined;
    this.usingAbsoluteFallback = false;
    this.hasReading = false;
    this.filter.reset(0);
    this.setStatus("idle");
  }
}
