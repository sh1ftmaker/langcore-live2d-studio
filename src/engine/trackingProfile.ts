import {
  PARAM_DEFINITIONS,
  type ParamValues,
  type TrackingPresetId,
} from '../types/live2d';

export const TRACKING_FILTER_PARAMS = [
  'ParamAngleX',
  'ParamAngleY',
  'ParamAngleZ',
  'ParamEyeLOpen',
  'ParamEyeROpen',
  'ParamEyeBallX',
  'ParamEyeBallY',
  'ParamBrowLY',
  'ParamBrowRY',
  'ParamMouthOpenY',
  'ParamMouthForm',
  'ParamBodyAngleX',
  'ParamBodyAngleY',
  'ParamBodyAngleZ',
] as const;

export type TrackingFilterParam = (typeof TRACKING_FILTER_PARAMS)[number];

/** Maps a tracked input range to an output range with signed curve shaping and dt smoothing. */
export interface ParameterRule {
  input: [number, number];
  output: [number, number];
  /** Additional exponential smoothing: 0 (immediate) .. 1 (0.5 s time constant). */
  smoothing: number;
  /** Response exponent: 0.2 .. 3 (1 = linear). Signed ranges preserve zero. */
  curve: number;
}

export type TrackingProfile = Partial<Record<TrackingFilterParam, ParameterRule>>;

export interface TrackingPresetDefinition {
  label: string;
  labelZh: string;
  profile: TrackingProfile;
}

const clamp = (n: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, n));

const PARAM_RANGES: Record<TrackingFilterParam, [number, number]> = (() => {
  const byId = new Map(PARAM_DEFINITIONS.map((def) => [def.id, [def.min, def.max] as [number, number]]));
  const ranges = {} as Record<TrackingFilterParam, [number, number]>;
  for (const key of TRACKING_FILTER_PARAMS) {
    ranges[key] = byId.get(key) ?? [-1, 1];
  }
  return ranges;
})();

/** Builds a default linear 1:1 rule matching a parameter's canonical definition bounds. */
export function createDefaultParameterRule(key: TrackingFilterParam): ParameterRule {
  const [lo, hi] = PARAM_RANGES[key];
  return {
    input: [lo, hi],
    output: [lo, hi],
    smoothing: 0,
    curve: 1,
  };
}

/** Sanitizes an arbitrary/imported tracking profile against valid parameter ranges. */
export function sanitizeTrackingProfile(value: unknown): TrackingProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: TrackingProfile = {};
  for (const key of TRACKING_FILTER_PARAMS) {
    const raw = (value as Record<string, unknown>)[key];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const r = raw as Record<string, unknown>;
    const rule = createDefaultParameterRule(key);
    const [lo, hi] = PARAM_RANGES[key];

    const parsePair = (v: unknown): [number, number] | null =>
      Array.isArray(v) &&
      v.length === 2 &&
      v.every((n): n is number => typeof n === 'number' && Number.isFinite(n))
        ? [clamp(v[0], lo, hi), clamp(v[1], lo, hi)]
        : null;

    const input = parsePair(r.input);
    const output = parsePair(r.output);
    if (input && input[1] - input[0] > 1e-6) rule.input = input;
    if (output) rule.output = output;
    if (typeof r.smoothing === 'number' && Number.isFinite(r.smoothing)) {
      rule.smoothing = clamp(r.smoothing, 0, 1);
    }
    if (typeof r.curve === 'number' && Number.isFinite(r.curve)) {
      rule.curve = clamp(r.curve, 0.2, 3);
    }
    result[key] = rule;
  }
  return result;
}

export const TRACKING_PRESETS: Record<TrackingPresetId, TrackingPresetDefinition> = {
  balanced: {
    label: 'Balanced',
    labelZh: '均衡自然',
    profile: {
      ParamAngleX: { input: [-42, 42], output: [-42, 42], smoothing: 0.06, curve: 1.08 },
      ParamAngleY: { input: [-36, 36], output: [-36, 36], smoothing: 0.06, curve: 1.08 },
      ParamAngleZ: { input: [-38, 38], output: [-38, 38], smoothing: 0.07, curve: 1.08 },
      ParamEyeLOpen: { input: [0, 1.25], output: [0, 1.25], smoothing: 0.02, curve: 1.0 },
      ParamEyeROpen: { input: [0, 1.25], output: [0, 1.25], smoothing: 0.02, curve: 1.0 },
      ParamEyeBallX: { input: [-1, 1], output: [-1, 1], smoothing: 0.04, curve: 1.05 },
      ParamEyeBallY: { input: [-1, 1], output: [-1, 1], smoothing: 0.04, curve: 1.05 },
      ParamBrowLY: { input: [-1, 1], output: [-1, 1], smoothing: 0.06, curve: 1.0 },
      ParamBrowRY: { input: [-1, 1], output: [-1, 1], smoothing: 0.06, curve: 1.0 },
      ParamMouthOpenY: { input: [0, 1], output: [0, 1], smoothing: 0.02, curve: 0.88 },
      ParamMouthForm: { input: [-1, 1], output: [-1, 1], smoothing: 0.05, curve: 0.95 },
      ParamBodyAngleX: { input: [-24, 24], output: [-24, 24], smoothing: 0.1, curve: 1.08 },
      ParamBodyAngleY: { input: [-18, 18], output: [-18, 18], smoothing: 0.1, curve: 1.08 },
      ParamBodyAngleZ: { input: [-20, 20], output: [-20, 20], smoothing: 0.1, curve: 1.08 },
    },
  },
  snappy_anime: {
    label: 'Snappy Anime',
    labelZh: '元气灵敏',
    profile: {
      ParamAngleX: { input: [-32, 32], output: [-48, 48], smoothing: 0, curve: 0.78 },
      ParamAngleY: { input: [-28, 28], output: [-42, 42], smoothing: 0, curve: 0.78 },
      ParamAngleZ: { input: [-32, 32], output: [-45, 45], smoothing: 0, curve: 0.8 },
      ParamEyeLOpen: { input: [0, 1.15], output: [0, 1.25], smoothing: 0, curve: 0.85 },
      ParamEyeROpen: { input: [0, 1.15], output: [0, 1.25], smoothing: 0, curve: 0.85 },
      ParamEyeBallX: { input: [-0.85, 0.85], output: [-1, 1], smoothing: 0, curve: 0.82 },
      ParamEyeBallY: { input: [-0.85, 0.85], output: [-1, 1], smoothing: 0, curve: 0.82 },
      ParamBrowLY: { input: [-0.85, 0.85], output: [-1, 1], smoothing: 0, curve: 0.8 },
      ParamBrowRY: { input: [-0.85, 0.85], output: [-1, 1], smoothing: 0, curve: 0.8 },
      ParamMouthOpenY: { input: [0, 0.92], output: [0, 1], smoothing: 0, curve: 0.72 },
      ParamMouthForm: { input: [-0.88, 0.88], output: [-1, 1], smoothing: 0, curve: 0.8 },
      ParamBodyAngleX: { input: [-20, 20], output: [-28, 28], smoothing: 0, curve: 0.82 },
      ParamBodyAngleY: { input: [-15, 15], output: [-20, 20], smoothing: 0, curve: 0.82 },
      ParamBodyAngleZ: { input: [-18, 18], output: [-24, 24], smoothing: 0, curve: 0.82 },
    },
  },
  wide_vtuber: {
    label: 'Wide VTuber',
    labelZh: '广域动捕',
    profile: {
      ParamAngleX: { input: [-28, 28], output: [-48, 48], smoothing: 0.04, curve: 0.85 },
      ParamAngleY: { input: [-26, 26], output: [-42, 42], smoothing: 0.04, curve: 0.85 },
      ParamAngleZ: { input: [-30, 30], output: [-45, 45], smoothing: 0.05, curve: 0.85 },
      ParamEyeLOpen: { input: [0, 1.1], output: [0, 1.25], smoothing: 0.02, curve: 0.9 },
      ParamEyeROpen: { input: [0, 1.1], output: [0, 1.25], smoothing: 0.02, curve: 0.9 },
      ParamEyeBallX: { input: [-0.8, 0.8], output: [-1, 1], smoothing: 0.03, curve: 0.85 },
      ParamEyeBallY: { input: [-0.8, 0.8], output: [-1, 1], smoothing: 0.03, curve: 0.85 },
      ParamBrowLY: { input: [-0.8, 0.8], output: [-1, 1], smoothing: 0.04, curve: 0.85 },
      ParamBrowRY: { input: [-0.8, 0.8], output: [-1, 1], smoothing: 0.04, curve: 0.85 },
      ParamMouthOpenY: { input: [0, 0.9], output: [0, 1], smoothing: 0.02, curve: 0.8 },
      ParamMouthForm: { input: [-0.85, 0.85], output: [-1, 1], smoothing: 0.04, curve: 0.85 },
      ParamBodyAngleX: { input: [-18, 18], output: [-28, 28], smoothing: 0.06, curve: 0.85 },
      ParamBodyAngleY: { input: [-14, 14], output: [-20, 20], smoothing: 0.06, curve: 0.85 },
      ParamBodyAngleZ: { input: [-16, 16], output: [-24, 24], smoothing: 0.06, curve: 0.85 },
    },
  },
  cinematic: {
    label: 'Cinematic',
    labelZh: '电影丝滑',
    profile: {
      ParamAngleX: { input: [-44, 44], output: [-40, 40], smoothing: 0.28, curve: 1.25 },
      ParamAngleY: { input: [-38, 38], output: [-34, 34], smoothing: 0.28, curve: 1.25 },
      ParamAngleZ: { input: [-40, 40], output: [-36, 36], smoothing: 0.3, curve: 1.25 },
      ParamEyeLOpen: { input: [0, 1.25], output: [0, 1.2], smoothing: 0.08, curve: 1.05 },
      ParamEyeROpen: { input: [0, 1.25], output: [0, 1.2], smoothing: 0.08, curve: 1.05 },
      ParamEyeBallX: { input: [-1, 1], output: [-0.95, 0.95], smoothing: 0.22, curve: 1.2 },
      ParamEyeBallY: { input: [-1, 1], output: [-0.95, 0.95], smoothing: 0.22, curve: 1.2 },
      ParamBrowLY: { input: [-1, 1], output: [-0.95, 0.95], smoothing: 0.24, curve: 1.2 },
      ParamBrowRY: { input: [-1, 1], output: [-0.95, 0.95], smoothing: 0.24, curve: 1.2 },
      ParamMouthOpenY: { input: [0, 1], output: [0, 1], smoothing: 0.12, curve: 1.05 },
      ParamMouthForm: { input: [-1, 1], output: [-1, 1], smoothing: 0.22, curve: 1.15 },
      ParamBodyAngleX: { input: [-26, 26], output: [-22, 22], smoothing: 0.32, curve: 1.25 },
      ParamBodyAngleY: { input: [-20, 20], output: [-16, 16], smoothing: 0.32, curve: 1.25 },
      ParamBodyAngleZ: { input: [-22, 22], output: [-18, 18], smoothing: 0.32, curve: 1.25 },
    },
  },
};

function rulesEqual(a: ParameterRule | undefined, b: ParameterRule | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.input[0] === b.input[0] &&
    a.input[1] === b.input[1] &&
    a.output[0] === b.output[0] &&
    a.output[1] === b.output[1] &&
    a.smoothing === b.smoothing &&
    a.curve === b.curve
  );
}

/** Applies per-parameter range mapping, signed power curves, and exponential smoothing. */
export class TrackingFilter {
  private rules: TrackingProfile = {};
  private previous: Partial<Record<TrackingFilterParam, number>> = {};

  constructor(presetOrProfile?: TrackingPresetId | TrackingProfile) {
    if (typeof presetOrProfile === 'string') {
      this.setPreset(presetOrProfile);
    } else if (presetOrProfile) {
      this.setProfile(presetOrProfile);
    } else {
      this.setPreset('balanced');
    }
  }

  get profile(): TrackingProfile {
    return sanitizeTrackingProfile(this.rules);
  }

  setPreset(preset: TrackingPresetId): void {
    const def = TRACKING_PRESETS[preset];
    this.setProfile(def ? def.profile : TRACKING_PRESETS.balanced.profile);
  }

  setProfile(profile: TrackingProfile): void {
    const next = sanitizeTrackingProfile(profile);
    for (const key of TRACKING_FILTER_PARAMS) {
      if (!rulesEqual(next[key], this.rules[key])) {
        delete this.previous[key];
      }
    }
    this.rules = next;
  }

  apply(input: Partial<ParamValues>, dt: number): Partial<ParamValues> {
    const output: Partial<ParamValues> = { ...input };
    const safeDt = Math.max(0, dt);

    for (const key of TRACKING_FILTER_PARAMS) {
      const r = this.rules[key];
      if (!r) continue;

      const raw = input[key];
      if (raw === undefined || !Number.isFinite(raw)) continue;

      const [a, b] = r.input;
      const span = b - a;
      if (span <= 1e-6) continue;

      let t = clamp((raw - a) / span, 0, 1);
      if (a < 0 && b > 0) {
        const zero = -a / span;
        t =
          t < zero
            ? zero - zero * Math.pow((zero - t) / zero, r.curve)
            : zero + (1 - zero) * Math.pow((t - zero) / (1 - zero), r.curve);
      } else {
        t = Math.pow(t, r.curve);
      }

      const target = r.output[0] + t * (r.output[1] - r.output[0]);
      const prev = this.previous[key] ?? target;
      const alpha = r.smoothing > 0 ? 1 - Math.exp(-safeDt / (0.5 * r.smoothing)) : 1;
      const value = prev + (target - prev) * alpha;

      this.previous[key] = value;
      output[key] = value;
    }

    return output;
  }

  reset(): void {
    this.previous = {};
  }
}
