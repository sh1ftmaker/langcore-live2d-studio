import type { ParamValues, PhysicsConfig, StudioCharacter } from '../types/live2d';
import {
  MultiPendulumChain,
  RotationalPendulumChain,
  SpringDamper2D,
} from './bezierWarp';

/**
 * Commercial-Grade Live2D Physics3 Engine (Rotational Pendulum + 2D Soft-Body Edition)
 *
 * ============================================================================
 * CANONICAL GRAVITY & ROTATIONAL SIGN CONVENTION
 * ============================================================================
 * Canvas coordinate space: +X points to viewer's RIGHT, +Y points DOWN.
 * Total head roll in canvas space (clockwise-positive):
 *   totalHeadRollRad = (ParamBodyAngleZ * 0.52 * PI / 180) + (ParamAngleZ * 0.78 * PI / 180)
 *
 * Hair / Cloth deflection sign convention:
 *   +angle (+ParamHair*, +ParamSkirtSway, +ParamRibbonSway)
 *     = strand swings toward viewer's RIGHT (+X in local head/body frame,
 *       i.e. counter-clockwise -angle rotation in canvas +Y-down coordinates).
 *   -angle (-ParamHair*, -ParamSkirtSway, -ParamRibbonSway)
 *     = strand swings toward viewer's LEFT (-X in local head/body frame,
 *       i.e. clockwise +angle rotation in canvas +Y-down coordinates).
 *
 * Physical consequence checks:
 *   1. Gravity: when head tilts CLOCKWISE (totalHeadRollRad > 0), world gravity (0, +1)
 *      in head-local space points toward +X -> gravityTarget = +totalHeadRollRad.
 *   2. Linear inertia: when head accelerates toward viewer's RIGHT (aX > 0), hanging hair
 *      lags toward viewer's LEFT -> -aX.
 *   3. Angular inertia: when head accelerates CLOCKWISE rapidly (alphaZ > 0), hair hanging
 *      below the pivot lags toward viewer's RIGHT -> +alphaZ.
 *   4. Child-segment coupling: child segments receive true negative inertial lag from
 *      parent angular acceleration (-parentAngAccel), producing authentic cascading S-waves.
 * ============================================================================
 */

const DEG2RAD = Math.PI / 180;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

interface BustProfile {
  stiffnessX: number;
  stiffnessY: number;
  dampingX: number;
  dampingY: number;
  scale: number;
}

const CHARACTER_BUST_PROFILES: Record<StudioCharacter['id'], BustProfile> = {
  knight: {
    // Slightly firmer, armor-damped chest response
    stiffnessX: 60,
    stiffnessY: 68,
    dampingX: 5.8,
    dampingY: 5.5,
    scale: 0.68,
  },
  goth: {
    // Supple corset-framed soft-body bounce
    stiffnessX: 34,
    stiffnessY: 38,
    dampingX: 3.3,
    dampingY: 3.1,
    scale: 1.12,
  },
  punk: {
    // Lively, athletic supple bounce
    stiffnessX: 38,
    stiffnessY: 42,
    dampingX: 3.5,
    dampingY: 3.3,
    scale: 1.08,
  },
  langcore: {
    // Balanced studio default
    stiffnessX: 46,
    stiffnessY: 50,
    dampingX: 4.3,
    dampingY: 4.1,
    scale: 0.92,
  },
};

export class Live2DPhysicsEngine {
  // 1-stage Bangs (lighter gravity weight 0.55 so bangs frame the forehead cleanly)
  private hairFrontChain = new RotationalPendulumChain([
    {
      length: 0.82,
      reaction: 0.92,
      damping: 5.4,
      stiffness: 20,
      gravityWeight: 0.55,
      scale: 1.65,
      minAngle: -0.78,
      maxAngle: 0.78,
      minOutput: -1.2,
      maxOutput: 1.2,
    },
  ]);

  // Independent 2-stage Viewer-Right Side Hair (hair_side_L):
  // Freely hangs straight down outward +X up to +1.25; tightly guarded inward (-0.24) so it NEVER covers the eyes!
  private hairSideLChain = new RotationalPendulumChain([
    {
      length: 0.95,
      reaction: 1.05,
      damping: 4.4,
      stiffness: 6.5,
      gravityWeight: 1.0,
      scale: 1.75,
      minAngle: -0.14,
      maxAngle: 0.98,
      minOutput: -0.22,
      maxOutput: 1.25,
    },
    {
      length: 1.24,
      reaction: 1.22,
      damping: 3.6,
      stiffness: 18,
      gravityWeight: 1.05,
      scale: 2.05,
      minAngle: -0.12,
      maxAngle: 1.05,
      minOutput: -0.20,
      maxOutput: 1.25,
    },
  ]);

  // Independent 2-stage Viewer-Left Side Hair (hair_side_R):
  // Exact mirror: freely hangs straight down outward -X to -1.25; tightly guarded inward (+0.22) off the eyes!
  private hairSideRChain = new RotationalPendulumChain([
    {
      length: 0.95,
      reaction: 1.05,
      damping: 4.4,
      stiffness: 6.5,
      gravityWeight: 1.0,
      scale: 1.75,
      minAngle: -0.98,
      maxAngle: 0.14,
      minOutput: -1.25,
      maxOutput: 0.22,
    },
    {
      length: 1.24,
      reaction: 1.22,
      damping: 3.6,
      stiffness: 18,
      gravityWeight: 1.05,
      scale: 2.05,
      minAngle: -1.05,
      maxAngle: 0.12,
      minOutput: -1.25,
      maxOutput: 0.20,
    },
  ]);

  // 2-stage Heavy Long Back Hair (strong gravity 1.05, supple root hinge so long hair hangs true vertical!)
  private hairBackChain = new RotationalPendulumChain([
    {
      length: 1.18,
      reaction: 0.94,
      damping: 4.0,
      stiffness: 5.5,
      gravityWeight: 1.05,
      scale: 1.65,
      minAngle: -1.05,
      maxAngle: 1.05,
      minOutput: -1.25,
      maxOutput: 1.25,
    },
    {
      length: 1.48,
      reaction: 1.12,
      damping: 3.3,
      stiffness: 15,
      gravityWeight: 1.08,
      scale: 1.95,
      minAngle: -1.15,
      maxAngle: 1.15,
      minOutput: -1.25,
      maxOutput: 1.25,
    },
  ]);

  // Springy upright Ahoge stalk (+ParamAhoge = CW lean right; gravity droops WITH tilt, snap lags opposite!)
  private ahogeChain = new RotationalPendulumChain([
    {
      length: 0.62,
      reaction: 1.45,
      damping: 3.2,
      stiffness: 28,
      gravityWeight: 0.34,
      scale: 1.85,
      minAngle: -0.92,
      maxAngle: 0.92,
      minOutput: -1.2,
      maxOutput: 1.2,
    },
  ]);

  // Heavy Pleated Skirt cloth pendulum (gravity +bodyRollRad + body accel + wind)
  private skirtChain = new RotationalPendulumChain([
    {
      length: 1.42,
      reaction: 0.95,
      damping: 3.9,
      stiffness: 12,
      gravityWeight: 0.92,
      scale: 2.1,
      minAngle: -0.82,
      maxAngle: 0.82,
      minOutput: -1.2,
      maxOutput: 1.2,
    },
  ]);

  // Light Dangling Ribbons & Cape/Pouch 2-stage pendulum (lively wind & follow-through)
  private ribbonChain = new RotationalPendulumChain([
    {
      length: 1.08,
      reaction: 1.18,
      damping: 3.5,
      stiffness: 11,
      gravityWeight: 0.95,
      scale: 1.9,
      minAngle: -0.95,
      maxAngle: 0.95,
      minOutput: -1.2,
      maxOutput: 1.2,
    },
    {
      length: 1.38,
      reaction: 1.38,
      damping: 2.9,
      stiffness: 19,
      gravityWeight: 0.98,
      scale: 2.2,
      minAngle: -1.1,
      maxAngle: 1.1,
      minOutput: -1.2,
      maxOutput: 1.2,
    },
  ]);

  // Vertical hair bounce spring (nods, breathing, updraft wind, audio beats)
  private hairBounceSpring = new SpringDamper2D({
    stiffnessX: 52,
    stiffnessY: 48,
    dampingX: 5.0,
    dampingY: 4.3,
    maxX: 1.25,
    maxY: 1.25,
    couplingXY: 0.06,
  });

  // Coupled 2D Soft-Body Bust Physics
  private bustSpring = new SpringDamper2D({
    stiffnessX: CHARACTER_BUST_PROFILES.langcore.stiffnessX,
    stiffnessY: CHARACTER_BUST_PROFILES.langcore.stiffnessY,
    dampingX: CHARACTER_BUST_PROFILES.langcore.dampingX,
    dampingY: CHARACTER_BUST_PROFILES.langcore.dampingY,
    maxX: 1.25,
    maxY: 1.25,
    couplingXY: 0.14,
  });
  private bustProfileScale = CHARACTER_BUST_PROFILES.langcore.scale;

  // Shoulder lift & hip sway organic secondary motion springs
  private shoulderSpring = new SpringDamper2D({
    stiffnessX: 42,
    stiffnessY: 46,
    dampingX: 5.2,
    dampingY: 5.0,
    maxX: 1.25,
    maxY: 1.25,
    couplingXY: 0.02,
  });

  // High-frequency crisp accent chains (cat ears, liquid eye jelly, outer lashes)
  private catEarChain = new MultiPendulumChain([
    { length: 0.6, reaction: 1.25, damping: 5.4, stiffness: 88, scale: 1.0 },
  ]);

  private eyeJellyXChain = new MultiPendulumChain([
    { length: 0.55, reaction: 1.35, damping: 4.2, stiffness: 95, scale: 1.0 },
  ]);

  private eyeJellyYChain = new MultiPendulumChain([
    { length: 0.55, reaction: 1.45, damping: 4.0, stiffness: 98, scale: 1.0 },
  ]);

  private lashWiggleChain = new MultiPendulumChain([
    { length: 0.45, reaction: 1.5, damping: 5.8, stiffness: 120, scale: 1.0 },
  ]);

  // Previous pose state
  private prevAngleX = 0;
  private prevAngleY = 0;
  private prevAngleZ = 0;
  private prevBodyX = 0;
  private prevBodyY = 0;
  private prevBodyZ = 0;
  private prevHeadRollRad = 0;
  private prevBodyRollRad = 0;
  private prevBreath = 0.5;
  private prevArmL = 0;
  private prevArmR = 0;
  private prevGazeX = 0;
  private prevGazeY = 0;
  private prevEyeOpen = 1;

  // Smoothed velocity state (for clean, spike-free acceleration derivatives)
  private smoothVx = 0;
  private smoothVy = 0;
  private smoothVz = 0;
  private smoothVbx = 0;
  private smoothVby = 0;
  private smoothVbz = 0;
  private smoothOmegaHeadZ = 0;
  private smoothOmegaBodyZ = 0;
  private smoothVBreath = 0;

  // Smoothed acceleration state
  private smoothAx = 0;
  private smoothAy = 0;
  private smoothAbx = 0;
  private smoothAby = 0;
  private smoothAbz = 0;
  private smoothAlphaHeadZ = 0;
  private smoothAlphaBodyZ = 0;
  private smoothABreath = 0;

  // External forces & beat groove
  private externalWindX = 0;
  private externalWindY = 0;
  private earTwitchLevel = 0;
  private beatPulseLevel = 0;
  private prevBeatPulse = 0;
  private beatGrooveSign = 1;

  private elapsed = 0;
  private blinkTimer = 2.4;
  private blinkPhase = -1;

  public setCharacterProfile(id: StudioCharacter['id']): void {
    const profile = CHARACTER_BUST_PROFILES[id] ?? CHARACTER_BUST_PROFILES.langcore;
    this.bustProfileScale = profile.scale;
    this.bustSpring.setConfig({
      stiffnessX: profile.stiffnessX,
      stiffnessY: profile.stiffnessY,
      dampingX: profile.dampingX,
      dampingY: profile.dampingY,
    });
  }

  /**
   * Sets external wind vector (e.g. for Ultimate updrafts or Wind Fan tool).
   * +wx blows toward viewer's RIGHT, +wy blows UPWARD (lifts hair/skirt).
   */
  public setExternalWind(wx: number, wy: number): void {
    this.externalWindX = clamp(wx, -8, 8);
    this.externalWindY = clamp(wy, -8, 8);
  }

  /**
   * Sets periodic cat-ear / headgear twitch impulse in [-1, 1] (driven by SoftPartsRig).
   */
  public setEarTwitch(twitch: number): void {
    this.earTwitchLevel = Number.isFinite(twitch) ? clamp(twitch, -1, 1) : 0;
  }

  /**
   * Injects a localized cursor poke / flick impulse into the matching physics chain(s).
   * vx > 0 flicks toward viewer's RIGHT; vy > 0 flicks DOWNWARD.
   */
  public injectPoke(partId: string, vx: number, vy: number): void {
    const id = partId.toLowerCase();
    const ix = clamp(vx, -12, 12);
    const iy = clamp(vy, -12, 12);

    if (id.includes('ahoge')) {
      this.ahogeChain.injectImpulse(ix * 1.35 + iy * 0.45);
      this.hairFrontChain.injectImpulse(ix * 0.35);
      return;
    }
    if (id.includes('bang') || id.includes('hair_front')) {
      this.hairFrontChain.injectImpulse(ix * 1.15);
      this.hairBounceSpring.injectImpulse(ix * 0.35, iy * 0.95);
      return;
    }
    if (id === 'hair_side_l' || id.includes('side_l') || id.includes('hair_l')) {
      this.hairSideLChain.injectImpulse(ix * 1.25);
      this.hairBounceSpring.injectImpulse(ix * 0.25, iy * 0.8);
      return;
    }
    if (id === 'hair_side_r' || id.includes('side_r') || id.includes('hair_r')) {
      this.hairSideRChain.injectImpulse(ix * 1.25);
      this.hairBounceSpring.injectImpulse(ix * 0.25, iy * 0.8);
      return;
    }
    if (id.includes('back_hair') || id.includes('hair_back')) {
      this.hairBackChain.injectImpulse(ix * 1.15);
      this.hairBounceSpring.injectImpulse(ix * 0.2, iy * 0.65);
      return;
    }
    if (id.includes('cape') || id.includes('ribbon') || id.includes('pouch') || id.includes('scarf')) {
      this.ribbonChain.injectImpulse(ix * 1.35);
      this.skirtChain.injectImpulse(ix * 0.55);
      return;
    }
    if (id.includes('skirt') || id.includes('dress') || id.includes('coat')) {
      this.skirtChain.injectImpulse(ix * 1.15);
      this.ribbonChain.injectImpulse(ix * 0.85);
      return;
    }
    if (id.includes('cat_ear') || id.includes('ear') || id.includes('headband') || id.includes('crown') || id.includes('hat')) {
      this.ahogeChain.injectImpulse(ix * 0.85 - iy * 0.65);
      this.hairBounceSpring.injectImpulse(ix * 0.3, iy * 0.75);
      return;
    }
    if (id.includes('bust') || id.includes('chest') || id.includes('torso') || id.includes('body')) {
      this.bustSpring.injectImpulse(ix * 1.15, iy * 1.25);
      this.shoulderSpring.injectImpulse(ix * 0.2, -Math.abs(iy) * 0.35);
      return;
    }

    // Generic soft fallback so poking any region gives tactile feedback
    this.hairSideLChain.injectImpulse(ix * 0.55);
    this.hairSideRChain.injectImpulse(ix * 0.55);
    this.hairFrontChain.injectImpulse(ix * 0.5);
    this.hairBounceSpring.injectImpulse(ix * 0.2, iy * 0.55);
  }

  /**
   * Injects rhythmic audio beat pulse (0..1) into bust, hair bounce, shoulders, ahoge, and ribbons.
   */
  public injectBeat(beatPulse: number): void {
    const p = clamp(beatPulse, 0, 1);
    const rising = p - this.prevBeatPulse;
    this.beatPulseLevel = Math.max(this.beatPulseLevel, p);

    if (rising > 0.16 && p > 0.32) {
      this.beatGrooveSign = -this.beatGrooveSign;
      const kick = Math.min(1, rising * 1.65);
      this.bustSpring.injectImpulse(this.beatGrooveSign * kick * 1.35, kick * 2.45);
      this.hairBounceSpring.injectImpulse(this.beatGrooveSign * kick * 0.45, kick * 2.2);
      this.ahogeChain.injectImpulse(this.beatGrooveSign * kick * 2.1);
      this.hairSideLChain.injectImpulse(this.beatGrooveSign * kick * 0.95);
      this.hairSideRChain.injectImpulse(this.beatGrooveSign * kick * 0.95);
      this.ribbonChain.injectImpulse(this.beatGrooveSign * kick * 1.1);
      this.shoulderSpring.injectImpulse(this.beatGrooveSign * kick * 0.4, kick * 1.35);
    }

    this.prevBeatPulse = p;
  }

  public reset(): void {
    this.hairFrontChain.reset();
    this.hairSideLChain.reset();
    this.hairSideRChain.reset();
    this.hairBackChain.reset();
    this.ahogeChain.reset();
    this.skirtChain.reset();
    this.ribbonChain.reset();
    this.hairBounceSpring.reset();
    this.bustSpring.reset();
    this.shoulderSpring.reset();
    this.catEarChain.reset();
    this.eyeJellyXChain.reset();
    this.eyeJellyYChain.reset();
    this.lashWiggleChain.reset();

    this.smoothVx = 0;
    this.smoothVy = 0;
    this.smoothVz = 0;
    this.smoothVbx = 0;
    this.smoothVby = 0;
    this.smoothVbz = 0;
    this.smoothOmegaHeadZ = 0;
    this.smoothOmegaBodyZ = 0;
    this.smoothVBreath = 0;
    this.smoothAx = 0;
    this.smoothAy = 0;
    this.smoothAbx = 0;
    this.smoothAby = 0;
    this.smoothAbz = 0;
    this.smoothAlphaHeadZ = 0;
    this.smoothAlphaBodyZ = 0;
    this.smoothABreath = 0;

    this.externalWindX = 0;
    this.externalWindY = 0;
    this.earTwitchLevel = 0;
    this.beatPulseLevel = 0;
    this.prevBeatPulse = 0;
    this.blinkPhase = -1;
    this.blinkTimer = 2.2;
  }

  public update(
    dtRaw: number,
    input: ParamValues,
    config: PhysicsConfig,
    allowAutoBlink: boolean,
    earTwitch = 0,
    allowAutoBreath = true
  ): ParamValues {
    const dt = clamp(dtRaw, 0.001, 0.05);
    this.elapsed += dt;

    const out: ParamValues = { ...input };

    // 1. Natural Breathing cycle (skipped when LivelyIdle already drives uneven physiological breathing!)
    if (config.breathEnabled && allowAutoBreath) {
      const wave = 0.5 + 0.5 * Math.sin(this.elapsed * 1.82 * config.breathSpeed);
      out.ParamBreath = clamp(wave * Math.min(1.4, config.breathAmp), 0, 1);
    }

    // 2. Cybernetic Cat-Ear LED subtle alive pulse
    if (config.ledPulse) {
      const pulse = 0.09 * Math.sin(this.elapsed * 2.55) + 0.03 * Math.sin(this.elapsed * 5.2);
      out.ParamCatEarGlow = clamp(out.ParamCatEarGlow + pulse, 0, 1.5);
    }

    // 3. Natural Asymmetric Anime Auto-Blink (occasional double-blink!)
    if (config.autoBlink && allowAutoBlink) {
      if (this.blinkPhase < 0) {
        this.blinkTimer -= dt;
        if (this.blinkTimer <= 0) {
          this.blinkPhase = 0;
          const isDoubleBlink = Math.random() < 0.16;
          const jitter = 0.65 + Math.random() * 0.7;
          this.blinkTimer = isDoubleBlink ? 0.28 : Math.max(1.2, config.blinkInterval * jitter);
        }
      } else {
        const blinkDuration = 0.19;
        this.blinkPhase += dt / blinkDuration;
        if (this.blinkPhase >= 1) {
          this.blinkPhase = -1;
        } else {
          const p = this.blinkPhase;
          const closedAmount =
            p < 0.36
              ? Math.sin((p / 0.36) * (Math.PI / 2))
              : Math.cos(((p - 0.36) / 0.64) * (Math.PI / 2));
          const mult = Math.max(0, 1 - closedAmount);
          out.ParamEyeLOpen *= mult;
          out.ParamEyeROpen *= mult;
        }
      }
    }

    // Compute canonical head & body roll angles in radians (CW-positive, matched 1:1 with webglRenderer!)
    const totalHeadRollRad =
      out.ParamBodyAngleZ * 0.68 * DEG2RAD + out.ParamAngleZ * 0.88 * DEG2RAD;
    const bodyRollRad = out.ParamBodyAngleZ * 0.68 * DEG2RAD;

    // 4. Rotational Pendulum & Soft-Body Physics3 Simulation
    if (config.enabled) {
      // Silky derivative low-pass filters (eliminates webcam micro-jitter while preserving full juicy swing!)
      const alphaV = 1 - Math.exp(-dt * 14);
      const alphaA = 1 - Math.exp(-dt * 9.5);

      const rawVx = clamp((out.ParamAngleX - this.prevAngleX) / dt, -260, 260);
      const rawVy = clamp((out.ParamAngleY - this.prevAngleY) / dt, -260, 260);
      const rawVz = clamp((out.ParamAngleZ - this.prevAngleZ) / dt, -260, 260);
      const rawVbx = clamp((out.ParamBodyAngleX - this.prevBodyX) / dt, -140, 140);
      const rawVby = clamp((out.ParamBodyAngleY - this.prevBodyY) / dt, -120, 120);
      const rawVbz = clamp((out.ParamBodyAngleZ - this.prevBodyZ) / dt, -140, 140);
      const rawOmegaHeadZ = clamp((totalHeadRollRad - this.prevHeadRollRad) / dt, -8, 8);
      const rawOmegaBodyZ = clamp((bodyRollRad - this.prevBodyRollRad) / dt, -6, 6);
      const rawVBreath = clamp((out.ParamBreath - this.prevBreath) / dt, -6, 6);

      const prevSVx = this.smoothVx;
      const prevSVy = this.smoothVy;
      const prevSVbx = this.smoothVbx;
      const prevSVby = this.smoothVby;
      const prevSVbz = this.smoothVbz;
      const prevSOmegaHeadZ = this.smoothOmegaHeadZ;
      const prevSOmegaBodyZ = this.smoothOmegaBodyZ;
      const prevSVBreath = this.smoothVBreath;

      this.smoothVx += (rawVx - this.smoothVx) * alphaV;
      this.smoothVy += (rawVy - this.smoothVy) * alphaV;
      this.smoothVz += (rawVz - this.smoothVz) * alphaV;
      this.smoothVbx += (rawVbx - this.smoothVbx) * alphaV;
      this.smoothVby += (rawVby - this.smoothVby) * alphaV;
      this.smoothVbz += (rawVbz - this.smoothVbz) * alphaV;
      this.smoothOmegaHeadZ += (rawOmegaHeadZ - this.smoothOmegaHeadZ) * alphaV;
      this.smoothOmegaBodyZ += (rawOmegaBodyZ - this.smoothOmegaBodyZ) * alphaV;
      this.smoothVBreath += (rawVBreath - this.smoothVBreath) * alphaV;

      // Filtered smooth accelerations (true d²q/dt², clamped to prevent dt spikes)
      const rawAx = clamp((this.smoothVx - prevSVx) / dt, -1200, 1200);
      const rawAy = clamp((this.smoothVy - prevSVy) / dt, -1200, 1200);
      const rawAbx = clamp((this.smoothVbx - prevSVbx) / dt, -700, 700);
      const rawAby = clamp((this.smoothVby - prevSVby) / dt, -700, 700);
      const rawAbz = clamp((this.smoothVbz - prevSVbz) / dt, -700, 700);
      const rawAlphaHeadZ = clamp((this.smoothOmegaHeadZ - prevSOmegaHeadZ) / dt, -48, 48);
      const rawAlphaBodyZ = clamp((this.smoothOmegaBodyZ - prevSOmegaBodyZ) / dt, -36, 36);
      const rawABreath = clamp((this.smoothVBreath - prevSVBreath) / dt, -28, 28);

      this.smoothAx += (rawAx - this.smoothAx) * alphaA;
      this.smoothAy += (rawAy - this.smoothAy) * alphaA;
      this.smoothAbx += (rawAbx - this.smoothAbx) * alphaA;
      this.smoothAby += (rawAby - this.smoothAby) * alphaA;
      this.smoothAbz += (rawAbz - this.smoothAbz) * alphaA;
      this.smoothAlphaHeadZ += (rawAlphaHeadZ - this.smoothAlphaHeadZ) * alphaA;
      this.smoothAlphaBodyZ += (rawAlphaBodyZ - this.smoothAlphaBodyZ) * alphaA;
      this.smoothABreath += (rawABreath - this.smoothABreath) * alphaA;

      const vArmL = clamp((out.ParamArmL - this.prevArmL) / dt, -14, 14);
      const vArmR = clamp((out.ParamArmR - this.prevArmR) / dt, -14, 14);
      const vgx = clamp((out.ParamEyeBallX - this.prevGazeX) / dt, -25, 25);
      const vgy = clamp((out.ParamEyeBallY - this.prevGazeY) / dt, -25, 25);
      const avgEyeOpen = (out.ParamEyeLOpen + out.ParamEyeROpen) * 0.5;
      const vEyeOpen = clamp((avgEyeOpen - this.prevEyeOpen) / dt, -30, 30);

      const kMult = config.hairStiffness;
      const dMult = config.hairDamping;
      const clothMult = config.clothIntensity;
      const jellyMult = config.eyeJellyIntensity;
      const bustMult = config.bustIntensity ?? 1.0;
      const windStrength = config.windStrength ?? 0.18;
      const gravityStrength = config.gravityStrength ?? 1.0;

      // Multi-frequency organic studio wind gusts + external wind (Ultimate updrafts / Wind Fan)
      const gustEnvelope = 0.65 + 0.35 * Math.sin(this.elapsed * 0.55 + 0.4);
      const ambientWindX =
        (Math.sin(this.elapsed * 1.45) * 0.58 +
          Math.sin(this.elapsed * 2.85 + 1.1) * 0.27 +
          Math.sin(this.elapsed * 5.1 + 2.3) * 0.15) *
        gustEnvelope *
        windStrength *
        5.5;
      const ambientWindSideAlt =
        Math.sin(this.elapsed * 1.85 + 1.6) * gustEnvelope * windStrength * 1.45;
      const totalWindX = ambientWindX + this.externalWindX * 2.6;
      const totalWindY = this.externalWindY;

      // Head linear acceleration (+X right, +Y down) + gentle air-drag from steady head turn velocity
      // Turning head right (ParamAngleX increases) translates hair toward +X; looking down (ParamAngleY decreases) accelerates +Y
      const headLinAccelX =
        this.smoothAx * 0.022 +
        this.smoothVx * 0.068 +
        this.smoothAbx * 0.026 +
        this.smoothVbx * 0.075;
      const headLinAccelY = -(this.smoothAy * 0.018 + this.smoothAby * 0.022);
      // Angular acceleration + velocity drag for crisp CW/CCW roll follow-through
      const headAngAccelZ = this.smoothAlphaHeadZ * 0.85 + this.smoothOmegaHeadZ * 2.4;

      // 4a. Front Bangs (1-stage, lighter gravity weight 0.55)
      const [hf] = this.hairFrontChain.step(
        dt,
        totalHeadRollRad,
        headLinAccelX * 0.82,
        headLinAccelY * 0.85,
        headAngAccelZ * 0.72,
        totalWindX * 0.72,
        kMult,
        dMult,
        gravityStrength
      );
      out.ParamHairFront = hf;

      // 4b. Independent 2-stage Side Hair L (viewer-right, outward +1.25 / inward -0.52)
      const [hsl1, hsl2] = this.hairSideLChain.step(
        dt,
        totalHeadRollRad,
        headLinAccelX * 1.08,
        headLinAccelY,
        headAngAccelZ * 1.05,
        totalWindX + ambientWindSideAlt,
        kMult,
        dMult,
        gravityStrength
      );
      out.ParamHairSideL1 = hsl1;
      out.ParamHairSideL2 = hsl2;

      // 4c. Independent 2-stage Side Hair R (viewer-left, outward -1.25 / inward +0.52)
      const [hsr1, hsr2] = this.hairSideRChain.step(
        dt,
        totalHeadRollRad,
        headLinAccelX * 1.08,
        headLinAccelY,
        headAngAccelZ * 1.05,
        totalWindX - ambientWindSideAlt * 0.85,
        kMult,
        dMult,
        gravityStrength
      );
      out.ParamHairSideR1 = hsr1;
      out.ParamHairSideR2 = hsr2;

      // Legacy backwards-compatible average side hair params
      out.ParamHairSide1 = clamp((hsl1 + hsr1) * 0.5, -1.2, 1.2);
      out.ParamHairSide2 = clamp((hsl2 + hsr2) * 0.5, -1.2, 1.2);

      // 4d. Heavy Long Back Hair 2-stage chain (strong gravity 0.95 + subtle yaw drape)
      const backGravityTarget = totalHeadRollRad - (out.ParamAngleX / 30) * 0.14;
      const [hb1, hb2] = this.hairBackChain.step(
        dt,
        backGravityTarget,
        headLinAccelX * 0.94,
        headLinAccelY * 0.9,
        headAngAccelZ * 0.95,
        totalWindX * 1.15,
        kMult,
        dMult,
        gravityStrength
      );
      out.ParamHairBack1 = hb1;
      out.ParamHairBack2 = hb2;

      // 4e. Playful Upright Ahoge stalk (reacts to pitch/yaw/roll/happy/wind + sympathetic ear twitch)
      const activeEarTwitch = clamp(
        this.earTwitchLevel + (Number.isFinite(earTwitch) ? earTwitch : 0),
        -1,
        1
      );
      const earTwitchDrive = activeEarTwitch * config.earBounce;
      const happyPerk = ((out.ParamEyeLSmile + out.ParamEyeRSmile) * 0.5) * 0.18;
      const ahogeLinAccelX = headLinAccelX * 1.22 - this.smoothVy * 0.045;
      const [ahogeOut] = this.ahogeChain.step(
        dt,
        totalHeadRollRad * 0.85 + happyPerk,
        ahogeLinAccelX,
        headLinAccelY,
        headAngAccelZ * 1.25,
        totalWindX * 1.45 + earTwitchDrive * 2.2,
        kMult,
        dMult,
        gravityStrength
      );
      out.ParamAhoge = ahogeOut;

      // 4f. Vertical Hair Bounce Spring (nods d²AngleY/dt², body pitch, breathing, updraft wind, beats)
      const hairBounceTargetY = clamp(
        -totalWindY * 0.16 - (out.ParamBreath - 0.5) * 0.08,
        -0.65,
        0.65
      );
      const hairBounceForceY =
        this.smoothAy * 0.036 +
        this.smoothAby * 0.048 +
        this.smoothVy * 0.042 +
        this.smoothVBreath * 1.65 +
        this.beatPulseLevel * 1.8;
      const [, bounceY] = this.hairBounceSpring.step(
        dt,
        0,
        hairBounceTargetY,
        0,
        hairBounceForceY,
        kMult,
        dMult
      );
      out.ParamHairBounceY = clamp(bounceY, -1.25, 1.25);

      // 4g. Coupled 2D Soft-Body Bust Physics (breathing, pitch accel, yaw/roll accel, arm swing, gravity, beats)
      const bustTargetX = clamp(bodyRollRad * 0.45 * gravityStrength, -0.45, 0.45);
      const bustTargetY = clamp(
        (out.ParamBreath - 0.5) * 0.16 + Math.abs(bodyRollRad) * 0.06 * gravityStrength,
        -0.35,
        0.35
      );
      const bustForceX =
        -this.smoothAbx * 0.044 -
        this.smoothAbz * 0.052 -
        this.smoothVbx * 0.07 -
        this.smoothVbz * 0.095 +
        (vArmL + vArmR) * 0.55;
      const bustForceY =
        this.smoothABreath * 1.95 +
        this.smoothVBreath * 1.45 +
        this.smoothAy * 0.022 +
        this.smoothAby * 0.058 +
        this.smoothVby * 0.065 +
        this.beatPulseLevel * 1.9;
      const [bxRaw, byRaw] = this.bustSpring.step(
        dt,
        bustTargetX,
        bustTargetY,
        bustForceX,
        bustForceY,
        1.0,
        1.0
      );
      const bustScale = bustMult * this.bustProfileScale;
      out.ParamBustX = clamp(bxRaw * bustScale, -1.25, 1.25);
      out.ParamBustY = clamp(byRaw * bustScale, -1.25, 1.25);

      // 4h. Organic Shoulder Lift (breathing peaks, surprise eyeWide, happy/laugh, audio beat)
      const eyeWide = Math.max(0, avgEyeOpen - 1.0);
      const happyAvg = (out.ParamEyeLSmile + out.ParamEyeRSmile) * 0.5;
      const shoulderTargetY = clamp(
        (out.ParamBreath - 0.5) * 0.52 +
          eyeWide * 1.35 +
          happyAvg * 0.26 +
          out.ParamMouthOpenY * 0.14 +
          this.beatPulseLevel * 0.35,
        -0.8,
        1.15
      );
      const [, shoulderY] = this.shoulderSpring.step(
        dt,
        0,
        shoulderTargetY,
        0,
        this.smoothVBreath * 0.9,
        1.0,
        1.0
      );
      out.ParamShoulderLift = clamp(shoulderY, -1.25, 1.25);

      // 4i. Gentle Organic Hip Sway weight shift
      const organicHip =
        Math.sin(this.elapsed * 0.85) * 0.14 +
        Math.sin(this.elapsed * 1.7 + 0.6) * 0.04 +
        (out.ParamBodyAngleX / 15) * 0.36 +
        (out.ParamBodyAngleZ / 12) * 0.28 +
        this.beatGrooveSign * this.beatPulseLevel * 0.22;
      out.ParamHipSway = clamp(organicHip, -1.25, 1.25);

      // 4j. Cybernetic Cat Ears & Headgear (with autonomous SoftPartsRig twitch injection)
      const earImpulse =
        (-this.smoothVy * 0.036 + Math.abs(this.smoothVz) * 0.014) * 20 * config.earBounce +
        earTwitchDrive * 95;
      const earTarget = (out.ParamBreath - 0.5) * 0.14 * config.earBounce + earTwitchDrive * 0.22;
      const [earOut] = this.catEarChain.step(dt, earTarget, earImpulse, kMult, dMult);
      out.ParamCatEarBounce = earOut;

      // 4k. Eye Jelly 2D Liquid Wobble (gaze flicks, head movement, blink bounce)
      const jellyImpulseX = (-vgx * 0.95 - this.smoothVx * 0.016 - this.smoothVz * 0.018) * 18 * jellyMult;
      const jellyImpulseY = (-vgy * 0.95 + this.smoothVy * 0.018 + vEyeOpen * 0.55) * 18 * jellyMult;
      const [ejX] = this.eyeJellyXChain.step(dt, 0, jellyImpulseX, 1.0, 0.85);
      const [ejY] = this.eyeJellyYChain.step(dt, 0, jellyImpulseY, 1.0, 0.85);
      out.ParamEyeJellyX = ejX;
      out.ParamEyeJellyY = ejY;

      // 4l. Outer Eyelash Tip Micro-Wiggle
      const lashImpulse = (vEyeOpen * 0.72 - this.smoothVz * 0.018) * 16 * jellyMult;
      const [lashOut] = this.lashWiggleChain.step(dt, 0, lashImpulse, 1.0, 1.0);
      out.ParamLashWiggle = lashOut;

      // 4m. Pleated Skirt Heavy Cloth Pendulum (+bodyRollRad gravity + body accel + wind)
      const bodyLinAccelX =
        (this.smoothAbx * 0.038 + this.smoothVbx * 0.11 + this.smoothVx * 0.015) * clothMult;
      const bodyLinAccelY = -this.smoothAby * 0.025 * clothMult;
      const bodyAngAccelZ = (this.smoothAlphaBodyZ * 0.95 + this.smoothOmegaBodyZ * 2.5) * clothMult;
      const [skirtOut] = this.skirtChain.step(
        dt,
        bodyRollRad,
        bodyLinAccelX,
        bodyLinAccelY,
        bodyAngAccelZ,
        totalWindX * 0.88 * clothMult,
        kMult * 0.92,
        dMult,
        gravityStrength
      );
      out.ParamSkirtSway = clamp(skirtOut * clothMult, -1.2, 1.2);

      // 4n. Dangling Tech Ribbons, Cape & Hip Pouch 2-stage Pendulum
      const [, ribTip] = this.ribbonChain.step(
        dt,
        bodyRollRad * 1.08,
        bodyLinAccelX * 1.28,
        bodyLinAccelY * 1.1,
        bodyAngAccelZ * 1.25,
        totalWindX * 1.35 * clothMult,
        kMult * 0.86,
        dMult * 0.92,
        gravityStrength
      );
      out.ParamRibbonSway = clamp(ribTip * clothMult, -1.2, 1.2);

      // Decay sustained beat pulse smoothly
      this.beatPulseLevel *= Math.exp(-dt * 8.5);
    }

    this.prevAngleX = out.ParamAngleX;
    this.prevAngleY = out.ParamAngleY;
    this.prevAngleZ = out.ParamAngleZ;
    this.prevBodyX = out.ParamBodyAngleX;
    this.prevBodyY = out.ParamBodyAngleY;
    this.prevBodyZ = out.ParamBodyAngleZ;
    this.prevHeadRollRad = totalHeadRollRad;
    this.prevBodyRollRad = bodyRollRad;
    this.prevBreath = out.ParamBreath;
    this.prevArmL = out.ParamArmL;
    this.prevArmR = out.ParamArmR;
    this.prevGazeX = out.ParamEyeBallX;
    this.prevGazeY = out.ParamEyeBallY;
    this.prevEyeOpen = (out.ParamEyeLOpen + out.ParamEyeROpen) * 0.5;

    return out;
  }
}
