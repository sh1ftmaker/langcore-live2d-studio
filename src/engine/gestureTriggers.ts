import type { ParamValues, StudioCharacter } from '../types/live2d';

export type CharacterId = StudioCharacter['id'];

export type GestureBurstType =
  | 'sparkle'
  | 'hearts'
  | 'steam'
  | 'petals'
  | 'sparks'
  | 'shock'
  | 'scatter';

export type GestureEventKind =
  | 'winkL'
  | 'winkR'
  | 'cheekPuff'
  | 'surprise'
  | 'angry'
  | 'happyGlow'
  | 'headShake';

export interface GestureEvent {
  kind: GestureEventKind;
  burstType: GestureBurstType;
  /** Canvas-space X coordinate (default 864-wide space) */
  canvasX: number;
  /** Canvas-space Y coordinate (default 1152-tall space) */
  canvasY: number;
  /** Recommended particle burst count or scatter intensity */
  count: number;
  /** Optional linear/sRGB 0..1 color override */
  color?: [number, number, number];
  /** Directional impulse X (used by 'scatter' on headShake) */
  impulseX?: number;
  /** Directional impulse Y (used by 'scatter' on headShake) */
  impulseY?: number;
}

export interface GestureLandmarks {
  canvasWidth?: number;
  canvasHeight?: number;
  /** Live head center in canvas px (defaults to ~432, 285) */
  headX?: number;
  headY?: number;
  /** Character's left eye (viewer-right) in canvas px */
  eyeLX?: number;
  eyeLY?: number;
  /** Character's right eye (viewer-left) in canvas px */
  eyeRX?: number;
  eyeRY?: number;
  /** Mouth center in canvas px */
  mouthX?: number;
  mouthY?: number;
}

export interface GestureDetectorOutput {
  angerVein: number;
  sweatdrop: number;
  shockLines: number;
  gloomShadow: number;
  heartEyes: number;
  events: GestureEvent[];
}

export type ComicOverlayKind =
  | 'angerVein'
  | 'sweatdrop'
  | 'shockLines'
  | 'gloomShadow'
  | 'heartEyes';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function approach(current: number, target: number, rate: number, dt: number): number {
  const alpha = 1 - Math.exp(-rate * dt);
  return current + (target - current) * alpha;
}

interface DebouncedGestureSlot {
  holdSec: number;
  cooldownSec: number;
  latched: boolean;
}

function createSlot(): DebouncedGestureSlot {
  return { holdSec: 0, cooldownSec: 0, latched: false };
}

/**
 * Debounced, hysteresis-stabilized facial gesture detector.
 * Reads live Live2D ParamValues every frame and outputs:
 *  - Discrete one-shot GestureEvents (sparkles on wink, steam on cheek puff, hearts on happy glow, scatter on head shake)
 *  - Continuous 0..1 visual envelopes for SDF anime comic overlays (angerVein, sweatdrop, shockLines, gloomShadow, heartEyes)
 */
export class FacialGestureDetector {
  private winkL = createSlot();
  private winkR = createSlot();
  private cheekPuff = createSlot();
  private surprise = createSlot();
  private angry = createSlot();
  private happyGlow = createSlot();

  // Head-shake reversal tracker
  private prevAngleX: number | null = null;
  private lastSign = 0;
  private lastExtremumX = 0;
  private reversalTimestamps: number[] = [];
  private shakeCooldownSec = 0;
  private elapsedSec = 0;

  // Continuous visual envelopes (0..1)
  private angerVeinEnv = 0;
  private sweatdropEnv = 0;
  private shockLinesEnv = 0;
  private gloomShadowEnv = 0;
  private heartEyesEnv = 0;

  // Timed boosts from one-shot events or manual triggerOverlay() calls
  private shockBoostSec = 0;
  private manualOverlaySec: Record<ComicOverlayKind, number> = {
    angerVein: 0,
    sweatdrop: 0,
    shockLines: 0,
    gloomShadow: 0,
    heartEyes: 0,
  };

  public reset(): void {
    this.winkL = createSlot();
    this.winkR = createSlot();
    this.cheekPuff = createSlot();
    this.surprise = createSlot();
    this.angry = createSlot();
    this.happyGlow = createSlot();

    this.prevAngleX = null;
    this.lastSign = 0;
    this.lastExtremumX = 0;
    this.reversalTimestamps.length = 0;
    this.shakeCooldownSec = 0;

    this.angerVeinEnv = 0;
    this.sweatdropEnv = 0;
    this.shockLinesEnv = 0;
    this.gloomShadowEnv = 0;
    this.heartEyesEnv = 0;
    this.shockBoostSec = 0;
    this.manualOverlaySec.angerVein = 0;
    this.manualOverlaySec.sweatdrop = 0;
    this.manualOverlaySec.shockLines = 0;
    this.manualOverlaySec.gloomShadow = 0;
    this.manualOverlaySec.heartEyes = 0;
  }

  /** Manually pulse an anime comic overlay for a short duration (e.g. UI button or emote trigger). */
  public triggerOverlay(kind: ComicOverlayKind, durationSec = 2.0): void {
    this.manualOverlaySec[kind] = Math.max(this.manualOverlaySec[kind], durationSec);
  }

  public update(
    rawDt: number,
    params: ParamValues,
    landmarks?: GestureLandmarks
  ): GestureDetectorOutput {
    const dt = clamp(rawDt, 0.001, 0.1);
    this.elapsedSec += dt;

    const events: GestureEvent[] = [];

    const W = landmarks?.canvasWidth ?? 864;
    const H = landmarks?.canvasHeight ?? 1152;
    const axShift = (params.ParamAngleX / 30) * 18;
    const ayShift = -(params.ParamAngleY / 30) * 12;

    const headX = landmarks?.headX ?? W * 0.5 + axShift;
    const headY = landmarks?.headY ?? H * 0.245 + ayShift;
    const eyeLX = landmarks?.eyeLX ?? W * 0.556 + axShift;
    const eyeLY = landmarks?.eyeLY ?? H * 0.241 + ayShift;
    const eyeRX = landmarks?.eyeRX ?? W * 0.444 + axShift;
    const eyeRY = landmarks?.eyeRY ?? H * 0.242 + ayShift;
    const mouthX = landmarks?.mouthX ?? W * 0.5 + axShift;
    const mouthY = landmarks?.mouthY ?? H * 0.293 + ayShift;

    // Tick down cooldowns and manual overlay timers
    this.winkL.cooldownSec = Math.max(0, this.winkL.cooldownSec - dt);
    this.winkR.cooldownSec = Math.max(0, this.winkR.cooldownSec - dt);
    this.cheekPuff.cooldownSec = Math.max(0, this.cheekPuff.cooldownSec - dt);
    this.surprise.cooldownSec = Math.max(0, this.surprise.cooldownSec - dt);
    this.angry.cooldownSec = Math.max(0, this.angry.cooldownSec - dt);
    this.happyGlow.cooldownSec = Math.max(0, this.happyGlow.cooldownSec - dt);
    this.shakeCooldownSec = Math.max(0, this.shakeCooldownSec - dt);
    this.shockBoostSec = Math.max(0, this.shockBoostSec - dt);

    this.manualOverlaySec.angerVein = Math.max(0, this.manualOverlaySec.angerVein - dt);
    this.manualOverlaySec.sweatdrop = Math.max(0, this.manualOverlaySec.sweatdrop - dt);
    this.manualOverlaySec.shockLines = Math.max(0, this.manualOverlaySec.shockLines - dt);
    this.manualOverlaySec.gloomShadow = Math.max(0, this.manualOverlaySec.gloomShadow - dt);
    this.manualOverlaySec.heartEyes = Math.max(0, this.manualOverlaySec.heartEyes - dt);

    const openL = params.ParamEyeLOpen;
    const openR = params.ParamEyeROpen;
    const avgEyeOpen = (openL + openR) * 0.5;
    const avgEyeSmile = (params.ParamEyeLSmile + params.ParamEyeRSmile) * 0.5;
    const avgBrowAngle = (params.ParamBrowLAngle + params.ParamBrowRAngle) * 0.5;
    const mouthOpen = params.ParamMouthOpenY;
    const mouthForm = params.ParamMouthForm;
    const cheekPuffVal = params.ParamCheekPuff;

    // ------------------------------------------------------------------
    // 1. WINK LEFT (character left eye closed < 0.25, right eye open > 0.72 for 0.14s)
    // ------------------------------------------------------------------
    const winkLActive = openL < 0.25 && openR > 0.72;
    const winkLRelease = openL > 0.44 || openR < 0.55;
    if (winkLActive) {
      this.winkL.holdSec += dt;
      if (!this.winkL.latched && this.winkL.holdSec >= 0.14 && this.winkL.cooldownSec <= 0) {
        this.winkL.latched = true;
        this.winkL.cooldownSec = 1.65;
        events.push({
          kind: 'winkL',
          burstType: 'sparkle',
          canvasX: eyeLX + 14,
          canvasY: eyeLY - 10,
          count: 14,
          color: [1.0, 0.92, 0.58],
        });
      }
    } else {
      this.winkL.holdSec = Math.max(0, this.winkL.holdSec - dt * 2.5);
      if (winkLRelease) this.winkL.latched = false;
    }

    // ------------------------------------------------------------------
    // 2. WINK RIGHT (character right eye closed < 0.25, left eye open > 0.72 for 0.14s)
    // ------------------------------------------------------------------
    const winkRActive = openR < 0.25 && openL > 0.72;
    const winkRRelease = openR > 0.44 || openL < 0.55;
    if (winkRActive) {
      this.winkR.holdSec += dt;
      if (!this.winkR.latched && this.winkR.holdSec >= 0.14 && this.winkR.cooldownSec <= 0) {
        this.winkR.latched = true;
        this.winkR.cooldownSec = 1.65;
        events.push({
          kind: 'winkR',
          burstType: 'sparkle',
          canvasX: eyeRX - 14,
          canvasY: eyeRY - 10,
          count: 14,
          color: [0.68, 0.94, 1.0],
        });
      }
    } else {
      this.winkR.holdSec = Math.max(0, this.winkR.holdSec - dt * 2.5);
      if (winkRRelease) this.winkR.latched = false;
    }

    // ------------------------------------------------------------------
    // 3. CHEEK PUFF (ParamCheekPuff > 0.58 -> rising steam puffs from both cheeks)
    // ------------------------------------------------------------------
    const puffActive = cheekPuffVal > 0.58;
    const puffRelease = cheekPuffVal < 0.36;
    if (puffActive) {
      this.cheekPuff.holdSec += dt;
      if (!this.cheekPuff.latched && this.cheekPuff.holdSec >= 0.1 && this.cheekPuff.cooldownSec <= 0) {
        this.cheekPuff.latched = true;
        this.cheekPuff.cooldownSec = 1.85;
        const cheekY = mouthY - 12;
        events.push(
          {
            kind: 'cheekPuff',
            burstType: 'steam',
            canvasX: mouthX - 78,
            canvasY: cheekY,
            count: 7,
            color: [1.0, 0.94, 0.96],
          },
          {
            kind: 'cheekPuff',
            burstType: 'steam',
            canvasX: mouthX + 78,
            canvasY: cheekY,
            count: 7,
            color: [1.0, 0.94, 0.96],
          }
        );
      }
    } else {
      this.cheekPuff.holdSec = Math.max(0, this.cheekPuff.holdSec - dt * 3.0);
      if (puffRelease) this.cheekPuff.latched = false;
    }

    // ------------------------------------------------------------------
    // 4. SURPRISE (avgEyeOpen > 1.10 && ParamMouthOpenY > 0.45 -> shockLines + sparkle burst)
    // ------------------------------------------------------------------
    const surpriseActive = avgEyeOpen > 1.1 && mouthOpen > 0.45;
    const surpriseRelease = avgEyeOpen < 0.98 || mouthOpen < 0.28;
    if (surpriseActive) {
      this.surprise.holdSec += dt;
      if (!this.surprise.latched && this.surprise.holdSec >= 0.08 && this.surprise.cooldownSec <= 0) {
        this.surprise.latched = true;
        this.surprise.cooldownSec = 2.0;
        this.shockBoostSec = 1.15;
        events.push({
          kind: 'surprise',
          burstType: 'sparkle',
          canvasX: headX,
          canvasY: headY - 38,
          count: 18,
          color: [0.65, 0.95, 1.0],
        });
      }
    } else {
      this.surprise.holdSec = Math.max(0, this.surprise.holdSec - dt * 3.0);
      if (surpriseRelease) this.surprise.latched = false;
    }

    // ------------------------------------------------------------------
    // 5. ANGRY (avgBrowAngle < -0.45 && ParamMouthForm < -0.30 -> angerVein + gloomShadow)
    // ------------------------------------------------------------------
    const angryActive = avgBrowAngle < -0.45 && mouthForm < -0.3;
    const angryRelease = avgBrowAngle > -0.25 || mouthForm > -0.15;
    if (angryActive) {
      this.angry.holdSec += dt;
      if (!this.angry.latched && this.angry.holdSec >= 0.14 && this.angry.cooldownSec <= 0) {
        this.angry.latched = true;
        this.angry.cooldownSec = 2.1;
        events.push({
          kind: 'angry',
          burstType: 'steam',
          canvasX: headX + 76,
          canvasY: headY - 72,
          count: 9,
          color: [1.0, 0.42, 0.36],
        });
      }
    } else {
      this.angry.holdSec = Math.max(0, this.angry.holdSec - dt * 2.5);
      if (angryRelease) this.angry.latched = false;
    }

    // ------------------------------------------------------------------
    // 6. HAPPY GLOW (avgEyeSmile > 0.60 && ParamMouthForm > 0.65 sustained 0.35s -> hearts / sparkle)
    // ------------------------------------------------------------------
    const happyActive = avgEyeSmile > 0.6 && mouthForm > 0.65;
    const happyRelease = avgEyeSmile < 0.42 || mouthForm < 0.42;
    if (happyActive) {
      this.happyGlow.holdSec += dt;
      if (!this.happyGlow.latched && this.happyGlow.holdSec >= 0.35 && this.happyGlow.cooldownSec <= 0) {
        this.happyGlow.latched = true;
        this.happyGlow.cooldownSec = 2.2;
        events.push({
          kind: 'happyGlow',
          burstType: 'hearts',
          canvasX: headX,
          canvasY: headY - 30,
          count: 14,
          color: [1.0, 0.45, 0.72],
        });
        if (params.ParamEyeStarry > 0.25) {
          events.push({
            kind: 'happyGlow',
            burstType: 'sparkle',
            canvasX: headX,
            canvasY: headY - 46,
            count: 10,
            color: [1.0, 0.94, 0.66],
          });
        }
      }
    } else {
      this.happyGlow.holdSec = Math.max(0, this.happyGlow.holdSec - dt * 2.0);
      if (happyRelease) this.happyGlow.latched = false;
    }

    // ------------------------------------------------------------------
    // 7. HEAD SHAKE (fast alternating ParamAngleX velocity reversals -> scatter impulse)
    // ------------------------------------------------------------------
    const angleX = params.ParamAngleX;
    if (this.prevAngleX !== null) {
      const vx = (angleX - this.prevAngleX) / dt; // deg/s
      const speed = Math.abs(vx);
      const sign = vx > 0 ? 1 : vx < 0 ? -1 : 0;

      if (speed > 88 && sign !== 0) {
        if (this.lastSign !== 0 && sign !== this.lastSign) {
          const swingDeg = Math.abs(angleX - this.lastExtremumX);
          if (swingDeg >= 4.5) {
            this.reversalTimestamps.push(this.elapsedSec);
            this.lastExtremumX = angleX;
          }
        } else if (this.lastSign === 0) {
          this.lastExtremumX = angleX;
        }
        this.lastSign = sign;
      }

      // Prune reversals older than 0.55s
      const cutoff = this.elapsedSec - 0.55;
      while (this.reversalTimestamps.length > 0 && this.reversalTimestamps[0] < cutoff) {
        this.reversalTimestamps.shift();
      }

      if (this.reversalTimestamps.length >= 2 && this.shakeCooldownSec <= 0) {
        this.shakeCooldownSec = 1.55;
        this.reversalTimestamps.length = 0;
        events.push({
          kind: 'headShake',
          burstType: 'scatter',
          canvasX: headX,
          canvasY: headY,
          count: 20,
          impulseX: clamp(vx * 3.2, -520, 520),
          impulseY: -120,
        });
      }
    } else {
      this.lastExtremumX = angleX;
    }
    this.prevAngleX = angleX;

    // ------------------------------------------------------------------
    // 8. CONTINUOUS ANIME OVERLAY ENVELOPES (smooth attack / graceful decay)
    // ------------------------------------------------------------------
    const targetAnger =
      angryActive || this.manualOverlaySec.angerVein > 0
        ? 1.0
        : 0.0;
    const targetGloom =
      angryActive || this.manualOverlaySec.gloomShadow > 0
        ? 1.0
        : 0.0;
    const targetShock =
      surpriseActive || this.shockBoostSec > 0 || this.manualOverlaySec.shockLines > 0
        ? 1.0
        : 0.0;

    // Sweatdrop triggers organically on shy/worried/awkward/pout expressions
    const awkwardSweat =
      (avgBrowAngle > 0.36 && mouthForm < -0.18) ||
      (cheekPuffVal > 0.55 && avgBrowAngle > 0.24) ||
      (avgEyeOpen < 0.35 && mouthForm < -0.16 && mouthOpen > 0.14);
    const targetSweat =
      awkwardSweat || this.manualOverlaySec.sweatdrop > 0 ? 1.0 : 0.0;

    const targetHeartEyes =
      (happyActive && this.happyGlow.holdSec >= 0.25) || this.manualOverlaySec.heartEyes > 0
        ? 1.0
        : 0.0;

    this.angerVeinEnv = approach(this.angerVeinEnv, targetAnger, targetAnger > this.angerVeinEnv ? 9.5 : 4.2, dt);
    this.gloomShadowEnv = approach(this.gloomShadowEnv, targetGloom, targetGloom > this.gloomShadowEnv ? 5.5 : 3.2, dt);
    this.shockLinesEnv = approach(this.shockLinesEnv, targetShock, targetShock > this.shockLinesEnv ? 16.0 : 4.5, dt);
    this.sweatdropEnv = approach(this.sweatdropEnv, targetSweat, targetSweat > this.sweatdropEnv ? 7.5 : 3.8, dt);
    this.heartEyesEnv = approach(this.heartEyesEnv, targetHeartEyes, targetHeartEyes > this.heartEyesEnv ? 6.5 : 3.5, dt);

    return {
      angerVein: this.angerVeinEnv < 0.004 ? 0 : this.angerVeinEnv,
      sweatdrop: this.sweatdropEnv < 0.004 ? 0 : this.sweatdropEnv,
      shockLines: this.shockLinesEnv < 0.004 ? 0 : this.shockLinesEnv,
      gloomShadow: this.gloomShadowEnv < 0.004 ? 0 : this.gloomShadowEnv,
      heartEyes: this.heartEyesEnv < 0.004 ? 0 : this.heartEyesEnv,
      events,
    };
  }
}

// ============================================================================
// ULTIMATE DIRECTOR — Per-Character Signature Ultimate Choreography
// ============================================================================

export type UltimatePhase = 'idle' | 'ramp_in' | 'active' | 'ramp_out';

export interface UltimateBurstRequest {
  type: 'sparkle' | 'hearts' | 'steam' | 'petals' | 'sparks' | 'shock';
  canvasX: number;
  canvasY: number;
  count: number;
  color?: [number, number, number];
}

export interface UltimateStepResult {
  active: boolean;
  characterId: CharacterId;
  intensity: number;
  phase: UltimatePhase;
  paramOverrides: Partial<ParamValues>;
  windX: number;
  windY: number;
  cameraZoomAdd: number;
  cameraPanXAdd: number;
  cameraPanYAdd: number;
  glitchPulse: number;
  beatBoost: number;
  bloomBoost: number;
  burstNow: UltimateBurstRequest | null;
}

export interface UltimatePresetMeta {
  id: CharacterId;
  title: string;
  titleZh: string;
  tagline: string;
  accent: string;
}

export const ULTIMATE_PRESET_META: Record<CharacterId, UltimatePresetMeta> = {
  knight: {
    id: 'knight',
    title: 'Royal Oath',
    titleZh: '圣誓荣光',
    tagline: 'Sacred rune circle, cathedral sunbeams & heroic ember updraft',
    accent: '#F5C451',
  },
  goth: {
    id: 'goth',
    title: 'Blood Moon Waltz',
    titleZh: '血月圆舞',
    tagline: 'Eclipsed Blood Moon, stained-glass rose halo & crimson petal vortex',
    accent: '#E11D48',
  },
  punk: {
    id: 'punk',
    title: 'Moshpit Overdrive',
    titleZh: '朋克音爆',
    tagline: 'Neon lightning arcs, manga speedlines & 128 BPM bass punch',
    accent: '#FF2A9D',
  },
  langcore: {
    id: 'langcore',
    title: 'Neural Resonance',
    titleZh: '语核共鸣',
    tagline: 'Anti-gravity hover, dual holographic HUD rings & data shockwave',
    accent: '#00D9FF',
  },
};

const RAMP_IN_SEC = 0.5;
const HOLD_SEC = 3.6;
const RAMP_OUT_SEC = 0.9;
const TOTAL_TIMED_SEC = RAMP_IN_SEC + HOLD_SEC + RAMP_OUT_SEC; // 5.0s

function easeOutCubic(t: number): number {
  const inv = 1 - clamp(t, 0, 1);
  return 1 - inv * inv * inv;
}

function easeInOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/**
 * Manages 1-click Per-Character Signature Ultimate Modes:
 *  - Default 5.0s choreography (0.5s ramp-in, 3.6s dramatic hold, 0.9s silky ramp-out)
 *  - Optional toggleable hold mode (`trigger(characterId, true)`)
 *  - Drives expression/pose param overrides, wind updrafts/vortices, camera motion, bloom/glitch/beat boosts, and rhythmic FX bursts
 */
export class UltimateDirector {
  private characterId: CharacterId = 'langcore';
  private phase: UltimatePhase = 'idle';
  private elapsedSec = 0;
  private rampOutStartIntensity = 0;
  private rampOutElapsedSec = 0;
  private holdIndefinitely = false;
  private intensity = 0;

  private burstTimerSec = 0;
  private didInitialBurst = false;

  /**
   * Activate a character's signature Ultimate Mode.
   * @param characterId Target character ('knight' | 'goth' | 'punk' | 'langcore')
   * @param holdIndefinitely If true, stays in 'active' phase until stop() or re-triggered as toggle.
   */
  public trigger(characterId: CharacterId, holdIndefinitely = false): void {
    // If already running for the same character in toggle mode, smoothly ramp out
    if (
      holdIndefinitely &&
      this.characterId === characterId &&
      (this.phase === 'ramp_in' || this.phase === 'active')
    ) {
      this.stop();
      return;
    }

    this.characterId = characterId;
    this.phase = 'ramp_in';
    this.elapsedSec = 0;
    this.rampOutElapsedSec = 0;
    this.holdIndefinitely = holdIndefinitely;
    this.burstTimerSec = 0;
    this.didInitialBurst = false;
  }

  /** Smoothly ramp out an active Ultimate over 0.9s. */
  public stop(): void {
    if (this.phase === 'idle' || this.phase === 'ramp_out') return;
    this.phase = 'ramp_out';
    this.rampOutStartIntensity = this.intensity;
    this.rampOutElapsedSec = 0;
    this.holdIndefinitely = false;
  }

  /** Immediately clear Ultimate state (e.g. when switching characters). */
  public forceStop(): void {
    this.phase = 'idle';
    this.elapsedSec = 0;
    this.rampOutElapsedSec = 0;
    this.intensity = 0;
    this.holdIndefinitely = false;
    this.didInitialBurst = false;
  }

  public isActive(): boolean {
    return this.phase !== 'idle';
  }

  public getIntensity(): number {
    return this.intensity;
  }

  public getCharacterId(): CharacterId {
    return this.characterId;
  }

  public getPhase(): UltimatePhase {
    return this.phase;
  }

  public static getMeta(characterId: CharacterId): UltimatePresetMeta {
    return ULTIMATE_PRESET_META[characterId];
  }

  public step(rawDt: number): UltimateStepResult {
    const dt = clamp(rawDt, 0.001, 0.1);

    if (this.phase === 'idle') {
      this.intensity = 0;
      return {
        active: false,
        characterId: this.characterId,
        intensity: 0,
        phase: 'idle',
        paramOverrides: {},
        windX: 0,
        windY: 0,
        cameraZoomAdd: 0,
        cameraPanXAdd: 0,
        cameraPanYAdd: 0,
        glitchPulse: 0,
        beatBoost: 0,
        bloomBoost: 0,
        burstNow: null,
      };
    }

    this.elapsedSec += dt;

    if (this.phase === 'ramp_in') {
      const u = clamp(this.elapsedSec / RAMP_IN_SEC, 0, 1);
      this.intensity = easeOutCubic(u);
      if (this.elapsedSec >= RAMP_IN_SEC) {
        this.phase = 'active';
        this.intensity = 1;
      }
    } else if (this.phase === 'active') {
      this.intensity = 1;
      if (!this.holdIndefinitely && this.elapsedSec >= RAMP_IN_SEC + HOLD_SEC) {
        this.phase = 'ramp_out';
        this.rampOutStartIntensity = 1;
        this.rampOutElapsedSec = 0;
      }
    } else if (this.phase === 'ramp_out') {
      this.rampOutElapsedSec += dt;
      const u = clamp(this.rampOutElapsedSec / RAMP_OUT_SEC, 0, 1);
      this.intensity = this.rampOutStartIntensity * (1 - easeInOutCubic(u));
      if (u >= 1 || (!this.holdIndefinitely && this.elapsedSec >= TOTAL_TIMED_SEC + 0.1)) {
        this.phase = 'idle';
        this.intensity = 0;
      }
    }

    const I = this.intensity;
    const t = this.elapsedSec;

    let paramOverrides: Partial<ParamValues> = {};
    let windX = 0;
    let windY = 0;
    let cameraZoomAdd = 0;
    let cameraPanXAdd = 0;
    let cameraPanYAdd = 0;
    let glitchPulse = 0;
    let beatBoost = 0;
    let bloomBoost = 0;
    let burstNow: UltimateBurstRequest | null = null;

    // Fire dramatic signature burst right as ramp-in crosses 0.16s, plus rhythmic bursts while active
    const shouldInitialBurst = !this.didInitialBurst && t >= 0.14;
    if (shouldInitialBurst) {
      this.didInitialBurst = true;
      this.burstTimerSec = 0;
    } else if (this.phase === 'active') {
      this.burstTimerSec += dt;
    }

    if (this.characterId === 'knight') {
      // ROYAL OATH: Heroic golden updraft, starry eyes, proud lift, ember eruption
      windY = -1.4 * I;
      windX = Math.sin(t * 2.1) * 0.34 * I;
      cameraZoomAdd = 0.055 * I;
      cameraPanYAdd = -0.022 * I;
      bloomBoost = 0.88 * I;
      beatBoost = (0.3 + 0.2 * Math.sin(t * 4.2)) * I;

      paramOverrides = {
        ParamEyeStarry: 1.0,
        ParamAngleY: 6.0 + Math.sin(t * 2.4) * 1.5,
        ParamAngleX: Math.sin(t * 1.15) * 3.5,
        ParamAngleZ: -2.4,
        ParamBodyAngleY: 3.6,
        ParamArmL: 0.82 + Math.sin(t * 3.0) * 0.1,
        ParamArmR: 0.82 - Math.sin(t * 3.0) * 0.1,
        ParamEyeLOpen: 1.08,
        ParamEyeROpen: 1.08,
        ParamBrowLY: 0.35,
        ParamBrowRY: 0.35,
        ParamMouthForm: 0.54,
        ParamMouthOpenY: 0.18 + 0.1 * Math.max(0, Math.sin(t * 3.2)),
        ParamCatEarGlow: 1.35,
      };

      if (shouldInitialBurst) {
        burstNow = {
          type: 'sparkle',
          canvasX: 432,
          canvasY: 520,
          count: 34,
          color: [1.0, 0.85, 0.32],
        };
      } else if (this.phase === 'active' && this.burstTimerSec >= 0.95) {
        this.burstTimerSec = 0;
        burstNow = {
          type: 'sparkle',
          canvasX: 432 + Math.sin(t * 2.7) * 140,
          canvasY: 640,
          count: 16,
          color: [1.0, 0.9, 0.48],
        };
      }
    } else if (this.characterId === 'goth') {
      // BLOOD MOON WALTZ: Swirling gothic wind, alluring tilt, crimson petals
      windX = Math.cos(t * 1.65) * 1.15 * I;
      windY = Math.sin(t * 1.65) * 0.62 * I;
      cameraZoomAdd = 0.048 * I;
      cameraPanXAdd = Math.sin(t * 1.15) * 0.016 * I;
      cameraPanYAdd = Math.cos(t * 1.15) * 0.01 * I;
      bloomBoost = 0.74 * I;
      beatBoost = (0.35 + 0.2 * Math.sin(t * 3.0)) * I;

      paramOverrides = {
        ParamEyeStarry: 0.85,
        ParamAngleZ: -8.0 + Math.sin(t * 1.35) * 2.0,
        ParamAngleX: Math.sin(t * 0.95) * 6.5,
        ParamAngleY: -2.0 + Math.cos(t * 1.2) * 1.5,
        ParamBodyAngleZ: -4.2 * Math.cos(t * 0.9),
        ParamEyeLOpen: 0.84,
        ParamEyeROpen: 0.84,
        ParamEyeLSmile: 0.28,
        ParamEyeRSmile: 0.28,
        ParamMouthForm: 0.55,
        ParamMouthSmileAsym: 0.34,
        ParamMouthOpenY: 0.12,
        ParamCheek: 0.52,
        ParamArmL: -0.32 + Math.sin(t * 1.7) * 0.24,
        ParamArmR: 0.44 - Math.sin(t * 1.7) * 0.24,
      };

      if (shouldInitialBurst) {
        burstNow = {
          type: 'petals',
          canvasX: 432,
          canvasY: 360,
          count: 36,
          color: [0.92, 0.12, 0.28],
        };
      } else if (this.phase === 'active' && this.burstTimerSec >= 0.85) {
        this.burstTimerSec = 0;
        burstNow = {
          type: 'petals',
          canvasX: 432 + Math.cos(t * 2.1) * 170,
          canvasY: 320 + Math.sin(t * 2.1) * 90,
          count: 16,
          color: [0.88, 0.1, 0.3],
        };
      }
    } else if (this.characterId === 'punk') {
      // MOSHPIT OVERDRIVE: 128 BPM bass punch, damped micro-shake, rockstar wink-smirk, lightning & sparks
      const bpmPhase = (t * 128) / 60; // beats
      const beatFrac = bpmPhase - Math.floor(bpmPhase);
      const bassHit = Math.exp(-beatFrac * 7.5);
      const shakeDecay = bassHit * I;

      windX = Math.sin(t * 8.2) * 0.92 * I;
      windY = -0.45 * I;
      beatBoost = (0.65 + 0.35 * bassHit) * I;
      bloomBoost = (0.85 + 0.2 * bassHit) * I;
      glitchPulse = clamp(
        (this.phase === 'ramp_in' ? (1 - this.elapsedSec / RAMP_IN_SEC) * 0.9 : 0) +
          (bassHit > 0.72 ? (bassHit - 0.72) * 2.4 : 0),
        0,
        1
      ) * I;

      cameraZoomAdd = (0.06 + 0.026 * bassHit) * I;
      cameraPanXAdd = Math.sin(t * 47.0) * 0.011 * shakeDecay;
      cameraPanYAdd = Math.cos(t * 53.0) * 0.009 * shakeDecay;

      paramOverrides = {
        ParamEyeLOpen: 0.0,
        ParamEyeROpen: 1.08,
        ParamEyeLSmile: 1.0,
        ParamEyeRSmile: 0.32,
        ParamEyeStarry: 0.78,
        ParamMouthOpenY: 0.65 + bassHit * 0.2,
        ParamMouthForm: 0.95,
        ParamMouthSmileAsym: 0.7,
        ParamAngleZ: 7.5 + Math.sin(t * 6.7) * 3.0,
        ParamAngleY: -3.2 + bassHit * 4.8,
        ParamAngleX: Math.sin(t * 3.35) * 6.0,
        ParamBodyAngleZ: 4.5 * Math.sin(t * 3.35),
        ParamArmL: 0.72 * Math.sin(t * 6.7),
        ParamArmR: -0.72 * Math.sin(t * 6.7),
      };

      if (shouldInitialBurst) {
        burstNow = {
          type: 'sparks',
          canvasX: 432,
          canvasY: 420,
          count: 34,
          color: [1.0, 0.18, 0.65],
        };
      } else if (this.phase === 'active' && this.burstTimerSec >= 0.47) {
        this.burstTimerSec = 0;
        const isCyan = Math.floor(bpmPhase) % 2 === 0;
        burstNow = {
          type: 'sparks',
          canvasX: isCyan ? 290 : 574,
          canvasY: 450,
          count: 14,
          color: isCyan ? [0.05, 0.94, 1.0] : [1.0, 0.16, 0.62],
        };
      }
    } else {
      // LANGCORE — NEURAL RESONANCE: Weightless anti-gravity hover, cat-ear overdrive, HUD rings
      const floatWave = Math.sin(t * 2.1);
      windY = -0.98 * I;
      windX = Math.sin(t * 1.8) * 0.32 * I;
      cameraZoomAdd = 0.045 * I;
      cameraPanXAdd = Math.cos(t * 1.2) * 0.008 * I;
      cameraPanYAdd = (0.024 + floatWave * 0.028) * I;
      bloomBoost = 0.92 * I;
      beatBoost = (0.45 + 0.25 * Math.sin(t * 4.2)) * I;
      glitchPulse =
        (this.phase === 'ramp_in' ? (1 - this.elapsedSec / RAMP_IN_SEC) * 0.7 : 0) * I;

      paramOverrides = {
        ParamEyeStarry: 1.0,
        ParamCatEarGlow: 1.5,
        ParamEyeLOpen: 1.08,
        ParamEyeROpen: 1.08,
        ParamEyeLSmile: 0.34,
        ParamEyeRSmile: 0.34,
        ParamAngleY: 3.8 + floatWave * 2.2,
        ParamAngleZ: Math.sin(t * 1.45) * 4.2,
        ParamAngleX: Math.sin(t * 0.9) * 4.0,
        ParamMouthForm: 0.68,
        ParamMouthOpenY: 0.16 + 0.08 * Math.max(0, Math.sin(t * 2.6)),
        ParamCheek: 0.48,
        ParamArmL: 0.42 + floatWave * 0.16,
        ParamArmR: 0.42 - floatWave * 0.16,
      };

      if (shouldInitialBurst) {
        burstNow = {
          type: 'shock',
          canvasX: 432,
          canvasY: 390,
          count: 32,
          color: [0.12, 0.9, 1.0],
        };
      } else if (this.phase === 'active' && this.burstTimerSec >= 0.9) {
        this.burstTimerSec = 0;
        const isLime = Math.floor(t * 1.5) % 2 === 0;
        burstNow = {
          type: 'sparkle',
          canvasX: 432 + Math.sin(t * 2.3) * 155,
          canvasY: 380 + Math.cos(t * 1.9) * 110,
          count: 14,
          color: isLime ? [0.48, 0.98, 0.28] : [0.08, 0.88, 1.0],
        };
      }
    }

    return {
      active: this.phase !== 'idle',
      characterId: this.characterId,
      intensity: I,
      phase: this.phase,
      paramOverrides,
      windX,
      windY,
      cameraZoomAdd,
      cameraPanXAdd,
      cameraPanYAdd,
      glitchPulse,
      beatBoost,
      bloomBoost,
      burstNow,
    };
  }
}
