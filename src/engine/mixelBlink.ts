/**
 * Mixel Asymmetric Commercial Live2D Blink Engine
 * Adapted from mixel-toolbox/packages/live2d-engine/src/blinkEnvelope.ts (MIT).
 *
 * Replaces symmetric `sin(t * PI)` blinking (which gets clipped by low-pass
 * smoothing and never reaches 0.0) with a 3-phase physiological eyelid envelope:
 *   1. Fast orbicularis snap close (0% -> 26%, ~66ms, EaseInQuad)
 *   2. Crisp full-closed dwell     (26% -> 45%, ~48ms, solid 0.000)
 *   3. Silky levator spring open   (45% -> 100%, ~140ms, EaseOutCubic + 1.028 settle)
 *
 * Supports double-blink choreography (22% chance), subtle organic +-7ms L/R
 * micro-asymmetry, manual test-blink triggering, and 0.25x slow-motion rig inspection.
 */

export interface BlinkDirectorState {
  nextBlinkAt: number;
  active: boolean;
  elapsedMs: number;
  durationMs: number;
  /** Slight left/right phase offset in ms for lifelike asymmetry (+-7ms) */
  rightLagMs: number;
  /** Queued double-blink flag */
  pendingDouble: boolean;
}

export interface BlinkSample {
  /** Multiplicative openness factor for left eye (0.000 = crisp full close, 1.0 = neutral, up to ~1.028 elastic settle) */
  eyeLMul: number;
  /** Multiplicative openness factor for right eye */
  eyeRMul: number;
  /** True while actively inside a blink cycle */
  isBlinking: boolean;
}

export interface StepBlinkOptions {
  enabled: boolean;
  /** Time dilation factor (e.g. 0.25 for 0.25x slow-motion blink inspection). Defaults to 1.0. */
  slowMoScale?: number;
}

export function createBlinkDirector(nowMs = 0): BlinkDirectorState {
  return {
    nextBlinkAt: nowMs + 1800 + Math.random() * 1400,
    active: false,
    elapsedMs: 0,
    durationMs: 255,
    rightLagMs: 0,
    pendingDouble: false,
  };
}

/**
 * Trigger an immediate test blink (ideal for UI test-blink & 0.25x slow-mo QA inspection).
 */
export function triggerManualBlink(state: BlinkDirectorState, doubleBlink = false): void {
  state.active = true;
  state.elapsedMs = 0;
  state.durationMs = 260;
  state.rightLagMs = 6;
  state.pendingDouble = doubleBlink;
}

/**
 * Evaluates a single eyelid's normalized blink openness multiplier at phase `u in [0, 1]`.
 * Guaranteed to hit exact `0.0` across `[0.26, 0.45]` so closed lashes cleanly register.
 */
export function evaluateBlinkCurve(u: number): number {
  if (u <= 0 || u >= 1) return 1.0;

  // Phase 1: Fast snap shut (0.00 -> 0.26, ~66ms) — EaseInQuad
  if (u < 0.26) {
    const t = u / 0.26;
    return 1.0 - t * t;
  }

  // Phase 2: Solid full-closed hold (0.26 -> 0.45, ~48ms)
  if (u <= 0.45) {
    return 0.0;
  }

  // Phase 3: Silky elastic reopen (0.45 -> 1.00, ~140ms) — EaseOutCubic + ~1.028 micro-overshoot
  const t = (u - 0.45) / 0.55;
  const inv = 1.0 - t;
  const openBase = 1.0 - inv * inv * inv;
  const microOvershoot = Math.sin(Math.min(1, t) * Math.PI) * t * 0.077;
  return Math.min(1.035, openBase + microOvershoot);
}

/**
 * Steps the blink director by `dtSec` seconds.
 * `slowMoScale` allows 0.25x slow-motion blink inspection without changing the rest of the stage.
 */
export function stepBlinkDirector(
  state: BlinkDirectorState,
  nowMs: number,
  dtSec: number,
  options: StepBlinkOptions
): BlinkSample {
  const scale = Math.max(0.1, Math.min(2.0, options.slowMoScale ?? 1.0));
  const safeDt = Math.max(0, dtSec);

  if (!options.enabled && !state.active) {
    return { eyeLMul: 1, eyeRMul: 1, isBlinking: false };
  }

  if (!state.active && options.enabled && nowMs >= state.nextBlinkAt) {
    state.active = true;
    state.elapsedMs = 0;
    state.durationMs = 235 + Math.random() * 45; // 235..280ms natural cadence
    state.rightLagMs = (Math.random() - 0.5) * 14; // organic +-7ms L/R asymmetry
    state.pendingDouble = Math.random() < 0.22; // 22% double-blink chance
  }

  if (!state.active) {
    return { eyeLMul: 1, eyeRMul: 1, isBlinking: false };
  }

  state.elapsedMs += safeDt * 1000 * scale;
  const totalSpan = state.durationMs + Math.abs(state.rightLagMs);

  if (state.elapsedMs >= totalSpan) {
    state.active = false;
    state.elapsedMs = 0;
    if (state.pendingDouble) {
      state.pendingDouble = false;
      state.nextBlinkAt = nowMs + 165 / scale;
    } else {
      state.nextBlinkAt = nowMs + 2500 + Math.random() * 3400;
    }
    return { eyeLMul: 1, eyeRMul: 1, isBlinking: false };
  }

  const leftStart = state.rightLagMs < 0 ? -state.rightLagMs : 0;
  const rightStart = state.rightLagMs > 0 ? state.rightLagMs : 0;
  const uL = (state.elapsedMs - leftStart) / state.durationMs;
  const uR = (state.elapsedMs - rightStart) / state.durationMs;

  return {
    eyeLMul: evaluateBlinkCurve(uL),
    eyeRMul: evaluateBlinkCurve(uR),
    isBlinking: true,
  };
}
