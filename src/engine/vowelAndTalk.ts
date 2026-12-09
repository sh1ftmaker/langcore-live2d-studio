import type { ParamValues } from '../types/live2d';

// Self-calibrating two-band log-dB formant classifier (inspired by LivLiv runtime/vowel.ts):
//   back  = dB(300-900 Hz / 1800-3500 Hz)  -> separates round vowels (O/U) from front vowels (I/E)
//   close = dB(250-650 Hz / 650-1300 Hz)   -> keeps open A away from wide I/E
const BACK: readonly [number, number, number, number] = [300, 900, 1800, 3500];
const CLOSE: readonly [number, number, number, number] = [250, 650, 650, 1300];
const PRIOR = 15; // dB: initial speaker balance prior
const ROUND_AT = 10; // dB above balance -> round (O/U)
const WIDE_AT = 3; // dB below balance with close > CLOSE_AT -> wide (I/E)
const CLOSE_AT = 8;

const clamp = (n: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, n));

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Real-time speaker-adaptive vowel cue estimator.
 * Returns -1 (round O/U) .. 0 (A/neutral) .. +1 (wide I/E).
 */
export class VowelCue {
  center = PRIOR;
  value = 0;
  private seen = 0;

  push(power: ArrayLike<number>, binHz: number, level: number, dt: number): number {
    const safeDt = Math.max(0, dt);
    let target = 0;

    if (binHz > 0 && power.length > 0 && level > 0.15) {
      const sum = (loHz: number, hiHz: number): number => {
        let acc = 1e-12;
        const start = Math.max(0, Math.ceil(loHz / binHz));
        for (let k = start; k * binHz < hiHz && k < power.length; k++) {
          const p = power[k];
          if (p > 0) acc += p;
        }
        return acc;
      };

      const back = 10 * Math.log10(sum(BACK[0], BACK[1]) / sum(BACK[2], BACK[3]));
      const close = 10 * Math.log10(sum(CLOSE[0], CLOSE[1]) / sum(CLOSE[2], CLOSE[3]));

      if (level > 0.3) {
        this.seen += safeDt;
        const k = Math.min(1, safeDt / Math.min(3, 0.3 + this.seen));
        this.center += (clamp(back, 8, 24) - this.center) * k;
      }

      const round = (back - this.center) / ROUND_AT;
      const wide =
        ((this.center - back) / WIDE_AT) * clamp((close - CLOSE_AT + 4) / 4, 0, 1);
      target = clamp(wide > 0 ? wide : -Math.max(0, round), -1, 1);
    }

    // 35 ms smoothing suppresses brief consonant/glide transients while preserving vowels
    this.value += (target - this.value) * Math.min(1, safeDt / 0.035);
    return this.value;
  }

  reset(resetCalibration = false): void {
    this.value = 0;
    if (resetCalibration) {
      this.center = PRIOR;
      this.seen = 0;
    }
  }
}

export type MouthShapeState = 'closed' | 'half' | 'open' | 'round' | 'wide';

export interface MouthHysteresisResult {
  state: MouthShapeState;
  smoothOpen: number;
  smoothVowel: number;
}

const CLOSED_THRESHOLD = 0.14;
const OPEN_THRESHOLD = 0.52;
const VOWEL_THRESHOLD = 0.34;

/**
 * Anti-flicker mouth shape stabilizer with minimum hold time and dead-band hysteresis.
 * Produces both a jitter-free discrete shape bucket and silky continuous values for Bezier mouth rigging.
 */
export class MouthHysteresis {
  readonly holdSec: number;
  readonly deadBand: number;

  private state: MouthShapeState = 'closed';
  private holdTimer = 0;
  private smoothOpen = 0;
  private smoothVowel = 0;

  constructor(holdSec = 0.055, deadBand = 0.04) {
    this.holdSec = Math.max(0, holdSec);
    this.deadBand = Math.max(0, deadBand);
  }

  get currentState(): MouthShapeState {
    return this.state;
  }

  update(rawOpen: number, rawVowel: number, dt: number): MouthHysteresisResult {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    const open = clamp(Number.isFinite(rawOpen) ? rawOpen : 0, 0, 1);
    const vowel = clamp(Number.isFinite(rawVowel) ? rawVowel : 0, -1, 1);

    this.holdTimer += safeDt;

    const candidate = this.classifyWithDeadBand(open, vowel);
    if (candidate !== this.state && this.holdTimer >= this.holdSec) {
      this.state = candidate;
      this.holdTimer = 0;
    }

    const openTarget =
      this.state === 'closed' && open < CLOSED_THRESHOLD ? 0 : open;
    const openTau = openTarget > this.smoothOpen ? 0.025 : 0.05;
    const openAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt / openTau) : 0;
    this.smoothOpen += (openTarget - this.smoothOpen) * openAlpha;
    if (this.state === 'closed' && this.smoothOpen < 0.004) {
      this.smoothOpen = 0;
    }

    const vowelTarget = this.state === 'closed' ? 0 : vowel;
    const vowelAlpha = safeDt > 0 ? 1 - Math.exp(-safeDt / 0.04) : 0;
    this.smoothVowel += (vowelTarget - this.smoothVowel) * vowelAlpha;

    return {
      state: this.state,
      smoothOpen: this.smoothOpen,
      smoothVowel: this.smoothVowel,
    };
  }

  private classifyWithDeadBand(open: number, vowel: number): MouthShapeState {
    const db = this.deadBand;
    const isClosed =
      this.state === 'closed'
        ? open <= CLOSED_THRESHOLD + db
        : open < CLOSED_THRESHOLD - db;

    if (isClosed) return 'closed';

    const roundLimit =
      this.state === 'round' ? -(VOWEL_THRESHOLD - db) : -(VOWEL_THRESHOLD + db);
    if (vowel < roundLimit) return 'round';

    const wideLimit =
      this.state === 'wide' ? VOWEL_THRESHOLD - db : VOWEL_THRESHOLD + db;
    if (vowel > wideLimit) return 'wide';

    const isOpen =
      this.state === 'open'
        ? open >= OPEN_THRESHOLD - db
        : open > OPEN_THRESHOLD + db;

    return isOpen ? 'open' : 'half';
  }

  reset(): void {
    this.state = 'closed';
    this.holdTimer = 0;
    this.smoothOpen = 0;
    this.smoothVowel = 0;
  }
}

// Relative syllable onset thresholds
const RISE = 0.22;
const ONSET = 0.30;
const FALL = 0.14;
const QUIET = 0.16;

interface Spring {
  x: number;
  v: number;
}

const stepSpring = (s: Spring, k: number, c: number, dt: number): void => {
  s.v += (-k * s.x - c * s.v) * dt;
  s.x += s.v * dt;
};

/**
 * Voice-driven head, brow, gaze, and pause-blink motion generator (adapted from LivLiv runtime/talk.ts).
 */
export class TalkMotion {
  /** Strength multiplier: 0 (off) .. 2 */
  amount = 1.0;
  /** Optional PNGTuber-style rhythmic hop on syllables */
  bounce = false;
  /** Set for one update on a speech pause after active speaking to trigger a natural blink */
  pauseBlink = false;
  /** Speaking activity envelope (0..1) */
  act = 0;
  /** Vertical hop offset driven by the lift spring when bounce is enabled */
  hop = 0;
  /** Full-body grounded mode dips instead of lifting bottom edge */
  grounded = false;

  stats = { onsets: 0, nods: 0, brows: 0, blinks: 0 };

  private armed = true;
  private valley = 0;
  private peak = 0;
  private quiet = 10;
  private sinceNod = 10;
  private sinceBrow = 10;
  private nod: Spring = { x: 0, v: 0 };
  private lift: Spring = { x: 0, v: 0 };
  private browAge = 10;
  private dir = { x: 0, y: 0 };
  private aim = { x: 0, y: 0 };
  private phase = [Math.random() * 9, Math.random() * 9, Math.random() * 9];
  private t = 0;

  update(
    level: number,
    dt: number,
    currentGazeX = 0,
    currentGazeY = 0
  ): Partial<ParamValues> {
    const safeDt = Math.max(0, Math.min(0.1, dt));
    const safeLevel = clamp(Number.isFinite(level) ? level : 0, 0, 1);

    this.t += safeDt;
    this.quiet += safeDt;
    this.sinceNod += safeDt;
    this.sinceBrow += safeDt;
    this.pauseBlink = false;

    const wasAct = this.act;
    if (safeLevel > QUIET) this.quiet = 0;

    const talking = this.quiet < 0.35;
    this.act +=
      ((talking ? 1 : 0) - this.act) * Math.min(1, safeDt * (talking ? 6 : 1.2));

    if (wasAct > 0.6 && this.act <= 0.6 && this.quiet > 0.4) {
      this.pauseBlink = true;
      this.stats.blinks++;
    }

    if (!this.armed) {
      this.peak = Math.max(this.peak, safeLevel);
      if (safeLevel < this.peak - FALL) {
        this.armed = true;
        this.valley = safeLevel;
      }
    } else {
      this.valley = Math.min(this.valley, safeLevel);
      if (safeLevel - this.valley > RISE && safeLevel > ONSET) {
        this.armed = false;
        this.peak = safeLevel;
        this.stats.onsets++;

        const isPhraseStart = this.act < 0.3;
        if (isPhraseStart) {
          this.aim = {
            x: (Math.random() * 2 - 1) * 5,
            y: (Math.random() - 0.3) * 2.5,
          };
        }

        if (this.sinceNod > 0.35 && (isPhraseStart || Math.random() < 0.35)) {
          this.nod.v -= (isPhraseStart ? 70 : 35 + Math.random() * 30) * this.amount;
          this.sinceNod = 0;
          this.stats.nods++;
        }

        if (this.sinceBrow > 1.2 && Math.random() < (isPhraseStart ? 0.5 : 0.18)) {
          this.browAge = 0;
          this.sinceBrow = 0;
          this.stats.brows++;
        }

        if (this.bounce) {
          this.lift.v += (0.3 + Math.random() * 0.12) * this.amount;
        }
      }
    }

    const substeps = Math.max(1, Math.ceil(safeDt / (1 / 120)));
    const subDt = safeDt / substeps;
    for (let i = 0; i < substeps; i++) {
      stepSpring(this.nod, 150, 15, subDt);
      stepSpring(this.lift, 230, 19, subDt);
    }

    this.browAge += safeDt;

    const a = this.act * this.amount;
    const ph = this.phase;
    const t = this.t;

    const backRate = Math.min(1, safeDt * (talking ? 3 : 0.45));
    this.dir.x += ((talking ? this.aim.x : 0) - this.dir.x) * backRate;
    this.dir.y += ((talking ? this.aim.y : 0) - this.dir.y) * backRate;

    const driftX =
      (Math.sin(t * 0.9 + ph[0]) * 0.6 + Math.sin(t * 1.7 + ph[1]) * 0.4) * 3.5 * a;
    const driftZ =
      (Math.sin(t * 0.7 + ph[2]) * 0.6 + Math.sin(t * 1.3 + ph[0]) * 0.4) * 2.5 * a;

    const angleX = this.dir.x * this.amount + driftX;
    const angleY = this.nod.x + this.dir.y * this.amount;
    const angleZ = driftZ;

    const browRaise =
      smoothstep(0, 0.12, this.browAge) *
      (1 - smoothstep(0.3, 0.65, this.browAge)) *
      0.55 *
      this.amount;

    const cap = 0.02 * this.amount;
    const up = clamp(this.lift.x, 0, cap);
    this.hop = this.bounce ? (this.grounded ? -up : up - cap) : 0;

    return {
      ParamAngleX: angleX,
      ParamAngleY: angleY,
      ParamAngleZ: angleZ,
      ParamBodyAngleX: angleX * 0.15,
      ParamBodyAngleZ: angleZ * 0.15,
      ParamBrowLY: browRaise,
      ParamBrowRY: browRaise,
      ParamEyeBallX: -currentGazeX * 0.7 * this.act,
      ParamEyeBallY: -currentGazeY * 0.7 * this.act,
    };
  }

  reset(): void {
    this.pauseBlink = false;
    this.act = 0;
    this.hop = 0;
    this.armed = true;
    this.valley = 0;
    this.peak = 0;
    this.quiet = 10;
    this.sinceNod = 10;
    this.sinceBrow = 10;
    this.browAge = 10;
    this.nod = { x: 0, v: 0 };
    this.lift = { x: 0, v: 0 };
    this.dir = { x: 0, y: 0 };
    this.aim = { x: 0, y: 0 };
  }
}
