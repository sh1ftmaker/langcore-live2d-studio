/**
 * Interactive Soft Parts Rig (Pinchable Cheeks + Escalating Reactions + Ear Twitch)
 *
 * Adapted from LivLiv (Apache 2.0) runtime/parts.ts for LangCore Live2D Studio.
 *
 * Features:
 * - Automatically derives left & right cheek ellipses from RigManifest anchors
 *   (eyeLCenter, eyeRCenter, mouthCenter, headPivot) across Knight, Goth, Punk, and LangCore
 * - Interactive pinch/drag/poke cheek physics:
 *   - Stiff hold spring (HOLD_HZ = 9, HOLD_DAMP = 0.85) under cursor
 *   - Bouncy release spring (5 Hz, damp = 0.3)
 *   - Soft tanh drag cap (`dragCap`) with inward damping (`inward = 0.4`) and
 *     analytical mesh fold-cap (`FOLD_SHARE = 0.65`, `BEND_MAX = 0.95`) so triangles never invert
 *   - Gaussian press dent spring (`MIN_PRESS = 0.09s` ensures even quick clicks visibly squish)
 * - Escalating touch reactions:
 *   - Consecutive presses within `gap = 2.0s` form a run
 *   - Tap 1–2 -> 'happy' ('tap')
 *   - Tap 3–5 -> 'shy' ('poke')
 *   - Tap 6+  -> 'angry' ('many', flustered!)
 *   - Hold >= 0.8s -> 'shy' ('hold', sustained)
 *   - Automatically fades out cleanly 1.6s after release
 * - Periodic cat-ear / headgear twitch impulse (`sin²` pulse over 0.07s every 4.5–9.5s,
 *   35% chance of bilateral staggered twitch 60–90ms later) returning `earTwitch` in [-1, 1]
 */

import type { CheekDeformState, RigManifest, TouchReactionEvent } from '../types/live2d';

// ---------------------------------------------------------------------------
// Constants (Tuned to LivLiv parts.ts)
// ---------------------------------------------------------------------------

export const CHEEK_CORE = 0.4;
export const CHEEK_HZ = 5;
export const CHEEK_DAMP = 0.3;
export const CHEEK_REACH = 0.16;
export const CHEEK_INWARD = 0.4;
export const CHEEK_PRESS = 0.45;
export const CHEEK_SQUISH = 0.5;

export const HOLD_HZ = 9;
export const HOLD_DAMP = 0.85;
export const PRESS_IN_HZ = 14;
export const PRESS_IN_DAMP = 0.9;
export const MIN_PRESS = 0.09;
export const DRAG_SLOP = 4;
export const TAKE = 0.15;
export const HOLD_LOST = 10;

export const DENT_R = 0.4;
export const DENT_MAX = 0.9;
export const FOLD_SHARE = 0.65;
export const BEND_MAX = 0.95;

const REST_PX = 1e-4;
const REST_PX_SPEED = 1e-3;

export const REACT_GAP = 2.0;
export const REACT_POKE_FROM = 3;
export const REACT_MANY_FROM = 6;
export const REACT_HOLD_AFTER = 0.8;
export const REACT_FADE_SEC = 1.6;

export const TWITCH_PUSH = 0.07;
export const TWITCH_BOTH = 0.35;
export const TWITCH_LAG = 0.06;
export const TWITCH_LAG_SPREAD = 0.03;
export const TWITCH_EVERY: readonly [number, number] = [4.5, 9.5];
export const TWITCH_FIRST = 2.0;
export const TWITCH_FIRST_SPREAD = 4.0;

// ---------------------------------------------------------------------------
// Math & Utility Helpers
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!(edge1 > edge0)) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Stable semi-implicit Euler substep count: ensures (w*h)^2 + 4*z*w*h <= 1. */
function springSubsteps(w: number, z: number, dt: number): number {
  const a = w * w * dt * dt;
  const b = 2 * z * w * dt;
  let n = 1;
  while (a / (n * n) + (2 * b) / n > 1 && n < 32) n++;
  return n;
}

/**
 * Softly cap drag displacement `(dx, dy)` using tanh reach and inward damping
 * along the unit direction `dir` toward the face midline.
 */
export function dragCap(
  dx: number,
  dy: number,
  dir: readonly [number, number],
  reach: number,
  inward: number,
): [number, number] {
  const k = Math.max(1e-3, inward);
  const a = dx * dir[0] + dy * dir[1];
  const tx = dx - a * dir[0];
  const ty = dy - a * dir[1];
  const ia = a > 0 ? a / k : a;
  const L = Math.sqrt(ia * ia + tx * tx + ty * ty);
  if (!(L > 1e-6) || !(reach > 0)) return [0, 0];
  const c = (reach * Math.tanh(L / reach)) / L;
  const ca = ia * c * (a > 0 ? k : 1);
  return [ca * dir[0] + tx * c, ca * dir[1] + ty * c];
}

/** Dedicated PRNG (mulberry32) so soft-part twitches stay independent of idle randomness. */
function createSoftRng(): () => number {
  const cryptoObj = (globalThis as { crypto?: { getRandomValues?: (a: Uint32Array) => Uint32Array } }).crypto;
  let seed: number;
  if (cryptoObj?.getRandomValues) {
    seed = cryptoObj.getRandomValues(new Uint32Array(1))[0];
  } else {
    const perfNow = typeof performance !== 'undefined' ? performance.now() : 0;
    seed = (Date.now() ^ Math.floor(perfNow * 1e3)) >>> 0;
  }
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toCanvasPx(pt: [number, number], canvasW: number, canvasH: number): [number, number] {
  const isNormalized = Math.abs(pt[0]) <= 1.5 && Math.abs(pt[1]) <= 1.5;
  return isNormalized ? [pt[0] * canvasW, pt[1] * canvasH] : [pt[0], pt[1]];
}

// ---------------------------------------------------------------------------
// Internal Cheek & Twitch Types
// ---------------------------------------------------------------------------

interface CheekHoldState {
  on: boolean;
  at: [number, number];
  drag: [number, number];
  moved: boolean;
  t0: number;
  up: number;
  cancel: boolean;
  last: number;
}

interface CheekRun {
  side: 'L' | 'R';
  center: [number, number];
  radius: [number, number];
  core: number;
  hz: number;
  damp: number;
  reach: number;
  inward: number;
  pressDepth: number;
  squish: number;
  /** Unit vector pointing inward toward face midline. */
  dir: [number, number];
  /** Analytical safe mesh fold-cap (px) so triangles never invert. */
  foldCap: number;
  /** Gaussian dent radius (px). */
  dentRadius: number;
  /** Position spring state [x, y] and velocity [vx, vy] (model px). */
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Shown (fold-capped) offset [x, y]. */
  shownX: number;
  shownY: number;
  /** Press dent spring state and velocity. */
  press: number;
  pv: number;
  shownPress: number;
  pressAt: [number, number];
  hold: CheekHoldState;
}

interface TwitchPulse {
  t0: number;
  amp: number; // signed in [-1, 1]
}

export interface SoftPartsStepResult {
  cheek: CheekDeformState;
  earTwitch: number;
  reaction: TouchReactionEvent;
}

function createEmptyHold(): CheekHoldState {
  return {
    on: false,
    at: [0, 0],
    drag: [0, 0],
    moved: false,
    t0: -Infinity,
    up: -Infinity,
    cancel: false,
    last: -Infinity,
  };
}

function makeCheekRun(
  side: 'L' | 'R',
  center: [number, number],
  radius: [number, number],
  midX: number,
): CheekRun {
  const minR = Math.max(8, Math.min(radius[0], radius[1]));
  // Steepest slope of (1 - smoothstep(core, 1, q)) over the ellipse is 1.5 / ((1 - core) * minR)
  const maxSlope = 1.5 / ((1 - CHEEK_CORE) * minR);
  const foldCap = FOLD_SHARE / maxSlope;
  // Tactile reach softly bounded by safe foldCap so triangles never invert
  const reach = Math.min(foldCap, Math.max(CHEEK_REACH * radius[0], 0.24 * radius[0]));
  const inwardSign = Math.sign(midX - center[0]) || (side === 'L' ? -1 : 1);

  return {
    side,
    center: [center[0], center[1]],
    radius: [radius[0], radius[1]],
    core: CHEEK_CORE,
    hz: CHEEK_HZ,
    damp: CHEEK_DAMP,
    reach,
    inward: CHEEK_INWARD,
    pressDepth: CHEEK_PRESS,
    squish: CHEEK_SQUISH,
    dir: [inwardSign, 0],
    foldCap,
    dentRadius: DENT_R * minR,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    shownX: 0,
    shownY: 0,
    press: 0,
    pv: 0,
    shownPress: 0,
    pressAt: [center[0], center[1]],
    hold: createEmptyHold(),
  };
}

function cheekWeight(c: CheekRun, x: number, y: number): number {
  const qx = (x - c.center[0]) / c.radius[0];
  const qy = (y - c.center[1]) / c.radius[1];
  const q = Math.sqrt(qx * qx + qy * qy);
  if (q >= 1) return 0;
  return 1 - smoothstep(c.core, 1, q);
}

// ---------------------------------------------------------------------------
// SoftPartsRig Class
// ---------------------------------------------------------------------------

export class SoftPartsRig {
  private cheeks: [CheekRun, CheekRun];
  private activeSide: 'L' | 'R' | null = null;
  private characterId = 'langcore';

  /** Escalating touch run tracking. */
  private touchT = { down: -Infinity, up: -Infinity, cancel: false };
  private runCount = 0;

  /** Ear / headgear periodic twitch engine. */
  private rng = createSoftRng();
  private nextTwitch: number | null = null;
  private pulses: TwitchPulse[] = [];

  constructor(rig?: RigManifest | null, characterId?: string) {
    // Initialize with standard 864x1152 fallback before applying manifest
    this.cheeks = [
      makeCheekRun('L', [490, 310], [46, 40], 432),
      makeCheekRun('R', [374, 310], [46, 40], 432),
    ];
    if (rig !== undefined) {
      this.configureForRig(rig, characterId);
    }
  }

  /**
   * Automatically derive left & right cheek ellipses from RigManifest anchors
   * (`eyeLCenter`, `eyeRCenter`, `mouthCenter`, `headPivot`) so pinch/poke works
   * accurately on Knight, Goth, Punk, LangCore, and custom rigs.
   */
  configureForRig(rig: RigManifest | null, characterId?: string): void {
    if (characterId) {
      this.characterId = characterId;
    }

    if (!rig) {
      this.cheeks = [
        makeCheekRun('L', [490, 310], [46, 40], 432),
        makeCheekRun('R', [374, 310], [46, 40], 432),
      ];
      this.reset();
      return;
    }

    const W = rig.canvasWidth > 0 ? rig.canvasWidth : 864;
    const H = rig.canvasHeight > 0 ? rig.canvasHeight : 1152;
    const eyeL = toCanvasPx(rig.eyeLCenter, W, H);
    const eyeR = toCanvasPx(rig.eyeRCenter, W, H);
    const mouth = toCanvasPx(rig.mouthCenter, W, H);
    const headPivot = toCanvasPx(rig.headPivot, W, H);

    const midX = (eyeL[0] + eyeR[0]) * 0.5;
    const eyeY = (eyeL[1] + eyeR[1]) * 0.5;
    const eyeSpan = Math.max(40, Math.abs(eyeL[0] - eyeR[0]));
    const mouthDrop = Math.max(24, mouth[1] - eyeY);
    const chinSpan = Math.max(mouthDrop * 1.3, headPivot[1] - eyeY);

    const signL = Math.sign(eyeL[0] - midX) || 1;
    const signR = Math.sign(eyeR[0] - midX) || -1;

    // Position cheek centers slightly outboard of each eye and halfway between eyes & mouth
    const cheekY = eyeY + mouthDrop * 0.56;
    const cheekLX = eyeL[0] + signL * eyeSpan * 0.1;
    const cheekRX = eyeR[0] + signR * eyeSpan * 0.1;

    const rx = clamp(eyeSpan * 0.48, 28, W * 0.14);
    const ry = clamp(Math.min(mouthDrop * 0.72, chinSpan * 0.55), 24, H * 0.1);

    this.cheeks = [
      makeCheekRun('L', [cheekLX, cheekY], [rx, ry], midX),
      makeCheekRun('R', [cheekRX, cheekY], [rx, ry], midX),
    ];
    this.reset();
  }

  /** Returns true if a pointer is currently holding a cheek. */
  get isHolding(): boolean {
    return this.cheeks[0].hold.on || this.cheeks[1].hold.on;
  }

  /**
   * Handle pointer down in model canvas coordinates (e.g. 0..canvasWidth, 0..canvasHeight).
   * Returns true if the point hit either cheek ellipse (weight >= TAKE).
   */
  pointerDown(modelX: number, modelY: number, nowSec: number): boolean {
    if (!Number.isFinite(modelX) || !Number.isFinite(modelY) || !Number.isFinite(nowSec)) {
      return false;
    }

    let best: CheekRun | null = null;
    let bestWeight = TAKE;
    for (const c of this.cheeks) {
      const w = cheekWeight(c, modelX, modelY);
      if (w >= bestWeight) {
        bestWeight = w;
        best = c;
      }
    }
    if (!best) return false;

    // Release any previously held cheek cleanly before starting the new hold
    if (this.isHolding) {
      this.pointerUp(nowSec, true);
    }

    // Escalating run detection: consecutive presses within REACT_GAP (2.0s) increment runCount
    const goesOn =
      !this.touchT.cancel &&
      this.touchT.up >= this.touchT.down &&
      nowSec - this.touchT.up <= REACT_GAP;
    this.runCount = goesOn ? this.runCount + 1 : 1;

    best.hold = {
      on: true,
      at: [modelX, modelY],
      drag: [0, 0],
      moved: false,
      t0: nowSec,
      up: -Infinity,
      cancel: false,
      last: nowSec,
    };
    best.pressAt = [modelX, modelY];
    this.activeSide = best.side;
    this.touchT = { down: nowSec, up: -Infinity, cancel: false };
    return true;
  }

  /**
   * Handle pointer drag in model canvas coordinates, transforming the drag delta
   * into the head's rest frame using `-headRollRad`.
   */
  pointerMove(modelX: number, modelY: number, headRollRad: number, nowSec: number): void {
    const held = this.getHeldCheek();
    if (!held) return;
    if (!Number.isFinite(modelX) || !Number.isFinite(modelY)) return;

    const rawDx = modelX - held.hold.at[0];
    const rawDy = modelY - held.hold.at[1];
    const roll = Number.isFinite(headRollRad) ? headRollRad : 0;
    const cosR = Math.cos(-roll);
    const sinR = Math.sin(-roll);
    const dx = rawDx * cosR - rawDy * sinR;
    const dy = rawDx * sinR + rawDy * cosR;

    held.hold.drag = [dx, dy];
    if (Number.isFinite(nowSec)) {
      held.hold.last = nowSec;
    }
    if (!held.hold.moved && Math.hypot(dx, dy) > DRAG_SLOP) {
      held.hold.moved = true;
    }
  }

  /** Release the currently held cheek (or cancel if interrupted by the OS/page). */
  pointerUp(nowSec: number, cancel = false): void {
    const held = this.getHeldCheek();
    if (!held) return;
    const t = Number.isFinite(nowSec) ? nowSec : held.hold.last;
    held.hold.on = false;
    held.hold.up = t;
    held.hold.cancel = cancel;
    this.touchT = { ...this.touchT, up: t, cancel };
  }

  /** Reset all cheek springs, touch reaction state, and pending ear twitches. */
  reset(): void {
    for (const c of this.cheeks) {
      c.x = 0;
      c.y = 0;
      c.vx = 0;
      c.vy = 0;
      c.shownX = 0;
      c.shownY = 0;
      c.press = 0;
      c.pv = 0;
      c.shownPress = 0;
      c.pressAt = [c.center[0], c.center[1]];
      c.hold = createEmptyHold();
    }
    this.activeSide = null;
    this.touchT = { down: -Infinity, up: -Infinity, cancel: false };
    this.runCount = 0;
    this.pulses = [];
    this.nextTwitch = null;
  }

  /**
   * Advance cheek springs, press dents, escalating touch reaction, and periodic ear twitch.
   */
  step(dt: number, nowSec: number): SoftPartsStepResult {
    const safeDt = dt > 0 ? Math.min(dt, 0.1) : 0;
    const t = Number.isFinite(nowSec) ? nowSec : 0;

    // 1. Step both cheek springs
    for (const c of this.cheeks) {
      this.stepCheek(c, safeDt, t);
    }

    // 2. Select primary cheek state for renderer deformation
    const primary = this.selectPrimaryCheek();
    const isMoving =
      primary.hold.on ||
      Math.abs(primary.shownX) > REST_PX ||
      Math.abs(primary.shownY) > REST_PX ||
      Math.abs(primary.shownPress) > 1e-4;

    const cheek: CheekDeformState = {
      active: isMoving,
      side: isMoving ? primary.side : null,
      center: [primary.center[0], primary.center[1]],
      radius: [primary.radius[0], primary.radius[1]],
      offset: [primary.shownX, primary.shownY],
      press: primary.shownPress,
      pressAt: [primary.pressAt[0], primary.pressAt[1]],
      dentRadius: primary.dentRadius,
    };

    // 3. Evaluate periodic ear / headgear twitch impulse in [-1, 1]
    const earTwitch = this.stepEarTwitch(t);

    // 4. Evaluate escalating touch reaction
    const reaction = this.evalReaction(t);

    return { cheek, earTwitch, reaction };
  }

  private getHeldCheek(): CheekRun | null {
    if (this.cheeks[0].hold.on) return this.cheeks[0];
    if (this.cheeks[1].hold.on) return this.cheeks[1];
    return null;
  }

  private selectPrimaryCheek(): CheekRun {
    const held = this.getHeldCheek();
    if (held) return held;

    const [cL, cR] = this.cheeks;
    const eL = Math.hypot(cL.shownX, cL.shownY) + Math.abs(cL.shownPress) * 20;
    const eR = Math.hypot(cR.shownX, cR.shownY) + Math.abs(cR.shownPress) * 20;
    if (eL > eR + 1e-5) return cL;
    if (eR > eL + 1e-5) return cR;
    return this.activeSide === 'R' ? cR : cL;
  }

  private stepCheek(c: CheekRun, dt: number, nowSec: number): void {
    // Lost pointerup safeguard
    if (c.hold.on && nowSec - c.hold.last > HOLD_LOST) {
      this.pointerUp(nowSec, true);
    }

    const h = c.hold;
    const held = h.on || (nowSec - h.t0 < MIN_PRESS && h.up >= h.t0 && !h.cancel);
    const pressTarget = held && !h.moved ? 1 : 0;

    if (
      !held &&
      c.x === 0 &&
      c.y === 0 &&
      c.vx === 0 &&
      c.vy === 0 &&
      c.press === 0 &&
      c.pv === 0
    ) {
      c.shownX = 0;
      c.shownY = 0;
      c.shownPress = 0;
      return;
    }

    if (dt > 0) {
      const [dragX, dragY] =
        h.on && h.moved
          ? dragCap(h.drag[0], h.drag[1], c.dir, c.reach, c.inward)
          : [0, 0];

      const squishPush = pressTarget * c.squish * c.reach;
      const tx = dragX + squishPush * c.dir[0];
      const ty = dragY + squishPush * c.dir[1];

      // Position spring: stiff while held (9 Hz, 0.85), bouncy on release (5 Hz, 0.3)
      const w = 2 * Math.PI * (held ? HOLD_HZ : c.hz);
      const z = held ? HOLD_DAMP : c.damp;
      const nPos = springSubsteps(w, z, dt);
      const hPos = dt / nPos;
      const w2 = w * w;
      const dampC = 2 * z * w;
      for (let i = 0; i < nPos; i++) {
        c.vx += (-w2 * (c.x - tx) - dampC * c.vx) * hPos;
        c.vy += (-w2 * (c.y - ty) - dampC * c.vy) * hPos;
        c.x += c.vx * hPos;
        c.y += c.vy * hPos;
      }

      // Press dent spring: crisp push-in (14 Hz, 0.9), bouncy rebound (6.5 Hz, 0.3)
      const wp = 2 * Math.PI * (pressTarget ? PRESS_IN_HZ : c.hz * 1.3);
      const zp = pressTarget ? PRESS_IN_DAMP : c.damp;
      const nPress = springSubsteps(wp, zp, dt);
      const hPress = dt / nPress;
      const wp2 = wp * wp;
      const dampP = 2 * zp * wp;
      for (let i = 0; i < nPress; i++) {
        c.pv += (-wp2 * (c.press - pressTarget) - dampP * c.pv) * hPress;
        c.press += c.pv * hPress;
      }

      // Snap to exact rest when settled
      if (
        !held &&
        Math.abs(c.x) < REST_PX &&
        Math.abs(c.y) < REST_PX &&
        Math.abs(c.vx) < REST_PX_SPEED &&
        Math.abs(c.vy) < REST_PX_SPEED &&
        Math.abs(c.press) < 1e-5 &&
        Math.abs(c.pv) < 1e-4
      ) {
        c.x = 0;
        c.y = 0;
        c.vx = 0;
        c.vy = 0;
        c.press = 0;
        c.pv = 0;
      }

      // Guard against non-finite drift
      if (
        !Number.isFinite(c.x) ||
        !Number.isFinite(c.y) ||
        !Number.isFinite(c.vx) ||
        !Number.isFinite(c.vy) ||
        !Number.isFinite(c.press) ||
        !Number.isFinite(c.pv)
      ) {
        c.x = 0;
        c.y = 0;
        c.vx = 0;
        c.vy = 0;
        c.press = 0;
        c.pv = 0;
      }
    }

    // Safe mesh fold-cap on shown offset + combined bend budget for Gaussian dent
    const L = Math.hypot(c.x, c.y);
    const capScale = L > c.foldCap && L > 1e-6 ? c.foldCap / L : 1;
    c.shownX = c.x * capScale;
    c.shownY = c.y * capScale;

    const pullBend = c.foldCap > 0 ? (FOLD_SHARE * L * capScale) / c.foldCap : 0;
    const dentBudget = Math.min(DENT_MAX, Math.max(0, BEND_MAX - pullBend));
    c.shownPress =
      c.press === 0 ? 0 : clamp(c.press * c.pressDepth, -dentBudget, dentBudget);
  }

  private evalReaction(nowSec: number): TouchReactionEvent {
    const held = this.isHolding;
    const activeAfterRelease =
      this.touchT.up >= this.touchT.down &&
      !this.touchT.cancel &&
      nowSec - this.touchT.up < REACT_FADE_SEC;

    if ((!held && !activeAfterRelease) || this.touchT.cancel || this.runCount <= 0) {
      return {
        expression: null,
        stage: 'none',
        pressCount: 0,
        held: false,
      };
    }

    const holdDuration = held
      ? nowSec - this.touchT.down
      : this.touchT.up - this.touchT.down;

    if (holdDuration >= REACT_HOLD_AFTER) {
      return {
        expression: 'shy',
        stage: 'hold',
        pressCount: this.runCount,
        held,
      };
    }

    if (this.runCount >= REACT_MANY_FROM) {
      return {
        expression: 'angry',
        stage: 'many',
        pressCount: this.runCount,
        held,
      };
    }

    if (this.runCount >= REACT_POKE_FROM) {
      return {
        expression: 'shy',
        stage: 'poke',
        pressCount: this.runCount,
        held,
      };
    }

    return {
      expression: 'happy',
      stage: 'tap',
      pressCount: this.runCount,
      held,
    };
  }

  private stepEarTwitch(nowSec: number): number {
    if (this.nextTwitch === null) {
      this.nextTwitch = nowSec + TWITCH_FIRST + this.rng() * TWITCH_FIRST_SPREAD;
    }

    if (nowSec >= this.nextTwitch) {
      const sign = this.rng() < 0.5 ? -1 : 1;
      const gain = this.characterId === 'langcore' ? 1.0 : 0.85;
      const amp1 = clamp((0.8 + 0.25 * this.rng()) * gain, 0.2, 1.0) * sign;
      this.pulses.push({ t0: nowSec, amp: amp1 });

      // 35% chance of bilateral staggered twitch 60–90ms later
      if (this.rng() < TWITCH_BOTH) {
        const lag = TWITCH_LAG + TWITCH_LAG_SPREAD * this.rng();
        const amp2 = clamp((0.75 + 0.25 * this.rng()) * gain, 0.2, 1.0) * -sign;
        this.pulses.push({ t0: nowSec + lag, amp: amp2 });
      }

      if (this.pulses.length > 6) {
        this.pulses.splice(0, this.pulses.length - 6);
      }

      const [minEvery, maxEvery] = TWITCH_EVERY;
      this.nextTwitch = nowSec + minEvery + this.rng() * (maxEvery - minEvery);
    }

    let impulse = 0;
    for (const p of this.pulses) {
      const u = nowSec - p.t0;
      if (u > 0 && u < TWITCH_PUSH) {
        const s = Math.sin((Math.PI * u) / TWITCH_PUSH);
        impulse += p.amp * s * s;
      }
    }

    if (this.pulses.length > 0) {
      this.pulses = this.pulses.filter((p) => nowSec - p.t0 <= TWITCH_PUSH);
    }

    return clamp(impulse, -1, 1);
  }
}
