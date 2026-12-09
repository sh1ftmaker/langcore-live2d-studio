/**
 * Commercial-Grade Live2D Mathematical Deformation Primitives
 *
 * Implements the exact mathematical foundations used in Live2D Cubism & Inochi2D:
 * 1. 2D Cubic Bezier Warp Deformer (4x4 Bernstein polynomial surface FFD)
 * 2. 1D Cubic Bezier Path Deformer (for silky-smooth eyelids, lashes, brows & AIUEO lips)
 * 3. Live2D Physics3 Coupled Multi-Stage Pendulum Chain (N-node damped angular ODE)
 * 4. RotationalPendulumChain (2-substep coupled 2D angular pendulum with true gravity & S-wave lag)
 * 5. SpringDamper2D (2-substep 2D damped harmonic oscillator for soft-body bust & vertical bounce)
 * 6. One-Euro Adaptive Low-Pass Filter (gold-standard jitter-free zero-lag face tracking)
 */

export interface Vec2 {
  x: number;
  y: number;
}

/** Bernstein cubic basis polynomials B_0..B_3(t) */
function bernstein3(t: number): [number, number, number, number] {
  const s = 1 - t;
  const s2 = s * s;
  const t2 = t * t;
  return [s2 * s, 3 * s2 * t, 3 * s * t2, t2 * t];
}

/**
 * Evaluates a 4x4 Cubic Bezier Warp Deformer (16 control-point delta offsets in pixels)
 * at normalized local ArtMesh coordinates (u, v) in [0, 1]^2.
 *
 * V'(u, v) = V(u, v) + sum_{i=0..3} sum_{j=0..3} B_i(u) * B_j(v) * dP_{j,i}
 */
export function evalCubicWarpDelta(
  u: number,
  v: number,
  gridDx: Float32Array | number[], // length 16 (row-major 4x4: j*4 + i)
  gridDy: Float32Array | number[]  // length 16
): [number, number] {
  const bu = bernstein3(u);
  const bv = bernstein3(v);
  let dx = 0;
  let dy = 0;
  for (let j = 0; j < 4; j++) {
    const wj = bv[j];
    const row = j * 4;
    for (let i = 0; i < 4; i++) {
      const w = wj * bu[i];
      dx += w * gridDx[row + i];
      dy += w * gridDy[row + i];
    }
  }
  return [dx, dy];
}

/**
 * Evaluates a 1D Cubic Bezier curve displacement along u in [0, 1].
 * Ideal for upper/lower eyelashes, double-eyelid creases, eyebrows, and AIUEO lips.
 */
export function evalBezierPath1D(
  u: number,
  p0: number,
  p1: number,
  p2: number,
  p3: number
): number {
  const [b0, b1, b2, b3] = bernstein3(u);
  return b0 * p0 + b1 * p1 + b2 * p2 + b3 * p3;
}

/**
 * Live2D Cubism Physics3 Coupled Multi-Stage Pendulum Chain
 *
 * Models N chained segments (Node 0 = root/top, Node N-1 = tip/hem).
 * Each child segment receives inertial acceleration from its parent segment,
 * producing authentic cascading lag waves for hair strands, pleated skirts, and ribbons!
 */
export interface PendulumNodeConfig {
  length: number;       // effective segment length (longer = slower, wider arc)
  reaction: number;     // responsiveness to input/parent impulse
  damping: number;      // air resistance / convergence speed
  stiffness: number;    // gravity/restoring stiffness
  scale: number;        // output multiplier
}

interface PendulumNodeState {
  angle: number;        // current normalized deflection (-1..1)
  vel: number;          // angular velocity
  prevAngle: number;
}

export class MultiPendulumChain {
  private nodes: PendulumNodeState[];
  private configs: PendulumNodeConfig[];

  constructor(configs: PendulumNodeConfig[]) {
    this.configs = configs;
    this.nodes = configs.map(() => ({ angle: 0, vel: 0, prevAngle: 0 }));
  }

  public reset(): void {
    for (const n of this.nodes) {
      n.angle = 0;
      n.vel = 0;
      n.prevAngle = 0;
    }
  }

  /**
   * Advances the coupled N-stage pendulum chain by dt seconds.
   * @param dt timestep (seconds)
   * @param targetAngle static gravity target (e.g. from head roll / body tilt)
   * @param rootImpulse dynamic inertial acceleration impulse from head/body velocity
   * @param stiffnessMult global stiffness multiplier from Studio Physics panel
   * @param dampingMult global damping multiplier from Studio Physics panel
   * @returns array of normalized deflections [-1..1] for each stage (root -> tip)
   */
  public step(
    dt: number,
    targetAngle: number,
    rootImpulse: number,
    stiffnessMult = 1,
    dampingMult = 1
  ): number[] {
    const out: number[] = new Array(this.nodes.length);
    let parentAccel = rootImpulse;
    let parentAngle = targetAngle;

    for (let i = 0; i < this.nodes.length; i++) {
      const cfg = this.configs[i];
      const st = this.nodes[i];
      st.prevAngle = st.angle;

      // Coupled restoring force toward parent + inertial lag from parent acceleration
      const k = (cfg.stiffness * stiffnessMult) / Math.max(0.35, cfg.length);
      const c = cfg.damping * dampingMult;
      const force = (parentAngle - st.angle) * k + parentAccel * cfg.reaction;

      st.vel += force * dt;
      st.vel *= Math.exp(-c * dt);
      st.angle += st.vel * dt;

      // Soft physical saturation clamp
      if (st.angle > 1.35) {
        st.angle = 1.35;
        st.vel *= -0.2;
      } else if (st.angle < -1.35) {
        st.angle = -1.35;
        st.vel *= -0.2;
      }

      // Pass cascading parent motion + lag down to child segment (i + 1)
      const segVel = (st.angle - st.prevAngle) / Math.max(0.001, dt);
      parentAccel = parentAccel * 0.45 + segVel * 0.95;
      parentAngle = st.angle * 0.85 + targetAngle * 0.15;

      out[i] = Math.max(-1.25, Math.min(1.25, st.angle * cfg.scale));
    }

    return out;
  }

  public getOutputs(): number[] {
    return this.nodes.map((n, i) => Math.max(-1.25, Math.min(1.25, n.angle * this.configs[i].scale)));
  }
}

/**
 * Configuration for one segment of a coupled 2D RotationalPendulumChain.
 *
 * Canonical Angle Sign Convention (canvas +X right, +Y down):
 *   +angle = segment swings toward viewer's RIGHT (+X in head/body local frame)
 *   -angle = segment swings toward viewer's LEFT  (-X in head/body local frame)
 */
export interface RotationalPendulumNodeConfig {
  length: number;          // effective segment length (longer = slower, wider sweep)
  reaction: number;        // responsiveness to linear/angular inertial acceleration & wind
  damping: number;         // angular velocity decay rate (1/s)
  stiffness: number;       // elastic hinge restoring stiffness toward parent/rest angle
  scale: number;           // scales radians -> normalized Live2D Param [-1.25..1.25]
  gravityWeight?: number;  // gravity torque multiplier (default 1.0; negative/low for upright ahoge)
  restAngle?: number;      // root rest angle in radians (default 0)
  minAngle?: number;       // lower angular limit in radians (default -1.35)
  maxAngle?: number;       // upper angular limit in radians (default +1.35)
  minOutput?: number;      // lower normalized output clamp (default -1.25)
  maxOutput?: number;      // upper normalized output clamp (default +1.25)
}

interface RotationalPendulumNodeState {
  angle: number;   // radians relative to hanging down in local frame
  vel: number;     // rad/s
  prevVel: number; // rad/s (for smooth angular acceleration propagation)
}

/**
 * True Coupled N-Segment 2D Rotational Pendulum Chain (2-substep semi-implicit Euler).
 *
 * Physics highlights:
 * - True nonlinear gravity torque: tau_g = sin(gravityTargetAngleRad - angle) * gStrength
 * - Elastic parent-child hinge torque: kHinge * (parentAngle - angle)
 * - True negative inertial lag from parent angular acceleration (-parentAngAccel * reaction)
 *   and root linear acceleration (-rootLinAccelX * cos(angle) * reaction), producing authentic S-waves
 * - Supports asymmetric cheek/neck collision limits and external impulse injection (pokes/beats/wind)
 */
export class RotationalPendulumChain {
  private nodes: RotationalPendulumNodeState[];
  private configs: RotationalPendulumNodeConfig[];

  constructor(configs: RotationalPendulumNodeConfig[]) {
    this.configs = configs;
    this.nodes = configs.map((c) => ({
      angle: c.restAngle ?? 0,
      vel: 0,
      prevVel: 0,
    }));
  }

  public reset(): void {
    for (let i = 0; i < this.nodes.length; i++) {
      this.nodes[i].angle = this.configs[i].restAngle ?? 0;
      this.nodes[i].vel = 0;
      this.nodes[i].prevVel = 0;
    }
  }

  /**
   * Injects an instantaneous angular velocity impulse (rad/s) into the chain
   * for cursor pokes, audio beats, or sudden wind gusts.
   */
  public injectImpulse(impulseVel: number, stageWeights?: number[]): void {
    const clamped = Math.max(-18, Math.min(18, impulseVel));
    for (let i = 0; i < this.nodes.length; i++) {
      const w = stageWeights && stageWeights[i] !== undefined ? stageWeights[i] : 0.78 + i * 0.34;
      const st = this.nodes[i];
      st.vel = Math.max(-24, Math.min(24, st.vel + clamped * w));
    }
  }

  /**
   * Advances the coupled N-segment pendulum chain using 2 substeps (subDt = dt * 0.5)
   * for unconditional stability even under high stiffness or rapid head shakes.
   *
   * @param dt timestep in seconds
   * @param gravityTargetAngleRad equilibrium gravity angle in local frame (radians; + = viewer's right)
   * @param rootLinAccelX root horizontal linear acceleration (+ = accelerating toward viewer's right)
   * @param rootLinAccelY root vertical linear acceleration (+ = accelerating downward)
   * @param rootAngAccelZ root clockwise angular acceleration (rad/s^2; + = CW snap, hanging hair lags +angle)
   * @param windForce horizontal wind force (+ = blowing toward viewer's right)
   * @param stiffnessMult global stiffness multiplier
   * @param dampingMult global damping multiplier
   * @param gravityMult global gravity strength multiplier
   * @returns normalized parameter outputs in [minOutput..maxOutput] (default [-1.25..1.25])
   */
  public step(
    dt: number,
    gravityTargetAngleRad: number,
    rootLinAccelX: number,
    rootLinAccelY: number,
    rootAngAccelZ: number,
    windForce: number,
    stiffnessMult = 1,
    dampingMult = 1,
    gravityMult = 1
  ): number[] {
    const safeDt = Math.min(Math.max(dt, 0.001), 0.05);
    const subDt = safeDt * 0.5;
    const safeStiff = Math.max(0.15, stiffnessMult);
    const safeDamp = Math.max(0.15, dampingMult);
    const safeGrav = Math.max(0, gravityMult);

    for (let sub = 0; sub < 2; sub++) {
      let parentAngle = 0;
      let parentAngAccel = 0;

      for (let i = 0; i < this.nodes.length; i++) {
        const cfg = this.configs[i];
        const st = this.nodes[i];
        const invLen = 1 / Math.max(0.35, cfg.length);
        const gravWeight = cfg.gravityWeight ?? 1.0;

        // 1. Nonlinear pendulum gravity torque pulling angle smoothly toward gravityTargetAngleRad
        const gStrength = 38.0 * gravWeight * safeGrav * invLen;
        const tauGravity = Math.sin(gravityTargetAngleRad - st.angle) * gStrength;

        // 2. Elastic hinge torque toward restAngle (root) or parentAngle (child)
        const targetHinge = i === 0 ? (cfg.restAngle ?? 0) : parentAngle;
        const kHinge = cfg.stiffness * safeStiff * invLen;
        const tauHinge = (targetHinge - st.angle) * kHinge;

        // 3. Linear head/body inertial lag (accelerating right whips hair/attachment left)
        const linScale = i === 0 ? 1.0 : 0.62;
        const tauLinX = -rootLinAccelX * Math.cos(st.angle) * cfg.reaction * linScale * invLen;
        const tauLinY = -rootLinAccelY * Math.sin(st.angle) * cfg.reaction * 0.5 * linScale * invLen;

        // 4. Exact Rigid-Body Angular Inertial Lag:
        //    - Because head/torso roots sit ABOVE the neck/body rotation pivot, tilting CW (+rootAngAccelZ)
        //      sweeps the attachment root rightward (+X), causing the attachment to lag LEFT (-angle)!
        //    - Child segments receive TRUE negative inertial lag from parent angular acceleration (-parentAngAccel).
        const tauAng =
          i === 0
            ? -rootAngAccelZ * cfg.reaction * 0.78 * invLen
            : -parentAngAccel * cfg.reaction * 0.44;

        // 5. Aerodynamic wind torque
        const tauWind = windForce * Math.cos(st.angle * 0.62) * cfg.reaction * invLen;

        // 6. Soft boundary cushion near asymmetric cheek/neck limits
        const minA = cfg.minAngle ?? -1.35;
        const maxA = cfg.maxAngle ?? 1.35;
        let tauWall = 0;
        const cushion = 0.1;
        if (st.angle < minA + cushion) {
          const pen = (minA + cushion) - st.angle;
          tauWall += pen * 42;
        } else if (st.angle > maxA - cushion) {
          const pen = st.angle - (maxA - cushion);
          tauWall -= pen * 42;
        }

        const totalTorque = Math.max(
          -180,
          Math.min(180, tauGravity + tauHinge + tauLinX + tauLinY + tauAng + tauWind + tauWall)
        );

        st.prevVel = st.vel;
        st.vel += totalTorque * subDt;
        st.vel *= Math.exp(-cfg.damping * safeDamp * subDt);
        st.vel = Math.max(-24, Math.min(24, st.vel));
        st.angle += st.vel * subDt;

        // Hard physical limit with gentle damped rest
        if (st.angle > maxA) {
          st.angle = maxA;
          if (st.vel > 0) st.vel *= -0.15;
        } else if (st.angle < minA) {
          st.angle = minA;
          if (st.vel < 0) st.vel *= -0.15;
        }

        // Propagate parent angle & angular acceleration down to child segment (i + 1)
        parentAngAccel = Math.max(-45, Math.min(45, (st.vel - st.prevVel) / subDt));
        parentAngle = st.angle;
      }
    }

    return this.getOutputs();
  }

  public getAngles(): number[] {
    return this.nodes.map((n) => n.angle);
  }

  public getOutputs(): number[] {
    const out: number[] = new Array(this.nodes.length);
    for (let i = 0; i < this.nodes.length; i++) {
      const cfg = this.configs[i];
      const lo = cfg.minOutput ?? -1.25;
      const hi = cfg.maxOutput ?? 1.25;
      out[i] = Math.max(lo, Math.min(hi, this.nodes[i].angle * cfg.scale));
    }
    return out;
  }
}

export interface SpringDamper2DConfig {
  stiffnessX: number;
  stiffnessY: number;
  dampingX: number;
  dampingY: number;
  maxX?: number;
  maxY?: number;
  couplingXY?: number; // slight vertical bounce triggered by horizontal velocity
}

/**
 * 2-Substep 2D Damped Harmonic Oscillator with soft hyperbolic saturation.
 * Ideal for soft-body bust physics (ParamBustX/Y) and vertical hair bounce (ParamHairBounceY).
 */
export class SpringDamper2D {
  public x = 0;
  public y = 0;
  public vx = 0;
  public vy = 0;
  private cfg: Required<SpringDamper2DConfig>;

  constructor(config: SpringDamper2DConfig) {
    this.cfg = {
      stiffnessX: config.stiffnessX,
      stiffnessY: config.stiffnessY,
      dampingX: config.dampingX,
      dampingY: config.dampingY,
      maxX: config.maxX ?? 1.25,
      maxY: config.maxY ?? 1.25,
      couplingXY: config.couplingXY ?? 0.08,
    };
  }

  public setConfig(partial: Partial<SpringDamper2DConfig>): void {
    this.cfg = { ...this.cfg, ...partial };
  }

  public reset(): void {
    this.x = 0;
    this.y = 0;
    this.vx = 0;
    this.vy = 0;
  }

  public injectImpulse(ix: number, iy: number): void {
    this.vx = Math.max(-18, Math.min(18, this.vx + ix));
    this.vy = Math.max(-18, Math.min(18, this.vy + iy));
  }

  private softSaturate(v: number, limit: number): number {
    if (limit <= 0) return 0;
    const norm = v / limit;
    return Math.tanh(norm) * limit;
  }

  public step(
    dt: number,
    targetX: number,
    targetY: number,
    forceX = 0,
    forceY = 0,
    stiffnessMult = 1,
    dampingMult = 1
  ): [number, number] {
    const safeDt = Math.min(Math.max(dt, 0.001), 0.05);
    const subDt = safeDt * 0.5;
    const kMult = Math.max(0.2, stiffnessMult);
    const dMult = Math.max(0.2, dampingMult);

    for (let sub = 0; sub < 2; sub++) {
      const kx = this.cfg.stiffnessX * kMult;
      const ky = this.cfg.stiffnessY * kMult;
      const crossY = -Math.abs(this.vx) * this.cfg.couplingXY * 1.4;

      const ax = Math.max(-160, Math.min(160, (targetX - this.x) * kx + forceX));
      const ay = Math.max(-160, Math.min(160, (targetY - this.y) * ky + forceY + crossY));

      this.vx += ax * subDt;
      this.vy += ay * subDt;
      this.vx *= Math.exp(-this.cfg.dampingX * dMult * subDt);
      this.vy *= Math.exp(-this.cfg.dampingY * dMult * subDt);
      this.vx = Math.max(-18, Math.min(18, this.vx));
      this.vy = Math.max(-18, Math.min(18, this.vy));

      this.x += this.vx * subDt;
      this.y += this.vy * subDt;

      // Soft physical bounds so state never runs away
      const hardX = this.cfg.maxX * 1.45;
      const hardY = this.cfg.maxY * 1.45;
      if (this.x > hardX) {
        this.x = hardX;
        if (this.vx > 0) this.vx *= -0.2;
      } else if (this.x < -hardX) {
        this.x = -hardX;
        if (this.vx < 0) this.vx *= -0.2;
      }
      if (this.y > hardY) {
        this.y = hardY;
        if (this.vy > 0) this.vy *= -0.2;
      } else if (this.y < -hardY) {
        this.y = -hardY;
        if (this.vy < 0) this.vy *= -0.2;
      }
    }

    return this.getValue();
  }

  public getValue(): [number, number] {
    return [
      this.softSaturate(this.x, this.cfg.maxX),
      this.softSaturate(this.y, this.cfg.maxY),
    ];
  }
}

/**
 * One-Euro Adaptive Low-Pass Filter (Casiez et al., CHI 2012)
 * Standard in pro VTuber face-tracking pipelines (VSeeFace / VBridger / Kalidokit):
 * eliminates micro-jitter when holding still while maintaining crisp zero-lag response on fast motion.
 */
export class OneEuroFilter {
  private xPrev: number | null = null;
  private dxPrev = 0;
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;

  constructor(minCutoff = 1.6, beta = 0.06, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / Math.max(0.001, dt));
  }

  public setParams(minCutoff: number, beta: number): void {
    this.minCutoff = minCutoff;
    this.beta = beta;
  }

  public reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
  }

  public filter(x: number, dt: number): number {
    if (this.xPrev === null) {
      this.xPrev = x;
      return x;
    }
    const dx = (x - this.xPrev) / Math.max(0.001, dt);
    const ad = this.alpha(this.dCutoff, dt);
    const dxHat = ad * dx + (1 - ad) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = this.alpha(cutoff, dt);
    const xHat = a * x + (1 - a) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}
