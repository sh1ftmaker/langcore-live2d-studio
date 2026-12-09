/**
 * Lively Idle & One-Shot Action Overlay Engine
 *
 * Adapted from LivLiv (Apache 2.0) runtime/idle.ts & runtime/actions.ts
 * for LangCore Live2D Studio's ParamValues architecture.
 *
 * Features:
 * - Non-repeating 2-octave fBm value noise for head & torso micro-drift
 * - Sub-stepped (<= 1/120s) spring-damped head & body follow-through
 * - Uneven physiological breathing (40% inhale, 48% exhale, 12% pause; 3.2–4.6s)
 * - Natural blink engine (75ms close, 35ms hold, 120ms smooth open, 18% double-blink,
 *   external triggerBlink(t) hook, and gaze-shift blink detection)
 * - 'attend' cursor attention model (stage-enter brow flash, eye-led gaze, face-hover
 *   tilt & soft squint, look-back nod when cursor leaves or rests elsewhere)
 * - Cubic Hermite keyframed IDLE_MOVES (glance, lookAround, sway, think, lookDown)
 * - Additive smooth ActionPlayer overlays (nod, shake, tilt, hop, shy, away)
 */

import type { ActionId, ParamId, ParamValues } from '../types/live2d';

// ---------------------------------------------------------------------------
// Math Helpers
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!(edge1 > edge0)) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Soft knee: linear up to `k`, then smoothly saturating toward `cap` via tanh. */
function knee(v: number, k: number, cap: number): number {
  const a = Math.abs(v);
  return a <= k ? v : Math.sign(v) * (k + (cap - k) * Math.tanh((a - k) / (cap - k)));
}

/** Smooth attack-hold-decay envelope `s` seconds after an event. */
function env(s: number, attack: number, hold: number, decay: number): number {
  if (s < 0 || s > attack + hold + decay) return 0;
  if (s < attack) return smoothstep(0, attack, s);
  return 1 - smoothstep(attack + hold, attack + hold + decay, s);
}

/** Smooth 1D value noise in [-1, 1]. */
function valueNoise1D(t: number, seed: number): number {
  const hash = (n: number): number => {
    const x = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  const i = Math.floor(t);
  const f = t - i;
  const u = f * f * (3 - 2 * f);
  return (hash(i) * (1 - u) + hash(i + 1) * u) * 2 - 1;
}

/** Non-repeating 2-octave fBm value noise in [-1, 1]. */
function fbm(t: number, seed: number): number {
  return valueNoise1D(t, seed) * 0.7 + valueNoise1D(t * 2.3, seed + 17) * 0.3;
}

// ---------------------------------------------------------------------------
// Blink Curve (75ms fast close, 35ms hold, 120ms smooth open)
// ---------------------------------------------------------------------------

export const BLINK_CLOSE_SEC = 0.075;
export const BLINK_HOLD_SEC = 0.035;
export const BLINK_OPEN_SEC = 0.12;

function evalBlinkOpen(elapsed: number, hold = BLINK_HOLD_SEC): number {
  if (elapsed <= 0) return 1;
  if (elapsed < BLINK_CLOSE_SEC) {
    return clamp(1 - elapsed / BLINK_CLOSE_SEC, 0, 1);
  }
  const openStart = BLINK_CLOSE_SEC + hold;
  if (elapsed < openStart) return 0;
  const openEnd = openStart + BLINK_OPEN_SEC;
  if (elapsed < openEnd) {
    return smoothstep(0, 1, (elapsed - openStart) / BLINK_OPEN_SEC);
  }
  return 1;
}

function isBlinkOver(elapsed: number, hold = BLINK_HOLD_SEC): boolean {
  return elapsed >= BLINK_CLOSE_SEC + hold + BLINK_OPEN_SEC;
}

// ---------------------------------------------------------------------------
// Keyframed Idle Moves (Cubic Hermite Splines)
// ---------------------------------------------------------------------------

export type IdleTrack = [number, number][];

export type IdleTrackKey =
  | 'angleX'
  | 'angleY'
  | 'angleZ'
  | 'bodyX'
  | 'bodyZ'
  | 'eyeBallX'
  | 'eyeBallY'
  | 'eye'
  | 'brow'
  | 'breath';

export interface IdleMove {
  dur: number;
  tracks: Partial<Record<IdleTrackKey, IdleTrack>>;
}

/** Cubic Hermite sampler with central-difference interior tangents and flat endpoints. */
export function sampleIdleTrack(keys: IdleTrack, t: number): number {
  if (keys.length === 0) return 0;
  if (t <= keys[0][0]) return keys[0][1];
  const n = keys.length - 1;
  if (t >= keys[n][0]) return keys[n][1];

  let i = 0;
  while (i < n - 1 && t > keys[i + 1][0]) i++;

  const slope = (j: number): number =>
    j <= 0 || j >= n ? 0 : (keys[j + 1][1] - keys[j - 1][1]) / (keys[j + 1][0] - keys[j - 1][0]);

  const h = keys[i + 1][0] - keys[i][0];
  const u = (t - keys[i][0]) / h;
  const u2 = u * u;
  const u3 = u2 * u;

  return (
    (2 * u3 - 3 * u2 + 1) * keys[i][1] +
    (u3 - 2 * u2 + u) * slope(i) * h +
    (-2 * u3 + 3 * u2) * keys[i + 1][1] +
    (u3 - u2) * slope(i + 1) * h
  );
}

export const IDLE_MOVES: Record<string, IdleMove> = {
  // Eyes flick to one side, head follows, holds briefly, returns
  glance: {
    dur: 4.0,
    tracks: {
      eyeBallX: [[0, 0], [0.15, 0.8], [2.5, 0.75], [2.8, 0]],
      eyeBallY: [[0, 0], [0.15, 0.25], [2.5, 0.2], [2.8, 0]],
      angleX: [[0, 0], [0.6, 11], [2.5, 10], [3.4, 0]],
      angleY: [[0, 0], [0.6, 4], [2.5, 3], [3.4, 0]],
      angleZ: [[0, 0], [0.7, -4], [2.5, -3], [3.4, 0]],
      bodyX: [[0, 0], [1.0, 2], [2.6, 1.5], [3.8, 0]],
      brow: [[0, 0], [0.4, 0.25], [2.5, 0.2], [3.2, 0]],
      breath: [[0, 0.1], [0.6, 0.7], [2.6, 0.6], [3.6, 0], [4.0, 0.15]],
    },
  },
  // Look to one side, then across to the other
  lookAround: {
    dur: 5.0,
    tracks: {
      eyeBallX: [[0, 0], [0.2, -0.8], [1.4, -0.75], [1.7, 0.1], [2.0, 0.8], [3.2, 0.75], [3.5, 0]],
      angleX: [[0, 0], [0.7, -15], [1.5, -14], [2.4, 15], [3.3, 14], [4.2, 0]],
      angleY: [[0, 0], [0.8, 3], [2.4, 3], [4.2, 0]],
      angleZ: [[0, 0], [0.8, 3], [1.7, 0], [2.5, -3], [4.2, 0]],
      bodyX: [[0, 0], [1.0, -3], [2.7, 3], [4.4, 0]],
      brow: [[0, 0], [0.5, 0.3], [3.4, 0.25], [4.2, 0]],
      breath: [[0, 0.2], [0.6, 0.8], [3.4, 0.7], [4.4, 0], [5.0, 0.1]],
    },
  },
  // Gentle side-to-side sway with torso & head counter-tilt
  sway: {
    dur: 6.0,
    tracks: {
      bodyZ: [[0, 0], [1.5, 3.5], [3.0, -3.5], [4.5, 3], [6.0, 0]],
      bodyX: [[0, 0], [1.5, 2], [3.0, -2], [4.5, 1.5], [6.0, 0]],
      angleZ: [[0, 0], [1.6, -7], [3.1, 7], [4.6, -6], [6.0, 0]],
      angleX: [[0, 0], [1.6, 4], [3.1, -4], [4.6, 3], [6.0, 0]],
      eyeBallX: [[0, 0], [1.6, -0.25], [3.1, 0.25], [4.6, -0.2], [6.0, 0]],
      eye: [[0, 1], [0.8, 0.88], [5.2, 0.88], [6.0, 1]],
      breath: [[0, 0], [0.75, 1], [1.5, 0], [2.25, 1], [3.0, 0], [3.75, 1], [4.5, 0], [5.25, 0.8], [6.0, 0]],
    },
  },
  // Eyes up and aside, head tilts, brows lift thoughtfully
  think: {
    dur: 4.4,
    tracks: {
      eyeBallX: [[0, 0], [0.3, -0.6], [3.4, -0.55], [3.8, 0]],
      eyeBallY: [[0, 0], [0.3, 0.6], [3.4, 0.55], [3.8, 0]],
      angleX: [[0, 0], [0.8, -9], [3.4, -8], [4.2, 0]],
      angleY: [[0, 0], [0.8, 6], [3.4, 5], [4.2, 0]],
      angleZ: [[0, 0], [0.9, 6], [3.4, 5], [4.2, 0]],
      brow: [[0, 0], [0.6, 0.35], [3.4, 0.3], [4.2, 0]],
      eye: [[0, 1], [0.6, 0.92], [3.4, 0.92], [4.0, 1]],
    },
  },
  // Quick glance down (at notes/chat) and back up to the viewer
  lookDown: {
    dur: 2.4,
    tracks: {
      eyeBallY: [[0, 0], [0.2, -0.85], [1.4, -0.8], [1.65, 0]],
      eyeBallX: [[0, 0], [0.2, -0.1], [1.4, -0.1], [1.65, 0]],
      angleY: [[0, 0], [0.45, -8], [1.4, -7], [1.9, 1], [2.4, 0]],
      angleZ: [[0, 0], [0.5, 2], [1.5, 2], [2.4, 0]],
      eye: [[0, 1], [0.3, 0.8], [1.4, 0.8], [1.65, 1]],
    },
  },
};

// ---------------------------------------------------------------------------
// LivelyIdle Configuration & Springs
// ---------------------------------------------------------------------------

type SpringKey = 'angleX' | 'angleY' | 'angleZ' | 'bodyX' | 'bodyZ';

interface SpringState {
  x: number;
  v: number;
}

/** [stiffness, dampingRatio]: head follows with slight overshoot; torso trails cleanly */
const SPRING: Record<SpringKey, [number, number]> = {
  angleX: [55, 0.72],
  angleY: [55, 0.72],
  angleZ: [45, 0.75],
  bodyX: [14, 0.9],
  bodyZ: [12, 0.9],
};

const SPRING_KEYS: readonly SpringKey[] = ['angleX', 'angleY', 'angleZ', 'bodyX', 'bodyZ'];

export interface IdleStyle {
  wander: number;
  look: number;
  moves: number;
  bodyTurn: number;
  bodyTilt: number;
  pointer?: 'attend' | 'turn';
  smile?: number;
}

export const IDLE_STYLE: IdleStyle = {
  wander: 1,
  look: 1,
  moves: 1,
  bodyTurn: 0,
  bodyTilt: 0,
  pointer: 'attend',
  smile: 0.4,
};

const ATTEND = {
  yaw: 9,
  yawKnee: 10,
  yawCap: 13,
  pitch: 5,
  pitchKnee: 6,
  pitchCap: 10,
  roll: 2,
  rollKnee: 8,
  rollCap: 12,
  lean: 0,
  bodyTurn: 1.5,
  eyeX: 1,
  eyeY: 0.8,
  eyeXCap: 0.78,
  eyeYCap: 0.55,
  eyeKnee: 0.7,
  hold: 2.2,
} as const;

export interface LivelyIdleStepResult {
  params: Partial<ParamValues>;
  activeMove: string | null;
}

// ---------------------------------------------------------------------------
// LivelyIdle Class
// ---------------------------------------------------------------------------

export class LivelyIdle {
  /** True while speaking or playing an action: suppresses starting new idle moves & fades active move. */
  busy = false;
  /** True while holding/pinching a soft part: freezes pointer updates & suppresses idle moves. */
  hold = false;
  /** True while webcam/face-tracker is driving: falls back to classic 'turn' pointer style. */
  tracked = false;
  /** Master enable switch; when false, step() returns empty params. */
  enabled = true;

  /** Blink frequency multiplier (1 = default). */
  blinkRate = 1;
  /** Closed-eye hold duration in seconds (35ms default ensures clean closed frames at 30/60fps). */
  blinkHold = BLINK_HOLD_SEC;
  /** Idle move intensity multiplier (0 disables idle moves). */
  moves = 1;
  /** True when no overriding expression is active so subtle attend face-hover smile can appear. */
  faceFree = true;
  /** Style tuning (wander, look, moves, body follow, pointer mode). */
  style: IdleStyle = { ...IDLE_STYLE };
  /** Head angles shown last frame (for optional bodyTurn / bodyTilt follow-through). */
  shown = { x: 0, z: 0 };
  /** Classic 'turn' look target (-1..1). Synced by setPointer(). */
  look = { x: 0, y: 0 };

  private nextBlink = 2;
  private blinkT = -1;
  private blinkAt = -99;
  private doubleBlink = false;

  private nextSaccade = 1;
  private gaze = { x: 0, y: 0 };
  private eyeBallX = 0;
  private eyeBallY = 0;
  private browY = 0;

  private pointer: { x: number; y: number; d: number; on: boolean; keep?: boolean } = {
    x: 0,
    y: 0,
    d: 99,
    on: false,
  };

  private att = {
    px: 0,
    py: 0,
    on: false,
    moved: -99,
    speed: 0,
    engaged: false,
    since: 0,
    x: 0,
    y: 0,
    slow: { x: 0, y: 0 },
    soft: 0,
    side: 1,
    notice: -99,
    back: -99,
    smile: -99,
    smiled: -99,
    jitter: { x: 0, y: 0 },
  };

  private fol = { x: 0, z: 0, x2: 0, z2: 0 };
  private move: { id: string; t: number; side: number; fade: number } | null = null;
  private nextMove = 6;
  private lastMoveId = '';

  private springs: Record<SpringKey, SpringState> = {
    angleX: { x: 0, v: 0 },
    angleY: { x: 0, v: 0 },
    angleZ: { x: 0, v: 0 },
    bodyX: { x: 0, v: 0 },
    bodyZ: { x: 0, v: 0 },
  };

  private aim: Record<SpringKey, number> | null = null;
  private breathPhase = 0;
  private breathPeriod = 3.8;
  private seed = Math.random() * 100;
  private lastTime = 0;

  /**
   * Update cursor pointer state for the 'attend' attention model.
   * @param nx Normalized horizontal offset from face center in [-1, 1]
   * @param ny Normalized vertical offset from face center in [-1, 1] (positive = up)
   * @param distFromFace Distance from face center in face radii (< 1 = hovering face)
   * @param onStage Whether the cursor is currently over the stage canvas
   */
  setPointer(nx: number, ny: number, distFromFace: number, onStage: boolean): void {
    if (this.hold) return;
    const x = Number.isFinite(nx) ? clamp(nx, -1, 1) : 0;
    const y = Number.isFinite(ny) ? clamp(ny, -1, 1) : 0;
    const d = Number.isFinite(distFromFace) ? Math.max(0, distFromFace) : 99;
    this.pointer = { x, y, d, on: onStage };
    this.look.x = onStage ? x : 0;
    this.look.y = onStage ? y : 0;
  }

  /**
   * Trigger a natural blink immediately (e.g., from TalkMotion pause-blinks or external cues).
   * Respects active blink state and a short refractory period to avoid double-triggering on adjacent frames.
   */
  triggerBlink(t?: number): void {
    const now = typeof t === 'number' && Number.isFinite(t) ? t : this.lastTime;
    if (this.blinkT >= 0) return;
    if (now - this.blinkAt < 0.3) return;
    this.blinkT = 0;
    this.blinkAt = now;
    this.doubleBlink = false;
  }

  /** Reset all internal springs, blink/move timers, and attention state. */
  reset(): void {
    for (const k of SPRING_KEYS) {
      this.springs[k].x = 0;
      this.springs[k].v = 0;
    }
    this.aim = null;
    this.fol = { x: 0, z: 0, x2: 0, z2: 0 };
    this.move = null;
    this.nextMove = this.lastTime + 6;
    this.lastMoveId = '';

    this.blinkT = -1;
    this.blinkAt = -99;
    this.nextBlink = this.lastTime + 2;
    this.doubleBlink = false;

    this.nextSaccade = this.lastTime + 1;
    this.gaze = { x: 0, y: 0 };
    this.eyeBallX = 0;
    this.eyeBallY = 0;
    this.browY = 0;

    this.breathPhase = 0;
    this.breathPeriod = 3.8;
    this.pointer = { x: 0, y: 0, d: 99, on: false };
    this.look = { x: 0, y: 0 };
    this.shown = { x: 0, z: 0 };
    this.att = {
      px: 0,
      py: 0,
      on: false,
      moved: -99,
      speed: 0,
      engaged: false,
      since: 0,
      x: 0,
      y: 0,
      slow: { x: 0, y: 0 },
      soft: 0,
      side: 1,
      notice: -99,
      back: -99,
      smile: -99,
      smiled: -99,
      jitter: { x: 0, y: 0 },
    };
  }

  /**
   * Advance the idle simulation by `dt` seconds at wall/runtime time `t`.
   */
  step(t: number, dt: number): LivelyIdleStepResult {
    this.lastTime = t;
    if (!this.enabled) {
      return { params: {}, activeMove: null };
    }

    const safeDt = dt > 0 ? Math.min(dt, 0.1) : 0;
    const st = this.style;
    const attendMode = st.pointer === 'attend' && !this.tracked;

    if (attendMode) {
      this.stepAttend(t, safeDt);
    }

    // 1. Keyframed idle moves (suppressed while busy, holding soft part, or engaged with cursor)
    const quiet = this.busy || this.hold || (attendMode && this.att.engaged);
    if (this.move) {
      this.move.t += safeDt;
      if (quiet) {
        this.move.fade = Math.max(0, this.move.fade - safeDt / 0.4);
      }
      if (this.move.t >= IDLE_MOVES[this.move.id].dur || this.move.fade <= 0) {
        this.move = null;
      }
    } else if (quiet) {
      this.nextMove = Math.max(this.nextMove, t + 3);
    } else if (this.moves > 0 && t > this.nextMove) {
      const ids = Object.keys(IDLE_MOVES).filter((k) => k !== this.lastMoveId);
      const id = ids[Math.floor(Math.random() * ids.length)];
      this.move = { id, t: 0, side: Math.random() < 0.5 ? -1 : 1, fade: 1 };
      this.lastMoveId = id;
      this.nextMove = t + IDLE_MOVES[id].dur + 10 + Math.random() * 10;
    }

    const activeMove = this.move;
    const moveDef = activeMove ? IDLE_MOVES[activeMove.id] : null;
    const moveWeight =
      activeMove && moveDef
        ? activeMove.fade *
          smoothstep(0, 0.15, activeMove.t) *
          (1 - smoothstep(moveDef.dur - 0.25, moveDef.dur, activeMove.t))
        : 0;

    const mv = (k: IdleTrackKey, rest = 0): number => {
      const tr = moveDef?.tracks[k];
      if (!tr || !activeMove) return rest;
      const v = sampleIdleTrack(tr, activeMove.t);
      const mirrored =
        k === 'angleX' || k === 'angleZ' || k === 'bodyX' || k === 'bodyZ' || k === 'eyeBallX'
          ? activeMove.side
          : 1;
      const bodyScale = k.startsWith('angle') || k.startsWith('body') ? st.moves : 1;
      return rest + (v * mirrored - rest) * moveWeight * this.moves * bodyScale;
    };

    // 2. Eye & head/body targets (attend vs classic turn)
    const sd = this.seed;
    const lk = st.look;
    const wd = st.wander;
    let gx: number;
    let gy: number;
    let target: Record<SpringKey, number>;

    if (attendMode) {
      const a = this.att;
      const K = ATTEND;
      if (t > this.nextSaccade) {
        a.jitter = {
          x: (Math.random() - 0.5) * 0.2,
          y: (Math.random() - 0.5) * 0.16,
        };
        this.nextSaccade = t + 0.6 + Math.random() * 1.6;
      }
      this.gaze = {
        x: K.eyeX * a.x + a.jitter.x,
        y: K.eyeY * a.y + a.jitter.y,
      };
      // Elliptical iris travel clamp so diagonal glances stay clean inside the eye aperture
      const ex = this.gaze.x + mv('eyeBallX');
      const ey = this.gaze.y + mv('eyeBallY');
      const e = Math.hypot(ex / K.eyeXCap, ey / K.eyeYCap);
      const kScale = e > K.eyeKnee ? knee(e, K.eyeKnee, 1) / e : 1;
      gx = ex * kScale;
      gy = ey * kScale;

      // Gaze-shift blink detection: rapid gaze shift > 0.5 triggers a natural blink
      const s = a.slow;
      if (Math.hypot(gx - s.x, gy - s.y) > 0.5) {
        if (this.blinkT < 0 && t - this.blinkAt > 1.2) {
          this.nextBlink = Math.min(this.nextBlink, t);
        }
        s.x = gx;
        s.y = gy;
      }
      const slowAlpha = Math.min(1, safeDt / 0.35);
      s.x += (gx - s.x) * slowAlpha;
      s.y += (gy - s.y) * slowAlpha;

      const nod =
        this.moves > 0
          ? 3 * env(t - a.notice, 0.12, 0.15, 0.5) - 2.5 * env(t - a.back, 0.15, 0.1, 0.45)
          : 0;

      target = {
        angleX: knee(
          a.x * K.yaw * lk + fbm(t * 0.17, sd) * 4 * wd + this.gaze.x * 2 + mv('angleX'),
          K.yawKnee,
          K.yawCap,
        ),
        angleY: knee(
          a.y * K.pitch * lk + fbm(t * 0.13, sd + 1) * 3 * wd + this.gaze.y * 2 + nod + mv('angleY'),
          K.pitchKnee,
          K.pitchCap,
        ),
        angleZ: knee(
          a.x * K.roll * lk + a.side * 3 * a.soft + fbm(t * 0.11, sd + 2) * 5 * wd + mv('angleZ'),
          K.rollKnee,
          K.rollCap,
        ),
        bodyX: a.x * K.bodyTurn * lk + fbm(t * 0.09, sd + 3) * 3 * wd + mv('bodyX'),
        bodyZ: a.x * K.lean * lk + fbm(t * 0.08, sd + 4) * 2.5 * wd + mv('bodyZ'),
      };
    } else {
      const L = this.look;
      if (t > this.nextSaccade) {
        this.gaze = {
          x: L.x + (Math.random() - 0.5) * 0.25,
          y: L.y * 0.8 + (Math.random() - 0.5) * 0.2,
        };
        this.nextSaccade = t + 0.6 + Math.random() * 1.6;
      }
      gx = clamp(this.gaze.x * 1.2 + mv('eyeBallX'), -1, 1);
      gy = clamp(this.gaze.y + mv('eyeBallY'), -1, 1);

      // Also detect large gaze shifts in turn mode so big saccades trigger blinks
      const s = this.att.slow;
      if (Math.hypot(gx - s.x, gy - s.y) > 0.5) {
        if (this.blinkT < 0 && t - this.blinkAt > 1.2) {
          this.nextBlink = Math.min(this.nextBlink, t);
        }
        s.x = gx;
        s.y = gy;
      }
      const slowAlpha = Math.min(1, safeDt / 0.35);
      s.x += (gx - s.x) * slowAlpha;
      s.y += (gy - s.y) * slowAlpha;

      target = {
        angleX: L.x * 20 * lk + fbm(t * 0.17, sd) * 7 * wd + this.gaze.x * 5 + mv('angleX'),
        angleY: L.y * 13 * lk + fbm(t * 0.13, sd + 1) * 4 * wd + this.gaze.y * 3 + mv('angleY'),
        angleZ: -L.x * 4 * lk + fbm(t * 0.11, sd + 2) * 6 * wd + mv('angleZ'),
        bodyX: L.x * 4 * lk + fbm(t * 0.09, sd + 3) * 3 * wd + mv('bodyX'),
        bodyZ: fbm(t * 0.08, sd + 4) * 2.5 * wd + mv('bodyZ'),
      };
    }

    // 3. Natural Blink Engine (75ms close, 35ms hold, 120ms smooth open, 18% double-blink)
    let blinkFactor = 1;
    if (this.blinkT < 0 && t >= this.nextBlink) {
      this.blinkT = 0;
      this.blinkAt = t;
    }
    if (this.blinkT >= 0) {
      this.blinkT += safeDt;
      blinkFactor = evalBlinkOpen(this.blinkT, this.blinkHold);
      if (isBlinkOver(this.blinkT, this.blinkHold)) {
        this.blinkT = -1;
        if (!this.doubleBlink && Math.random() < 0.18) {
          this.doubleBlink = true;
          this.nextBlink = t + 0.08;
        } else {
          this.doubleBlink = false;
          this.nextBlink = t + (1.8 + Math.random() * 3.8) / Math.max(0.2, this.blinkRate);
        }
      }
    }

    const eyeBase = clamp(mv('eye', 1), 0, 1) * blinkFactor;
    const eyeOpen = attendMode ? eyeBase * (1 - 0.16 * this.att.soft) : eyeBase;

    const eyeFollow = Math.min(1, safeDt * 18);
    this.eyeBallX += (gx - this.eyeBallX) * eyeFollow;
    this.eyeBallY += (gy - this.eyeBallY) * eyeFollow;

    // 4. Sub-stepped damped springs (<= 1/120s per substep) with 0.12s aim easing
    const subSteps = Math.max(1, Math.ceil(safeDt / (1 / 120)));
    const subDt = safeDt / subSteps;
    const aim = (this.aim ??= { ...target });

    for (const k of SPRING_KEYS) {
      const [K, z] = SPRING[k];
      const c = 2 * Math.sqrt(K) * z;
      const sp = this.springs[k];
      const aimAlpha = Math.min(1, subDt / 0.12);
      for (let i = 0; i < subSteps; i++) {
        aim[k] += (target[k] - aim[k]) * aimAlpha;
        sp.v += (K * (aim[k] - sp.x) - c * sp.v) * subDt;
        sp.x += sp.v * subDt;
      }
    }

    // Optional body follow-through of shown head angles (two 0.12s cascaded lags)
    let bodyX = this.springs.bodyX.x;
    let bodyZ = this.springs.bodyZ.x;
    const lagAlpha = Math.min(1, safeDt / 0.12);
    this.fol.x += (st.bodyTurn * this.shown.x - this.fol.x) * lagAlpha;
    this.fol.x2 += (this.fol.x - this.fol.x2) * lagAlpha;
    this.fol.z += (st.bodyTilt * this.shown.z - this.fol.z) * lagAlpha;
    this.fol.z2 += (this.fol.z - this.fol.z2) * lagAlpha;
    if (st.bodyTurn || st.bodyTilt) {
      bodyX = clamp(bodyX + this.fol.x2, -10, 10);
      bodyZ = clamp(bodyZ + this.fol.z2, -10, 10);
    }

    // 5. Uneven realistic breathing (40% inhale, 48% exhale, 12% pause; 3.2-4.6s)
    const breathVal = clamp(mv('breath', this.stepBreath(safeDt)), 0, 1);

    // 6. Brows (attend flash/lift, blink dip, idle move brow track)
    const browTarget =
      (attendMode ? this.attendBrow(t) : this.look.y > 0.4 ? 0.5 : 0) -
      (1 - blinkFactor) * 0.15 +
      mv('brow');
    this.browY += (browTarget - this.browY) * Math.min(1, safeDt * 10);

    const params: Partial<ParamValues> = {
      ParamAngleX: this.springs.angleX.x,
      ParamAngleY: this.springs.angleY.x,
      ParamAngleZ: this.springs.angleZ.x,
      ParamBodyAngleX: bodyX,
      ParamBodyAngleZ: bodyZ,
      ParamEyeLOpen: eyeOpen,
      ParamEyeROpen: eyeOpen,
      ParamEyeBallX: this.eyeBallX,
      ParamEyeBallY: this.eyeBallY,
      ParamBrowLY: this.browY,
      ParamBrowRY: this.browY,
      ParamBreath: breathVal,
    };

    // Subtle attend face-hover smile cue (only emitted while active so expressions aren't overwritten)
    if (attendMode) {
      const smileEnv = env(t - this.att.smile, 0.18, 1.24, 0.18);
      if (smileEnv > 0.001) {
        params.ParamEyeLSmile = smileEnv * 0.45;
        params.ParamEyeRSmile = smileEnv * 0.45;
      }
    }

    return {
      params,
      activeMove: this.move?.id ?? null,
    };
  }

  private stepBreath(dt: number): number {
    this.breathPhase += dt / this.breathPeriod;
    if (this.breathPhase >= 1) {
      this.breathPhase -= 1;
      this.breathPeriod = 3.2 + Math.random() * 1.4;
    }
    const x = this.breathPhase;
    // 40% inhale, 48% exhale, 12% rest pause
    if (x < 0.4) return smoothstep(0, 0.4, x);
    if (x < 0.88) return 1 - smoothstep(0.4, 0.88, x);
    return 0;
  }

  private stepAttend(t: number, dt: number): void {
    const a = this.att;
    const q = this.pointer;

    // Entering stage: brow flash, slight chin lift, pick face-hover tilt side
    if (q.on && !a.on) {
      a.notice = t;
      a.moved = t;
      a.px = q.x;
      a.py = q.y;
      a.side = Math.random() < 0.5 ? -1 : 1;
    }

    if (q.on) {
      const distMoved = Math.hypot(q.x - a.px, q.y - a.py);
      a.speed += (distMoved / Math.max(dt, 1e-3) - a.speed) * Math.min(1, dt / 0.15);
      if (distMoved > 0.003) a.moved = t;
      a.px = q.x;
      a.py = q.y;
    } else {
      a.speed *= Math.max(0, 1 - dt / 0.15);
    }
    a.on = q.on;

    const onFace = q.on && q.d < 1;
    const engaged = q.on && (onFace || !!q.keep || t - a.moved < ATTEND.hold);
    if (engaged !== a.engaged) {
      // Cursor left or rested elsewhere after holding attention: look back at viewer with small nod
      if (!engaged && t - a.since > 0.8) {
        a.back = t;
        this.nextMove = Math.max(this.nextMove, t + 6);
      }
      a.since = t;
      a.engaged = engaged;
    }

    // Resting on face for 1.2s triggers an occasional gentle smile (max once every 25s)
    const smileChance = this.style.smile ?? 0;
    if (
      onFace &&
      t - a.moved > 1.2 &&
      smileChance > 0 &&
      this.faceFree &&
      !this.busy &&
      !this.hold &&
      t - a.smiled > 25 &&
      t > a.smile + 1.6
    ) {
      if (a.smiled < 0 || Math.random() < smileChance) {
        a.smile = t;
      }
      a.smiled = t;
    }

    const smiling = t >= a.smile && t < a.smile + 1.6;
    const softTarget = smiling
      ? 0
      : Math.max(onFace && t - a.moved > 0.5 ? 1 : 0, env(t - a.back, 0.2, 0.6, 0.6));
    a.soft += (softTarget - a.soft) * Math.min(1, dt / 0.25);

    a.x = engaged ? q.x : 0;
    a.y = engaged ? q.y : 0;
  }

  private attendBrow(t: number): number {
    const a = this.att;
    const q = this.pointer;
    const near = q.on && t - a.moved < 0.3 ? 1 - smoothstep(1, 2.2, q.d) : 0;
    return Math.min(
      0.7,
      0.4 * smoothstep(0.35, 0.9, a.y) +
        0.3 * smoothstep(1.5, 5, a.speed) +
        0.15 * near +
        0.45 * env(t - a.notice, 0.08, 0.25, 0.35) +
        0.2 * env(t - a.back, 0.15, 0.3, 0.5) +
        0.12 * a.soft,
    );
  }
}

// ---------------------------------------------------------------------------
// ActionPlayer (Additive One-Shot Overlays & Smooth AFK / Away Pose)
// ---------------------------------------------------------------------------

type OneShotActionId = Exclude<ActionId, 'away'>;

const ACTION_DURATIONS: Record<OneShotActionId, number> = {
  nod: 0.95,
  shake: 1.05,
  tilt: 1.8,
  hop: 0.65,
  shy: 2.4,
};

function actionEnv(t: number, duration: number): number {
  return smoothstep(0, 0.18, t) * (1 - smoothstep(duration - 0.22, duration, t));
}

function evalActionCurve(
  id: OneShotActionId,
  t: number,
  grounded: boolean,
): { offsets: Partial<ParamValues>; yOffset: number } {
  const d = ACTION_DURATIONS[id];
  const e = actionEnv(t, d);
  const o: Partial<ParamValues> = {};
  let yOffset = 0;

  switch (id) {
    case 'nod': {
      const wave =
        t < 0.45
          ? 11 * Math.sin((Math.PI * t) / 0.45)
          : 6 * Math.sin((Math.PI * Math.min(t - 0.45, 0.45)) / 0.45);
      o.ParamAngleY = -wave * e;
      break;
    }
    case 'shake': {
      const angleX = 13 * Math.sin((2 * Math.PI * t) / 0.5) * e;
      o.ParamAngleX = angleX;
      o.ParamBodyAngleX = angleX * 0.15;
      break;
    }
    case 'tilt': {
      o.ParamAngleZ = 11 * e;
      o.ParamAngleX = 3 * e;
      o.ParamAngleY = 2 * e;
      break;
    }
    case 'hop': {
      if (t < 0.2) {
        yOffset = -0.025 * Math.sin((Math.PI * t) / 0.2);
      } else if (t < 0.6) {
        yOffset = 0.04 * Math.sin((Math.PI * (t - 0.2)) / 0.4);
      } else if (grounded) {
        yOffset = -0.012 * Math.sin((Math.PI * Math.min(t - 0.6, 0.05)) / 0.05);
      }
      o.ParamAngleY = t > 0.2 && t < 0.6 ? 5 * Math.sin((Math.PI * (t - 0.2)) / 0.4) * e : 0;
      break;
    }
    case 'shy': {
      o.ParamAngleY = -12 * e;
      o.ParamAngleX = 9 * e;
      o.ParamAngleZ = -4 * e;
      o.ParamEyeBallX = 0.7 * e;
      o.ParamEyeBallY = -0.5 * e;
      o.ParamCheek = 0.45 * e;
      break;
    }
  }

  return { offsets: o, yOffset };
}

const AWAY_POSE_BASE: Partial<ParamValues> = {
  ParamEyeLOpen: 0,
  ParamEyeROpen: 0,
  ParamAngleY: -11,
  ParamAngleZ: 5,
  ParamAngleX: 0,
  ParamMouthOpenY: 0,
  ParamEyeLSmile: 0,
  ParamEyeRSmile: 0,
  ParamEyeBallX: 0,
  ParamEyeBallY: 0,
};

interface PlayingAction {
  id: OneShotActionId;
  t: number;
  out: number;
  strength: number;
}

export interface ActionPlayerUpdateResult {
  offsets: Partial<ParamValues>;
  awayPose: Partial<ParamValues>;
  awayWeight: number;
  yOffset: number;
}

export class ActionPlayer {
  private playing: PlayingAction[] = [];
  private _away = false;
  private _autoAway = false;
  private _awayWeight = 0;

  /** Canvas-normalized vertical hop offset (+ = up, - = crouch dip). */
  yOffset = 0;
  /** When true, hop ends with a short landing crouch dip. */
  grounded = false;

  /** Trigger a one-shot action overlay, or toggle 'away' AFK pose smoothly. */
  play(id: ActionId, strength = 1): void {
    if (id === 'away') {
      this.setAway(!this._away);
      return;
    }
    // Cross-fade any already-playing instance of the same action over 0.15s
    for (const p of this.playing) {
      if (p.id === id && p.out < 0) {
        p.out = 0;
      }
    }
    const clampedStrength = Number.isFinite(strength) ? clamp(strength, 0, 1) : 1;
    this.playing.push({ id, t: 0, out: -1, strength: clampedStrength });
  }

  /** Set the sleep / AFK away state explicitly. */
  setAway(on: boolean, auto = false): void {
    this._away = on;
    this._autoAway = on && auto;
  }

  get isAway(): boolean {
    return this._away;
  }

  get isAutoAway(): boolean {
    return this._autoAway;
  }

  get awayWeight(): number {
    return this._awayWeight;
  }

  get busy(): boolean {
    return this.playing.length > 0 || this._awayWeight > 0;
  }

  /** Step active one-shot actions and away pose blend weight. */
  update(t: number, dt: number): ActionPlayerUpdateResult {
    const safeDt = dt > 0 ? Math.min(dt, 0.1) : 0;
    const offsets: Partial<ParamValues> = {};
    let y = 0;

    for (const p of this.playing) {
      p.t += safeDt;
      if (p.out >= 0) p.out += safeDt;
      const sampleT = Math.min(p.t, ACTION_DURATIONS[p.id]);
      const frame = evalActionCurve(p.id, sampleT, this.grounded);
      const fadeOut = p.out < 0 ? 1 : 1 - smoothstep(0, 0.15, p.out);
      const factor = p.strength * fadeOut;

      for (const [key, val] of Object.entries(frame.offsets) as [ParamId, number][]) {
        offsets[key] = (offsets[key] ?? 0) + val * factor;
      }
      y += frame.yOffset * factor;
    }

    this.playing = this.playing.filter((p) => p.t < ACTION_DURATIONS[p.id] && p.out < 0.15);
    this.yOffset = y;

    const targetAway = this._away ? 1 : 0;
    const rate = this._away ? 2.2 : 4.0;
    this._awayWeight += (targetAway - this._awayWeight) * Math.min(1, safeDt * rate);
    if (this._awayWeight < 0.002 && !this._away) {
      this._awayWeight = 0;
    }

    const awayPose: Partial<ParamValues> = {
      ...AWAY_POSE_BASE,
      ParamBreath: 0.5 + 0.5 * Math.sin(t * 1.15),
    };

    return {
      offsets,
      awayPose,
      awayWeight: this._awayWeight,
      yOffset: this.yOffset,
    };
  }

  reset(): void {
    this.playing = [];
    this._away = false;
    this._autoAway = false;
    this._awayWeight = 0;
    this.yOffset = 0;
  }
}
