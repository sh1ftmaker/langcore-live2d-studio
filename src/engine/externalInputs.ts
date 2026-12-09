/**
 * External Motion Input Engine — VMC/OSC 1.0, iFacialMocap v1/v2, Web Gamepad API & Local Bridge Client.
 *
 * `decodeOsc` and `MotionDecoder` are adapted from LivLiv (`livliv-vtuber-stage/desktop/src/motionCodec.ts`)
 * under the Apache License, Version 2.0, extended for full ARKit 52 / VBridger studio `ParamValues`.
 */

import type { ActionId, ParamId, ParamValues } from '../types/live2d';

// ---------------------------------------------------------------------------
// Shared Math & Parameter Bounds
// ---------------------------------------------------------------------------

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));
const wrapDeg = (n: number): number => ((((n + 180) % 360) + 360) % 360) - 180;

const PARAM_LIMITS: Partial<Record<ParamId, [number, number]>> = {
  ParamAngleX: [-48, 48],
  ParamAngleY: [-42, 42],
  ParamAngleZ: [-45, 45],
  ParamEyeLOpen: [0, 1.25],
  ParamEyeROpen: [0, 1.25],
  ParamEyeLSmile: [0, 1],
  ParamEyeRSmile: [0, 1],
  ParamEyeBallX: [-1, 1],
  ParamEyeBallY: [-1, 1],
  ParamEyeStarry: [0, 1],
  ParamBrowLY: [-1, 1],
  ParamBrowRY: [-1, 1],
  ParamBrowLAngle: [-1, 1],
  ParamBrowRAngle: [-1, 1],
  ParamBrowLForm: [-1, 1],
  ParamBrowRForm: [-1, 1],
  ParamMouthOpenY: [0, 1],
  ParamMouthForm: [-1, 1],
  ParamMouthFunnel: [0, 1],
  ParamMouthPucker: [0, 1],
  ParamMouthShrug: [0, 1],
  ParamMouthPress: [0, 1],
  ParamMouthSmileAsym: [-1, 1],
  ParamMouthX: [-1, 1],
  ParamCheekPuff: [0, 1],
  ParamCheek: [0, 1],
  ParamBodyAngleX: [-28, 28],
  ParamBodyAngleY: [-20, 20],
  ParamBodyAngleZ: [-24, 24],
  ParamArmL: [-1, 1],
  ParamArmR: [-1, 1],
  ParamBreath: [0, 1],
  ParamCatEarGlow: [0, 1.5],
};

/** Maps LivLiv `/livliv/face/*` and `/livliv/param` shorthand channels to studio `ParamId`s. */
const LIVLIV_CHANNEL_MAP: Record<string, ParamId> = {
  angleX: 'ParamAngleX',
  angleY: 'ParamAngleY',
  angleZ: 'ParamAngleZ',
  bodyX: 'ParamBodyAngleX',
  bodyY: 'ParamBodyAngleY',
  bodyZ: 'ParamBodyAngleZ',
  eyeLOpen: 'ParamEyeLOpen',
  eyeROpen: 'ParamEyeROpen',
  eyeLSmile: 'ParamEyeLSmile',
  eyeRSmile: 'ParamEyeRSmile',
  eyeBallX: 'ParamEyeBallX',
  eyeBallY: 'ParamEyeBallY',
  browLY: 'ParamBrowLY',
  browRY: 'ParamBrowRY',
  mouthOpen: 'ParamMouthOpenY',
  vowel: 'ParamMouthForm',
  smile: 'ParamMouthForm',
  mouthFunnel: 'ParamMouthFunnel',
  mouthPucker: 'ParamMouthPucker',
  cheekPuff: 'ParamCheekPuff',
  mouthShrug: 'ParamMouthShrug',
  mouthPress: 'ParamMouthPress',
  mouthSmileAsym: 'ParamMouthSmileAsym',
  mouthX: 'ParamMouthX',
};

function clampParam(id: ParamId, value: number): number {
  const lim = PARAM_LIMITS[id];
  return lim ? clamp(value, lim[0], lim[1]) : value;
}

function isKnownParamId(key: string): key is ParamId {
  return Object.prototype.hasOwnProperty.call(PARAM_LIMITS, key);
}

// ---------------------------------------------------------------------------
// OSC 1.0 + Nested #bundle Decoder (Adapted from LivLiv, Apache-2.0)
// ---------------------------------------------------------------------------

export class MotionPacketError extends Error {
  constructor(message = 'Invalid tracking packet') {
    super(message);
    this.name = 'MotionPacketError';
  }
}

export type OscArg = string | number | boolean | null;
export type OscMessage = { address: string; types: string; args: OscArg[] };

const invalidPacket = (): never => {
  throw new MotionPacketError('Invalid tracking packet');
};

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

export function decodeOsc(packet: Uint8Array): OscMessage[] {
  if (!packet.length || packet.length > 16384 || packet.length % 4) invalidPacket();
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const result: OscMessage[] = [];
  let count = 0;

  const read = (start: number, end: number, depth: number) => {
    if (depth > 8 || ++count > 512) invalidPacket();
    let p = start;

    const readString = (): string => {
      const from = p;
      while (p < end && packet[p] !== 0 && p - from <= 1024) p++;
      if (p >= end || p - from > 1024) invalidPacket();
      let value: string;
      try {
        value = utf8Decoder.decode(packet.subarray(from, p));
      } catch {
        return invalidPacket();
      }
      const next = (p + 4) & ~3;
      if (next > end) invalidPacket();
      while (p < next) if (packet[p++] !== 0) invalidPacket();
      return value;
    };

    const address = readString();
    if (address === '#bundle') {
      if (p + 8 > end) invalidPacket();
      p += 8; // 64-bit NTP timetag
      while (p < end) {
        if (p + 4 > end) invalidPacket();
        const size = view.getInt32(p);
        p += 4;
        if (size <= 0 || size % 4 || p + size > end) invalidPacket();
        read(p, p + size, depth + 1);
        p += size;
      }
      return;
    }

    if (!address.startsWith('/')) invalidPacket();
    const tag = readString();
    if (!tag.startsWith(',') || tag.length > 65) invalidPacket();

    const args: OscArg[] = [];
    for (const type of tag.slice(1)) {
      if (type === 's') {
        args.push(readString());
      } else if (type === 'i' || type === 'f' || type === 'd') {
        const size = type === 'd' ? 8 : 4;
        if (p + size > end) invalidPacket();
        const value =
          type === 'i'
            ? view.getInt32(p)
            : type === 'f'
              ? view.getFloat32(p)
              : view.getFloat64(p);
        if (!Number.isFinite(value)) invalidPacket();
        args.push(value);
        p += size;
      } else if (type === 'h' || type === 't') {
        if (p + 8 > end) invalidPacket();
        p += 8;
        args.push(null);
      } else if (type === 'b') {
        if (p + 4 > end) invalidPacket();
        const size = view.getInt32(p);
        p += 4;
        if (size < 0 || p + size > end) invalidPacket();
        p = (p + size + 3) & ~3;
        if (p > end) invalidPacket();
        args.push(null);
      } else if (type === 'T' || type === 'F' || type === 'N' || type === 'I') {
        args.push(type === 'T' ? true : type === 'F' ? false : null);
      } else {
        // Unknown argument type discards only this message, not other bundle elements.
        return;
      }
    }

    if (p !== end) invalidPacket();
    result.push({ address, types: tag.slice(1), args });
  };

  read(0, packet.length, 0);
  return result;
}

// ---------------------------------------------------------------------------
// Minimal OSC 1.0 Encoder (Used by Built-in Live Protocol Demo Simulator)
// ---------------------------------------------------------------------------

type EncodableOscArg =
  | { type: 's'; value: string }
  | { type: 'f'; value: number }
  | { type: 'i'; value: number };

function encodeOscString(str: string): Uint8Array {
  const raw = utf8Encoder.encode(str);
  const paddedLen = (raw.length + 4) & ~3;
  const out = new Uint8Array(paddedLen);
  out.set(raw, 0);
  return out;
}

export function encodeOscMessage(address: string, args: EncodableOscArg[]): Uint8Array {
  const addrBuf = encodeOscString(address);
  const tagBuf = encodeOscString(',' + args.map((a) => a.type).join(''));
  const argBufs: Uint8Array[] = [];
  let total = addrBuf.length + tagBuf.length;

  for (const arg of args) {
    if (arg.type === 's') {
      const b = encodeOscString(arg.value);
      argBufs.push(b);
      total += b.length;
    } else {
      const b = new Uint8Array(4);
      const dv = new DataView(b.buffer);
      if (arg.type === 'i') dv.setInt32(0, arg.value | 0, false);
      else dv.setFloat32(0, arg.value, false);
      argBufs.push(b);
      total += 4;
    }
  }

  const out = new Uint8Array(total);
  let offset = 0;
  out.set(addrBuf, offset);
  offset += addrBuf.length;
  out.set(tagBuf, offset);
  offset += tagBuf.length;
  for (const b of argBufs) {
    out.set(b, offset);
    offset += b.length;
  }
  return out;
}

export function encodeOscBundle(messages: Uint8Array[]): Uint8Array {
  const header = encodeOscString('#bundle');
  let total = header.length + 8;
  for (const m of messages) total += 4 + m.length;

  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set(header, 0);
  // NTP immediate timetag = 1
  dv.setUint32(header.length, 0, false);
  dv.setUint32(header.length + 4, 1, false);

  let offset = header.length + 8;
  for (const m of messages) {
    dv.setInt32(offset, m.length, false);
    offset += 4;
    out.set(m, offset);
    offset += m.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Quaternion & Blendshape Tables
// ---------------------------------------------------------------------------

type Quaternion = [number, number, number, number];
const QUAT_IDENTITY: Quaternion = [0, 0, 0, 1];

const quatMultiply = (a: Quaternion, b: Quaternion): Quaternion => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

const quatInverse = (q: Quaternion): Quaternion => [-q[0], -q[1], -q[2], q[3]];

function quatFromEulerXYZDeg(pitchDeg: number, yawDeg: number, rollDeg: number): Quaternion {
  const hp = (pitchDeg * Math.PI) / 360;
  const hy = (yawDeg * Math.PI) / 360;
  const hr = (rollDeg * Math.PI) / 360;
  const qx: Quaternion = [Math.sin(hp), 0, 0, Math.cos(hp)];
  const qy: Quaternion = [0, Math.sin(hy), 0, Math.cos(hy)];
  const qz: Quaternion = [0, 0, Math.sin(hr), Math.cos(hr)];
  return quatMultiply(quatMultiply(qx, qy), qz);
}

function quatToAnglesDeg([x, y, z, w]: Quaternion): { yaw: number; pitch: number; roll: number } {
  // XYZ Euler from a unit Unity quaternion; VMC supplies local bone rotation.
  const r11 = 1 - 2 * (y * y + z * z);
  const r12 = 2 * (x * y - z * w);
  const r13 = 2 * (x * z + y * w);
  const r23 = 2 * (y * z - x * w);
  const r33 = 1 - 2 * (x * x + y * y);
  const yaw = Math.asin(clamp(r13, -1, 1));
  const pitch =
    Math.abs(r13) < 0.999999
      ? Math.atan2(-r23, r33)
      : Math.atan2(2 * (x * y + z * w), 1 - 2 * (x * x + z * z));
  const roll = Math.abs(r13) < 0.999999 ? Math.atan2(-r12, r11) : 0;
  return {
    yaw: (yaw * 180) / Math.PI,
    pitch: (pitch * 180) / Math.PI,
    roll: (roll * 180) / Math.PI,
  };
}

const normalizeBlendName = (s: string): string =>
  s
    .replace(/_l$/i, 'Left')
    .replace(/_r$/i, 'Right')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();

/** Full VRM + ARKit 52 blendshape whitelist. */
const SUPPORTED_BLENDS = new Set<string>([
  // VRM / Standard Blink & Eyes
  'blink',
  'blinkleft',
  'blinkright',
  'eyeblinkleft',
  'eyeblinkright',
  'eyewideleft',
  'eyewideright',
  'eyesquintleft',
  'eyesquintright',
  'eyelookinleft',
  'eyelookinright',
  'eyelookoutleft',
  'eyelookoutright',
  'eyelookupleft',
  'eyelookupright',
  'eyelookdownleft',
  'eyelookdownright',
  // Brows
  'browinnerup',
  'browouterupleft',
  'browouterupright',
  'browdownleft',
  'browdownright',
  // Jaw & Vowels
  'jawopen',
  'jawforward',
  'jawleft',
  'jawright',
  'mouthopen',
  'mouthclose',
  'a',
  'i',
  'u',
  'e',
  'o',
  'aa',
  'ih',
  'ou',
  'ee',
  'oh',
  // Expressive Mouth & VBridger ARKit 52
  'mouthfunnel',
  'mouthpucker',
  'mouthleft',
  'mouthright',
  'joy',
  'happy',
  'smile',
  'mouthsmileleft',
  'mouthsmileright',
  'mouthfrownleft',
  'mouthfrownright',
  'mouthdimpleleft',
  'mouthdimpleright',
  'mouthstretchleft',
  'mouthstretchright',
  'mouthrolllower',
  'mouthrollupper',
  'mouthshruglower',
  'mouthshrugupper',
  'mouthpressleft',
  'mouthpressright',
  'mouthlowerdownleft',
  'mouthlowerdownright',
  'mouthupperupleft',
  'mouthupperupright',
  // Cheeks & Nose
  'cheekpuff',
  'cheeksquintleft',
  'cheeksquintright',
  'nosesneerleft',
  'nosesneerright',
  'tongueout',
]);

const SUPPORTED_BONES = new Set(['Root', 'Hips', 'Head', 'Neck', 'Spine', 'Chest', 'UpperChest']);
const TORSO_CHAIN = ['Root', 'Hips', 'Spine', 'Chest', 'UpperChest'];
const HEAD_CHAIN = ['Neck', 'Head'];

// ---------------------------------------------------------------------------
// MotionDecoder (VMC/OSC 1.0 + iFacialMocap v1/v2 → Partial<ParamValues>)
// ---------------------------------------------------------------------------

export class MotionDecoder {
  private blends = new Map<string, number>();
  private bones = new Map<string, Quaternion>();
  private rest = new Map<string, Quaternion>();
  private phoneZero: [number, number, number] | null = null;
  private lastPhoneHead: [number, number, number] | null = null;
  private params: Partial<ParamValues> = {};

  available = true;

  get pose(): Partial<ParamValues> {
    return { ...this.params };
  }

  /** Zeroes current head/torso pose to neutral center. */
  calibrate(): void {
    if (this.bones.size > 0) {
      this.rest.clear();
      for (const [name, q] of this.bones.entries()) {
        this.rest.set(name, [...q] as Quaternion);
      }
      this.updateBoneParams();
    }
    if (this.lastPhoneHead) {
      this.phoneZero = [...this.lastPhoneHead] as [number, number, number];
      this.params.ParamAngleX = 0;
      this.params.ParamAngleY = 0;
      this.params.ParamAngleZ = 0;
      if (this.bones.size === 0) {
        this.params.ParamBodyAngleX = 0;
        this.params.ParamBodyAngleZ = 0;
      }
    }
  }

  /** Clears all cached bones, blendshapes, calibration offsets, and output params. */
  reset(): void {
    this.blends.clear();
    this.bones.clear();
    this.rest.clear();
    this.phoneZero = null;
    this.lastPhoneHead = null;
    this.params = {};
    this.available = true;
  }

  private setParam(id: ParamId, value: number): void {
    this.params[id] = clampParam(id, value);
  }

  private blend(key: string, value: number): boolean {
    const norm = normalizeBlendName(key);
    if (!SUPPORTED_BLENDS.has(norm)) return false;
    this.blends.set(norm, clamp(value, 0, 1));
    return true;
  }

  private applyFaceParams(): void {
    const b = this.blends;
    const has = (...keys: string[]) => keys.some((k) => b.has(k));
    const maxOf = (...keys: string[]) => Math.max(0, ...keys.map((k) => b.get(k) ?? 0));

    // Eyes open / blink / wide
    if (has('blink', 'blinkleft', 'eyeblinkleft', 'eyewideleft')) {
      const blinkL = maxOf('blink', 'blinkleft', 'eyeblinkleft');
      const wideL = maxOf('eyewideleft');
      this.setParam('ParamEyeLOpen', 1 - blinkL + wideL * 0.25);
    }
    if (has('blink', 'blinkright', 'eyeblinkright', 'eyewideright')) {
      const blinkR = maxOf('blink', 'blinkright', 'eyeblinkright');
      const wideR = maxOf('eyewideright');
      this.setParam('ParamEyeROpen', 1 - blinkR + wideR * 0.25);
    }

    // Eye smile (squint + smile)
    if (has('eyesquintleft', 'mouthsmileleft', 'cheeksquintleft', 'joy', 'happy', 'smile')) {
      const squintL = maxOf('eyesquintleft', 'cheeksquintleft');
      const smileL = maxOf('mouthsmileleft', 'joy', 'happy', 'smile');
      this.setParam('ParamEyeLSmile', Math.max(squintL * 0.85, smileL * 0.65));
    }
    if (has('eyesquintright', 'mouthsmileright', 'cheeksquintright', 'joy', 'happy', 'smile')) {
      const squintR = maxOf('eyesquintright', 'cheeksquintright');
      const smileR = maxOf('mouthsmileright', 'joy', 'happy', 'smile');
      this.setParam('ParamEyeRSmile', Math.max(squintR * 0.85, smileR * 0.65));
    }

    // Gaze
    if (has('eyelookinleft', 'eyelookinright', 'eyelookoutleft', 'eyelookoutright')) {
      const gx =
        ((maxOf('eyelookinleft') +
          maxOf('eyelookoutright') -
          maxOf('eyelookoutleft') -
          maxOf('eyelookinright')) /
          2) *
        2.2;
      this.setParam('ParamEyeBallX', gx);
    }
    if (has('eyelookupleft', 'eyelookupright', 'eyelookdownleft', 'eyelookdownright')) {
      const gy =
        ((maxOf('eyelookupleft') +
          maxOf('eyelookupright') -
          maxOf('eyelookdownleft') -
          maxOf('eyelookdownright')) /
          2) *
        2.2;
      this.setParam('ParamEyeBallY', gy);
    }

    // Brows
    for (const side of ['left', 'right'] as const) {
      if (has('browinnerup', 'browouterup' + side, 'browdown' + side)) {
        const inner = maxOf('browinnerup');
        const outer = maxOf('browouterup' + side);
        const down = maxOf('browdown' + side);
        const yId: ParamId = side === 'left' ? 'ParamBrowLY' : 'ParamBrowRY';
        const angId: ParamId = side === 'left' ? 'ParamBrowLAngle' : 'ParamBrowRAngle';
        const formId: ParamId = side === 'left' ? 'ParamBrowLForm' : 'ParamBrowRForm';
        this.setParam(yId, inner * 0.6 + outer * 0.45 - down * 0.85);
        this.setParam(angId, inner * 0.55 - down * 0.7);
        this.setParam(formId, outer * 0.6 - down * 0.5);
      }
    }

    // Mouth Open & Vowels
    if (
      has(
        'jawopen',
        'mouthopen',
        'mouthclose',
        'a',
        'i',
        'u',
        'e',
        'o',
        'aa',
        'ih',
        'ou',
        'ee',
        'oh',
      )
    ) {
      const jaw = Math.max(0, maxOf('jawopen') - maxOf('mouthclose') * 0.55);
      const open = Math.max(
        jaw,
        maxOf('mouthopen', 'a', 'aa'),
        maxOf('o', 'oh') * 0.85,
        maxOf('e', 'ee') * 0.72,
        maxOf('i', 'ih') * 0.52,
        maxOf('u', 'ou') * 0.45,
      );
      this.setParam('ParamMouthOpenY', open);
    }

    // Mouth Funnel & Pucker
    if (has('mouthfunnel', 'o', 'oh')) {
      this.setParam('ParamMouthFunnel', maxOf('mouthfunnel', 'o', 'oh'));
    }
    if (has('mouthpucker', 'u', 'ou')) {
      this.setParam('ParamMouthPucker', maxOf('mouthpucker', 'u', 'ou'));
    }

    // Mouth Form (Smile vs Frown + Vowel Width) & Corner Asymmetry
    if (
      has(
        'joy',
        'happy',
        'smile',
        'mouthsmileleft',
        'mouthsmileright',
        'mouthfrownleft',
        'mouthfrownright',
        'mouthstretchleft',
        'mouthstretchright',
        'i',
        'e',
        'ih',
        'ee',
        'u',
        'o',
        'ou',
        'oh',
        'mouthfunnel',
        'mouthpucker',
      )
    ) {
      const smileL = maxOf('mouthsmileleft', 'joy', 'happy', 'smile');
      const smileR = maxOf('mouthsmileright', 'joy', 'happy', 'smile');
      const smileAvg = (smileL + smileR) * 0.5;
      const frownAvg = (maxOf('mouthfrownleft') + maxOf('mouthfrownright')) * 0.5;
      const wide = maxOf('i', 'e', 'ih', 'ee', 'mouthstretchleft', 'mouthstretchright');
      const round = maxOf('u', 'o', 'ou', 'oh', 'mouthfunnel', 'mouthpucker');
      const form = smileAvg * 1.05 + wide * 0.45 - frownAvg * 0.9 - round * 0.45;
      this.setParam('ParamMouthForm', form);

      if (has('mouthsmileleft', 'mouthsmileright')) {
        this.setParam('ParamMouthSmileAsym', smileL - smileR);
      }
    }

    // Cheek Puff
    if (has('cheekpuff')) {
      this.setParam('ParamCheekPuff', maxOf('cheekpuff'));
    }

    // Lip Shrug / Upper Lip Lift
    if (has('mouthshrugupper', 'mouthshruglower', 'mouthupperupleft', 'mouthupperupright')) {
      const upperUp = (maxOf('mouthupperupleft') + maxOf('mouthupperupright')) * 0.5;
      const shrug = Math.max(maxOf('mouthshrugupper'), maxOf('mouthshruglower') * 0.7, upperUp);
      this.setParam('ParamMouthShrug', shrug);
    }

    // Lip Press
    if (has('mouthpressleft', 'mouthpressright', 'mouthrollupper', 'mouthrolllower')) {
      const press = (maxOf('mouthpressleft') + maxOf('mouthpressright')) * 0.5;
      const roll = (maxOf('mouthrollupper') + maxOf('mouthrolllower')) * 0.5;
      this.setParam('ParamMouthPress', Math.max(press, roll));
    }

    // Horizontal Mouth Shift
    if (has('mouthleft', 'mouthright', 'jawleft', 'jawright')) {
      const shift =
        maxOf('mouthright') -
        maxOf('mouthleft') +
        (maxOf('jawright') - maxOf('jawleft')) * 0.5;
      this.setParam('ParamMouthX', shift);
    }
  }

  private updateBoneParams(): void {
    const chain = (names: string[], values: Map<string, Quaternion>): Quaternion =>
      names.reduce((q, key) => quatMultiply(q, values.get(key) ?? QUAT_IDENTITY), QUAT_IDENTITY);

    const bodyRest = chain(TORSO_CHAIN, this.rest);

    if (this.bones.has('Head') || this.bones.has('Neck')) {
      // Original bone rest rotations are part of the chain; deltas cannot be multiplied independently.
      const headDelta = quatMultiply(
        chain(HEAD_CHAIN, this.bones),
        quatInverse(chain(HEAD_CHAIN, this.rest)),
      );
      const head = quatToAnglesDeg(
        quatMultiply(quatMultiply(bodyRest, headDelta), quatInverse(bodyRest)),
      );
      this.setParam('ParamAngleX', head.yaw);
      this.setParam('ParamAngleY', -head.pitch);
      this.setParam('ParamAngleZ', -head.roll);
    }

    if (TORSO_CHAIN.some((key) => this.bones.has(key))) {
      const body = quatToAnglesDeg(
        quatMultiply(chain(TORSO_CHAIN, this.bones), quatInverse(bodyRest)),
      );
      this.setParam('ParamBodyAngleX', body.yaw);
      this.setParam('ParamBodyAngleZ', -body.roll);
    }
  }

  private bone(name: string, raw: Quaternion): boolean {
    if (!SUPPORTED_BONES.has(name)) return false;
    const length = Math.hypot(raw[0], raw[1], raw[2], raw[3]);
    if (!Number.isFinite(length) || length < 0.1 || length > 10) return false;
    const q: Quaternion = [raw[0] / length, raw[1] / length, raw[2] / length, raw[3] / length];
    if (!this.rest.has(name)) this.rest.set(name, q);
    this.bones.set(name, q);
    this.updateBoneParams();
    return true;
  }

  /** Decodes a VMC/OSC 1.0 packet (including nested `#bundle`s) and updates `pose`. */
  osc(packet: Uint8Array): boolean {
    let changed = false;
    let faceChanged = false;
    const explicit: Partial<ParamValues> = {};

    for (const m of decodeOsc(packet)) {
      const a = m.args;
      if (
        m.address === '/VMC/Ext/Blend/Val' &&
        m.types.startsWith('sf') &&
        typeof a[0] === 'string' &&
        typeof a[1] === 'number'
      ) {
        const applied = this.blend(a[0], a[1]);
        changed = applied || changed;
        faceChanged = applied || faceChanged;
      } else if (
        m.address === '/VMC/Ext/Bone/Pos' &&
        m.types.startsWith('sfffffff') &&
        typeof a[0] === 'string'
      ) {
        const applied = this.bone(a[0], [
          a[4] as number,
          a[5] as number,
          a[6] as number,
          a[7] as number,
        ]);
        changed = applied || changed;
      } else if (m.address === '/VMC/Ext/Root/Pos' && m.types.startsWith('sfffffff')) {
        const applied = this.bone('Root', [
          a[4] as number,
          a[5] as number,
          a[6] as number,
          a[7] as number,
        ]);
        changed = applied || changed;
      } else if (
        m.address === '/VMC/Ext/OK' &&
        m.types.startsWith('i') &&
        (a[0] === 0 || a[0] === 1)
      ) {
        this.available = a[0] === 1 && (m.types.length < 4 || m.types[3] !== 'i' || a[3] === 1);
        changed = true;
      } else {
        const rawKey = m.address.startsWith('/livliv/face/')
          ? m.address.slice('/livliv/face/'.length)
          : m.address === '/livliv/param' && typeof a[0] === 'string'
            ? a[0]
            : '';
        const value =
          m.address === '/livliv/param' && m.types.startsWith('sf')
            ? a[1]
            : m.types.startsWith('f')
              ? a[0]
              : undefined;

        if (rawKey && typeof value === 'number') {
          const targetId: ParamId | undefined = isKnownParamId(rawKey)
            ? rawKey
            : LIVLIV_CHANNEL_MAP[rawKey];
          if (targetId) {
            explicit[targetId] = clampParam(targetId, value);
            changed = true;
          }
        }
      }
    }

    if (faceChanged) this.applyFaceParams();
    Object.assign(this.params, explicit);
    return changed;
  }

  /** Decodes an iFacialMocap v1/v2 UDP text datagram (`Uint8Array` or `string`) and updates `pose`. */
  ifacial(packet: Uint8Array | string): boolean {
    let value: string;
    if (typeof packet === 'string') {
      if (!packet.length || packet.length > 16384) invalidPacket();
      value = packet;
    } else {
      if (!packet.length || packet.length > 16384) invalidPacket();
      try {
        value = utf8Decoder.decode(packet);
      } catch {
        return invalidPacket();
      }
    }

    const parts = value.split('|');
    if (parts.length > 128) invalidPacket();

    let headValues: number[] | null = null;
    const decodedBlends: [string, number][] = [];

    for (const part of parts) {
      if (!part) continue;
      const head = part.match(/^=?head#(.*)$/i);
      if (head) {
        const fields = head[1].split(',');
        const values = fields.map(Number);
        if (
          fields.length !== 6 ||
          fields.some((v) => !v.trim()) ||
          values.some((n) => !Number.isFinite(n) || Math.abs(n) > 1e6)
        ) {
          invalidPacket();
        }
        if (headValues) invalidPacket();
        headValues = values;
      } else {
        const pair = part.match(/^([a-zA-Z_]+)(?:&|-)(.*)$/);
        if (pair && SUPPORTED_BLENDS.has(normalizeBlendName(pair[1]))) {
          const raw = pair[2].trim();
          const n = Number(raw);
          if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(n)) {
            invalidPacket();
          }
          decodedBlends.push([pair[1], n / 100]);
        }
      }
    }

    // Validate the complete datagram before replacing any previous tracking values.
    let changed = false;
    let faceChanged = false;
    for (const [name, weight] of decodedBlends) {
      const applied = this.blend(name, weight);
      changed = applied || changed;
      faceChanged = applied || faceChanged;
    }

    if (headValues) {
      this.lastPhoneHead = [headValues[0], headValues[1], headValues[2]];
      this.phoneZero ??= [...this.lastPhoneHead];
      const yaw = wrapDeg(headValues[1] - this.phoneZero[1]);
      const pitch = -wrapDeg(headValues[0] - this.phoneZero[0]);
      const roll = -wrapDeg(headValues[2] - this.phoneZero[2]);
      this.setParam('ParamAngleX', yaw);
      this.setParam('ParamAngleY', pitch);
      this.setParam('ParamAngleZ', roll);
      if (this.bones.size === 0) {
        this.setParam('ParamBodyAngleX', yaw * 0.28);
        this.setParam('ParamBodyAngleZ', roll * 0.24);
      }
      changed = true;
    }

    if (faceChanged) this.applyFaceParams();
    return changed;
  }
}

// ---------------------------------------------------------------------------
// Native Browser Gamepad Tracker (Zero Backend, Works on GitHub Pages)
// ---------------------------------------------------------------------------

export interface GamepadTrackerOptions {
  deadzone?: number;
  smoothingRate?: number;
  onAction?: (action: ActionId) => void;
}

export interface GamepadStepResult {
  connected: boolean;
  name: string;
  params: Partial<ParamValues>;
  triggeredAction: ActionId | null;
}

function applyRadialDeadzone(x: number, y: number, deadzone: number): [number, number] {
  const mag = Math.hypot(x, y);
  if (mag <= deadzone || mag === 0) return [0, 0];
  const scaled = clamp((mag - deadzone) / (1 - deadzone), 0, 1);
  return [(x / mag) * scaled, (y / mag) * scaled];
}

const GAMEPAD_NEUTRAL: Record<
  | 'ParamAngleX'
  | 'ParamAngleY'
  | 'ParamAngleZ'
  | 'ParamBodyAngleX'
  | 'ParamBodyAngleZ'
  | 'ParamEyeBallX'
  | 'ParamEyeBallY'
  | 'ParamEyeLOpen'
  | 'ParamEyeROpen'
  | 'ParamEyeLSmile'
  | 'ParamEyeRSmile'
  | 'ParamMouthOpenY'
  | 'ParamMouthForm',
  number
> = {
  ParamAngleX: 0,
  ParamAngleY: 0,
  ParamAngleZ: 0,
  ParamBodyAngleX: 0,
  ParamBodyAngleZ: 0,
  ParamEyeBallX: 0,
  ParamEyeBallY: 0,
  ParamEyeLOpen: 1,
  ParamEyeROpen: 1,
  ParamEyeLSmile: 0,
  ParamEyeRSmile: 0,
  ParamMouthOpenY: 0,
  ParamMouthForm: 0.18,
};

type GamepadParamKey = keyof typeof GAMEPAD_NEUTRAL;

/** Edge-triggered button index → one-shot studio action mapping (Standard Gamepad layout). */
const BUTTON_ACTION_MAP: Array<[number, ActionId]> = [
  [0, 'nod'], // A / Cross
  [1, 'shake'], // B / Circle
  [2, 'tilt'], // X / Square
  [3, 'hop'], // Y / Triangle
  [8, 'shy'], // Back / Select / Share
  [12, 'hop'], // D-Pad Up
  [13, 'shy'], // D-Pad Down
  [14, 'tilt'], // D-Pad Left
  [15, 'shake'], // D-Pad Right
];

export class GamepadTracker {
  private deadzone: number;
  private smoothingRate: number;
  private onAction?: (action: ActionId) => void;

  private zeroAxes: [number, number, number, number] = [0, 0, 0, 0];
  private lastRawAxes: [number, number, number, number] = [0, 0, 0, 0];
  private prevButtons: boolean[] = [];
  private smoothed: Record<GamepadParamKey, number> = { ...GAMEPAD_NEUTRAL };

  constructor(options: GamepadTrackerOptions = {}) {
    this.deadzone = clamp(options.deadzone ?? 0.12, 0.01, 0.5);
    this.smoothingRate = Math.max(1, options.smoothingRate ?? 14);
    this.onAction = options.onAction;
  }

  setDeadzone(deadzone: number): void {
    this.deadzone = clamp(deadzone, 0.01, 0.5);
  }

  setOnAction(callback?: (action: ActionId) => void): void {
    this.onAction = callback;
  }

  /** Captures current stick resting values as neutral zero (cancels controller drift). */
  calibrate(): void {
    this.zeroAxes = [...this.lastRawAxes] as [number, number, number, number];
  }

  /** Resets calibration offsets, edge state, and smoothed outputs. */
  reset(): void {
    this.zeroAxes = [0, 0, 0, 0];
    this.lastRawAxes = [0, 0, 0, 0];
    this.prevButtons = [];
    this.smoothed = { ...GAMEPAD_NEUTRAL };
  }

  private pickActiveGamepad(): Gamepad | null {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
      return null;
    }
    const pads = navigator.getGamepads();
    for (let i = 0; i < pads.length; i++) {
      const gp = pads[i];
      if (gp && gp.connected) return gp;
    }
    return null;
  }

  step(dt: number): GamepadStepResult {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 1 / 60, 0.001, 0.1);
    const alpha = 1 - Math.exp(-this.smoothingRate * safeDt);
    const pad = this.pickActiveGamepad();

    if (!pad) {
      // Gracefully recenter toward neutral on disconnect.
      this.prevButtons = [];
      for (const key of Object.keys(GAMEPAD_NEUTRAL) as GamepadParamKey[]) {
        this.smoothed[key] += (GAMEPAD_NEUTRAL[key] - this.smoothed[key]) * alpha;
      }
      return {
        connected: false,
        name: '',
        params: { ...this.smoothed },
        triggeredAction: null,
      };
    }

    const rawLx = pad.axes[0] ?? 0;
    const rawLy = pad.axes[1] ?? 0;
    const rawRx = pad.axes[2] ?? 0;
    const rawRy = pad.axes[3] ?? 0;
    this.lastRawAxes = [rawLx, rawLy, rawRx, rawRy];

    const [lx, ly] = applyRadialDeadzone(
      clamp(rawLx - this.zeroAxes[0], -1, 1),
      clamp(rawLy - this.zeroAxes[1], -1, 1),
      this.deadzone,
    );
    const [rx, ry] = applyRadialDeadzone(
      clamp(rawRx - this.zeroAxes[2], -1, 1),
      clamp(rawRy - this.zeroAxes[3], -1, 1),
      this.deadzone,
    );

    const btnVal = (idx: number): number => {
      const b = pad.buttons[idx];
      if (!b) return 0;
      return typeof b.value === 'number' ? clamp(b.value, 0, 1) : b.pressed ? 1 : 0;
    };
    const btnPressed = (idx: number): boolean => {
      const b = pad.buttons[idx];
      return Boolean(b && (b.pressed || b.value > 0.5));
    };

    const l2 = btnVal(6);
    const r2 = btnVal(7);
    const lb = btnPressed(4);
    const rb = btnPressed(5);

    const target: Record<GamepadParamKey, number> = {
      ParamAngleX: lx * 45,
      ParamAngleY: -ly * 38,
      ParamAngleZ: rx * 38,
      ParamBodyAngleX: rx * 22,
      ParamBodyAngleZ: rx * 12,
      ParamEyeBallX: rx,
      ParamEyeBallY: -ry,
      ParamEyeLOpen: lb ? 0 : 1,
      ParamEyeROpen: rb ? 0 : 1,
      ParamEyeLSmile: lb ? 0.92 : clamp(r2 * 0.65, 0, 1),
      ParamEyeRSmile: rb ? 0.92 : clamp(r2 * 0.65, 0, 1),
      ParamMouthOpenY: l2,
      ParamMouthForm: 0.18 + r2 * 0.82,
    };

    for (const key of Object.keys(target) as GamepadParamKey[]) {
      // Slightly snappier response for blinks/mouth, smooth glide for head/body.
      const kAlpha =
        key === 'ParamEyeLOpen' || key === 'ParamEyeROpen' || key === 'ParamMouthOpenY'
          ? 1 - Math.exp(-24 * safeDt)
          : alpha;
      this.smoothed[key] += (target[key] - this.smoothed[key]) * kAlpha;
    }

    // Edge-triggered one-shot actions
    let triggeredAction: ActionId | null = null;
    for (const [idx, action] of BUTTON_ACTION_MAP) {
      const curr = btnPressed(idx);
      const prev = this.prevButtons[idx] ?? false;
      if (curr && !prev && !triggeredAction) {
        triggeredAction = action;
      }
    }
    this.prevButtons = pad.buttons.map((b) => Boolean(b && (b.pressed || b.value > 0.5)));

    if (triggeredAction) {
      this.onAction?.(triggeredAction);
    }

    return {
      connected: true,
      name: pad.id || 'Gamepad',
      params: { ...this.smoothed },
      triggeredAction,
    };
  }
}

// ---------------------------------------------------------------------------
// External Bridge Client (WebSocket Bridge + Built-in Live Protocol Simulator)
// ---------------------------------------------------------------------------

export type ExternalBridgeProtocol = 'vmc' | 'ifacial' | 'sim' | null;

export interface ExternalBridgeStatus {
  connected: boolean;
  simulating: boolean;
  protocol: ExternalBridgeProtocol;
  packets: number;
  fps: number;
  lastError?: string;
}

export interface ExternalBridgeStepResult {
  active: boolean;
  params: Partial<ParamValues>;
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export class ExternalBridgeClient {
  private decoder = new MotionDecoder();
  private ws: WebSocket | null = null;
  private connected = false;
  private simulating = false;
  private simMode: 'vmc' | 'ifacial' = 'vmc';
  private simTime = 0;
  private simAccum = 0;
  private simPrimed = false;

  private liveProtocol: 'vmc' | 'ifacial' | null = null;
  private packets = 0;
  private packetTimestamps: number[] = [];
  private fps = 0;
  private lastError: string | undefined;

  private directParams: Partial<ParamValues> = {};
  private directHeadOffset: [number, number, number] = [0, 0, 0];
  private lastDirectHead: [number, number, number] = [0, 0, 0];
  private smoothedParams: Partial<ParamValues> = {};
  private hasPose = false;

  /** Connects to the local tracking WebSocket bridge (`ws://127.0.0.1:8765` by default). */
  connect(url = 'ws://127.0.0.1:8765'): void {
    this.stopSimulator();
    this.disconnect();
    this.lastError = undefined;

    if (typeof WebSocket === 'undefined') {
      this.lastError = 'WebSocket is not available in this environment';
      return;
    }

    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Failed to open WebSocket';
      return;
    }

    socket.binaryType = 'arraybuffer';
    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.connected = true;
      this.lastError = undefined;
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      this.handleMessage(event.data);
    };

    socket.onerror = () => {
      if (this.ws !== socket) return;
      this.lastError = `Cannot reach bridge at ${url}`;
    };

    socket.onclose = (ev) => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.connected = false;
      if (!ev.wasClean && !this.lastError) {
        this.lastError = `Bridge disconnected (code ${ev.code})`;
      }
    };
  }

  /** Closes any active WebSocket bridge connection. */
  disconnect(): void {
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close();
      } catch {
        // Ignore already-closed socket errors
      }
    }
    this.connected = false;
    this.liveProtocol = null;
    this.directParams = {};
    this.hasPose = this.simulating;
  }

  /**
   * Starts the Built-in Live Protocol Demo Simulator.
   * Synthesizes genuine binary OSC `#bundle` packets (`'vmc'`) or iFacialMocap UDP text
   * datagrams (`'ifacial'`) and feeds them through `MotionDecoder` in real time.
   */
  startSimulator(protocol: 'vmc' | 'ifacial' = 'vmc'): void {
    this.disconnect();
    this.decoder.reset();
    this.directParams = {};
    this.smoothedParams = {};
    this.simMode = protocol;
    this.simulating = true;
    this.simTime = 0;
    this.simAccum = 0;
    this.simPrimed = false;
    this.packets = 0;
    this.packetTimestamps = [];
    this.fps = 0;
    this.lastError = undefined;
    this.hasPose = false;

    // Prime rest pose immediately at neutral (0, 0, 0) so calibration starts centered.
    this.emitSimulatedPacket(0, true);
    this.simPrimed = true;
  }

  /** Stops the Live Protocol Demo Simulator. */
  stopSimulator(): void {
    if (!this.simulating) return;
    this.simulating = false;
    this.simPrimed = false;
    this.hasPose = false;
    this.packetTimestamps = [];
    this.fps = 0;
    this.decoder.reset();
  }

  /** Zeroes current head/torso pose in the decoder. */
  calibrate(): void {
    this.decoder.calibrate();
    this.directHeadOffset = [...this.lastDirectHead] as [number, number, number];
  }

  getStatus(): ExternalBridgeStatus {
    const now = performance.now();
    this.pruneTimestamps(now);
    return {
      connected: this.connected,
      simulating: this.simulating,
      protocol: this.simulating ? 'sim' : this.liveProtocol,
      packets: this.packets,
      fps: this.fps,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  step(dt: number): ExternalBridgeStepResult {
    const safeDt = clamp(Number.isFinite(dt) ? dt : 1 / 60, 0.001, 0.1);

    if (this.simulating) {
      this.simTime += safeDt;
      this.simAccum += safeDt;
      const interval = 1 / 60;
      if (!this.simPrimed || this.simAccum >= interval) {
        this.simAccum %= interval;
        this.emitSimulatedPacket(this.simTime, !this.simPrimed);
        this.simPrimed = true;
      }
    }

    const active = this.simulating || (this.connected && this.hasPose);
    if (!active) {
      return { active: false, params: {} };
    }

    const rawTarget: Partial<ParamValues> = {
      ...this.decoder.pose,
      ...this.directParams,
    };

    const alpha = 1 - Math.exp(-22 * safeDt);
    for (const [k, v] of Object.entries(rawTarget) as Array<[ParamId, number]>) {
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const prev = this.smoothedParams[k];
      this.smoothedParams[k] = prev === undefined ? v : prev + (v - prev) * alpha;
    }

    return {
      active: true,
      params: { ...this.smoothedParams },
    };
  }

  private recordPacket(): void {
    this.packets += 1;
    const now = performance.now();
    this.packetTimestamps.push(now);
    this.pruneTimestamps(now);
  }

  private pruneTimestamps(now: number): void {
    const cutoff = now - 1000;
    while (this.packetTimestamps.length > 0 && this.packetTimestamps[0] < cutoff) {
      this.packetTimestamps.shift();
    }
    this.fps = this.packetTimestamps.length;
  }

  private handleMessage(data: unknown): void {
    try {
      if (data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(data);
        if (bytes.length >= 4 && (bytes[0] === 0x2f || bytes[0] === 0x23)) {
          if (this.decoder.osc(bytes)) {
            this.liveProtocol = 'vmc';
            this.hasPose = true;
            this.recordPacket();
          }
        } else if (this.decoder.ifacial(bytes)) {
          this.liveProtocol = 'ifacial';
          this.hasPose = true;
          this.recordPacket();
        }
        return;
      }

      if (typeof data !== 'string' || !data.length) return;

      const trimmed = data.trim();
      if (trimmed.startsWith('{')) {
        const msg = JSON.parse(trimmed) as {
          type?: string;
          protocol?: 'vmc' | 'ifacial' | 'osc';
          params?: Partial<ParamValues>;
          b64?: string;
          text?: string;
        };

        if (msg.type === 'hello' || msg.type === 'status') {
          return;
        }

        if (msg.b64 && typeof msg.b64 === 'string') {
          const bytes = decodeBase64ToBytes(msg.b64);
          if (this.decoder.osc(bytes)) {
            this.liveProtocol = 'vmc';
            this.hasPose = true;
            this.recordPacket();
          }
          return;
        }

        if (msg.text && typeof msg.text === 'string') {
          if (this.decoder.ifacial(msg.text)) {
            this.liveProtocol = 'ifacial';
            this.hasPose = true;
            this.recordPacket();
          }
          return;
        }

        if (msg.params && typeof msg.params === 'object') {
          const p = msg.params;
          if (
            typeof p.ParamAngleX === 'number' ||
            typeof p.ParamAngleY === 'number' ||
            typeof p.ParamAngleZ === 'number'
          ) {
            this.lastDirectHead = [
              p.ParamAngleX ?? this.lastDirectHead[0],
              p.ParamAngleY ?? this.lastDirectHead[1],
              p.ParamAngleZ ?? this.lastDirectHead[2],
            ];
          }
          for (const [k, v] of Object.entries(p)) {
            if (!isKnownParamId(k) || typeof v !== 'number' || !Number.isFinite(v)) continue;
            let adjusted = v;
            if (k === 'ParamAngleX') adjusted -= this.directHeadOffset[0];
            else if (k === 'ParamAngleY') adjusted -= this.directHeadOffset[1];
            else if (k === 'ParamAngleZ') adjusted -= this.directHeadOffset[2];
            this.directParams[k] = clampParam(k, adjusted);
          }
          this.liveProtocol = msg.protocol === 'ifacial' ? 'ifacial' : 'vmc';
          this.hasPose = true;
          this.recordPacket();
        }
        return;
      }

      // Raw iFacialMocap UDP text datagram forwarded directly as text frame
      if (this.decoder.ifacial(trimmed)) {
        this.liveProtocol = 'ifacial';
        this.hasPose = true;
        this.recordPacket();
      }
    } catch (err) {
      if (err instanceof MotionPacketError) {
        this.lastError = err.message;
      }
    }
  }

  private emitSimulatedPacket(t: number, neutral: boolean): void {
    // Expressive VTuber motion choreography
    const headYaw = neutral ? 0 : Math.sin(t * 0.95) * 24 + Math.sin(t * 2.1) * 5;
    const headPitch = neutral ? 0 : Math.sin(t * 1.35 + 0.6) * 14 + Math.cos(t * 0.55) * 4;
    const headRoll = neutral ? 0 : Math.sin(t * 0.72 + 1.1) * 15;
    const bodyYaw = neutral ? 0 : Math.sin(t * 0.95 - 0.35) * 10;
    const bodyRoll = neutral ? 0 : Math.sin(t * 0.72 + 0.8) * 7;

    // Periodic natural blinks + playful single wink
    const blinkCycle = t % 3.8;
    const blinkBoth =
      !neutral && blinkCycle > 3.55 ? Math.sin(((blinkCycle - 3.55) / 0.25) * Math.PI) : 0;
    const winkCycle = t % 9.5;
    const winkL =
      !neutral && winkCycle > 8.6 && winkCycle < 9.25
        ? Math.sin(((winkCycle - 8.6) / 0.65) * Math.PI)
        : 0;

    const blinkL = clamp(Math.max(blinkBoth, winkL), 0, 1);
    const blinkR = clamp(blinkBoth, 0, 1);

    // Speech + expressive VBridger vowels (A/O/U/smile/puff)
    const talkEnv = neutral ? 0 : Math.max(0, Math.sin(t * 0.85)) * 0.85;
    const jawOpen = neutral ? 0 : clamp(talkEnv * (0.35 + 0.65 * Math.abs(Math.sin(t * 5.2))), 0, 1);
    const funnel = neutral ? 0 : clamp(talkEnv * Math.max(0, Math.sin(t * 2.4 + 0.5)) * 0.85, 0, 1);
    const pucker = neutral ? 0 : clamp(talkEnv * Math.max(0, Math.cos(t * 2.1)) * 0.65, 0, 1);
    const smileL = neutral ? 0 : clamp(0.28 + 0.55 * Math.max(0, Math.sin(t * 0.65)) + winkL * 0.35, 0, 1);
    const smileR = neutral ? 0 : clamp(0.28 + 0.55 * Math.max(0, Math.sin(t * 0.65)), 0, 1);
    const cheekPuff = neutral ? 0 : clamp(Math.max(0, Math.sin(t * 0.5 - 2.2)) ** 4 * 0.7, 0, 1);
    const shrug = neutral ? 0 : clamp(jawOpen * 0.32 + smileL * 0.2, 0, 1);

    // Smooth gaze & expressive brows
    const gazeX = neutral ? 0 : Math.sin(t * 1.15) * 0.38;
    const gazeY = neutral ? 0 : Math.cos(t * 0.9) * 0.25;
    const browUp = neutral ? 0 : clamp(0.2 + 0.45 * Math.max(0, Math.sin(t * 1.2)), 0, 1);
    const browDown = neutral ? 0 : clamp(0.35 * Math.max(0, -Math.sin(t * 0.8)), 0, 1);

    if (this.simMode === 'vmc') {
      // Build genuine binary OSC 1.0 #bundle packet (VMC Protocol)
      const qSpine = neutral ? QUAT_IDENTITY : quatFromEulerXYZDeg(0, bodyYaw, -bodyRoll);
      const qHead = neutral ? QUAT_IDENTITY : quatFromEulerXYZDeg(-headPitch, headYaw, -headRoll);

      const boneMsg = (name: string, q: Quaternion) =>
        encodeOscMessage('/VMC/Ext/Bone/Pos', [
          { type: 's', value: name },
          { type: 'f', value: 0 },
          { type: 'f', value: 0 },
          { type: 'f', value: 0 },
          { type: 'f', value: q[0] },
          { type: 'f', value: q[1] },
          { type: 'f', value: q[2] },
          { type: 'f', value: q[3] },
        ]);

      const blendMsg = (name: string, val: number) =>
        encodeOscMessage('/VMC/Ext/Blend/Val', [
          { type: 's', value: name },
          { type: 'f', value: val },
        ]);

      const packet = encodeOscBundle([
        encodeOscMessage('/VMC/Ext/OK', [{ type: 'i', value: 1 }]),
        boneMsg('Spine', qSpine),
        boneMsg('Head', qHead),
        blendMsg('eyeBlinkLeft', blinkL),
        blendMsg('eyeBlinkRight', blinkR),
        blendMsg('eyeLookInLeft', Math.max(0, gazeX)),
        blendMsg('eyeLookOutRight', Math.max(0, gazeX)),
        blendMsg('eyeLookOutLeft', Math.max(0, -gazeX)),
        blendMsg('eyeLookInRight', Math.max(0, -gazeX)),
        blendMsg('eyeLookUpLeft', Math.max(0, gazeY)),
        blendMsg('eyeLookUpRight', Math.max(0, gazeY)),
        blendMsg('eyeLookDownLeft', Math.max(0, -gazeY)),
        blendMsg('eyeLookDownRight', Math.max(0, -gazeY)),
        blendMsg('browInnerUp', browUp),
        blendMsg('browOuterUpLeft', browUp * 0.7),
        blendMsg('browOuterUpRight', browUp * 0.7),
        blendMsg('browDownLeft', browDown),
        blendMsg('browDownRight', browDown),
        blendMsg('jawOpen', jawOpen),
        blendMsg('mouthFunnel', funnel),
        blendMsg('mouthPucker', pucker),
        blendMsg('mouthSmileLeft', smileL),
        blendMsg('mouthSmileRight', smileR),
        blendMsg('cheekPuff', cheekPuff),
        blendMsg('mouthShrugUpper', shrug),
      ]);

      if (this.decoder.osc(packet)) {
        this.hasPose = true;
        this.recordPacket();
      }
    } else {
      // Build genuine iFacialMocap UDP text datagram (ARKit 52, 0..100 scale)
      const pct = (v: number) => (clamp(v, 0, 1) * 100).toFixed(1);
      const datagram = [
        `=head#${(-headPitch).toFixed(2)},${headYaw.toFixed(2)},${(-headRoll).toFixed(2)},0.00,0.00,0.00`,
        `eyeBlink_L&${pct(blinkL)}`,
        `eyeBlink_R&${pct(blinkR)}`,
        `eyeLookIn_L&${pct(Math.max(0, gazeX))}`,
        `eyeLookOut_R&${pct(Math.max(0, gazeX))}`,
        `eyeLookOut_L&${pct(Math.max(0, -gazeX))}`,
        `eyeLookIn_R&${pct(Math.max(0, -gazeX))}`,
        `eyeLookUp_L&${pct(Math.max(0, gazeY))}`,
        `eyeLookUp_R&${pct(Math.max(0, gazeY))}`,
        `eyeLookDown_L&${pct(Math.max(0, -gazeY))}`,
        `eyeLookDown_R&${pct(Math.max(0, -gazeY))}`,
        `browInnerUp&${pct(browUp)}`,
        `browOuterUp_L&${pct(browUp * 0.7)}`,
        `browOuterUp_R&${pct(browUp * 0.7)}`,
        `browDown_L&${pct(browDown)}`,
        `browDown_R&${pct(browDown)}`,
        `jawOpen&${pct(jawOpen)}`,
        `mouthFunnel&${pct(funnel)}`,
        `mouthPucker&${pct(pucker)}`,
        `mouthSmile_L&${pct(smileL)}`,
        `mouthSmile_R&${pct(smileR)}`,
        `cheekPuff&${pct(cheekPuff)}`,
        `mouthShrugUpper&${pct(shrug)}`,
      ].join('|');

      const bytes = utf8Encoder.encode(datagram);
      if (this.decoder.ifacial(bytes)) {
        this.hasPose = true;
        this.recordPacket();
      }
    }
  }
}
