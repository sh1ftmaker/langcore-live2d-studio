/**
 * Mixel Studio Performance Director
 *
 * Adapted from mixel-toolbox/packages/live2d-engine/src/presets.ts & idleChoreographer.ts (MIT).
 * Provides:
 *   - 16-mood Mixel Expression Preset Matrix + intensity-scaled resolver (`resolveMixelExpression`)
 *   - 12 full-channel procedural motions (`MIXEL_MOTION_PRESETS` + `MixelMotionPlayer`)
 *   - 4 multi-act stage Showreels (`MIXEL_SHOWREELS` + `MixelShowreelDirector`)
 *   - Autonomous multi-act Idle Choreographer (`MixelIdleDirector`)
 *   - 5 studio lighting presets (`MIXEL_LIGHTING_PRESETS`)
 *   - 5 heterochromia eye contact presets (`MIXEL_EYE_CONTACT_PRESETS`)
 */

import {
  PARAM_DEFINITIONS,
  type EyeContactsConfig,
  type LightRigState,
  type MixelLightingPresetId,
  type MixelMotionId,
  type MixelShowreelId,
  type ParamId,
  type ParamValues,
} from '../types/live2d';

// ─────────────────────────────────────────────────────────────────────────────
// Math & Envelope Helpers
// ─────────────────────────────────────────────────────────────────────────────

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function bell(t: number, inEnd = 0.2, outStart = 0.8): number {
  return smoothstep(0, inEnd, t) * (1 - smoothstep(outStart, 1, t));
}

// ─────────────────────────────────────────────────────────────────────────────
// Parameter Bounds & Neutral Expression Baseline
// ─────────────────────────────────────────────────────────────────────────────

const PARAM_BOUNDS: Record<ParamId, { min: number; max: number; defaultValue: number }> = (() => {
  const map = {} as Record<ParamId, { min: number; max: number; defaultValue: number }>;
  for (const def of PARAM_DEFINITIONS) {
    map[def.id] = { min: def.min, max: def.max, defaultValue: def.defaultValue };
  }
  return map;
})();

const EXPRESSION_CONTROLLED_IDS: ParamId[] = [
  'ParamAngleX',
  'ParamAngleY',
  'ParamAngleZ',
  'ParamEyeLOpen',
  'ParamEyeROpen',
  'ParamEyeLSmile',
  'ParamEyeRSmile',
  'ParamEyeBallX',
  'ParamEyeBallY',
  'ParamEyeStarry',
  'ParamBrowLY',
  'ParamBrowRY',
  'ParamBrowLAngle',
  'ParamBrowRAngle',
  'ParamBrowLForm',
  'ParamBrowRForm',
  'ParamMouthOpenY',
  'ParamMouthForm',
  'ParamMouthFunnel',
  'ParamMouthPucker',
  'ParamMouthShrug',
  'ParamMouthPress',
  'ParamMouthSmileAsym',
  'ParamMouthX',
  'ParamCheekPuff',
  'ParamCheek',
  'ParamBodyAngleX',
  'ParamBodyAngleY',
  'ParamBodyAngleZ',
  'ParamCatEarGlow',
];

const EXPRESSION_NEUTRAL_BASE: Partial<ParamValues> = (() => {
  const base: Partial<ParamValues> = {};
  for (const id of EXPRESSION_CONTROLLED_IDS) {
    base[id] = PARAM_BOUNDS[id].defaultValue;
  }
  return base;
})();

function moodParams(patch: Partial<ParamValues>): Partial<ParamValues> {
  return { ...EXPRESSION_NEUTRAL_BASE, ...patch };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. 16-Mood Expression Preset Matrix & Intensity Resolver
// ─────────────────────────────────────────────────────────────────────────────

export type MixelMoodGroup = 'warm' | 'playful' | 'dramatic' | 'calm';

export interface MixelMoodPreset {
  id: string;
  name: string;
  nameZh: string;
  group: MixelMoodGroup;
  accent: string;
  hotkey?: string;
  params: Partial<ParamValues>;
}

export const MIXEL_MOOD_PRESETS: MixelMoodPreset[] = [
  {
    id: 'default',
    name: 'Neutral',
    nameZh: '默认中性',
    group: 'calm',
    accent: '#94a3b8',
    hotkey: '1',
    params: moodParams({}),
  },
  {
    id: 'happy',
    name: 'Radiant Smile',
    nameZh: '元气笑颜',
    group: 'warm',
    accent: '#38bdf8',
    hotkey: '2',
    params: moodParams({
      ParamEyeLOpen: 0.94,
      ParamEyeROpen: 0.94,
      ParamEyeLSmile: 0.78,
      ParamEyeRSmile: 0.78,
      ParamEyeStarry: 0.42,
      ParamBrowLY: 0.46,
      ParamBrowRY: 0.46,
      ParamBrowLAngle: 0.18,
      ParamBrowRAngle: 0.18,
      ParamBrowLForm: 0.34,
      ParamBrowRForm: 0.34,
      ParamMouthOpenY: 0.76,
      ParamMouthForm: 1.0,
      ParamMouthFunnel: 0.08,
      ParamMouthShrug: 0.3,
      ParamCheek: 0.74,
      ParamAngleY: 3.5,
      ParamAngleZ: 2.5,
      ParamCatEarGlow: 1.38,
    }),
  },
  {
    id: 'wink',
    name: 'Playful Wink',
    nameZh: '俏皮眨眼',
    group: 'playful',
    accent: '#34d399',
    hotkey: '3',
    params: moodParams({
      ParamEyeLOpen: 0.0,
      ParamEyeROpen: 1.04,
      ParamEyeLSmile: 1.0,
      ParamEyeRSmile: 0.44,
      ParamEyeStarry: 0.35,
      ParamBrowLY: 0.18,
      ParamBrowRY: 0.48,
      ParamBrowLAngle: 0.3,
      ParamBrowRAngle: 0.14,
      ParamBrowLForm: 0.22,
      ParamBrowRForm: 0.36,
      ParamMouthOpenY: 0.46,
      ParamMouthForm: 0.92,
      ParamMouthShrug: 0.24,
      ParamMouthSmileAsym: 0.46,
      ParamMouthX: 0.38,
      ParamCheek: 0.62,
      ParamAngleX: 7,
      ParamAngleY: 2,
      ParamAngleZ: 9,
      ParamBodyAngleZ: 2.8,
      ParamCatEarGlow: 1.28,
    }),
  },
  {
    id: 'starry',
    name: 'Starstruck',
    nameZh: '星芒憧憬',
    group: 'warm',
    accent: '#fbbf24',
    hotkey: '4',
    params: moodParams({
      ParamEyeLOpen: 1.16,
      ParamEyeROpen: 1.16,
      ParamEyeLSmile: 0.48,
      ParamEyeRSmile: 0.48,
      ParamEyeStarry: 1.0,
      ParamBrowLY: 0.68,
      ParamBrowRY: 0.68,
      ParamBrowLAngle: 0.22,
      ParamBrowRAngle: 0.22,
      ParamBrowLForm: 0.52,
      ParamBrowRForm: 0.52,
      ParamMouthOpenY: 0.62,
      ParamMouthForm: 0.85,
      ParamMouthFunnel: 0.34,
      ParamMouthShrug: 0.18,
      ParamCheek: 0.84,
      ParamAngleY: 6.5,
      ParamAngleZ: 4,
      ParamEyeBallY: 0.18,
      ParamCatEarGlow: 1.5,
    }),
  },
  {
    id: 'shy',
    name: 'Blush Shy',
    nameZh: '害羞泛红',
    group: 'warm',
    accent: '#fb7185',
    hotkey: '5',
    params: moodParams({
      ParamEyeLOpen: 0.82,
      ParamEyeROpen: 0.82,
      ParamEyeLSmile: 0.2,
      ParamEyeRSmile: 0.2,
      ParamBrowLY: 0.32,
      ParamBrowRY: 0.32,
      ParamBrowLAngle: 0.54,
      ParamBrowRAngle: 0.54,
      ParamBrowLForm: 0.36,
      ParamBrowRForm: 0.36,
      ParamMouthOpenY: 0.12,
      ParamMouthForm: -0.34,
      ParamMouthPucker: 0.78,
      ParamMouthPress: 0.16,
      ParamCheekPuff: 0.54,
      ParamCheek: 0.98,
      ParamAngleX: 5.5,
      ParamAngleY: -7.5,
      ParamAngleZ: 6.5,
      ParamEyeBallX: -0.36,
      ParamEyeBallY: -0.24,
      ParamCatEarGlow: 0.74,
    }),
  },
  {
    id: 'giggle',
    name: 'Giggle',
    nameZh: '眯眼轻笑',
    group: 'warm',
    accent: '#f472b6',
    hotkey: '6',
    params: moodParams({
      ParamEyeLOpen: 0.06,
      ParamEyeROpen: 0.06,
      ParamEyeLSmile: 1.0,
      ParamEyeRSmile: 1.0,
      ParamBrowLY: 0.42,
      ParamBrowRY: 0.42,
      ParamBrowLAngle: 0.22,
      ParamBrowRAngle: 0.22,
      ParamBrowLForm: 0.34,
      ParamBrowRForm: 0.34,
      ParamMouthOpenY: 0.48,
      ParamMouthForm: 0.96,
      ParamMouthShrug: 0.26,
      ParamCheek: 0.78,
      ParamAngleY: 3.5,
      ParamAngleZ: -5.5,
      ParamBodyAngleZ: -2.0,
      ParamCatEarGlow: 1.32,
    }),
  },
  {
    id: 'pout',
    name: 'Pout',
    nameZh: '鼓腮嘟嘴',
    group: 'playful',
    accent: '#fb923c',
    hotkey: '7',
    params: moodParams({
      ParamEyeLOpen: 0.84,
      ParamEyeROpen: 0.84,
      ParamBrowLY: -0.45,
      ParamBrowRY: -0.45,
      ParamBrowLAngle: -0.42,
      ParamBrowRAngle: -0.42,
      ParamBrowLForm: -0.24,
      ParamBrowRForm: -0.24,
      ParamMouthOpenY: 0.0,
      ParamMouthForm: -0.58,
      ParamMouthPucker: 0.94,
      ParamMouthPress: 0.24,
      ParamMouthSmileAsym: -0.18,
      ParamMouthX: -0.24,
      ParamCheekPuff: 0.96,
      ParamCheek: 0.66,
      ParamAngleX: 8,
      ParamAngleY: -5,
      ParamAngleZ: -4.5,
      ParamEyeBallX: -0.46,
      ParamEyeBallY: 0.14,
      ParamCatEarGlow: 0.78,
    }),
  },
  {
    id: 'tsun',
    name: 'Tsundere',
    nameZh: '傲娇撇头',
    group: 'playful',
    accent: '#f59e0b',
    hotkey: '8',
    params: moodParams({
      ParamEyeLOpen: 0.82,
      ParamEyeROpen: 0.82,
      ParamBrowLY: -0.68,
      ParamBrowRY: -0.68,
      ParamBrowLAngle: -0.56,
      ParamBrowRAngle: -0.56,
      ParamBrowLForm: -0.36,
      ParamBrowRForm: -0.36,
      ParamMouthOpenY: 0.0,
      ParamMouthForm: -0.48,
      ParamMouthPress: 0.28,
      ParamMouthSmileAsym: -0.26,
      ParamMouthX: -0.28,
      ParamCheek: 0.58,
      ParamAngleX: -12,
      ParamAngleY: -4,
      ParamAngleZ: -6,
      ParamEyeBallX: 0.54,
      ParamEyeBallY: 0.1,
      ParamBodyAngleX: -3.2,
      ParamCatEarGlow: 0.95,
    }),
  },
  {
    id: 'curious',
    name: 'Curious',
    nameZh: '好奇歪头',
    group: 'playful',
    accent: '#2dd4bf',
    params: moodParams({
      ParamEyeLOpen: 1.08,
      ParamEyeROpen: 0.9,
      ParamBrowLY: 0.62,
      ParamBrowRY: -0.18,
      ParamBrowLAngle: 0.28,
      ParamBrowRAngle: -0.25,
      ParamBrowLForm: 0.42,
      ParamBrowRForm: -0.18,
      ParamMouthOpenY: 0.26,
      ParamMouthForm: -0.1,
      ParamMouthFunnel: 0.44,
      ParamMouthX: 0.2,
      ParamCheek: 0.24,
      ParamAngleX: 6,
      ParamAngleY: 2.5,
      ParamAngleZ: 14,
      ParamEyeBallX: -0.24,
      ParamEyeBallY: 0.14,
      ParamBodyAngleZ: 3.2,
      ParamCatEarGlow: 1.15,
    }),
  },
  {
    id: 'smug',
    name: 'Smug',
    nameZh: '得意坏笑',
    group: 'playful',
    accent: '#a855f7',
    params: moodParams({
      ParamEyeLOpen: 0.72,
      ParamEyeROpen: 0.64,
      ParamEyeLSmile: 0.45,
      ParamEyeRSmile: 0.48,
      ParamBrowLY: 0.36,
      ParamBrowRY: -0.24,
      ParamBrowLAngle: 0.15,
      ParamBrowRAngle: -0.35,
      ParamBrowLForm: 0.26,
      ParamBrowRForm: -0.26,
      ParamMouthOpenY: 0.0,
      ParamMouthForm: 0.88,
      ParamMouthShrug: 0.18,
      ParamMouthPress: 0.14,
      ParamMouthSmileAsym: 0.82,
      ParamMouthX: 0.68,
      ParamCheek: 0.32,
      ParamAngleX: -6,
      ParamAngleY: 3.5,
      ParamAngleZ: 4.5,
      ParamEyeBallX: 0.26,
      ParamCatEarGlow: 1.22,
    }),
  },
  {
    id: 'surprised',
    name: 'Surprised',
    nameZh: '惊喜睁眼',
    group: 'dramatic',
    accent: '#06b6d4',
    params: moodParams({
      ParamEyeLOpen: 1.22,
      ParamEyeROpen: 1.22,
      ParamEyeStarry: 0.9,
      ParamBrowLY: 0.92,
      ParamBrowRY: 0.92,
      ParamBrowLAngle: 0.34,
      ParamBrowRAngle: 0.34,
      ParamBrowLForm: 0.64,
      ParamBrowRForm: 0.64,
      ParamMouthOpenY: 0.84,
      ParamMouthForm: -0.22,
      ParamMouthFunnel: 0.92,
      ParamMouthPucker: 0.42,
      ParamMouthShrug: 0.1,
      ParamCheek: 0.48,
      ParamAngleY: 6.5,
      ParamBodyAngleY: 2.6,
      ParamCatEarGlow: 1.48,
    }),
  },
  {
    id: 'fierce',
    name: 'Fierce Focus',
    nameZh: '凌厉专注',
    group: 'dramatic',
    accent: '#ef4444',
    params: moodParams({
      ParamEyeLOpen: 0.86,
      ParamEyeROpen: 0.86,
      ParamBrowLY: -0.68,
      ParamBrowRY: -0.68,
      ParamBrowLAngle: -0.82,
      ParamBrowRAngle: -0.82,
      ParamBrowLForm: -0.52,
      ParamBrowRForm: -0.52,
      ParamMouthOpenY: 0.14,
      ParamMouthForm: -0.68,
      ParamMouthShrug: 0.16,
      ParamMouthPress: 0.22,
      ParamCheek: 0.12,
      ParamAngleX: -4.5,
      ParamAngleY: -4.5,
      ParamEyeBallX: 0.14,
      ParamEyeBallY: 0.18,
      ParamBodyAngleX: -2.2,
      ParamCatEarGlow: 1.35,
    }),
  },
  {
    id: 'melancholy',
    name: 'Wistful',
    nameZh: '忧郁微泫',
    group: 'dramatic',
    accent: '#60a5fa',
    params: moodParams({
      ParamEyeLOpen: 0.72,
      ParamEyeROpen: 0.72,
      ParamEyeStarry: 0.24,
      ParamBrowLY: 0.28,
      ParamBrowRY: 0.28,
      ParamBrowLAngle: 0.82,
      ParamBrowRAngle: 0.82,
      ParamBrowLForm: 0.45,
      ParamBrowRForm: 0.45,
      ParamMouthOpenY: 0.12,
      ParamMouthForm: -0.62,
      ParamMouthPucker: 0.36,
      ParamCheek: 0.44,
      ParamAngleY: -8.5,
      ParamAngleZ: -6.5,
      ParamEyeBallY: -0.34,
      ParamBodyAngleY: -2.4,
      ParamCatEarGlow: 0.45,
    }),
  },
  {
    id: 'daydream',
    name: 'Daydream',
    nameZh: '神游放空',
    group: 'calm',
    accent: '#818cf8',
    params: moodParams({
      ParamEyeLOpen: 0.76,
      ParamEyeROpen: 0.76,
      ParamEyeLSmile: 0.24,
      ParamEyeRSmile: 0.24,
      ParamBrowLY: 0.16,
      ParamBrowRY: 0.16,
      ParamBrowLForm: 0.12,
      ParamBrowRForm: 0.12,
      ParamMouthOpenY: 0.08,
      ParamMouthForm: 0.45,
      ParamCheek: 0.3,
      ParamAngleX: 9,
      ParamAngleY: 7.5,
      ParamAngleZ: 6,
      ParamEyeBallX: 0.46,
      ParamEyeBallY: 0.56,
      ParamCatEarGlow: 0.78,
    }),
  },
  {
    id: 'sleepy',
    name: 'Drowsy',
    nameZh: '困倦小憩',
    group: 'calm',
    accent: '#6366f1',
    params: moodParams({
      ParamEyeLOpen: 0.0,
      ParamEyeROpen: 0.0,
      ParamEyeLSmile: 0.12,
      ParamEyeRSmile: 0.12,
      ParamBrowLY: -0.26,
      ParamBrowRY: -0.26,
      ParamBrowLAngle: 0.38,
      ParamBrowRAngle: 0.38,
      ParamBrowLForm: -0.15,
      ParamBrowRForm: -0.15,
      ParamMouthOpenY: 0.22,
      ParamMouthForm: -0.18,
      ParamMouthFunnel: 0.52,
      ParamMouthPucker: 0.32,
      ParamCheek: 0.46,
      ParamAngleY: -9,
      ParamAngleZ: -7.5,
      ParamBodyAngleZ: -2.4,
      ParamCatEarGlow: 0.32,
    }),
  },
  {
    id: 'focused',
    name: 'Focused',
    nameZh: '冷静专注',
    group: 'calm',
    accent: '#3b82f6',
    params: moodParams({
      ParamEyeLOpen: 0.82,
      ParamEyeROpen: 0.82,
      ParamBrowLY: -0.35,
      ParamBrowRY: -0.35,
      ParamBrowLAngle: -0.45,
      ParamBrowRAngle: -0.45,
      ParamBrowLForm: -0.35,
      ParamBrowRForm: -0.35,
      ParamMouthOpenY: 0.0,
      ParamMouthForm: -0.46,
      ParamMouthPucker: 0.18,
      ParamMouthPress: 0.42,
      ParamCheek: 0.1,
      ParamAngleY: -2,
      ParamCatEarGlow: 1.05,
    }),
  },
];

const MOOD_ID_ALIASES: Record<string, string> = {
  normal: 'default',
  amused: 'wink',
  blush: 'shy',
  starstruck: 'starry',
};

/**
 * Scales a Mixel mood expression cleanly around neutral baseline (`intensity` in `0..1.5`)
 * and clamps every output channel strictly to `PARAM_DEFINITIONS` bounds.
 */
export function resolveMixelExpression(id: string, intensity = 1.0): Partial<ParamValues> {
  const canonicalId = MOOD_ID_ALIASES[id] ?? id;
  const preset = MIXEL_MOOD_PRESETS.find((e) => e.id === canonicalId);
  if (!preset || preset.id === 'default') {
    return { ...EXPRESSION_NEUTRAL_BASE };
  }

  const scale = clamp(intensity, 0, 1.5);
  const out: Partial<ParamValues> = {};
  for (const key of EXPRESSION_CONTROLLED_IDS) {
    const bounds = PARAM_BOUNDS[key];
    const base = bounds.defaultValue;
    const target = preset.params[key] ?? base;
    out[key] = clamp(base + (target - base) * scale, bounds.min, bounds.max);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. 12 Procedural Motions & MixelMotionPlayer
// ─────────────────────────────────────────────────────────────────────────────

export type MixelMotionCategory = 'social' | 'expressive' | 'ambient';

export interface MixelMotionPreset {
  id: MixelMotionId;
  label: string;
  labelZh: string;
  sublabel: string;
  category: MixelMotionCategory;
  durationMs: number;
  bounceAt?: number;
  bounceStrength?: number;
}

export const MIXEL_MOTION_PRESETS: MixelMotionPreset[] = [
  { id: 'nod', label: 'Warm Nod', labelZh: '亲切点头', sublabel: 'Agree', category: 'social', durationMs: 1450 },
  { id: 'shake_no', label: 'Head Shake', labelZh: '摇头拒绝', sublabel: 'Decline', category: 'social', durationMs: 1650 },
  { id: 'greet_bow', label: 'Stage Bow', labelZh: '舞台鞠躬', sublabel: 'Salute', category: 'social', durationMs: 2200 },
  { id: 'talk', label: 'Live Speech', labelZh: '元气对话', sublabel: 'AIUEO', category: 'social', durationMs: 2800 },
  { id: 'tilt', label: 'Curious Tilt', labelZh: '好奇歪头', sublabel: 'Inquire', category: 'expressive', durationMs: 1850 },
  { id: 'gasp', label: 'Double-Take', labelZh: '吃惊一抖', sublabel: 'Startle', category: 'expressive', durationMs: 1650, bounceAt: 0.12, bounceStrength: 0.95 },
  { id: 'laugh', label: 'Hearty Laugh', labelZh: '开怀大笑', sublabel: 'Joyful', category: 'expressive', durationMs: 2150, bounceAt: 0.18, bounceStrength: 0.72 },
  { id: 'shy_fidget', label: 'Shy Fidget', labelZh: '害羞扭捏', sublabel: 'Fluster', category: 'expressive', durationMs: 2550 },
  { id: 'bounce', label: 'Joyful Hop', labelZh: '开心小跳', sublabel: 'Spring', category: 'expressive', durationMs: 1200, bounceAt: 0.06, bounceStrength: 1.2 },
  { id: 'breeze', label: 'Wind Gust', labelZh: '微风拂发', sublabel: 'Hair Sway', category: 'ambient', durationMs: 2900 },
  { id: 'sigh', label: 'Deep Sigh', labelZh: '轻叹舒气', sublabel: 'Exhale', category: 'ambient', durationMs: 2600 },
  { id: 'look_around', label: 'Scan Stage', labelZh: '环顾四周', sublabel: 'Eye Lead', category: 'ambient', durationMs: 2950 },
];

export interface MixelMotionStepResult {
  offsets: Partial<ParamValues>;
  windAdd: number;
  bouncePulse: number;
  activeId: MixelMotionId | null;
}

interface VowelShape {
  open: number;
  form: number;
  funnel: number;
  pucker: number;
  shrug: number;
}

const TALK_VOWEL_SHAPES: VowelShape[] = [
  { open: 0.86, form: 0.34, funnel: 0.14, pucker: 0.0, shrug: 0.16 }, // A
  { open: 0.34, form: 0.88, funnel: 0.0, pucker: 0.0, shrug: 0.56 },  // I
  { open: 0.58, form: 0.58, funnel: 0.08, pucker: 0.0, shrug: 0.32 }, // E
  { open: 0.8, form: -0.28, funnel: 0.92, pucker: 0.38, shrug: 0.08 }, // O
  { open: 0.42, form: -0.38, funnel: 0.48, pucker: 0.86, shrug: 0.14 }, // U
  { open: 0.9, form: 0.42, funnel: 0.16, pucker: 0.0, shrug: 0.2 },   // A
  { open: 0.38, form: 0.92, funnel: 0.0, pucker: 0.0, shrug: 0.54 },  // I
  { open: 0.68, form: 0.64, funnel: 0.22, pucker: 0.0, shrug: 0.28 }, // E/A
];

function evaluateMotionFrame(
  id: MixelMotionId,
  t: number
): { offsets: Partial<ParamValues>; windAdd: number } {
  const env = bell(t, 0.14, 0.84);

  switch (id) {
    case 'nod': {
      // Warm rhythmic double-nod with welcoming eye-smile & brow lift
      const nodWave = Math.sin(t * Math.PI * 4);
      const downDip = Math.max(0, nodWave);
      const liftArc = Math.sin(t * Math.PI);
      return {
        windAdd: 0,
        offsets: {
          ParamAngleY: (-14.5 * downDip + 4.5 * liftArc) * env,
          ParamAngleZ: 6.0 * Math.sin(t * Math.PI * 1.2) * env,
          ParamAngleX: 3.5 * Math.sin(t * Math.PI) * env,
          ParamBodyAngleY: -5.2 * downDip * env,
          ParamBodyAngleZ: 2.6 * Math.sin(t * Math.PI) * env,
          ParamEyeLOpen: -0.22 * downDip * env,
          ParamEyeROpen: -0.22 * downDip * env,
          ParamEyeLSmile: 0.55 * env,
          ParamEyeRSmile: 0.55 * env,
          ParamBrowLY: 0.36 * env,
          ParamBrowRY: 0.36 * env,
          ParamBrowLAngle: 0.15 * env,
          ParamBrowRAngle: 0.15 * env,
          ParamMouthOpenY: 0.22 * env,
          ParamMouthForm: 0.48 * env,
          ParamCheek: 0.28 * env,
        },
      };
    }

    case 'shake_no': {
      // Damped crisp left-right-left head shake with counter-stabilized gaze
      const decay = 1 - t * 0.35;
      const shake = Math.sin(t * Math.PI * 5) * decay;
      const trail = Math.sin(Math.max(0, t - 0.05) * Math.PI * 5) * decay;
      return {
        windAdd: 0,
        offsets: {
          ParamAngleX: 22 * shake * env,
          ParamAngleY: -3.5 * env,
          ParamAngleZ: -8.5 * shake * env,
          ParamBodyAngleX: 6.2 * trail * env,
          ParamBodyAngleZ: -3.4 * trail * env,
          ParamEyeBallX: -0.32 * shake * env,
          ParamEyeLOpen: -0.14 * env,
          ParamEyeROpen: -0.14 * env,
          ParamBrowLY: -0.38 * env,
          ParamBrowRY: -0.38 * env,
          ParamBrowLAngle: -0.44 * env,
          ParamBrowRAngle: -0.44 * env,
          ParamMouthForm: -0.42 * env,
          ParamMouthPucker: 0.3 * env,
          ParamMouthPress: 0.24 * env,
          ParamCheek: 0.16 * env,
        },
      };
    }

    case 'greet_bow': {
      // Graceful anticipation -> deep bow -> warm smiling rise
      const antic = bell(t, 0.05, 0.18) * (1 - smoothstep(0.14, 0.24, t));
      const bowDepth = smoothstep(0.14, 0.38, t) * (1 - smoothstep(0.56, 0.86, t));
      const riseFlourish = smoothstep(0.58, 0.78, t) * (1 - smoothstep(0.84, 1.0, t));
      const eyeClose = smoothstep(0.18, 0.34, t) * (1 - smoothstep(0.58, 0.78, t));
      return {
        windAdd: 0,
        offsets: {
          ParamAngleY: 5.5 * antic - 26 * bowDepth + 4.5 * riseFlourish,
          ParamAngleZ: 6.5 * riseFlourish - 2.5 * bowDepth,
          ParamAngleX: 4.0 * riseFlourish,
          ParamBodyAngleY: 2.5 * antic - 13 * bowDepth + 2.0 * riseFlourish,
          ParamBodyAngleZ: 3.0 * riseFlourish,
          ParamArmL: -0.32 * bowDepth + 0.38 * riseFlourish,
          ParamArmR: -0.32 * bowDepth + 0.38 * riseFlourish,
          ParamEyeLOpen: -0.84 * eyeClose,
          ParamEyeROpen: -0.84 * eyeClose,
          ParamEyeLSmile: 0.86 * (bowDepth * 0.85 + riseFlourish),
          ParamEyeRSmile: 0.86 * (bowDepth * 0.85 + riseFlourish),
          ParamEyeStarry: 0.35 * riseFlourish,
          ParamBrowLY: 0.38 * (bowDepth * 0.6 + riseFlourish),
          ParamBrowRY: 0.38 * (bowDepth * 0.6 + riseFlourish),
          ParamMouthOpenY: 0.34 * riseFlourish,
          ParamMouthForm: 0.56 * (bowDepth * 0.5 + riseFlourish),
          ParamCheek: 0.34 * env,
        },
      };
    }

    case 'talk': {
      // Multi-syllable AIUEO conversational speech + head/brow/arm punctuation
      const speechEnv = bell(t, 0.08, 0.9);
      const totalSyllables = TALK_VOWEL_SHAPES.length;
      const pos = t * totalSyllables;
      const idx = Math.min(totalSyllables - 1, Math.floor(pos));
      const frac = pos - idx;
      const vowel = TALK_VOWEL_SHAPES[idx];
      // Brief natural breath pause around syllable 4
      const phraseDip = 1 - 0.65 * Math.exp(-Math.pow((t - 0.52) / 0.055, 2));
      // Smooth attack/release per syllable with brief M/B/P closure on edges
      const sylGate = Math.sin(clamp01(frac) * Math.PI) * phraseDip * speechEnv;
      const consonantClosure = frac < 0.12 ? (1 - frac / 0.12) * 0.45 * speechEnv : 0;
      const accentPulse = Math.sin(t * Math.PI * 5);
      return {
        windAdd: 0,
        offsets: {
          ParamAngleX: (8.5 * Math.sin(t * Math.PI * 2.1) + 3.0 * Math.sin(t * Math.PI * 5.2)) * speechEnv,
          ParamAngleY: (-5.5 * Math.abs(Math.sin(t * Math.PI * 4)) + 4.5) * speechEnv,
          ParamAngleZ: 8.5 * Math.sin(t * Math.PI * 1.65) * speechEnv,
          ParamBodyAngleX: 3.4 * Math.sin(t * Math.PI * 2.1 - 0.3) * speechEnv,
          ParamBodyAngleZ: 3.2 * Math.sin(t * Math.PI * 1.65 - 0.25) * speechEnv,
          ParamArmL: 0.24 * Math.sin(t * Math.PI * 3.2) * speechEnv,
          ParamArmR: -0.24 * Math.sin(t * Math.PI * 3.2 + 0.5) * speechEnv,
          ParamEyeBallX: -0.18 * Math.sin(t * Math.PI * 2.1) * speechEnv,
          ParamEyeBallY: 0.1 * speechEnv,
          ParamEyeLSmile: 0.36 * speechEnv,
          ParamEyeRSmile: 0.36 * speechEnv,
          ParamBrowLY: (0.28 + 0.22 * Math.max(0, accentPulse)) * speechEnv,
          ParamBrowRY: (0.28 + 0.22 * Math.max(0, accentPulse)) * speechEnv,
          ParamMouthOpenY: vowel.open * sylGate,
          ParamMouthForm: vowel.form * sylGate + 0.22 * speechEnv,
          ParamMouthFunnel: vowel.funnel * sylGate,
          ParamMouthPucker: vowel.pucker * sylGate,
          ParamMouthShrug: vowel.shrug * sylGate,
          ParamMouthPress: consonantClosure,
          ParamMouthSmileAsym: 0.18 * Math.sin(t * Math.PI * 2.5) * speechEnv,
          ParamCheek: 0.28 * speechEnv,
        },
      };
    }

    case 'tilt': {
      // Curious anime head tilt with asymmetric inquisitive brows & soft "huh?" mouth
      const holdEnv = bell(t, 0.22, 0.78);
      const settle = 1 + 0.08 * Math.sin(t * Math.PI * 3) * holdEnv;
      return {
        windAdd: 0,
        offsets: {
          ParamAngleZ: 19.5 * holdEnv * settle,
          ParamAngleX: 7.5 * holdEnv,
          ParamAngleY: 3.2 * holdEnv,
          ParamBodyAngleZ: 5.2 * holdEnv,
          ParamBodyAngleX: 2.2 * holdEnv,
          ParamEyeLOpen: 0.12 * holdEnv,
          ParamEyeROpen: -0.08 * holdEnv,
          ParamEyeBallX: -0.28 * holdEnv,
          ParamEyeBallY: 0.16 * holdEnv,
          ParamBrowLY: 0.58 * holdEnv,
          ParamBrowRY: -0.18 * holdEnv,
          ParamBrowLAngle: 0.26 * holdEnv,
          ParamBrowRAngle: -0.24 * holdEnv,
          ParamBrowLForm: 0.36 * holdEnv,
          ParamBrowRForm: -0.16 * holdEnv,
          ParamMouthOpenY: 0.26 * holdEnv,
          ParamMouthFunnel: 0.42 * holdEnv,
          ParamMouthForm: -0.14 * holdEnv,
          ParamMouthX: 0.18 * holdEnv,
          ParamCheek: 0.16 * holdEnv,
        },
      };
    }

    case 'gasp': {
      // Crisp startled jolt + double-take glance + wide starry eyes + O gasp mouth
      const shockAttack = smoothstep(0.0, 0.12, t) * (1 - smoothstep(0.52, 0.96, t));
      const jolt = Math.sin(clamp01(t / 0.26) * Math.PI) * (t < 0.26 ? 1 : 0);
      const doubleTake = Math.sin(smoothstep(0.24, 0.76, t) * Math.PI * 2) * (1 - smoothstep(0.74, 0.96, t));
      return {
        windAdd: 0,
        offsets: {
          ParamAngleY: 13.5 * jolt + 7.5 * shockAttack,
          ParamAngleZ: -7.5 * jolt - 4.0 * shockAttack,
          ParamAngleX: 10.5 * doubleTake,
          ParamBodyAngleY: 6.5 * jolt + 3.2 * shockAttack,
          ParamBodyAngleZ: -3.2 * jolt,
          ParamArmL: 0.48 * shockAttack,
          ParamArmR: 0.48 * shockAttack,
          ParamEyeLOpen: 0.24 * shockAttack,
          ParamEyeROpen: 0.24 * shockAttack,
          ParamEyeStarry: 0.78 * shockAttack,
          ParamEyeBallX: 0.34 * doubleTake,
          ParamEyeBallY: 0.12 * shockAttack,
          ParamBrowLY: 0.88 * shockAttack,
          ParamBrowRY: 0.88 * shockAttack,
          ParamBrowLAngle: 0.32 * shockAttack,
          ParamBrowRAngle: 0.32 * shockAttack,
          ParamBrowLForm: 0.56 * shockAttack,
          ParamBrowRForm: 0.56 * shockAttack,
          ParamMouthOpenY: 0.84 * shockAttack,
          ParamMouthFunnel: 0.88 * shockAttack,
          ParamMouthPucker: 0.34 * shockAttack,
          ParamMouthForm: -0.24 * shockAttack,
          ParamCheek: 0.36 * shockAttack,
          ParamCatEarGlow: 0.45 * shockAttack,
        },
      };
    }

    case 'laugh': {
      // Joyful 5-beat hearty chuckle with AIUEO open-laugh modulation & crescent smile eyes
      const laughEnv = bell(t, 0.12, 0.84);
      const beats = Math.abs(Math.sin(t * Math.PI * 5));
      const bounceBob = Math.sin(t * Math.PI * 5);
      const sway = Math.sin(t * Math.PI * 1.8);
      return {
        windAdd: 0,
        offsets: {
          ParamAngleY: (6.5 * beats + 3.5) * laughEnv,
          ParamAngleZ: 9.5 * sway * laughEnv,
          ParamAngleX: 5.0 * sway * laughEnv,
          ParamBodyAngleY: 3.8 * beats * laughEnv,
          ParamBodyAngleZ: 4.2 * sway * laughEnv,
          ParamArmL: 0.32 * Math.max(0, bounceBob) * laughEnv,
          ParamArmR: 0.32 * Math.max(0, -bounceBob) * laughEnv,
          ParamEyeLOpen: -0.86 * laughEnv,
          ParamEyeROpen: -0.86 * laughEnv,
          ParamEyeLSmile: 0.98 * laughEnv,
          ParamEyeRSmile: 0.98 * laughEnv,
          ParamBrowLY: (0.36 + 0.18 * beats) * laughEnv,
          ParamBrowRY: (0.36 + 0.18 * beats) * laughEnv,
          ParamBrowLAngle: 0.22 * laughEnv,
          ParamBrowRAngle: 0.22 * laughEnv,
          ParamMouthOpenY: (0.32 + 0.56 * beats) * laughEnv,
          ParamMouthForm: 0.86 * laughEnv,
          ParamMouthFunnel: 0.2 * (1 - beats) * laughEnv,
          ParamMouthShrug: (0.24 + 0.24 * beats) * laughEnv,
          ParamCheek: 0.56 * laughEnv,
          ParamCatEarGlow: 0.38 * laughEnv,
        },
      };
    }

    case 'shy_fidget': {
      // Bashful downcast head + side-to-side fidget + darting peek gaze + deep blush
      const shyEnv = bell(t, 0.18, 0.84);
      const fidget = Math.sin(t * Math.PI * 2.5);
      const peek = smoothstep(0.45, 0.64, t) * (1 - smoothstep(0.78, 0.94, t));
      return {
        windAdd: 0,
        offsets: {
          ParamAngleX: (10.5 * fidget + 4.5) * shyEnv,
          ParamAngleY: -10.5 * shyEnv + 3.5 * peek,
          ParamAngleZ: -9.5 * fidget * shyEnv,
          ParamBodyAngleX: -3.2 * fidget * shyEnv,
          ParamBodyAngleZ: -3.6 * fidget * shyEnv,
          ParamArmL: -0.22 * fidget * shyEnv,
          ParamArmR: 0.22 * fidget * shyEnv,
          ParamEyeLOpen: -0.22 * shyEnv,
          ParamEyeROpen: -0.22 * shyEnv,
          ParamEyeLSmile: 0.18 * shyEnv,
          ParamEyeRSmile: 0.18 * shyEnv,
          ParamEyeBallX: (-0.48 * shyEnv + 0.72 * peek),
          ParamEyeBallY: (-0.28 * shyEnv + 0.36 * peek),
          ParamBrowLY: 0.34 * shyEnv,
          ParamBrowRY: 0.34 * shyEnv,
          ParamBrowLAngle: 0.58 * shyEnv,
          ParamBrowRAngle: 0.58 * shyEnv,
          ParamBrowLForm: 0.34 * shyEnv,
          ParamBrowRForm: 0.34 * shyEnv,
          ParamMouthOpenY: 0.12 * shyEnv,
          ParamMouthForm: -0.3 * shyEnv,
          ParamMouthPucker: 0.64 * shyEnv,
          ParamCheekPuff: 0.38 * shyEnv,
          ParamCheek: 0.74 * shyEnv,
        },
      };
    }

    case 'bounce': {
      // Energetic squash-and-stretch double hop with starry sparkle
      const hopEnv = bell(t, 0.08, 0.86);
      const dip = t < 0.12 ? -Math.sin((t / 0.12) * Math.PI) : 0;
      const spring = t >= 0.06 ? Math.sin((t - 0.06) * Math.PI * 3.1) * (1 - t * 0.65) : 0;
      const sway = Math.sin(t * Math.PI * 2);
      return {
        windAdd: 0,
        offsets: {
          ParamAngleY: (6 * dip + 14.5 * spring + 4 * hopEnv),
          ParamAngleZ: 10.5 * sway * hopEnv,
          ParamAngleX: 5.5 * sway * hopEnv,
          ParamBodyAngleY: (3.5 * dip + 8.0 * spring) * hopEnv,
          ParamBodyAngleZ: 4.5 * sway * hopEnv,
          ParamArmL: 0.62 * Math.max(0, spring) * hopEnv,
          ParamArmR: 0.62 * Math.max(0, spring) * hopEnv,
          ParamEyeLSmile: 0.7 * hopEnv,
          ParamEyeRSmile: 0.7 * hopEnv,
          ParamEyeStarry: 0.64 * hopEnv,
          ParamEyeBallY: 0.18 * hopEnv,
          ParamBrowLY: 0.58 * hopEnv,
          ParamBrowRY: 0.58 * hopEnv,
          ParamMouthOpenY: 0.6 * hopEnv,
          ParamMouthForm: 0.76 * hopEnv,
          ParamCheek: 0.38 * hopEnv,
          ParamCatEarGlow: 0.42 * hopEnv,
        },
      };
    }

    case 'breeze': {
      // Sweeping natural wind gust + serene wind-kissed hair & gentle closed eyes
      const gustEnv = bell(t, 0.2, 0.78);
      const secondaryGust = 0.28 * Math.sin(t * Math.PI * 3.5) * gustEnv;
      const closeEnv = bell(t, 0.28, 0.68);
      const windAdd = Math.max(0, 1.85 * gustEnv + secondaryGust);
      return {
        windAdd,
        offsets: {
          ParamAngleX: 12.5 * Math.sin(t * Math.PI) * gustEnv,
          ParamAngleY: 7.0 * gustEnv,
          ParamAngleZ: -9.0 * Math.sin(t * Math.PI * 1.35) * gustEnv,
          ParamBodyAngleX: 3.6 * gustEnv,
          ParamBodyAngleZ: -3.0 * gustEnv,
          ParamEyeLOpen: -0.86 * closeEnv,
          ParamEyeROpen: -0.86 * closeEnv,
          ParamEyeLSmile: 0.42 * closeEnv,
          ParamEyeRSmile: 0.42 * closeEnv,
          ParamBrowLY: 0.24 * gustEnv,
          ParamBrowRY: 0.24 * gustEnv,
          ParamMouthForm: 0.32 * gustEnv,
          ParamCheek: 0.24 * gustEnv,
        },
      };
    }

    case 'sigh': {
      // Inhale rise (0..0.34) -> long soothing exhale drop (0.34..1.0)
      const inhale = smoothstep(0.0, 0.24, t) * (1 - smoothstep(0.28, 0.44, t));
      const exhale = smoothstep(0.32, 0.54, t) * (1 - smoothstep(0.76, 1.0, t));
      const eyeSoft = smoothstep(0.26, 0.48, t) * (1 - smoothstep(0.78, 0.98, t));
      return {
        windAdd: 0,
        offsets: {
          ParamAngleY: 7.2 * inhale - 11.5 * exhale,
          ParamAngleZ: 2.2 * inhale - 6.8 * exhale,
          ParamBodyAngleY: 4.5 * inhale - 5.2 * exhale,
          ParamBodyAngleZ: -2.4 * exhale,
          ParamBreath: 0.45 * inhale - 0.4 * exhale,
          ParamEyeLOpen: -0.74 * eyeSoft,
          ParamEyeROpen: -0.74 * eyeSoft,
          ParamBrowLY: 0.22 * inhale - 0.22 * exhale,
          ParamBrowRY: 0.22 * inhale - 0.22 * exhale,
          ParamBrowLAngle: 0.42 * exhale,
          ParamBrowRAngle: 0.42 * exhale,
          ParamMouthOpenY: 0.28 * exhale,
          ParamMouthFunnel: 0.44 * exhale,
          ParamMouthForm: -0.2 * exhale,
          ParamCheek: 0.14 * exhale,
        },
      };
    }

    case 'look_around': {
      // Cinematic eye-lead-head scan: eyes dart ~0.07 phase ahead of head
      const scanEnv = bell(t, 0.14, 0.86);
      const tHead = clamp01((t - 0.06) / 0.94);
      const eyeSweepX = Math.sin(t * Math.PI * 2.1);
      const eyeSweepY = Math.cos(t * Math.PI * 2.1) * 0.65 + 0.2;
      const headSweepX = Math.sin(tHead * Math.PI * 2.1);
      const headSweepY = Math.cos(tHead * Math.PI * 2.1);
      const headEnv = bell(tHead, 0.14, 0.84);
      const interest = bell(t, 0.26, 0.74);
      return {
        windAdd: 0,
        offsets: {
          ParamAngleX: 16.5 * headSweepX * headEnv,
          ParamAngleY: 8.0 * headSweepY * headEnv,
          ParamAngleZ: 7.5 * headSweepX * headEnv,
          ParamBodyAngleX: 3.8 * headSweepX * headEnv,
          ParamBodyAngleZ: 2.4 * headSweepX * headEnv,
          ParamEyeBallX: 0.74 * eyeSweepX * scanEnv,
          ParamEyeBallY: 0.46 * eyeSweepY * scanEnv,
          ParamEyeStarry: 0.24 * interest,
          ParamBrowLY: 0.36 * Math.max(0, eyeSweepY) * scanEnv,
          ParamBrowRY: 0.36 * Math.max(0, eyeSweepY) * scanEnv,
          ParamMouthOpenY: 0.18 * interest,
          ParamMouthFunnel: 0.24 * interest,
        },
      };
    }
  }
}

export class MixelMotionPlayer {
  private _activeId: MixelMotionId | null = null;
  private _preset: MixelMotionPreset | null = null;
  private _elapsedMs = 0;
  private _bounceFired = false;

  play(id: MixelMotionId): void {
    const preset = MIXEL_MOTION_PRESETS.find((m) => m.id === id);
    if (!preset) return;
    this._activeId = id;
    this._preset = preset;
    this._elapsedMs = 0;
    this._bounceFired = false;
  }

  stop(): void {
    this._activeId = null;
    this._preset = null;
    this._elapsedMs = 0;
    this._bounceFired = false;
  }

  get activeId(): MixelMotionId | null {
    return this._activeId;
  }

  get progress(): number {
    if (!this._preset || this._preset.durationMs <= 0) return 0;
    return clamp01(this._elapsedMs / this._preset.durationMs);
  }

  step(dtSec: number): MixelMotionStepResult {
    if (!this._activeId || !this._preset) {
      return { offsets: {}, windAdd: 0, bouncePulse: 0, activeId: null };
    }

    const safeDt = Math.max(0, dtSec);
    this._elapsedMs += safeDt * 1000;
    const t = this._elapsedMs / this._preset.durationMs;

    if (t >= 1) {
      this.stop();
      return { offsets: {}, windAdd: 0, bouncePulse: 0, activeId: null };
    }

    let bouncePulse = 0;
    if (
      this._preset.bounceAt !== undefined &&
      !this._bounceFired &&
      t >= this._preset.bounceAt
    ) {
      this._bounceFired = true;
      bouncePulse = this._preset.bounceStrength ?? 1.0;
    }

    const { offsets, windAdd } = evaluateMotionFrame(this._activeId, t);
    return {
      offsets,
      windAdd,
      bouncePulse,
      activeId: this._activeId,
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. 4 Multi-Act Showreels & MixelShowreelDirector
// ─────────────────────────────────────────────────────────────────────────────

export interface MixelShowreelCue {
  expression: string;
  motion: MixelMotionId;
  delayMs: number;
  label: string;
  labelZh: string;
}

export interface MixelShowreelPreset {
  id: MixelShowreelId;
  label: string;
  labelZh: string;
  cues: MixelShowreelCue[];
}

export const MIXEL_SHOWREELS: MixelShowreelPreset[] = [
  {
    id: 'stream_intro',
    label: 'Stream Intro',
    labelZh: '开播打招呼',
    cues: [
      { expression: 'happy', motion: 'greet_bow', delayMs: 2250, label: 'Stage Welcome', labelZh: '舞台问候' },
      { expression: 'happy', motion: 'talk', delayMs: 2800, label: 'Live Greeting', labelZh: '元气开场' },
      { expression: 'wink', motion: 'bounce', delayMs: 1400, label: 'Wink Sign-Off', labelZh: '眨眼比心' },
    ],
  },
  {
    id: 'tsundere_skit',
    label: 'Tsundere Skit',
    labelZh: '傲娇小剧场',
    cues: [
      { expression: 'pout', motion: 'shake_no', delayMs: 1750, label: 'Pouty Denial', labelZh: '鼓腮否认' },
      { expression: 'tsun', motion: 'tilt', delayMs: 1950, label: 'Tsundere Glance', labelZh: '傲娇斜睨' },
      { expression: 'shy', motion: 'shy_fidget', delayMs: 2600, label: 'Flustered Blush', labelZh: '害羞破防' },
    ],
  },
  {
    id: 'starry_moment',
    label: 'Starry Discovery',
    labelZh: '星芒奇遇',
    cues: [
      { expression: 'curious', motion: 'look_around', delayMs: 2950, label: 'Curious Scan', labelZh: '好奇张望' },
      { expression: 'starry', motion: 'gasp', delayMs: 1750, label: 'Starstruck Gasp', labelZh: '星芒惊喜' },
      { expression: 'giggle', motion: 'laugh', delayMs: 2250, label: 'Delighted Laugh', labelZh: '开心轻笑' },
    ],
  },
  {
    id: 'calm_interlude',
    label: 'Calm Interlude',
    labelZh: '治愈幕间',
    cues: [
      { expression: 'daydream', motion: 'breeze', delayMs: 2950, label: 'Breeze Daydream', labelZh: '微风放空' },
      { expression: 'sleepy', motion: 'sigh', delayMs: 2650, label: 'Soft Exhale', labelZh: '舒缓轻叹' },
      { expression: 'default', motion: 'nod', delayMs: 1550, label: 'Gentle Return', labelZh: '温和回归' },
    ],
  },
];

export interface ShowreelCallbacks {
  onExpression: (exprId: string) => void;
  onMotion: (motionId: MixelMotionId) => void;
}

export class MixelShowreelDirector {
  private _activeReel: MixelShowreelPreset | null = null;
  private _callbacks: ShowreelCallbacks | null = null;
  private _cueIndex = 0;
  private _cueElapsedMs = 0;

  start(id: MixelShowreelId, callbacks: ShowreelCallbacks): void {
    const reel = MIXEL_SHOWREELS.find((r) => r.id === id);
    if (!reel || reel.cues.length === 0) return;

    this._activeReel = reel;
    this._callbacks = callbacks;
    this._cueIndex = 0;
    this._cueElapsedMs = 0;

    const firstCue = reel.cues[0];
    callbacks.onExpression(firstCue.expression);
    callbacks.onMotion(firstCue.motion);
  }

  stop(): void {
    this._activeReel = null;
    this._callbacks = null;
    this._cueIndex = 0;
    this._cueElapsedMs = 0;
  }

  step(dtMs: number): void {
    if (!this._activeReel || !this._callbacks) return;

    this._cueElapsedMs += Math.max(0, dtMs);

    while (this._activeReel && this._callbacks) {
      const currentCue = this._activeReel.cues[this._cueIndex];
      if (!currentCue) {
        this.stop();
        return;
      }
      if (this._cueElapsedMs < currentCue.delayMs) {
        return;
      }

      this._cueElapsedMs -= currentCue.delayMs;
      this._cueIndex += 1;

      if (this._cueIndex >= this._activeReel.cues.length) {
        this.stop();
        return;
      }

      const nextCue = this._activeReel.cues[this._cueIndex];
      this._callbacks.onExpression(nextCue.expression);
      this._callbacks.onMotion(nextCue.motion);
    }
  }

  get activeId(): MixelShowreelId | null {
    return this._activeReel ? this._activeReel.id : null;
  }

  get cueLabel(): string | null {
    if (!this._activeReel) return null;
    const cue = this._activeReel.cues[this._cueIndex];
    if (!cue) return null;
    return `${cue.label} (${this._cueIndex + 1}/${this._activeReel.cues.length})`;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Autonomous Multi-Act Idle Director (Adapted from idleChoreographer.ts MIT)
// ─────────────────────────────────────────────────────────────────────────────

export type MixelIdleActId =
  | 'greet_talk'
  | 'curious_wink'
  | 'shy_glance'
  | 'happy_bounce'
  | 'breeze_enjoy'
  | 'tsun_hmph'
  | 'curious_look'
  | 'sweet_nod'
  | 'starry_wonder';

interface IdleActEval {
  offsets: Partial<ParamValues>;
  eyeLMul: number;
  eyeRMul: number;
  windAdd: number;
}

interface IdleActSpec {
  id: MixelIdleActId;
  label: string;
  labelZh: string;
  durationSec: number;
  bounceAt?: number;
  bounceStrength?: number;
  evaluate: (t: number, dir: 1 | -1) => IdleActEval;
}

const IDLE_ACTS: IdleActSpec[] = [
  {
    id: 'greet_talk',
    label: 'Warm Greet',
    labelZh: '元气打招呼',
    durationSec: 2.8,
    evaluate(t, dir) {
      const env = bell(t, 0.18, 0.82);
      const syllables = 0.5 + 0.5 * Math.sin(t * Math.PI * 12) * Math.cos(t * Math.PI * 4.2);
      const nod = Math.sin(t * Math.PI * 4) * env;
      return {
        eyeLMul: 1,
        eyeRMul: 1,
        windAdd: 0,
        offsets: {
          ParamAngleX: dir * 6 * Math.sin(t * Math.PI) * env,
          ParamAngleY: -6 * Math.max(0, nod) + 5 * env,
          ParamAngleZ: dir * 7.5 * Math.sin(t * Math.PI * 1.3) * env,
          ParamBodyAngleX: dir * 2.4 * env,
          ParamBodyAngleZ: dir * 2.2 * Math.sin(t * Math.PI) * env,
          ParamBrowLY: 0.34 * env + 0.14 * Math.sin(t * Math.PI * 6) * env,
          ParamBrowRY: 0.34 * env + 0.14 * Math.sin(t * Math.PI * 6) * env,
          ParamMouthOpenY: clamp01(syllables * 0.72 * env),
          ParamMouthForm: 0.28 * env,
          ParamCheek: 0.26 * env,
          ParamEyeBallX: -dir * 0.14 * env,
          ParamEyeBallY: 0.08 * env,
        },
      };
    },
  },
  {
    id: 'curious_wink',
    label: 'Playful Wink',
    labelZh: '歪头 Wink',
    durationSec: 2.65,
    evaluate(t, dir) {
      const env = bell(t, 0.2, 0.8);
      const winkEnv = bell(t, 0.24, 0.72);
      const tilt = Math.sin(t * Math.PI * 1.05);
      return {
        eyeLMul: dir > 0 ? 1 - winkEnv : 1,
        eyeRMul: dir < 0 ? 1 - winkEnv : 1,
        windAdd: 0,
        offsets: {
          ParamAngleZ: dir * 16 * tilt * env,
          ParamAngleX: dir * 8.5 * env,
          ParamAngleY: 3.5 * env,
          ParamBodyAngleZ: dir * 3.8 * env,
          ParamBodyAngleX: dir * 2.2 * env,
          ParamEyeLSmile: dir > 0 ? 0.9 * winkEnv : 0.3 * env,
          ParamEyeRSmile: dir < 0 ? 0.9 * winkEnv : 0.3 * env,
          ParamBrowLY: 0.35 * env,
          ParamBrowRY: 0.35 * env,
          ParamMouthOpenY: 0.44 * winkEnv,
          ParamMouthForm: 0.45 * winkEnv,
          ParamCheek: 0.34 * env,
          ParamEyeBallX: -dir * 0.22 * env,
        },
      };
    },
  },
  {
    id: 'shy_glance',
    label: 'Shy Peek',
    labelZh: '害羞偷看',
    durationSec: 3.1,
    evaluate(t, dir) {
      const env = bell(t, 0.22, 0.82);
      const peek = smoothstep(0.42, 0.62, t) * (1 - smoothstep(0.8, 0.96, t));
      const gazeX = dir * (0.55 * env - 0.85 * peek);
      return {
        eyeLMul: 1 - 0.24 * env,
        eyeRMul: 1 - 0.24 * env,
        windAdd: 0,
        offsets: {
          ParamAngleX: dir * 11 * env,
          ParamAngleY: -9.5 * env,
          ParamAngleZ: -dir * 9.5 * env,
          ParamBodyAngleX: -dir * 2.0 * env,
          ParamBodyAngleZ: -dir * 2.4 * env,
          ParamEyeBallX: gazeX,
          ParamEyeBallY: -0.22 * env + 0.28 * peek,
          ParamBrowLY: 0.38 * env,
          ParamBrowRY: 0.38 * env,
          ParamBrowLAngle: 0.42 * env,
          ParamBrowRAngle: 0.42 * env,
          ParamCheek: 0.72 * env,
        },
      };
    },
  },
  {
    id: 'happy_bounce',
    label: 'Happy Hop',
    labelZh: '元气小跳',
    durationSec: 1.85,
    bounceAt: 0.14,
    bounceStrength: 1.05,
    evaluate(t, dir) {
      const env = bell(t, 0.14, 0.82);
      const hop = Math.sin(t * Math.PI * 3) * (1 - t);
      return {
        eyeLMul: 1,
        eyeRMul: 1,
        windAdd: 0,
        offsets: {
          ParamAngleY: hop * 11 + 4 * env,
          ParamAngleZ: dir * 9 * Math.sin(t * Math.PI * 2) * env,
          ParamAngleX: dir * 5 * Math.sin(t * Math.PI * 2) * env,
          ParamBodyAngleZ: dir * 2.8 * Math.sin(t * Math.PI * 2) * env,
          ParamBodyAngleY: hop * 4.2,
          ParamEyeLSmile: 0.45 * env,
          ParamEyeRSmile: 0.45 * env,
          ParamBrowLY: 0.58 * env,
          ParamBrowRY: 0.58 * env,
          ParamMouthOpenY: 0.58 * env,
          ParamMouthForm: 0.45 * env,
          ParamCheek: 0.32 * env,
          ParamEyeBallY: 0.15 * env,
        },
      };
    },
  },
  {
    id: 'breeze_enjoy',
    label: 'Soft Breeze',
    labelZh: '微风拂发',
    durationSec: 3.2,
    evaluate(t, dir) {
      const env = bell(t, 0.22, 0.78);
      const closeEnv = bell(t, 0.28, 0.68);
      return {
        eyeLMul: 1 - 0.88 * closeEnv,
        eyeRMul: 1 - 0.88 * closeEnv,
        windAdd: 1.45 * env,
        offsets: {
          ParamAngleX: dir * 11 * Math.sin(t * Math.PI) * env,
          ParamAngleY: 6.5 * env,
          ParamAngleZ: -dir * 8 * Math.sin(t * Math.PI * 1.4) * env,
          ParamBodyAngleX: dir * 2.5 * env,
          ParamBodyAngleZ: -dir * 2.2 * env,
          ParamEyeLSmile: 0.34 * closeEnv,
          ParamEyeRSmile: 0.34 * closeEnv,
          ParamBrowLY: 0.22 * env,
          ParamBrowRY: 0.22 * env,
          ParamCheek: 0.22 * env,
        },
      };
    },
  },
  {
    id: 'tsun_hmph',
    label: 'Tsundere Turn',
    labelZh: '傲娇撇头',
    durationSec: 2.95,
    evaluate(t, dir) {
      const env = bell(t, 0.18, 0.82);
      return {
        eyeLMul: 1 - 0.16 * env,
        eyeRMul: 1 - 0.16 * env,
        windAdd: 0,
        offsets: {
          ParamAngleX: -dir * 15 * env,
          ParamAngleY: -3.5 * env,
          ParamAngleZ: -dir * 8.5 * env,
          ParamBodyAngleX: -dir * 2.8 * env,
          ParamBodyAngleZ: -dir * 2.2 * env,
          ParamEyeBallX: dir * 0.62 * env,
          ParamEyeBallY: 0.12 * env,
          ParamBrowLY: -0.78 * env,
          ParamBrowRY: -0.78 * env,
          ParamBrowLAngle: -0.45 * env,
          ParamBrowRAngle: -0.45 * env,
          ParamMouthForm: -0.35 * env,
          ParamCheek: 0.48 * env,
        },
      };
    },
  },
  {
    id: 'curious_look',
    label: 'Curious Glance',
    labelZh: '好奇张望',
    durationSec: 3.15,
    evaluate(t, dir) {
      const env = bell(t, 0.16, 0.84);
      const sweep = Math.sin(t * Math.PI * 2);
      const lift = Math.cos(t * Math.PI * 2);
      return {
        eyeLMul: 1,
        eyeRMul: 1,
        windAdd: 0,
        offsets: {
          ParamAngleX: dir * 14 * sweep * env,
          ParamAngleY: 7.5 * lift * env,
          ParamAngleZ: dir * 7 * sweep * env,
          ParamBodyAngleX: dir * 2.6 * sweep * env,
          ParamBodyAngleZ: dir * 1.8 * sweep * env,
          ParamEyeBallX: dir * 0.68 * sweep * env,
          ParamEyeBallY: 0.42 * lift * env,
          ParamBrowLY: 0.36 * Math.max(0, lift) * env,
          ParamBrowRY: 0.36 * Math.max(0, lift) * env,
          ParamMouthOpenY: 0.24 * bell(t, 0.3, 0.7),
        },
      };
    },
  },
  {
    id: 'sweet_nod',
    label: 'Sweet Nod',
    labelZh: '开心点头',
    durationSec: 2.35,
    evaluate(t, dir) {
      const env = bell(t, 0.16, 0.82);
      const nod = Math.sin(t * Math.PI * 4);
      const eyeDip = 1 - 0.22 * Math.max(0, -nod) * env;
      return {
        eyeLMul: eyeDip,
        eyeRMul: eyeDip,
        windAdd: 0,
        offsets: {
          ParamAngleY: -12 * Math.abs(nod) * env + 5 * env,
          ParamAngleZ: dir * 6.5 * Math.sin(t * Math.PI) * env,
          ParamBodyAngleZ: dir * 2.0 * nod * env,
          ParamEyeLSmile: 0.42 * env,
          ParamEyeRSmile: 0.42 * env,
          ParamBrowLY: 0.32 * env,
          ParamBrowRY: 0.32 * env,
          ParamMouthOpenY: 0.34 * env,
          ParamMouthForm: 0.36 * env,
          ParamCheek: 0.3 * env,
        },
      };
    },
  },
  {
    id: 'starry_wonder',
    label: 'Starry Wonder',
    labelZh: '星芒憧憬',
    durationSec: 2.9,
    evaluate(t, dir) {
      const env = bell(t, 0.2, 0.8);
      return {
        eyeLMul: 1,
        eyeRMul: 1,
        windAdd: 0,
        offsets: {
          ParamAngleX: dir * 8 * Math.sin(t * Math.PI) * env,
          ParamAngleY: 7.5 * env,
          ParamAngleZ: dir * 6 * env,
          ParamBodyAngleY: 2.2 * env,
          ParamEyeBallX: dir * 0.26 * env,
          ParamEyeBallY: 0.36 * env,
          ParamEyeStarry: 0.85 * env,
          ParamEyeLSmile: 0.35 * env,
          ParamEyeRSmile: 0.35 * env,
          ParamBrowLY: 0.52 * env,
          ParamBrowRY: 0.52 * env,
          ParamMouthOpenY: 0.38 * bell(t, 0.28, 0.72),
          ParamMouthForm: 0.4 * env,
          ParamCheek: 0.36 * env,
        },
      };
    },
  },
];

function createShuffledIdleQueue(excludeFirstId: MixelIdleActId | null): IdleActSpec[] {
  const pool = [...IDLE_ACTS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  if (excludeFirstId && pool.length > 1 && pool[0].id === excludeFirstId) {
    const swapIdx = 1 + Math.floor(Math.random() * (pool.length - 1));
    [pool[0], pool[swapIdx]] = [pool[swapIdx], pool[0]];
  }
  return pool;
}

export interface MixelIdleStepResult {
  offsets: Partial<ParamValues>;
  eyeLMul: number;
  eyeRMul: number;
  windAdd: number;
  bouncePulse: number;
  activeActLabel: string | null;
}

export class MixelIdleDirector {
  private _currentAct: IdleActSpec | null = null;
  private _actElapsedSec = 0;
  private _actDir: 1 | -1 = 1;
  private _bounceFired = false;
  private _cooldownSec: number;
  private _queue: IdleActSpec[];
  private _lastActId: MixelIdleActId | null = null;
  private _blendWeight = 0;
  private _lastEval: IdleActEval | null = null;

  constructor() {
    const openers = IDLE_ACTS.filter((a) => a.id === 'greet_talk' || a.id === 'curious_wink');
    const first = openers[Math.floor(Math.random() * openers.length)] ?? IDLE_ACTS[0];
    const rest = createShuffledIdleQueue(first.id).filter((a) => a.id !== first.id);
    this._queue = [first, ...rest];
    this._cooldownSec = 3.2 + Math.random() * 2.2;
  }

  private _nextIntervalSec(): number {
    // 5.5s .. 9.5s autonomous cadence
    return 5.5 + Math.random() * 4.0;
  }

  step(dtSec: number, enabled: boolean, busy: boolean): MixelIdleStepResult {
    const safeDt = Math.max(0, Math.min(0.25, dtSec));
    const canRun = enabled && !busy;

    if (!canRun) {
      if (this._currentAct) {
        this._currentAct = null;
        this._bounceFired = false;
        this._actElapsedSec = 0;
      }
      this._cooldownSec = Math.max(this._cooldownSec, 3.0);
    }

    const desiredBlend = canRun && this._currentAct !== null ? 1 : 0;
    const rate = desiredBlend < this._blendWeight ? 11.0 : 5.5;
    this._blendWeight += (desiredBlend - this._blendWeight) * (1 - Math.exp(-rate * safeDt));

    let bouncePulse = 0;

    if (canRun) {
      if (!this._currentAct) {
        this._cooldownSec -= safeDt;
        if (this._cooldownSec <= 0) {
          if (this._queue.length === 0) {
            this._queue = createShuffledIdleQueue(this._lastActId);
          }
          const next = this._queue.shift()!;
          this._currentAct = next;
          this._actElapsedSec = 0;
          this._actDir = Math.random() > 0.5 ? 1 : -1;
          this._bounceFired = false;
          this._lastActId = next.id;
          this._blendWeight = Math.max(this._blendWeight, 0.05);
        }
      }

      if (this._currentAct) {
        this._actElapsedSec += safeDt;
        const t = this._actElapsedSec / this._currentAct.durationSec;

        if (t >= 1) {
          this._currentAct = null;
          this._bounceFired = false;
          this._actElapsedSec = 0;
          this._lastEval = null;
          this._cooldownSec = this._nextIntervalSec();
        } else {
          if (
            this._currentAct.bounceAt !== undefined &&
            !this._bounceFired &&
            t >= this._currentAct.bounceAt
          ) {
            this._bounceFired = true;
            bouncePulse = this._currentAct.bounceStrength ?? 1.0;
          }
          this._lastEval = this._currentAct.evaluate(t, this._actDir);
        }
      }
    }

    if (this._blendWeight <= 0.004 || !this._lastEval) {
      if (this._blendWeight <= 0.004) {
        this._lastEval = null;
      }
      return {
        offsets: {},
        eyeLMul: 1,
        eyeRMul: 1,
        windAdd: 0,
        bouncePulse,
        activeActLabel: null,
      };
    }

    const w = this._blendWeight;
    const scaledOffsets: Partial<ParamValues> = {};
    for (const [key, val] of Object.entries(this._lastEval.offsets)) {
      if (typeof val === 'number') {
        scaledOffsets[key as ParamId] = val * w;
      }
    }

    return {
      offsets: scaledOffsets,
      eyeLMul: 1 - (1 - this._lastEval.eyeLMul) * w,
      eyeRMul: 1 - (1 - this._lastEval.eyeRMul) * w,
      windAdd: this._lastEval.windAdd * w,
      bouncePulse,
      activeActLabel: this._currentAct ? this._currentAct.label : null,
    };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Studio Lighting Presets
// ─────────────────────────────────────────────────────────────────────────────

export interface MixelLightingPreset {
  label: string;
  labelZh: string;
  light: LightRigState;
}

export const MIXEL_LIGHTING_PRESETS: Record<MixelLightingPresetId, MixelLightingPreset> = {
  atelier: {
    label: 'Atelier Daylight',
    labelZh: '画室柔光',
    light: {
      x: -0.38,
      y: 0.56,
      z: 0.92,
      intensity: 0.8,
      rimIntensity: 0.78,
      color: [1.0, 0.97, 0.92],
      rimColor: [0.84, 0.92, 1.0],
      autoOrbit: false,
      preset: 'studio',
    },
  },
  sunset: {
    label: 'Golden Sunset',
    labelZh: '落日金辉',
    light: {
      x: 0.58,
      y: 0.34,
      z: 0.82,
      intensity: 0.86,
      rimIntensity: 0.96,
      color: [1.0, 0.84, 0.66],
      rimColor: [1.0, 0.44, 0.24],
      autoOrbit: false,
      preset: 'sunset',
    },
  },
  cyber: {
    label: 'Cyber Neon',
    labelZh: '赛博霓虹',
    light: {
      x: -0.52,
      y: 0.48,
      z: 0.88,
      intensity: 0.82,
      rimIntensity: 1.0,
      color: [0.86, 0.96, 1.0],
      rimColor: [0.18, 0.88, 1.0],
      autoOrbit: false,
      preset: 'cyber',
    },
  },
  bloodmoon: {
    label: 'Blood Moon',
    labelZh: '绯月戏剧光',
    light: {
      x: 0.36,
      y: 0.62,
      z: 0.84,
      intensity: 0.74,
      rimIntensity: 0.98,
      color: [0.92, 0.88, 1.0],
      rimColor: [0.98, 0.16, 0.38],
      autoOrbit: false,
      preset: 'bloodmoon',
    },
  },
  pastel: {
    label: 'Pastel Sakura',
    labelZh: '樱粉糖霜',
    light: {
      x: -0.28,
      y: 0.52,
      z: 0.94,
      intensity: 0.84,
      rimIntensity: 0.86,
      color: [1.0, 0.93, 0.97],
      rimColor: [0.98, 0.68, 0.88],
      autoOrbit: false,
      preset: 'studio',
    },
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// 6. Heterochromia Eye Contact Presets
// ─────────────────────────────────────────────────────────────────────────────

export interface MixelEyeContactPreset {
  id: 'original' | 'gold_crimson' | 'cyber_duo' | 'emerald_violet' | 'sakura_sky';
  label: string;
  labelZh: string;
  config: EyeContactsConfig;
}

export const MIXEL_EYE_CONTACT_PRESETS: MixelEyeContactPreset[] = [
  {
    id: 'original',
    label: 'Original',
    labelZh: '原色瞳',
    config: {
      enabled: false,
      leftHueDeg: 0,
      leftSat: 1.0,
      rightHueDeg: 0,
      rightSat: 1.0,
    },
  },
  {
    id: 'gold_crimson',
    label: 'Gold & Crimson',
    labelZh: '金红异瞳',
    config: {
      enabled: true,
      leftHueDeg: -170,
      leftSat: 1.38,
      rightHueDeg: 135,
      rightSat: 1.44,
    },
  },
  {
    id: 'cyber_duo',
    label: 'Cyber Duo',
    labelZh: '赛博双色',
    config: {
      enabled: true,
      leftHueDeg: -30,
      leftSat: 1.35,
      rightHueDeg: 105,
      rightSat: 1.45,
    },
  },
  {
    id: 'emerald_violet',
    label: 'Emerald & Violet',
    labelZh: '翡紫异瞳',
    config: {
      enabled: true,
      leftHueDeg: -70,
      leftSat: 1.32,
      rightHueDeg: 60,
      rightSat: 1.38,
    },
  },
  {
    id: 'sakura_sky',
    label: 'Sakura & Sky',
    labelZh: '樱蓝双眸',
    config: {
      enabled: true,
      leftHueDeg: 120,
      leftSat: 1.25,
      rightHueDeg: -15,
      rightSat: 1.28,
    },
  },
];
