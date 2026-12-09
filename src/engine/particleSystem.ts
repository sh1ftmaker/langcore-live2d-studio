import type { StudioCharacter } from '../types/live2d';

export type FXCharacterId = StudioCharacter['id'];
export type FXQuality = 'ultra' | 'balanced' | 'classic';
export type FXBurstType = 'sparkle' | 'hearts' | 'steam' | 'petals' | 'sparks' | 'shock';

export interface FXAudioState {
  active: boolean;
  /** Overall normalized audio level (0..1) */
  level: number;
  /** Beat / bass transient pulse (0..1) */
  beatPulse: number;
  /** Optional 32-band normalized spectrum (0..1 each) */
  bands?: Float32Array | number[];
}

export interface FXComicState {
  angerVein: number;
  sweatdrop: number;
  shockLines: number;
  gloomShadow?: number;
  heartEyes?: number;
}

export interface FXUpdateState {
  characterId: FXCharacterId;
  quality: FXQuality;
  /** Model canvas dimensions (defaults to 864 x 1152) */
  canvasWidth?: number;
  canvasHeight?: number;
  /** Global ambient / ultimate wind vector */
  windX?: number;
  windY?: number;
  /** Head whip velocity for fluid particle swirl coupling */
  headVx?: number;
  headVz?: number;
  /** Live head center in canvas px (defaults to 432, 282) */
  headX?: number;
  headY?: number;
  /** Live head roll in radians (tilts anchored comic overlays with head) */
  headRollRad?: number;
  /** Live torso / halo center in canvas px (defaults to 432, 428) */
  torsoX?: number;
  torsoY?: number;
  /** Ultimate mode intensity (0..1) */
  ultimateIntensity?: number;
  /** Audio-reactive equalizer & beat state */
  audio?: Partial<FXAudioState>;
  /** Anime SDF comic overlay envelopes (0..1) */
  comic?: Partial<FXComicState>;
  /** Enable/disable continuous ambient emitters (default true) */
  ambientEnabled?: boolean;
}

const MAX_PARTICLES = 280;
const INSTANCE_STRIDE_FLOATS = 12; // 3 x vec4: posSizeRot, colorAlpha, meta
const MAX_VORTICES = 6;
const MAX_LIGHTNING_VERTS = 420; // 4 bolts * ~100 verts max

interface Particle {
  active: boolean;
  isBurst: boolean;
  x: number;
  y: number;
  z: number; // < 0 back layer (behind avatar), >= 0 front layer (in front of avatar)
  vx: number;
  vy: number;
  size: number;
  baseSize: number;
  rot: number;
  rotVel: number;
  age: number;
  life: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
  shapeId: number; // 0..7
  phase: number;
  tumble: number;
  tumbleVel: number;
  glow: number;
  drag: number;
  gravity: number;
  swayAmp: number;
  swayFreq: number;
}

interface VortexImpulse {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function randRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function charToIndex(id: FXCharacterId): number {
  switch (id) {
    case 'knight':
      return 0;
    case 'goth':
      return 1;
    case 'punk':
      return 2;
    case 'langcore':
      return 3;
  }
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('StudioFXOverlayRenderer: failed to create shader');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`StudioFXOverlayRenderer shader error: ${log}`);
  }
  return sh;
}

function linkProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('StudioFXOverlayRenderer: failed to create program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    gl.deleteProgram(prog);
    throw new Error(`StudioFXOverlayRenderer link error: ${log}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

// ============================================================================
// SHADER 1: Fullscreen Model-Canvas Quad Vertex Shader (Stage FX & Comic SDF)
// ============================================================================
const QUAD_CANVAS_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_ndc;

uniform vec2 u_canvasSize;
uniform vec2 u_viewportSize;
uniform float u_zoom;
uniform vec2 u_pan;

out vec2 v_canvasPos;
out vec2 v_ndc;

void main() {
  float modelAspect = u_canvasSize.x / max(1.0, u_canvasSize.y);
  float viewAspect = u_viewportSize.x / max(1.0, u_viewportSize.y);
  float scaleX = viewAspect > modelAspect ? modelAspect / viewAspect : 1.0;
  float scaleY = viewAspect > modelAspect ? 1.0 : viewAspect / modelAspect;

  vec2 denom = max(vec2(0.0001), vec2(scaleX, scaleY) * max(0.001, u_zoom));
  vec2 norm = (a_ndc - u_pan) / denom;
  v_canvasPos = vec2((norm.x + 1.0) * 0.5, (1.0 - norm.y) * 0.5) * u_canvasSize;
  v_ndc = a_ndc;
  gl_Position = vec4(a_ndc, 0.0, 1.0);
}
`;

// ============================================================================
// SHADER 1B: Back-Layer Polar Equalizer Halo + Per-Character Ultimate Sigils
// ============================================================================
const STAGE_BACK_FRAG = `#version 300 es
precision highp float;
precision highp int;

in vec2 v_canvasPos;
in vec2 v_ndc;

uniform float u_time;
uniform int u_charId; // 0=knight, 1=goth, 2=punk, 3=langcore
uniform vec2 u_canvasSize;
uniform vec2 u_haloCenter;
uniform float u_eqIntensity;
uniform float u_ultimate;
uniform float u_beatPulse;
uniform float u_gloom;
uniform float u_transparent; // 1.0 if transparent/chroma, 0.0 otherwise
uniform float u_bands[32];

out vec4 outColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

mat2 rot2(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, -s, s, c);
}

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float sdPolygonStar(vec2 p, float r, int n, float m) {
  if (dot(p, p) < 1e-5) return -r;
  float an = PI / float(n);
  float en = PI / m;
  vec2 acs = vec2(cos(an), sin(an));
  vec2 ecs = vec2(cos(en), sin(en));
  float bn = mod(atan(p.x, p.y), 2.0 * an) - an;
  p = length(p) * vec2(cos(bn), abs(sin(bn)));
  p -= r * acs;
  p += ecs * clamp(-dot(p, ecs), 0.0, r * acs.y / ecs.y);
  return length(p) * sign(p.x);
}

float sdHexGrid(vec2 p) {
  p *= 1.0;
  vec2 r = vec2(1.0, 1.7320508);
  vec2 h = r * 0.5;
  vec2 a = mod(p, r) - h;
  vec2 b = mod(p - h, r) - h;
  vec2 gv = dot(a, a) < dot(b, b) ? a : b;
  vec2 q = abs(gv);
  return max(dot(q, normalize(vec2(1.0, 1.7320508))), q.x);
}

void main() {
  vec2 p = v_canvasPos - u_haloCenter;
  float r = length(p);
  float ang = atan(p.y, p.x); // -PI..PI
  float normAng = fract((ang + PI) / TAU); // 0..1

  vec3 accumRgb = vec3(0.0);
  float accumA = 0.0;

  // ------------------------------------------------------------------
  // 1. 32-BAND CIRCULAR POLAR EQUALIZER HALO (styled per character)
  // ------------------------------------------------------------------
  if (u_eqIntensity > 0.005) {
    // Symmetric mirror across vertical axis so left & right feel balanced and regal
    float symAng = abs(fract(normAng + 0.25) * 2.0 - 1.0); // 0..1
    float bandPos = symAng * 31.0;
    int bIdx = clamp(int(floor(bandPos)), 0, 31);
    int bNext = min(31, bIdx + 1);
    float bVal = mix(u_bands[bIdx], u_bands[bNext], fract(bandPos));

    float cellPos = fract(normAng * 32.0); // 0..1 inside each of 32 wedges
    float baseR = 228.0 + u_beatPulse * 14.0;
    float barLen = 18.0 + bVal * 116.0;

    if (u_charId == 0) {
      // KNIGHT: Golden sacred-rune equalizer arcs
      float ringLine = smoothstep(3.4, 0.8, abs(r - (baseR - 8.0)));
      float outerHalo = exp(-abs(r - baseR) * 0.035) * (0.28 + 0.35 * u_beatPulse);
      float wedgeMask = smoothstep(0.08, 0.16, cellPos) * smoothstep(0.92, 0.84, cellPos);
      float barMask = smoothstep(baseR - 2.0, baseR + 4.0, r) * smoothstep(baseR + barLen + 4.0, baseR + barLen - 4.0, r);
      float tipGlow = exp(-abs(r - (baseR + barLen)) * 0.16) * wedgeMask * (0.5 + bVal);
      vec3 goldA = vec3(1.0, 0.82, 0.34);
      vec3 goldB = vec3(1.0, 0.96, 0.78);
      vec3 col = mix(goldA, goldB, clamp((r - baseR) / max(1.0, barLen), 0.0, 1.0));
      float intensity = (barMask * wedgeMask * (0.65 + 0.35 * bVal) + ringLine * 0.55 + tipGlow * 0.7 + outerHalo) * u_eqIntensity;
      accumRgb += col * intensity;
      accumA += intensity * 0.78;
    } else if (u_charId == 1) {
      // GOTH: Crimson gothic-petal spectrum ring
      float petalShape = 1.0 - abs(cellPos - 0.5) * 2.0; // pointed triangle/petal
      float petalLen = barLen * (0.35 + 0.65 * pow(max(0.0, petalShape), 0.75));
      float innerRing = smoothstep(3.0, 0.7, abs(r - (baseR - 10.0))) + smoothstep(2.2, 0.5, abs(r - (baseR - 22.0))) * 0.55;
      float petalMask = smoothstep(baseR - 3.0, baseR + 4.0, r) * smoothstep(baseR + petalLen + 3.0, baseR + petalLen - 5.0, r);
      float rim = exp(-abs(r - (baseR + petalLen)) * 0.14) * smoothstep(0.05, 0.25, petalShape);
      vec3 crim = vec3(0.94, 0.12, 0.32);
      vec3 viol = vec3(0.58, 0.18, 0.86);
      vec3 col = mix(viol, crim, clamp(bVal * 0.9 + petalShape * 0.4, 0.0, 1.0));
      float intensity = (petalMask * 0.82 + innerRing * 0.5 + rim * 0.65) * u_eqIntensity;
      accumRgb += col * intensity;
      accumA += intensity * 0.82;
    } else if (u_charId == 2) {
      // PUNK: Jagged magenta/cyan quantized synthwave spectrum bars
      float wedgeMask = step(0.14, cellPos) * step(cellPos, 0.86);
      float radialStep = fract((r - baseR) / 14.0);
      float ledSeg = step(0.22, radialStep);
      float barMask = smoothstep(baseR - 1.5, baseR + 2.0, r) * smoothstep(baseR + barLen + 2.0, baseR + barLen - 2.0, r);
      float shockRing = smoothstep(4.0, 0.8, abs(r - (baseR - 10.0 - u_beatPulse * 14.0)));
      float isCyan = mod(floor(normAng * 32.0), 2.0);
      vec3 col = mix(vec3(1.0, 0.16, 0.62), vec3(0.04, 0.94, 1.0), isCyan);
      float intensity = (barMask * wedgeMask * (0.35 + 0.65 * ledSeg) + shockRing * (0.55 + 0.45 * u_beatPulse)) * u_eqIntensity;
      accumRgb += col * intensity;
      accumA += intensity * 0.85;
    } else {
      // LANGCORE: Precision cyan/neon-lime holographic HUD equalizer
      float wedgeMask = smoothstep(0.18, 0.24, cellPos) * smoothstep(0.82, 0.76, cellPos);
      float barMask = smoothstep(baseR - 1.5, baseR + 2.5, r) * smoothstep(baseR + barLen + 2.5, baseR + barLen - 2.5, r);
      float dashedRing = smoothstep(2.4, 0.6, abs(r - (baseR - 12.0))) * step(0.32, fract(normAng * 48.0 + u_time * 0.15));
      float outerTick = smoothstep(2.0, 0.5, abs(r - (baseR + 132.0))) * step(0.65, fract(normAng * 64.0 - u_time * 0.1));
      vec3 cyan = vec3(0.08, 0.86, 1.0);
      vec3 lime = vec3(0.46, 0.98, 0.30);
      vec3 col = mix(cyan, lime, smoothstep(0.35, 0.88, bVal));
      float intensity = (barMask * wedgeMask * 0.9 + dashedRing * 0.65 + outerTick * 0.45) * u_eqIntensity;
      accumRgb += col * intensity;
      accumA += intensity * 0.8;
    }
  }

  // ------------------------------------------------------------------
  // 2. PER-CHARACTER ULTIMATE BACKDROP SIGIL (when u_ultimate > 0.005)
  // ------------------------------------------------------------------
  if (u_ultimate > 0.005) {
    float U = u_ultimate;
    if (u_charId == 0) {
      // KNIGHT: Rotating golden sacred magic circle + volumetric cathedral sunbeam rays
      vec2 pr1 = rot2(u_time * 0.38) * p;
      vec2 pr2 = rot2(-u_time * 0.26) * p;

      float ring1 = smoothstep(3.8, 0.8, abs(r - 312.0));
      float ring2 = smoothstep(2.8, 0.6, abs(r - 278.0));
      float ring3 = smoothstep(2.6, 0.6, abs(r - 172.0));

      // Inscribed octagram (two counter-rotated squares)
      float sqA = abs(max(abs(pr1.x), abs(pr1.y)) - 220.0);
      vec2 pr1Diag = rot2(PI * 0.25) * pr1;
      float sqB = abs(max(abs(pr1Diag.x), abs(pr1Diag.y)) - 220.0);
      float octagram = smoothstep(4.2, 1.0, min(sqA, sqB));

      // Sacred rune ticks between ring2 & ring1
      float runeAngle = atan(pr2.y, pr2.x);
      float runeCell = fract((runeAngle + PI) / TAU * 36.0);
      float runeBand = smoothstep(278.0, 282.0, r) * smoothstep(312.0, 308.0, r);
      float runeMarks = runeBand * smoothstep(0.18, 0.26, runeCell) * smoothstep(0.72, 0.62, runeCell) *
                        step(0.35, hash11(floor((runeAngle + PI) / TAU * 36.0) + 1.7));

      // Cathedral volumetric sunbeam rays radiating outward
      float rays = pow(max(0.0, 0.5 + 0.5 * sin(ang * 12.0 - u_time * 0.55)), 3.0) * 0.55 +
                   pow(max(0.0, 0.5 + 0.5 * sin(ang * 24.0 + u_time * 0.32)), 5.0) * 0.35;
      float rayFade = smoothstep(680.0, 120.0, r) * smoothstep(45.0, 165.0, r);
      float coreGlow = exp(-r * 0.0048) * 0.42;

      float beamMask = (rays * rayFade * 0.52 + coreGlow) * mix(1.0, 0.35, u_transparent);
      float sigilMask = ring1 * 0.95 + ring2 * 0.72 + ring3 * 0.6 + octagram * 0.78 + runeMarks * 0.65;

      vec3 holyGold = vec3(1.0, 0.84, 0.36);
      vec3 ivoryRay = vec3(1.0, 0.96, 0.80);
      accumRgb += (holyGold * sigilMask + ivoryRay * beamMask) * U;
      accumA += (sigilMask * 0.82 + beamMask * 0.55) * U;
    } else if (u_charId == 1) {
      // GOTH: Luminous eclipsed Blood Moon + rotating stained-glass rose window aura
      vec2 moonCenter = u_haloCenter + vec2(0.0, -76.0);
      vec2 mp = v_canvasPos - moonCenter;
      float mr = length(mp);
      float moonR = 235.0;

      // Eclipsed moon disc with glowing fiery crimson corona
      float corona = exp(-max(0.0, mr - moonR) * 0.018) * 0.95;
      float innerRim = smoothstep(moonR - 26.0, moonR - 2.0, mr) * smoothstep(moonR + 8.0, moonR - 1.0, mr);
      float umbra = smoothstep(moonR + 2.0, moonR - 8.0, mr);

      // Rotating 12-fold gothic stained-glass rose window traceries
      vec2 rp = rot2(u_time * 0.22) * mp;
      float rAng = atan(rp.y, rp.x);
      float petals12 = abs(sin(rAng * 6.0));
      float lancetR = moonR * (0.58 + 0.34 * pow(petals12, 0.65));
      float tracery = smoothstep(3.6, 0.8, abs(mr - lancetR)) * smoothstep(moonR + 12.0, moonR - 6.0, mr);
      float spoke = smoothstep(0.045, 0.008, abs(sin(rAng * 6.0))) * smoothstep(moonR, 52.0, mr) * smoothstep(38.0, 62.0, mr);
      float outerRoseRing = smoothstep(3.5, 0.8, abs(mr - (moonR + 42.0))) +
                            smoothstep(2.5, 0.6, abs(mr - (moonR + 58.0))) * 0.65;

      vec3 deepUmbra = vec3(0.11, 0.01, 0.05);
      vec3 bloodCrim = vec3(0.96, 0.09, 0.26);
      vec3 roseGold = vec3(1.0, 0.45, 0.56);

      float umbraWeight = umbra * mix(0.68, 0.22, u_transparent);
      vec3 moonCol = deepUmbra * umbraWeight +
                     bloodCrim * (corona * mix(0.95, 0.42, u_transparent) + innerRim * 1.15 + outerRoseRing * 0.72) +
                     roseGold * (tracery * 0.78 + spoke * 0.45);
      float moonA = clamp(umbraWeight + corona * 0.52 + innerRim * 0.9 + tracery * 0.72 + outerRoseRing * 0.68, 0.0, 1.0);
      accumRgb += moonCol * U;
      accumA += moonA * U;
    } else if (u_charId == 2) {
      // PUNK: High-energy radial manga speedlines + expanding magenta/cyan shock rings
      float angBucket = floor((ang + PI) / TAU * 96.0);
      float rnd = hash11(angBucket + floor(u_time * 16.0) * 0.13);
      float spikeDist = 205.0 + rnd * 190.0 - u_beatPulse * 48.0;
      float lineMask = smoothstep(spikeDist, spikeDist + 165.0, r) *
                       smoothstep(0.16, 0.48, fract((ang + PI) / TAU * 96.0)) *
                       smoothstep(0.84, 0.52, fract((ang + PI) / TAU * 96.0));

      // Expanding twin electric shock rings
      float wave1 = fract(u_time * 1.35);
      float wave2 = fract(u_time * 1.35 + 0.5);
      float ring1R = 120.0 + wave1 * 480.0;
      float ring2R = 120.0 + wave2 * 480.0;
      float shock1 = smoothstep(10.0, 1.5, abs(r - ring1R)) * (1.0 - wave1);
      float shock2 = smoothstep(10.0, 1.5, abs(r - ring2R)) * (1.0 - wave2);

      vec3 hotPink = vec3(1.0, 0.14, 0.62);
      vec3 hyperCyan = vec3(0.05, 0.95, 1.0);
      vec3 lineCol = mix(hotPink, hyperCyan, step(0.5, rnd));

      float linesEnergy = lineMask * mix(0.62, 0.28, u_transparent);
      accumRgb += (lineCol * linesEnergy + hotPink * shock1 * 1.15 + hyperCyan * shock2 * 1.15) * U;
      accumA += (linesEnergy * 0.62 + (shock1 + shock2) * 0.85) * U;
    } else {
      // LANGCORE: Dual counter-rotating cyan-lime holographic HUD rings + hex pulse wave
      vec2 pCW = rot2(u_time * 0.65) * p;
      vec2 pCCW = rot2(-u_time * 0.48) * p;
      float aCW = atan(pCW.y, pCW.x);
      float aCCW = atan(pCCW.y, pCCW.x);

      // Segmented inner & outer HUD arc gauges
      float segOuter = step(0.18, fract((aCW + PI) / TAU * 6.0)) * step(fract((aCW + PI) / TAU * 6.0), 0.86);
      float hudOuter = smoothstep(4.2, 0.8, abs(r - 322.0)) * segOuter;
      float segInner = step(0.14, fract((aCCW + PI) / TAU * 10.0)) * step(fract((aCCW + PI) / TAU * 10.0), 0.72);
      float hudInner = smoothstep(3.4, 0.7, abs(r - 266.0)) * segInner;
      float ticks = smoothstep(11.0, 1.0, abs(r - 294.0)) * step(0.76, fract((aCCW + PI) / TAU * 48.0));

      // 4-point LangCore star silhouette pulse inside HUD
      float starD = sdPolygonStar(pCW, 165.0 + u_beatPulse * 12.0, 4, 2.8);
      float starLine = smoothstep(3.5, 0.8, abs(starD));

      // Expanding hexagonal data grid pulse wave
      float hexWaveR = 130.0 + fract(u_time * 0.62) * 440.0;
      float hexWaveBand = exp(-abs(r - hexWaveR) * 0.018) * (1.0 - fract(u_time * 0.62));
      float hexEdge = smoothstep(0.43, 0.49, sdHexGrid(p / 42.0));
      float hexField = hexEdge * hexWaveBand * mix(0.85, 0.42, u_transparent);

      vec3 cyan = vec3(0.06, 0.88, 1.0);
      vec3 lime = vec3(0.46, 0.99, 0.28);
      accumRgb += (cyan * (hudOuter * 0.95 + starLine * 0.75 + hexField * 0.9) +
                   lime * (hudInner * 0.9 + ticks * 0.75 + hexField * 0.35)) * U;
      accumA += (hudOuter * 0.85 + hudInner * 0.8 + ticks * 0.7 + starLine * 0.72 + hexField * 0.62) * U;
    }
  }

  // ------------------------------------------------------------------
  // 3. SUBTLE ANIME GLOOM SHADOW (top vertical manga tension streaks)
  // ------------------------------------------------------------------
  if (u_gloom > 0.005 && u_transparent < 0.5) {
    float topMask = smoothstep(u_canvasSize.y * 0.46, 0.0, v_canvasPos.y);
    float streak = 0.45 + 0.55 * sin(v_canvasPos.x * 0.085 + sin(v_canvasPos.x * 0.021) * 2.0);
    float gloomA = topMask * (0.28 + 0.26 * streak) * u_gloom;
    vec3 gloomCol = vec3(0.11, 0.08, 0.22);
    accumRgb = mix(accumRgb, gloomCol, gloomA * 0.65);
    accumA = max(accumA, gloomA * 0.7);
  }

  float finalA = clamp(accumA, 0.0, 1.0);
  if (finalA <= 0.002 && length(accumRgb) <= 0.002) discard;

  // Premultiplied alpha: strictly bounded on transparent/chroma, luminous glow on studio/dark
  vec3 outRgb = u_transparent > 0.5
    ? min(accumRgb, vec3(finalA))
    : accumRgb * mix(0.85, 1.0, finalA);
  float outA = u_transparent > 0.5 ? finalA : clamp(finalA * 0.68, 0.0, 1.0);
  outColor = vec4(outRgb, outA);
}
`;

// ============================================================================
// SHADER 2: GPU Instanced Procedural-SDF Particle Engine (8 Shapes, 0 Textures)
// ============================================================================
const PARTICLE_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;      // [-1, 1] quad corner
layout(location = 1) in vec4 a_posSizeRot;  // x, y (canvas px), size (px), rot (rad)
layout(location = 2) in vec4 a_colorAlpha;  // r, g, b, alpha
layout(location = 3) in vec4 a_meta;        // shapeId, phase, tumble, glow

uniform vec2 u_canvasSize;
uniform vec2 u_viewportSize;
uniform float u_zoom;
uniform vec2 u_pan;

out vec2 v_local;
out vec4 v_colorAlpha;
out vec4 v_meta;

void main() {
  float c = cos(a_posSizeRot.w);
  float s = sin(a_posSizeRot.w);
  vec2 scaled = a_corner * a_posSizeRot.z;
  vec2 rotated = vec2(scaled.x * c - scaled.y * s, scaled.x * s + scaled.y * c);

  // Canvas Y goes downward, so negate rotated.y so local +Y points visually UP
  vec2 canvasPos = a_posSizeRot.xy + vec2(rotated.x, -rotated.y);

  float modelAspect = u_canvasSize.x / max(1.0, u_canvasSize.y);
  float viewAspect = u_viewportSize.x / max(1.0, u_viewportSize.y);
  float scaleX = viewAspect > modelAspect ? modelAspect / viewAspect : 1.0;
  float scaleY = viewAspect > modelAspect ? 1.0 : viewAspect / modelAspect;

  vec2 norm = (canvasPos / u_canvasSize) * 2.0 - 1.0;
  norm.y = -norm.y;
  vec2 fitted = vec2(norm.x * scaleX, norm.y * scaleY) * u_zoom + u_pan;

  gl_Position = vec4(fitted, 0.0, 1.0);
  v_local = a_corner;
  v_colorAlpha = a_colorAlpha;
  v_meta = a_meta;
}
`;

const PARTICLE_FRAG = `#version 300 es
precision highp float;
precision highp int;

in vec2 v_local;
in vec4 v_colorAlpha;
in vec4 v_meta;

uniform float u_time;
uniform float u_transparent;

out vec4 outColor;

float dot2(vec2 v) { return dot(v, v); }

// Exact IQ Heart SDF (centered around origin, fits nicely in [-1, 1])
float sdHeart(vec2 p) {
  p.x = abs(p.x);
  if (p.y + p.x > 1.0) {
    return sqrt(dot2(p - vec2(0.25, 0.75))) - sqrt(2.0) / 4.0;
  }
  return sqrt(min(
    dot2(p - vec2(0.0, 1.0)),
    dot2(p - 0.5 * max(p.x + p.y, 0.0))
  )) * sign(p.x - p.y);
}

// 5-point crisp star SDF
float sdStar5(vec2 p, float r, float rf) {
  const vec2 k1 = vec2(0.809016994375, -0.587785252292);
  const vec2 k2 = vec2(-k1.x, k1.y);
  p.x = abs(p.x);
  p -= 2.0 * max(dot(k1, p), 0.0) * k1;
  p -= 2.0 * max(dot(k2, p), 0.0) * k2;
  p.x = abs(p.x);
  p.y -= r;
  vec2 ba = rf * vec2(-k1.y, k1.x) - vec2(0.0, 1.0);
  float h = clamp(dot(p, ba) / dot(ba, ba), 0.0, r);
  return length(p - ba * h) * sign(p.y * ba.x - p.x * ba.y);
}

// Regular hexagon SDF
float sdHexagon(vec2 p, float r) {
  const vec3 k = vec3(-0.866025404, 0.5, 0.577350269);
  p = abs(p);
  p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
  p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);
  return length(p) * sign(p.y);
}

void main() {
  vec2 p = v_local;
  int shape = int(v_meta.x + 0.5);
  float phase = v_meta.y;
  float tumble = v_meta.z;
  float glow = v_meta.w;

  vec3 rgb = v_colorAlpha.rgb;
  float shapeAlpha = 0.0;
  float additiveFactor = 0.55; // 0 = solid cel, 1 = pure luminous glow

  if (shape == 0) {
    // 0: Soft luminous bokeh orb
    float d = length(p);
    float core = exp(-d * d * 4.4);
    float bokehDisc = smoothstep(0.86, 0.62, d) * 0.42;
    float rim = smoothstep(0.18, 0.0, abs(d - 0.66)) * 0.48;
    shapeAlpha = clamp(core * 0.85 + bokehDisc + rim, 0.0, 1.0);
    rgb = mix(rgb, vec3(1.0), core * 0.55);
    additiveFactor = 0.85;
  } else if (shape == 1) {
    // 1: Crisp 4-point anime star / sparkle
    vec2 ap = abs(p);
    float spikeH = exp(-ap.y * 12.0) * smoothstep(0.95, 0.05, ap.x);
    float spikeV = exp(-ap.x * 12.0) * smoothstep(0.95, 0.05, ap.y);
    float diamond = smoothstep(0.52, 0.08, pow(ap.x, 0.62) + pow(ap.y, 0.62));
    float core = exp(-dot(p, p) * 14.0);
    float twinkle = 0.78 + 0.22 * sin(u_time * 7.5 + phase * 6.283);
    shapeAlpha = clamp((max(max(spikeH, spikeV) * 0.82, diamond * 0.92) + core * 0.9) * twinkle, 0.0, 1.0);
    rgb = mix(rgb, vec3(1.0), clamp(core * 0.9 + diamond * 0.35, 0.0, 1.0));
    additiveFactor = 0.9;
  } else if (shape == 2) {
    // 2: 3D-tumbling crimson rose petal (heart-petal SDF + foreshortening + rim sheen)
    float squash = 0.34 + 0.66 * abs(cos(tumble));
    vec2 tp = vec2(p.x, p.y / max(0.24, squash));
    // Sculpt an organic curved rose petal silhouette
    tp.x += sin(tp.y * 2.2) * 0.08;
    float notch = exp(-tp.x * tp.x * 18.0) * smoothstep(0.2, 0.85, tp.y) * 0.14;
    vec2 ep = vec2(tp.x * 1.25, (tp.y + 0.05) * 1.06 + notch);
    // Taper base softly into a rose petal point
    ep.x *= mix(1.45, 0.88, smoothstep(-0.75, 0.55, tp.y));
    float d = length(ep) - 0.74;
    shapeAlpha = smoothstep(0.06, -0.04, d);
    // Velvet gradient + bright edge rim sheen driven by 3D tumble angle
    float shade = smoothstep(-0.7, 0.75, tp.y);
    float rimSheen = smoothstep(-0.18, -0.02, d) * (0.45 + 0.55 * max(0.0, sin(tumble)));
    vec3 darkVelvet = rgb * 0.38;
    vec3 brightTip = min(vec3(1.0), rgb * 1.28 + vec3(0.18, 0.05, 0.08));
    rgb = mix(darkVelvet, brightTip, shade) + vec3(1.0, 0.72, 0.78) * rimSheen * 0.55;
    additiveFactor = 0.15;
  } else if (shape == 3) {
    // 3: Golden holy ember / glowing feather mote
    float tilt = 0.45 + 0.55 * abs(cos(tumble * 0.8));
    vec2 fp = vec2(p.x / max(0.32, tilt), p.y);
    // Tapered luminous feather / rising ember
    float widthAtY = 0.36 * (1.0 - abs(fp.y) * 0.88) * smoothstep(1.0, 0.65, abs(fp.y));
    float body = smoothstep(widthAtY + 0.08, widthAtY - 0.06, abs(fp.x)) * smoothstep(0.96, 0.72, abs(fp.y));
    float spine = exp(-abs(fp.x) * 20.0) * smoothstep(0.92, 0.1, abs(fp.y));
    float aura = exp(-(fp.x * fp.x * 5.0 + fp.y * fp.y * 2.2)) * 0.55;
    float flicker = 0.82 + 0.18 * sin(u_time * 9.0 + phase * 6.283);
    shapeAlpha = clamp((body * 0.88 + aura) * flicker, 0.0, 1.0);
    rgb = mix(rgb, vec3(1.0, 0.98, 0.88), clamp(spine * 0.85 + body * 0.3, 0.0, 1.0));
    additiveFactor = 0.82;
  } else if (shape == 4) {
    // 4: Neon halftone star / electric spark
    float d = sdStar5(p * 1.15, 0.82, 0.42);
    float fill = smoothstep(0.05, -0.04, d);
    float outline = smoothstep(0.12, 0.02, abs(d));
    // Crisp Ben-Day halftone dots inside the comic star
    vec2 htCell = fract(p * 6.5) - 0.5;
    float htDot = smoothstep(0.34, 0.18, length(htCell));
    shapeAlpha = clamp(max(fill, outline * 0.9), 0.0, 1.0);
    vec3 coreCol = mix(rgb * 0.82, vec3(1.0), htDot * 0.55);
    rgb = mix(coreCol, min(vec3(1.0), rgb * 1.35 + 0.2), outline);
    additiveFactor = 0.52;
  } else if (shape == 5) {
    // 5: Holographic cyber diamond / hex glyph
    float dHex = sdHexagon(p, 0.68);
    float dDia = abs(p.x) + abs(p.y) - 0.72;
    float d = mix(dDia, dHex, step(0.5, fract(phase * 3.7)));
    float ring = smoothstep(0.11, 0.025, abs(d));
    float innerDot = smoothstep(0.22, 0.06, length(p));
    float scanLine = 0.75 + 0.25 * sin(p.y * 24.0 + u_time * 8.0);
    shapeAlpha = clamp(max(ring, innerDot * 0.75) * scanLine, 0.0, 1.0);
    rgb = mix(rgb, vec3(0.92, 1.0, 1.0), innerDot * 0.75 + ring * 0.3);
    additiveFactor = 0.78;
  } else if (shape == 6) {
    // 6: Anime comic steam puff (fluffy multi-lobe cumulus cloud SDF)
    float c1 = length(p - vec2(0.0, 0.04)) - 0.42;
    float c2 = length(p - vec2(-0.34, -0.06)) - 0.31;
    float c3 = length(p - vec2(0.34, -0.04)) - 0.30;
    float c4 = length(p - vec2(-0.16, 0.26)) - 0.27;
    float c5 = length(p - vec2(0.18, 0.24)) - 0.26;
    float d = min(min(min(c1, c2), min(c3, c4)), c5);
    float fill = smoothstep(0.06, -0.05, d);
    float celOutline = smoothstep(0.07, 0.0, abs(d)) * 0.45;
    float topLight = smoothstep(-0.35, 0.45, p.y);
    shapeAlpha = clamp(fill, 0.0, 1.0);
    vec3 shadowTint = rgb * vec3(0.82, 0.85, 0.94);
    rgb = mix(shadowTint, vec3(1.0), topLight * 0.75) - vec3(0.16, 0.14, 0.2) * celOutline;
    additiveFactor = 0.05;
  } else {
    // 7: Anime glossy heart burst (tumble >= 0) or sweatdrop burst (tumble < 0)
    if (tumble >= 0.0) {
      vec2 hp = p * 1.28 + vec2(0.0, 0.46);
      float d = sdHeart(hp);
      float fill = smoothstep(0.05, -0.04, d);
      float outline = smoothstep(0.09, 0.01, abs(d));
      float spec = smoothstep(0.24, 0.05, length(p - vec2(-0.24, 0.24)));
      shapeAlpha = clamp(max(fill, outline * 0.75), 0.0, 1.0);
      vec3 baseHeart = mix(rgb * 0.78, min(vec3(1.0), rgb * 1.18), smoothstep(-0.5, 0.5, p.y));
      rgb = mix(baseHeart, vec3(1.0), spec * 0.82);
      rgb = mix(rgb, rgb * 0.45, outline * (1.0 - fill));
      additiveFactor = 0.2;
    } else {
      vec2 dp = p;
      dp.x *= mix(1.0, 1.9, smoothstep(-0.2, 0.8, dp.y));
      float d = length(dp - vec2(0.0, -0.18)) - 0.54;
      float fill = smoothstep(0.05, -0.04, d);
      float spec = smoothstep(0.22, 0.05, length(p - vec2(-0.16, -0.04)));
      shapeAlpha = fill;
      rgb = mix(vec3(0.22, 0.66, 1.0), vec3(0.85, 0.97, 1.0), smoothstep(-0.6, 0.45, p.y) + spec * 0.65);
      additiveFactor = 0.15;
    }
  }

  float finalA = shapeAlpha * v_colorAlpha.a;
  if (finalA <= 0.003) discard;

  vec3 litRgb = rgb * (1.0 + glow * 0.42);
  if (u_transparent > 0.5) {
    // Strictly valid premultiplied alpha for transparent/OBS/chroma exports
    vec3 clamped = min(litRgb, vec3(1.0)) * finalA;
    outColor = vec4(clamped, finalA);
  } else {
    // Silky hybrid alpha + additive luminance on studio/dark backgrounds
    float alphaKeep = mix(1.0, 0.28, additiveFactor);
    outColor = vec4(litRgb * finalA, finalA * alphaKeep);
  }
}
`;

// ============================================================================
// SHADER 3: Punk Procedural Jagged Neon Lightning Arcs (Triangle Strip)
// ============================================================================
const LIGHTNING_VERT = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_canvasPos;
layout(location = 1) in vec2 a_uv;     // u = 0..1 along bolt, v = -1..1 across ribbon
layout(location = 2) in vec4 a_color;  // r, g, b, alpha

uniform vec2 u_canvasSize;
uniform vec2 u_viewportSize;
uniform float u_zoom;
uniform vec2 u_pan;

out vec2 v_uv;
out vec4 v_color;

void main() {
  float modelAspect = u_canvasSize.x / max(1.0, u_canvasSize.y);
  float viewAspect = u_viewportSize.x / max(1.0, u_viewportSize.y);
  float scaleX = viewAspect > modelAspect ? modelAspect / viewAspect : 1.0;
  float scaleY = viewAspect > modelAspect ? 1.0 : viewAspect / modelAspect;

  vec2 norm = (a_canvasPos / u_canvasSize) * 2.0 - 1.0;
  norm.y = -norm.y;
  vec2 fitted = vec2(norm.x * scaleX, norm.y * scaleY) * u_zoom + u_pan;

  gl_Position = vec4(fitted, 0.0, 1.0);
  v_uv = a_uv;
  v_color = a_color;
}
`;

const LIGHTNING_FRAG = `#version 300 es
precision highp float;

in vec2 v_uv;
in vec4 v_color;

uniform float u_transparent;
uniform float u_flash;

out vec4 outColor;

void main() {
  float dist = abs(v_uv.y);
  float endFade = smoothstep(0.0, 0.12, v_uv.x) * smoothstep(1.0, 0.88, v_uv.x);
  float core = exp(-dist * dist * 16.0);
  float corona = exp(-dist * 3.1) * 0.85;

  float a = (core * 0.95 + corona * 0.72) * endFade * v_color.a * u_flash;
  if (a <= 0.004) discard;

  vec3 col = mix(v_color.rgb * 1.25, vec3(1.0, 0.98, 1.0), clamp(core * 0.95, 0.0, 1.0));
  if (u_transparent > 0.5) {
    float ca = clamp(a, 0.0, 1.0);
    outColor = vec4(min(col, vec3(1.0)) * ca, ca);
  } else {
    outColor = vec4(col * a, clamp(a * 0.25, 0.0, 1.0));
  }
}
`;

// ============================================================================
// SHADER 4: Front-Layer SDF Anime Comic Overlays (Anger Vein, Sweatdrop, Shock Lines)
// ============================================================================
const COMIC_FRONT_FRAG = `#version 300 es
precision highp float;

in vec2 v_canvasPos;
in vec2 v_ndc;

uniform float u_time;
uniform vec2 u_canvasSize;
uniform vec2 u_headPos;
uniform float u_headRoll;
uniform float u_angerVein;
uniform float u_sweatdrop;
uniform float u_shockLines;
uniform float u_transparent;

out vec4 outColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

mat2 rot2(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, -s, s, c);
}

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

// IQ Uneven Capsule SDF from (0,0) to (0,h) with radii r1 and r2
float sdUnevenCapsule(vec2 p, float r1, float r2, float h) {
  p.x = abs(p.x);
  float b = (r1 - r2) / h;
  float a = sqrt(max(0.0001, 1.0 - b * b));
  float k = dot(p, vec2(-b, a));
  if (k < 0.0) return length(p) - r1;
  if (k > a * h) return length(p - vec2(0.0, h)) - r2;
  return dot(p, vec2(a, b)) - r1;
}

void main() {
  // Transform pixel into live head-anchored local coordinates (canvas px relative to headPos)
  vec2 headLocal = rot2(-u_headRoll) * (v_canvasPos - u_headPos);

  vec3 rgb = vec3(0.0);
  float alpha = 0.0;

  // ------------------------------------------------------------------
  // 1. ANGER VEIN (throbbing crimson cross-mark at upper-right temple)
  // ------------------------------------------------------------------
  if (u_angerVein > 0.005) {
    float throb = 1.0 + 0.13 * sin(u_time * 14.0);
    float popScale = (0.55 + 0.45 * smoothstep(0.0, 0.35, u_angerVein)) * throb;
    vec2 center = vec2(88.0, -76.0);
    vec2 vp = rot2(0.18) * (headLocal - center) / (30.0 * popScale);

    if (abs(vp.x) < 1.35 && abs(vp.y) < 1.35) {
      vec2 q = abs(vp);
      vec2 c = vec2(0.72, 0.72);
      vec2 d = q - c;
      float dArc;
      if (d.x <= 0.0 && d.y <= 0.0) {
        dArc = abs(length(d) - 0.48);
      } else {
        dArc = min(length(q - vec2(0.24, 0.72)), length(q - vec2(0.72, 0.24)));
      }
      float sdf = dArc - 0.105;

      float outline = smoothstep(0.085, 0.045, sdf);
      float fill = smoothstep(0.018, -0.022, sdf);
      float hilite = smoothstep(-0.02, -0.08, sdf) * smoothstep(0.25, -0.45, vp.y);

      vec3 inkCol = vec3(0.32, 0.02, 0.06);
      vec3 crimson = vec3(0.98, 0.14, 0.22);
      vec3 veinCol = mix(inkCol, mix(crimson, vec3(1.0, 0.65, 0.68), hilite * 0.55), fill);
      float veinA = outline * u_angerVein;

      rgb = mix(rgb, veinCol, veinA);
      alpha = max(alpha, veinA);
    }
  }

  // ------------------------------------------------------------------
  // 2. SWEATDROP (gliding glossy blue anime sweatdrop on upper-left temple)
  // ------------------------------------------------------------------
  if (u_sweatdrop > 0.005) {
    float glide = fract(u_time * 0.42);
    float glideY = (glide - 0.35) * 26.0;
    float glideFade = smoothstep(0.0, 0.15, glide) * smoothstep(1.0, 0.78, glide);
    vec2 center = vec2(-94.0, -46.0 + glideY);
    vec2 sp = (headLocal - center) / 28.0;

    if (abs(sp.x) < 1.2 && abs(sp.y) < 1.6) {
      // Canvas Y is downward: bottom bulb at y=+0.34, sharp tip upward at y=-0.78
      vec2 cp = vec2(sp.x, -(sp.y - 0.34));
      cp.x *= 1.0 + 0.16 * smoothstep(0.2, 0.95, cp.y);
      float sdf = sdUnevenCapsule(cp, 0.42, 0.03, 1.05);

      float outline = smoothstep(0.085, 0.04, sdf);
      float fill = smoothstep(0.015, -0.025, sdf);

      // Glossy icy-blue -> deep cerulean anime drop gradient + white specular crescent
      float grad = smoothstep(-0.75, 0.68, sp.y);
      vec3 topSky = vec3(0.76, 0.96, 1.0);
      vec3 botBlue = vec3(0.18, 0.56, 0.98);
      vec3 dropFill = mix(topSky, botBlue, grad);

      float spec1 = smoothstep(0.19, 0.05, length((sp - vec2(-0.15, 0.14)) * vec2(1.4, 0.85)));
      float spec2 = smoothstep(0.10, 0.03, length(sp - vec2(-0.12, -0.18)));
      dropFill = mix(dropFill, vec3(1.0), clamp(spec1 * 0.9 + spec2 * 0.75, 0.0, 1.0));

      vec3 navyInk = vec3(0.09, 0.22, 0.48);
      vec3 dropCol = mix(navyInk, dropFill, fill);
      float dropA = outline * u_sweatdrop * (0.45 + 0.55 * glideFade);

      rgb = mix(rgb, dropCol, dropA);
      alpha = max(alpha, dropA);
    }
  }

  // ------------------------------------------------------------------
  // 3. RADIAL OUTER-EDGE MANGA SHOCK LINES (on sudden wide surprise)
  // ------------------------------------------------------------------
  if (u_shockLines > 0.005) {
    vec2 center = u_headPos + vec2(0.0, 40.0);
    vec2 dp = v_canvasPos - center;
    float dist = length(dp);
    float ang = atan(dp.y, dp.x + 1e-5);
    float wedgeCount = 68.0;
    float bucket = floor((ang + PI) / TAU * wedgeCount);
    float cell = fract((ang + PI) / TAU * wedgeCount);
    float rnd = hash11(bucket + floor(u_time * 18.0) * 0.17);

    // Keep the central character silhouette crystal clear; spikes poke inward from perimeter
    float innerStart = 315.0 + rnd * 145.0;
    float taper = smoothstep(innerStart, innerStart + 180.0, dist);
    float width = 0.06 + 0.22 * taper;
    float streak = smoothstep(width, width * 0.25, abs(cell - 0.5)) * smoothstep(innerStart - 10.0, innerStart + 90.0, dist);

    vec3 shockCol = mix(vec3(0.95, 0.98, 1.0), vec3(0.45, 0.92, 1.0), rnd);
    float shockA = streak * u_shockLines * mix(0.68, 0.42, u_transparent);

    rgb = mix(rgb, shockCol, shockA);
    alpha = max(alpha, shockA);
  }

  if (alpha <= 0.003) discard;
  float finalA = clamp(alpha, 0.0, 1.0);
  outColor = vec4(min(rgb, vec3(1.0)) * finalA, finalA);
}
`;

// ============================================================================
// MAIN RENDERER CLASS: StudioFXOverlayRenderer
// ============================================================================

export class StudioFXOverlayRenderer {
  private gl: WebGL2RenderingContext;
  private disposed = false;

  // Programs
  private stageProgram: WebGLProgram;
  private particleProgram: WebGLProgram;
  private lightningProgram: WebGLProgram;
  private comicProgram: WebGLProgram;

  // VAOs & Buffers
  private quadVao: WebGLVertexArrayObject;
  private quadVbo: WebGLBuffer;

  private particleVao: WebGLVertexArrayObject;
  private particleQuadVbo: WebGLBuffer;
  private particleInstanceVbo: WebGLBuffer;

  private lightningVao: WebGLVertexArrayObject;
  private lightningVbo: WebGLBuffer;

  // Uniform locations — Stage
  private uStageCanvasSize: WebGLUniformLocation | null;
  private uStageViewportSize: WebGLUniformLocation | null;
  private uStageZoom: WebGLUniformLocation | null;
  private uStagePan: WebGLUniformLocation | null;
  private uStageTime: WebGLUniformLocation | null;
  private uStageCharId: WebGLUniformLocation | null;
  private uStageHaloCenter: WebGLUniformLocation | null;
  private uStageEqIntensity: WebGLUniformLocation | null;
  private uStageUltimate: WebGLUniformLocation | null;
  private uStageBeatPulse: WebGLUniformLocation | null;
  private uStageGloom: WebGLUniformLocation | null;
  private uStageTransparent: WebGLUniformLocation | null;
  private uStageBands: WebGLUniformLocation | null;

  // Uniform locations — Particles
  private uPartCanvasSize: WebGLUniformLocation | null;
  private uPartViewportSize: WebGLUniformLocation | null;
  private uPartZoom: WebGLUniformLocation | null;
  private uPartPan: WebGLUniformLocation | null;
  private uPartTime: WebGLUniformLocation | null;
  private uPartTransparent: WebGLUniformLocation | null;

  // Uniform locations — Lightning
  private uLightCanvasSize: WebGLUniformLocation | null;
  private uLightViewportSize: WebGLUniformLocation | null;
  private uLightZoom: WebGLUniformLocation | null;
  private uLightPan: WebGLUniformLocation | null;
  private uLightTransparent: WebGLUniformLocation | null;
  private uLightFlash: WebGLUniformLocation | null;

  // Uniform locations — Comic Front
  private uComicCanvasSize: WebGLUniformLocation | null;
  private uComicViewportSize: WebGLUniformLocation | null;
  private uComicZoom: WebGLUniformLocation | null;
  private uComicPan: WebGLUniformLocation | null;
  private uComicTime: WebGLUniformLocation | null;
  private uComicHeadPos: WebGLUniformLocation | null;
  private uComicHeadRoll: WebGLUniformLocation | null;
  private uComicAngerVein: WebGLUniformLocation | null;
  private uComicSweatdrop: WebGLUniformLocation | null;
  private uComicShockLines: WebGLUniformLocation | null;
  private uComicTransparent: WebGLUniformLocation | null;

  // Simulation state
  private particles: Particle[] = [];
  private backInstanceData = new Float32Array(MAX_PARTICLES * INSTANCE_STRIDE_FLOATS);
  private frontInstanceData = new Float32Array(MAX_PARTICLES * INSTANCE_STRIDE_FLOATS);
  private backCount = 0;
  private frontCount = 0;

  private lightningData = new Float32Array(MAX_LIGHTNING_VERTS * 8); // pos(2) + uv(2) + rgba(4)
  private lightningBoltOffsets: number[] = [];
  private lightningBoltCounts: number[] = [];
  private lightningTimerSec = 0;
  private lightningFlash = 0;

  private vortices: VortexImpulse[] = [];
  private bands32 = new Float32Array(32);
  private smoothedBands32 = new Float32Array(32);

  private timeSec = 0;
  private canvasW = 864;
  private canvasH = 1152;
  private characterId: FXCharacterId = 'langcore';
  private quality: FXQuality = 'ultra';
  private ultimateIntensity = 0;
  private eqIntensity = 0;
  private beatPulse = 0;
  private headX = 432;
  private headY = 282;
  private headRollRad = 0;
  private torsoX = 432;
  private torsoY = 428;
  private angerVein = 0;
  private sweatdrop = 0;
  private shockLines = 0;
  private gloomShadow = 0;
  private spawnAccumulator = 0;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;

    this.stageProgram = linkProgram(gl, QUAD_CANVAS_VERT, STAGE_BACK_FRAG);
    this.particleProgram = linkProgram(gl, PARTICLE_VERT, PARTICLE_FRAG);
    this.lightningProgram = linkProgram(gl, LIGHTNING_VERT, LIGHTNING_FRAG);
    this.comicProgram = linkProgram(gl, QUAD_CANVAS_VERT, COMIC_FRONT_FRAG);

    // Fullscreen NDC quad VAO (shared by Stage Back & Comic Front)
    this.quadVao = gl.createVertexArray()!;
    this.quadVbo = gl.createBuffer()!;
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Instanced Particle VAO
    this.particleVao = gl.createVertexArray()!;
    this.particleQuadVbo = gl.createBuffer()!;
    this.particleInstanceVbo = gl.createBuffer()!;
    gl.bindVertexArray(this.particleVao);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.particleQuadVbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.particleInstanceVbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      MAX_PARTICLES * INSTANCE_STRIDE_FLOATS * 4,
      gl.DYNAMIC_DRAW
    );
    const strideBytes = INSTANCE_STRIDE_FLOATS * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, strideBytes, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, strideBytes, 16);
    gl.vertexAttribDivisor(2, 1);

    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, strideBytes, 32);
    gl.vertexAttribDivisor(3, 1);

    // Lightning VAO
    this.lightningVao = gl.createVertexArray()!;
    this.lightningVbo = gl.createBuffer()!;
    gl.bindVertexArray(this.lightningVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lightningVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.lightningData.byteLength, gl.DYNAMIC_DRAW);
    const lStride = 8 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, lStride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, lStride, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, lStride, 16);

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    // Cache uniform locations
    this.uStageCanvasSize = gl.getUniformLocation(this.stageProgram, 'u_canvasSize');
    this.uStageViewportSize = gl.getUniformLocation(this.stageProgram, 'u_viewportSize');
    this.uStageZoom = gl.getUniformLocation(this.stageProgram, 'u_zoom');
    this.uStagePan = gl.getUniformLocation(this.stageProgram, 'u_pan');
    this.uStageTime = gl.getUniformLocation(this.stageProgram, 'u_time');
    this.uStageCharId = gl.getUniformLocation(this.stageProgram, 'u_charId');
    this.uStageHaloCenter = gl.getUniformLocation(this.stageProgram, 'u_haloCenter');
    this.uStageEqIntensity = gl.getUniformLocation(this.stageProgram, 'u_eqIntensity');
    this.uStageUltimate = gl.getUniformLocation(this.stageProgram, 'u_ultimate');
    this.uStageBeatPulse = gl.getUniformLocation(this.stageProgram, 'u_beatPulse');
    this.uStageGloom = gl.getUniformLocation(this.stageProgram, 'u_gloom');
    this.uStageTransparent = gl.getUniformLocation(this.stageProgram, 'u_transparent');
    this.uStageBands =
      gl.getUniformLocation(this.stageProgram, 'u_bands[0]') ??
      gl.getUniformLocation(this.stageProgram, 'u_bands');

    this.uPartCanvasSize = gl.getUniformLocation(this.particleProgram, 'u_canvasSize');
    this.uPartViewportSize = gl.getUniformLocation(this.particleProgram, 'u_viewportSize');
    this.uPartZoom = gl.getUniformLocation(this.particleProgram, 'u_zoom');
    this.uPartPan = gl.getUniformLocation(this.particleProgram, 'u_pan');
    this.uPartTime = gl.getUniformLocation(this.particleProgram, 'u_time');
    this.uPartTransparent = gl.getUniformLocation(this.particleProgram, 'u_transparent');

    this.uLightCanvasSize = gl.getUniformLocation(this.lightningProgram, 'u_canvasSize');
    this.uLightViewportSize = gl.getUniformLocation(this.lightningProgram, 'u_viewportSize');
    this.uLightZoom = gl.getUniformLocation(this.lightningProgram, 'u_zoom');
    this.uLightPan = gl.getUniformLocation(this.lightningProgram, 'u_pan');
    this.uLightTransparent = gl.getUniformLocation(this.lightningProgram, 'u_transparent');
    this.uLightFlash = gl.getUniformLocation(this.lightningProgram, 'u_flash');

    this.uComicCanvasSize = gl.getUniformLocation(this.comicProgram, 'u_canvasSize');
    this.uComicViewportSize = gl.getUniformLocation(this.comicProgram, 'u_viewportSize');
    this.uComicZoom = gl.getUniformLocation(this.comicProgram, 'u_zoom');
    this.uComicPan = gl.getUniformLocation(this.comicProgram, 'u_pan');
    this.uComicTime = gl.getUniformLocation(this.comicProgram, 'u_time');
    this.uComicHeadPos = gl.getUniformLocation(this.comicProgram, 'u_headPos');
    this.uComicHeadRoll = gl.getUniformLocation(this.comicProgram, 'u_headRoll');
    this.uComicAngerVein = gl.getUniformLocation(this.comicProgram, 'u_angerVein');
    this.uComicSweatdrop = gl.getUniformLocation(this.comicProgram, 'u_sweatdrop');
    this.uComicShockLines = gl.getUniformLocation(this.comicProgram, 'u_shockLines');
    this.uComicTransparent = gl.getUniformLocation(this.comicProgram, 'u_transparent');

    // Pre-allocate particle pool (zero GC churn per frame)
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        isBurst: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        size: 16,
        baseSize: 16,
        rot: 0,
        rotVel: 0,
        age: 0,
        life: 1,
        r: 1,
        g: 1,
        b: 1,
        alpha: 1,
        shapeId: 0,
        phase: 0,
        tumble: 0,
        tumbleVel: 0,
        glow: 0.5,
        drag: 0.98,
        gravity: 0,
        swayAmp: 0,
        swayFreq: 1,
      });
    }
  }

  private getMaxParticlesForQuality(quality: FXQuality): number {
    if (quality === 'classic') return 0;
    if (quality === 'balanced') return 150;
    return 260;
  }

  private getAmbientTargetForQuality(quality: FXQuality): number {
    if (quality === 'classic') return 0;
    if (quality === 'balanced') return 68;
    return 128;
  }

  private allocateParticle(preferRecycleAmbient: boolean): Particle | null {
    const budget = this.getMaxParticlesForQuality(this.quality);
    if (budget <= 0) return null;

    let activeCount = 0;
    let firstInactive: Particle | null = null;
    let oldestAmbient: Particle | null = null;
    let oldestAny: Particle | null = null;

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) {
        if (!firstInactive) firstInactive = p;
      } else {
        activeCount++;
        if (!p.isBurst && (!oldestAmbient || p.age > oldestAmbient.age)) {
          oldestAmbient = p;
        }
        if (!oldestAny || p.age > oldestAny.age) {
          oldestAny = p;
        }
      }
    }

    if (firstInactive && activeCount < budget) {
      return firstInactive;
    }
    if (preferRecycleAmbient) {
      return oldestAmbient ?? oldestAny;
    }
    return null;
  }

  /**
   * Inject a cursor swipe fluid vortex that pushes & swirls nearby particles out of the way.
   * @param nx Normalized cursor X (0..1 across canvas, or canvas px if > 1.5)
   * @param ny Normalized cursor Y (0..1 across canvas, or canvas px if > 1.5)
   * @param vx Swipe velocity X (normalized/sec or px/sec)
   * @param vy Swipe velocity Y (normalized/sec or px/sec)
   */
  public injectCursorVortex(nx: number, ny: number, vx: number, vy: number): void {
    const isNormalized = Math.abs(nx) <= 1.5 && Math.abs(ny) <= 1.5;
    const cx = isNormalized ? nx * this.canvasW : nx;
    const cy = isNormalized ? ny * this.canvasH : ny;
    const scaleVx = isNormalized && Math.abs(vx) < 25 ? vx * this.canvasW : vx;
    const scaleVy = isNormalized && Math.abs(vy) < 25 ? vy * this.canvasH : vy;

    if (this.vortices.length >= MAX_VORTICES) {
      this.vortices.shift();
    }
    this.vortices.push({
      x: cx,
      y: cy,
      vx: clamp(scaleVx, -1200, 1200),
      vy: clamp(scaleVy, -1200, 1200),
      life: 0.42,
      maxLife: 0.42,
    });
  }

  /**
   * Apply a directional scatter blast to nearby particles (e.g., on headShake gesture).
   */
  public applyScatterImpulse(
    originX: number,
    originY: number,
    impulseX: number,
    impulseY: number,
    strength = 1.0
  ): void {
    const radius = 380;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      const dx = p.x - originX;
      const dy = p.y - originY;
      const dist = Math.hypot(dx, dy);
      if (dist > radius) continue;
      const falloff = (1 - dist / radius) * strength;
      const invD = dist > 1 ? 1 / dist : 0;
      p.vx += (impulseX * 0.72 + dx * invD * 220) * falloff;
      p.vy += (impulseY * 0.6 + dy * invD * 180) * falloff;
      p.rotVel += (Math.random() - 0.5) * 6.0 * falloff;
    }
  }

  /** Clear all active particles (useful when hot-swapping characters). */
  public clearParticles(): void {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles[i].active = false;
    }
    this.backCount = 0;
    this.frontCount = 0;
  }

  /**
   * Spawn a procedural-SDF particle burst at canvas coordinates (0..864, 0..1152).
   */
  public spawnBurst(
    type: FXBurstType,
    canvasX: number,
    canvasY: number,
    count: number,
    color?: [number, number, number]
  ): void {
    if (this.quality === 'classic') return;
    const scaledCount = Math.max(
      1,
      Math.round(count * (this.quality === 'balanced' ? 0.65 : 1.0))
    );

    for (let i = 0; i < scaledCount; i++) {
      const p = this.allocateParticle(true);
      if (!p) break;

      const angle = (i / scaledCount) * Math.PI * 2 + randRange(-0.35, 0.35);
      p.active = true;
      p.isBurst = true;
      p.age = 0;
      p.phase = Math.random();
      p.z = Math.random() < 0.75 ? randRange(0.15, 0.95) : randRange(-0.8, -0.1);

      if (type === 'sparkle') {
        const speed = randRange(75, 240);
        p.x = canvasX + randRange(-18, 18);
        p.y = canvasY + randRange(-18, 18);
        p.vx = Math.cos(angle) * speed;
        p.vy = Math.sin(angle) * speed - randRange(20, 65);
        p.baseSize = randRange(12, 28);
        p.size = p.baseSize;
        p.life = randRange(0.65, 1.25);
        p.rot = randRange(0, Math.PI * 2);
        p.rotVel = randRange(-2.5, 2.5);
        p.shapeId = Math.random() < 0.72 ? 1 : 0;
        p.tumble = 0;
        p.tumbleVel = 0;
        p.glow = 0.95;
        p.drag = 0.94;
        p.gravity = -18;
        p.swayAmp = 14;
        p.swayFreq = 4.2;
        const c = color ?? [1.0, 0.92, 0.56];
        p.r = c[0];
        p.g = c[1];
        p.b = c[2];
        p.alpha = 0.98;
      } else if (type === 'hearts') {
        const speed = randRange(45, 145);
        p.x = canvasX + randRange(-42, 42);
        p.y = canvasY + randRange(-18, 18);
        p.vx = Math.cos(angle) * speed * 0.85;
        p.vy = -randRange(75, 165);
        p.baseSize = randRange(15, 28);
        p.size = p.baseSize;
        p.life = randRange(1.1, 1.85);
        p.rot = randRange(-0.35, 0.35);
        p.rotVel = randRange(-0.8, 0.8);
        p.shapeId = 7;
        p.tumble = 1.0; // >= 0 renders glossy heart
        p.tumbleVel = 0;
        p.glow = 0.35;
        p.drag = 0.96;
        p.gravity = -36;
        p.swayAmp = 34;
        p.swayFreq = 3.2;
        const c = color ?? (Math.random() < 0.5 ? [1.0, 0.42, 0.72] : [1.0, 0.62, 0.82]);
        p.r = c[0];
        p.g = c[1];
        p.b = c[2];
        p.alpha = 0.95;
      } else if (type === 'steam') {
        const spread = randRange(-0.9, 0.9);
        p.x = canvasX + randRange(-14, 14);
        p.y = canvasY + randRange(-10, 10);
        p.vx = Math.sin(spread) * randRange(35, 95) + (canvasX > this.canvasW * 0.5 ? 25 : -25);
        p.vy = -randRange(65, 145);
        p.baseSize = randRange(18, 34);
        p.size = p.baseSize;
        p.life = randRange(0.75, 1.35);
        p.rot = randRange(-0.4, 0.4);
        p.rotVel = randRange(-0.9, 0.9);
        p.shapeId = 6;
        p.tumble = 0;
        p.tumbleVel = 0;
        p.glow = 0.1;
        p.drag = 0.95;
        p.gravity = -42;
        p.swayAmp = 22;
        p.swayFreq = 2.8;
        const c = color ?? [1.0, 0.95, 0.98];
        p.r = c[0];
        p.g = c[1];
        p.b = c[2];
        p.alpha = 0.86;
      } else if (type === 'petals') {
        const speed = randRange(70, 210);
        p.x = canvasX + randRange(-36, 36);
        p.y = canvasY + randRange(-36, 36);
        p.vx = Math.cos(angle) * speed;
        p.vy = Math.sin(angle) * speed * 0.75 - randRange(15, 60);
        p.baseSize = randRange(14, 26);
        p.size = p.baseSize;
        p.life = randRange(1.4, 2.6);
        p.rot = randRange(0, Math.PI * 2);
        p.rotVel = randRange(-2.6, 2.6);
        p.shapeId = 2;
        p.tumble = randRange(0, Math.PI * 2);
        p.tumbleVel = randRange(2.4, 5.2);
        p.glow = 0.25;
        p.drag = 0.965;
        p.gravity = 58;
        p.swayAmp = 48;
        p.swayFreq = 2.4;
        const c = color ?? [0.92, 0.12, 0.28];
        p.r = c[0];
        p.g = c[1];
        p.b = c[2];
        p.alpha = 0.96;
      } else if (type === 'sparks') {
        const speed = randRange(140, 340);
        p.x = canvasX + randRange(-20, 20);
        p.y = canvasY + randRange(-20, 20);
        p.vx = Math.cos(angle) * speed;
        p.vy = Math.sin(angle) * speed - randRange(20, 90);
        p.baseSize = randRange(13, 27);
        p.size = p.baseSize;
        p.life = randRange(0.45, 0.95);
        p.rot = randRange(0, Math.PI * 2);
        p.rotVel = randRange(-6.5, 6.5);
        p.shapeId = Math.random() < 0.6 ? 4 : 1;
        p.tumble = 0;
        p.tumbleVel = 0;
        p.glow = 1.0;
        p.drag = 0.92;
        p.gravity = 110;
        p.swayAmp = 10;
        p.swayFreq = 8.0;
        const c = color ?? (Math.random() < 0.5 ? [1.0, 0.16, 0.62] : [0.04, 0.95, 1.0]);
        p.r = c[0];
        p.g = c[1];
        p.b = c[2];
        p.alpha = 1.0;
      } else {
        // 'shock': expanding cyber-glyph + sparkle shockwave ring
        const speed = randRange(180, 360);
        p.x = canvasX + Math.cos(angle) * 24;
        p.y = canvasY + Math.sin(angle) * 24;
        p.vx = Math.cos(angle) * speed;
        p.vy = Math.sin(angle) * speed;
        p.baseSize = randRange(14, 28);
        p.size = p.baseSize;
        p.life = randRange(0.75, 1.35);
        p.rot = angle;
        p.rotVel = randRange(-2.2, 2.2);
        p.shapeId = i % 2 === 0 ? 5 : 1;
        p.tumble = 0;
        p.tumbleVel = 0;
        p.glow = 1.0;
        p.drag = 0.935;
        p.gravity = -12;
        p.swayAmp = 8;
        p.swayFreq = 4.0;
        const c = color ?? (i % 3 === 0 ? [0.48, 0.98, 0.3] : [0.08, 0.9, 1.0]);
        p.r = c[0];
        p.g = c[1];
        p.b = c[2];
        p.alpha = 0.98;
      }
    }
  }

  private spawnAmbientParticle(initialScatter = false): void {
    const p = this.allocateParticle(false);
    if (!p) return;

    const W = this.canvasW;
    const H = this.canvasH;
    p.active = true;
    p.isBurst = false;
    p.phase = Math.random();
    p.z = Math.random() < 0.58 ? randRange(-0.95, -0.12) : randRange(0.12, 0.95);

    if (this.characterId === 'knight') {
      // Drifting golden holy embers, sunlit floating feathers & warm sparkles
      const roll = Math.random();
      p.shapeId = roll < 0.52 ? 3 : roll < 0.8 ? 1 : 0;
      p.x = randRange(-40, W + 40);
      p.y = initialScatter ? randRange(0, H) : randRange(H * 0.58, H + 50);
      p.vx = randRange(-18, 28);
      p.vy = -randRange(32, 92);
      p.baseSize = p.shapeId === 0 ? randRange(14, 30) : randRange(10, 22);
      p.size = p.baseSize;
      p.life = randRange(3.2, 6.2);
      p.age = initialScatter ? randRange(0, p.life * 0.85) : 0;
      p.rot = randRange(-0.6, 0.6);
      p.rotVel = randRange(-0.7, 0.7);
      p.tumble = randRange(0, Math.PI * 2);
      p.tumbleVel = randRange(1.2, 2.8);
      p.glow = 0.85;
      p.drag = 0.992;
      p.gravity = -14;
      p.swayAmp = randRange(16, 36);
      p.swayFreq = randRange(1.1, 2.2);
      if (Math.random() < 0.7) {
        p.r = 1.0;
        p.g = randRange(0.76, 0.9);
        p.b = randRange(0.28, 0.52);
      } else {
        p.r = 1.0;
        p.g = 0.96;
        p.b = 0.82;
      }
      p.alpha = p.z < 0 ? randRange(0.45, 0.78) : randRange(0.55, 0.9);
    } else if (this.characterId === 'goth') {
      // Slow 3D-tumbling crimson rose petals & ethereal violet shadow wisps
      const isPetal = Math.random() < 0.62;
      p.shapeId = isPetal ? 2 : 0;
      p.x = randRange(-50, W + 50);
      p.y = initialScatter ? randRange(0, H) : randRange(-60, H * 0.25);
      p.vx = randRange(-26, 20);
      p.vy = isPetal ? randRange(34, 78) : -randRange(14, 42);
      if (!isPetal && !initialScatter) {
        p.y = randRange(H * 0.45, H + 40);
      }
      p.baseSize = isPetal ? randRange(13, 25) : randRange(18, 38);
      p.size = p.baseSize;
      p.life = randRange(4.0, 7.5);
      p.age = initialScatter ? randRange(0, p.life * 0.85) : 0;
      p.rot = randRange(0, Math.PI * 2);
      p.rotVel = isPetal ? randRange(-1.4, 1.4) : randRange(-0.4, 0.4);
      p.tumble = randRange(0, Math.PI * 2);
      p.tumbleVel = isPetal ? randRange(1.6, 3.6) : 0;
      p.glow = isPetal ? 0.25 : 0.7;
      p.drag = 0.99;
      p.gravity = isPetal ? 16 : -8;
      p.swayAmp = isPetal ? randRange(26, 56) : randRange(14, 28);
      p.swayFreq = randRange(0.9, 1.9);
      if (isPetal) {
        p.r = randRange(0.84, 0.98);
        p.g = randRange(0.06, 0.16);
        p.b = randRange(0.2, 0.34);
        p.alpha = p.z < 0 ? randRange(0.55, 0.82) : randRange(0.72, 0.96);
      } else {
        p.r = randRange(0.56, 0.72);
        p.g = randRange(0.2, 0.34);
        p.b = randRange(0.84, 0.98);
        p.alpha = randRange(0.32, 0.62);
      }
    } else if (this.characterId === 'punk') {
      // Electric hot-pink & cyan halftone stars & neon sparks
      const roll = Math.random();
      p.shapeId = roll < 0.56 ? 4 : roll < 0.86 ? 1 : 0;
      p.x = randRange(-30, W + 30);
      p.y = initialScatter ? randRange(0, H) : randRange(H * 0.45, H + 40);
      p.vx = randRange(-42, 42);
      p.vy = -randRange(55, 130);
      p.baseSize = p.shapeId === 4 ? randRange(12, 24) : randRange(10, 20);
      p.size = p.baseSize;
      p.life = randRange(2.1, 4.2);
      p.age = initialScatter ? randRange(0, p.life * 0.85) : 0;
      p.rot = randRange(0, Math.PI * 2);
      p.rotVel = randRange(-3.4, 3.4);
      p.tumble = 0;
      p.tumbleVel = 0;
      p.glow = 0.95;
      p.drag = 0.985;
      p.gravity = -18;
      p.swayAmp = randRange(14, 34);
      p.swayFreq = randRange(2.4, 4.6);
      const isPink = Math.random() < 0.52;
      if (isPink) {
        p.r = 1.0;
        p.g = randRange(0.12, 0.28);
        p.b = randRange(0.56, 0.72);
      } else {
        p.r = randRange(0.04, 0.16);
        p.g = randRange(0.88, 1.0);
        p.b = 1.0;
      }
      p.alpha = p.z < 0 ? randRange(0.48, 0.78) : randRange(0.62, 0.94);
    } else {
      // LANGCORE: Floating cyan/neon-lime 4-point stars, hollow cyber diamonds & bokeh data motes
      const roll = Math.random();
      p.shapeId = roll < 0.42 ? 1 : roll < 0.76 ? 5 : 0;
      p.x = randRange(-30, W + 30);
      p.y = initialScatter ? randRange(0, H) : randRange(H * 0.52, H + 50);
      p.vx = randRange(-20, 20);
      p.vy = -randRange(26, 74);
      p.baseSize = p.shapeId === 0 ? randRange(14, 28) : randRange(11, 22);
      p.size = p.baseSize;
      p.life = randRange(3.2, 6.0);
      p.age = initialScatter ? randRange(0, p.life * 0.85) : 0;
      p.rot = randRange(0, Math.PI * 2);
      p.rotVel = randRange(-1.1, 1.1);
      p.tumble = 0;
      p.tumbleVel = 0;
      p.glow = 0.88;
      p.drag = 0.992;
      p.gravity = -10;
      p.swayAmp = randRange(12, 28);
      p.swayFreq = randRange(1.2, 2.4);
      const isLime = Math.random() < 0.36;
      if (isLime) {
        p.r = randRange(0.4, 0.54);
        p.g = randRange(0.92, 1.0);
        p.b = randRange(0.24, 0.38);
      } else {
        p.r = randRange(0.08, 0.24);
        p.g = randRange(0.82, 0.96);
        p.b = 1.0;
      }
      p.alpha = p.z < 0 ? randRange(0.42, 0.76) : randRange(0.54, 0.9);
    }
  }

  private rebuildPunkLightning(): void {
    this.lightningBoltOffsets.length = 0;
    this.lightningBoltCounts.length = 0;

    const power = Math.max(this.ultimateIntensity, this.beatPulse > 0.5 ? (this.beatPulse - 0.5) * 2.0 : 0);
    if (this.characterId !== 'punk' || power <= 0.04) return;

    const boltDefs: Array<{
      x0: number;
      y0: number;
      x1: number;
      y1: number;
      col: [number, number, number];
      width: number;
      jitter: number;
    }> = [
      // Left shoulder crackling arc
      {
        x0: this.torsoX - 155 + randRange(-25, 18),
        y0: this.torsoY - 38 + randRange(-24, 24),
        x1: this.torsoX - 115 + randRange(-38, 22),
        y1: this.torsoY + 135 + randRange(-25, 30),
        col: [1.0, 0.16, 0.64],
        width: 11 + power * 6,
        jitter: 34,
      },
      // Right shoulder crackling arc
      {
        x0: this.torsoX + 155 + randRange(-18, 25),
        y0: this.torsoY - 38 + randRange(-24, 24),
        x1: this.torsoX + 115 + randRange(-22, 38),
        y1: this.torsoY + 135 + randRange(-25, 30),
        col: [0.06, 0.95, 1.0],
        width: 11 + power * 6,
        jitter: 34,
      },
    ];

    if (this.ultimateIntensity > 0.25) {
      // High-voltage shoulder-to-head-crown halo arc during Moshpit Overdrive!
      boltDefs.push({
        x0: this.torsoX - 185 + randRange(-15, 25),
        y0: this.torsoY + 20 + randRange(-30, 30),
        x1: this.headX - 85 + randRange(-20, 20),
        y1: this.headY - 80 + randRange(-20, 25),
        col: [0.06, 0.95, 1.0],
        width: 9 + power * 5,
        jitter: 42,
      });
      boltDefs.push({
        x0: this.torsoX + 185 + randRange(-25, 15),
        y0: this.torsoY + 20 + randRange(-30, 30),
        x1: this.headX + 85 + randRange(-20, 20),
        y1: this.headY - 80 + randRange(-20, 25),
        col: [1.0, 0.18, 0.68],
        width: 9 + power * 5,
        jitter: 42,
      });
    }

    let vertCursor = 0;
    const ptsX = new Float32Array(17);
    const ptsY = new Float32Array(17);

    for (const b of boltDefs) {
      // Midpoint displacement over 16 segments (17 points)
      ptsX[0] = b.x0;
      ptsY[0] = b.y0;
      ptsX[16] = b.x1;
      ptsY[16] = b.y1;

      let step = 16;
      let disp = b.jitter;
      while (step > 1) {
        const half = step >> 1;
        for (let i = 0; i < 16; i += step) {
          const mx = (ptsX[i] + ptsX[i + step]) * 0.5;
          const my = (ptsY[i] + ptsY[i + step]) * 0.5;
          const dx = ptsX[i + step] - ptsX[i];
          const dy = ptsY[i + step] - ptsY[i];
          const len = Math.max(1, Math.hypot(dx, dy));
          const nx = -dy / len;
          const ny = dx / len;
          const off = (Math.random() * 2 - 1) * disp;
          ptsX[i + half] = mx + nx * off;
          ptsY[i + half] = my + ny * off;
        }
        step = half;
        disp *= 0.55;
      }

      const startVert = vertCursor;
      const alpha = clamp(0.48 + power * 0.52, 0, 1);

      for (let i = 0; i <= 16; i++) {
        if (vertCursor + 2 > MAX_LIGHTNING_VERTS) break;
        const u = i / 16;
        const prevIdx = Math.max(0, i - 1);
        const nextIdx = Math.min(16, i + 1);
        const tx = ptsX[nextIdx] - ptsX[prevIdx];
        const ty = ptsY[nextIdx] - ptsY[prevIdx];
        const tLen = Math.max(0.001, Math.hypot(tx, ty));
        const nx = -ty / tLen;
        const ny = tx / tLen;
        const halfW = b.width * (0.55 + 0.45 * Math.sin(u * Math.PI));

        // Left vertex of triangle strip
        let f = vertCursor * 8;
        this.lightningData[f] = ptsX[i] - nx * halfW;
        this.lightningData[f + 1] = ptsY[i] - ny * halfW;
        this.lightningData[f + 2] = u;
        this.lightningData[f + 3] = -1;
        this.lightningData[f + 4] = b.col[0];
        this.lightningData[f + 5] = b.col[1];
        this.lightningData[f + 6] = b.col[2];
        this.lightningData[f + 7] = alpha;
        vertCursor++;

        // Right vertex of triangle strip
        f = vertCursor * 8;
        this.lightningData[f] = ptsX[i] + nx * halfW;
        this.lightningData[f + 1] = ptsY[i] + ny * halfW;
        this.lightningData[f + 2] = u;
        this.lightningData[f + 3] = 1;
        this.lightningData[f + 4] = b.col[0];
        this.lightningData[f + 5] = b.col[1];
        this.lightningData[f + 6] = b.col[2];
        this.lightningData[f + 7] = alpha;
        vertCursor++;
      }

      this.lightningBoltOffsets.push(startVert);
      this.lightningBoltCounts.push(vertCursor - startVert);
    }
  }

  public update(rawDt: number, state: FXUpdateState): void {
    if (this.disposed) return;
    const dt = clamp(rawDt, 0.001, 0.05);
    this.timeSec += dt;

    const prevChar = this.characterId;
    this.characterId = state.characterId;
    this.quality = state.quality;
    this.canvasW = state.canvasWidth ?? 864;
    this.canvasH = state.canvasHeight ?? 1152;
    this.ultimateIntensity = clamp(state.ultimateIntensity ?? 0, 0, 1);

    this.headX = state.headX ?? this.canvasW * 0.5;
    this.headY = state.headY ?? this.canvasH * 0.245;
    this.headRollRad = state.headRollRad ?? 0;
    this.torsoX = state.torsoX ?? this.canvasW * 0.5;
    this.torsoY = state.torsoY ?? this.canvasH * 0.372;

    this.angerVein = clamp(state.comic?.angerVein ?? 0, 0, 1);
    this.sweatdrop = clamp(state.comic?.sweatdrop ?? 0, 0, 1);
    this.shockLines = clamp(state.comic?.shockLines ?? 0, 0, 1);
    this.gloomShadow = clamp(state.comic?.gloomShadow ?? 0, 0, 1);

    // If character switched, re-seed ambient particles smoothly
    if (prevChar !== this.characterId) {
      for (let i = 0; i < MAX_PARTICLES; i++) {
        if (!this.particles[i].isBurst) {
          this.particles[i].active = false;
        }
      }
    }

    // Audio spectrum & EQ envelope
    const audioActive = Boolean(state.audio?.active);
    const audioLevel = clamp(state.audio?.level ?? 0, 0, 1);
    const rawBeat = clamp(state.audio?.beatPulse ?? 0, 0, 1);
    this.beatPulse = Math.max(rawBeat, this.beatPulse * Math.exp(-8.0 * dt));

    const targetEq = audioActive || this.ultimateIntensity > 0.05
      ? Math.max(audioActive ? 0.65 + audioLevel * 0.35 : 0, this.ultimateIntensity * 0.95)
      : 0;
    this.eqIntensity += (targetEq - this.eqIntensity) * (1 - Math.exp(-7.5 * dt));

    const srcBands = state.audio?.bands;
    for (let i = 0; i < 32; i++) {
      let targetVal = 0;
      if (srcBands && srcBands.length > 0) {
        const mapped = Math.min(srcBands.length - 1, Math.floor((i / 32) * srcBands.length));
        targetVal = clamp(srcBands[mapped], 0, 1);
      } else if (audioActive || this.ultimateIntensity > 0.05) {
        // Synthesize musical harmonic waves when raw FFT bands aren't provided
        const baseEnergy = Math.max(audioLevel, this.ultimateIntensity * 0.62);
        const w1 = 0.5 + 0.5 * Math.sin(this.timeSec * 5.2 + i * 0.42);
        const w2 = 0.5 + 0.5 * Math.cos(this.timeSec * 8.4 - i * 0.78);
        const bassBell = Math.exp(-i * 0.08) * this.beatPulse * 0.75;
        targetVal = clamp((w1 * 0.5 + w2 * 0.35) * baseEnergy + bassBell, 0, 1);
      }
      this.bands32[i] = targetVal;
      const rate = targetVal > this.smoothedBands32[i] ? 24 : 9.5;
      this.smoothedBands32[i] += (targetVal - this.smoothedBands32[i]) * (1 - Math.exp(-rate * dt));
    }

    // Update Punk shoulder lightning arcs (~18 Hz procedural re-jagged crackling)
    const punkBoltPower =
      this.characterId === 'punk'
        ? Math.max(this.ultimateIntensity, this.beatPulse > 0.52 ? (this.beatPulse - 0.52) * 2.1 : 0)
        : 0;
    if (punkBoltPower > 0.04) {
      this.lightningTimerSec -= dt;
      if (this.lightningTimerSec <= 0) {
        this.lightningTimerSec = randRange(0.045, 0.085);
        this.lightningFlash = 1.0;
        this.rebuildPunkLightning();
      } else {
        this.lightningFlash = Math.max(0.35, this.lightningFlash * Math.exp(-6.5 * dt));
      }
    } else {
      this.lightningBoltOffsets.length = 0;
      this.lightningBoltCounts.length = 0;
    }

    // Update cursor vortices
    for (let i = this.vortices.length - 1; i >= 0; i--) {
      this.vortices[i].life -= dt;
      if (this.vortices[i].life <= 0) {
        this.vortices.splice(i, 1);
      }
    }

    // Particle pool & ambient emitter
    if (this.quality === 'classic') {
      this.backCount = 0;
      this.frontCount = 0;
      return;
    }

    const ambientEnabled = state.ambientEnabled !== false;
    const ambientTarget = ambientEnabled
      ? Math.round(this.getAmbientTargetForQuality(this.quality) * (1 + this.ultimateIntensity * 0.45))
      : 0;

    let activeAmbient = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (p.active && !p.isBurst) activeAmbient++;
    }

    if (ambientEnabled && activeAmbient < ambientTarget) {
      // Initial pre-fill if almost empty so canvas feels alive on frame 1
      if (activeAmbient < Math.min(20, ambientTarget * 0.25)) {
        const prefill = Math.min(ambientTarget - activeAmbient, 24);
        for (let k = 0; k < prefill; k++) {
          this.spawnAmbientParticle(true);
        }
      } else {
        const spawnRate = (ambientTarget - activeAmbient) * 2.8 + 12;
        this.spawnAccumulator += spawnRate * dt;
        const toSpawn = Math.min(8, Math.floor(this.spawnAccumulator));
        this.spawnAccumulator -= toSpawn;
        for (let k = 0; k < toSpawn; k++) {
          this.spawnAmbientParticle(false);
        }
      }
    }

    // Integrate particle physics & pack back/front instanced GPU buffers
    const windX = (state.windX ?? 0) * 185;
    const windY = (state.windY ?? 0) * 185;
    const headVx = clamp(state.headVx ?? 0, -60, 60);
    const headVz = clamp(state.headVz ?? 0, -60, 60);
    const beatScale = 1 + this.beatPulse * 0.22;

    this.backCount = 0;
    this.frontCount = 0;

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;

      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        continue;
      }

      // Global wind + gravity + organic harmonic sway
      const swayForce = Math.sin(this.timeSec * p.swayFreq + p.phase * 6.28318) * p.swayAmp;
      p.vx += (windX + swayForce) * dt;
      p.vy += (windY + p.gravity) * dt;

      // Head whip velocity coupling near upper body/head
      if (Math.abs(headVx) > 0.2 || Math.abs(headVz) > 0.2) {
        const dxH = p.x - this.headX;
        const dyH = p.y - this.headY;
        const distH = Math.hypot(dxH, dyH);
        if (distH < 340) {
          const w = (1 - distH / 340) * 0.85;
          p.vx += (headVx * 8.5 - (dyH / Math.max(20, distH)) * headVz * 6.0) * w * dt;
          p.vy += ((dxH / Math.max(20, distH)) * headVz * 5.0) * w * dt;
        }
      }

      // Cursor swipe fluid vortex coupling (outward push + tangential swirl)
      for (let v = 0; v < this.vortices.length; v++) {
        const vort = this.vortices[v];
        const dx = p.x - vort.x;
        const dy = p.y - vort.y;
        const distSq = dx * dx + dy * dy;
        const rad = 235;
        if (distSq < rad * rad && distSq > 1) {
          const dist = Math.sqrt(distSq);
          const falloff = (1 - dist / rad) * (vort.life / vort.maxLife);
          const nx = dx / dist;
          const ny = dy / dist;
          const swirlSign = vort.vx >= 0 ? 1 : -1;
          const tx = -ny * swirlSign;
          const ty = nx * swirlSign;
          const swipeMag = Math.min(680, Math.hypot(vort.vx, vort.vy) + 140);
          p.vx += (vort.vx * 0.9 + nx * swipeMag * 0.65 + tx * swipeMag * 0.55) * falloff * dt * 4.5;
          p.vy += (vort.vy * 0.9 + ny * swipeMag * 0.65 + ty * swipeMag * 0.55) * falloff * dt * 4.5;
          p.rotVel += swirlSign * falloff * 5.0 * dt;
        }
      }

      // Exponential aerodynamic drag
      const dragPow = Math.pow(p.drag, dt * 60);
      p.vx *= dragPow;
      p.vy *= dragPow;

      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.rotVel * dt;
      p.tumble += p.tumbleVel * dt;

      // Cull particles far outside canvas bounds
      if (p.x < -140 || p.x > this.canvasW + 140 || p.y < -140 || p.y > this.canvasH + 140) {
        p.active = false;
        continue;
      }

      // Smooth fade-in and fade-out lifecycle envelope
      const u = p.age / p.life;
      const fadeIn = p.isBurst ? Math.min(1, u * 12) : Math.min(1, u * 5);
      const fadeOut = 1 - Math.pow(Math.max(0, (u - 0.62) / 0.38), 1.6);
      const liveAlpha = p.alpha * fadeIn * clamp(fadeOut, 0, 1);
      if (liveAlpha <= 0.004) continue;

      const sizePulse = p.shapeId === 6
        ? 0.72 + u * 0.68 // steam puffs gently expand as they rise
        : (0.85 + 0.15 * Math.sin(this.timeSec * 4.2 + p.phase * 6.283)) * beatScale;
      const drawSize = p.baseSize * sizePulse * (p.z < 0 ? 0.88 : 1.06);

      const targetBuf = p.z < 0 ? this.backInstanceData : this.frontInstanceData;
      const idx = p.z < 0 ? this.backCount++ : this.frontCount++;
      const o = idx * INSTANCE_STRIDE_FLOATS;

      targetBuf[o] = p.x;
      targetBuf[o + 1] = p.y;
      targetBuf[o + 2] = drawSize;
      targetBuf[o + 3] = p.rot;

      targetBuf[o + 4] = p.r;
      targetBuf[o + 5] = p.g;
      targetBuf[o + 6] = p.b;
      targetBuf[o + 7] = liveAlpha;

      targetBuf[o + 8] = p.shapeId;
      targetBuf[o + 9] = p.phase;
      targetBuf[o + 10] = p.tumble;
      targetBuf[o + 11] = p.glow + this.beatPulse * 0.35 + this.ultimateIntensity * 0.25;
    }
  }

  private drawParticleBatch(
    data: Float32Array,
    count: number,
    viewportW: number,
    viewportH: number,
    zoom: number,
    panX: number,
    panY: number,
    transparentOrChroma: boolean
  ): void {
    if (count <= 0) return;
    const gl = this.gl;

    gl.useProgram(this.particleProgram);
    gl.uniform2f(this.uPartCanvasSize, this.canvasW, this.canvasH);
    gl.uniform2f(this.uPartViewportSize, viewportW, viewportH);
    gl.uniform1f(this.uPartZoom, zoom);
    gl.uniform2f(this.uPartPan, panX, panY);
    gl.uniform1f(this.uPartTime, this.timeSec);
    gl.uniform1f(this.uPartTransparent, transparentOrChroma ? 1.0 : 0.0);

    gl.bindVertexArray(this.particleVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.particleInstanceVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, count * INSTANCE_STRIDE_FLOATS));

    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
  }

  private restoreGLState(): void {
    const gl = this.gl;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.useProgram(null);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.STENCIL_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /**
   * Render Back Layer (BEHIND the Live2D avatar):
   *  - 32-Band Circular Polar Equalizer Halo
   *  - Per-Character Ultimate Backdrop Sigil (Sacred Circle, Blood Moon, Speedlines, Holographic HUD)
   *  - Subtle Gloom Tension Backdrop
   *  - Back-Layer (z < 0) GPU Instanced Procedural-SDF Particles
   */
  public renderBack(
    viewportW: number,
    viewportH: number,
    zoom: number,
    panX: number,
    panY: number,
    transparentOrChroma: boolean
  ): void {
    if (this.disposed) return;
    const gl = this.gl;

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.STENCIL_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // 1. Stage Procedural Halo & Ultimate Sigil
    const needStage =
      this.eqIntensity > 0.005 ||
      this.ultimateIntensity > 0.005 ||
      (this.gloomShadow > 0.005 && !transparentOrChroma);

    if (needStage) {
      gl.useProgram(this.stageProgram);
      gl.uniform2f(this.uStageCanvasSize, this.canvasW, this.canvasH);
      gl.uniform2f(this.uStageViewportSize, viewportW, viewportH);
      gl.uniform1f(this.uStageZoom, zoom);
      gl.uniform2f(this.uStagePan, panX, panY);
      gl.uniform1f(this.uStageTime, this.timeSec);
      gl.uniform1i(this.uStageCharId, charToIndex(this.characterId));
      gl.uniform2f(this.uStageHaloCenter, this.torsoX, this.torsoY);
      gl.uniform1f(this.uStageEqIntensity, this.eqIntensity);
      gl.uniform1f(this.uStageUltimate, this.ultimateIntensity);
      gl.uniform1f(this.uStageBeatPulse, this.beatPulse);
      gl.uniform1f(this.uStageGloom, this.gloomShadow);
      gl.uniform1f(this.uStageTransparent, transparentOrChroma ? 1.0 : 0.0);
      gl.uniform1fv(this.uStageBands, this.smoothedBands32);

      gl.bindVertexArray(this.quadVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // 2. Back-layer particles (z < 0)
    if (this.backCount > 0 && this.quality !== 'classic') {
      this.drawParticleBatch(
        this.backInstanceData,
        this.backCount,
        viewportW,
        viewportH,
        zoom,
        panX,
        panY,
        transparentOrChroma
      );
    }

    this.restoreGLState();
  }

  /**
   * Render Front Layer (IN FRONT of the Live2D avatar):
   *  - Front-Layer (z >= 0) GPU Instanced Procedural-SDF Particles & Gesture Bursts
   *  - Punk Procedural Jagged Neon Lightning Arcs around shoulders
   *  - Head-Anchored SDF Anime Comic Overlays (Anger Vein, Sweatdrop, Radial Shock Lines)
   */
  public renderFront(
    viewportW: number,
    viewportH: number,
    zoom: number,
    panX: number,
    panY: number,
    transparentOrChroma: boolean
  ): void {
    if (this.disposed) return;
    const gl = this.gl;

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.STENCIL_TEST);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // 1. Front-layer particles (z >= 0)
    if (this.frontCount > 0 && this.quality !== 'classic') {
      this.drawParticleBatch(
        this.frontInstanceData,
        this.frontCount,
        viewportW,
        viewportH,
        zoom,
        panX,
        panY,
        transparentOrChroma
      );
    }

    // 2. Punk procedural jagged neon shoulder lightning arcs
    if (this.lightningBoltCounts.length > 0 && this.characterId === 'punk') {
      let totalVerts = 0;
      for (let i = 0; i < this.lightningBoltCounts.length; i++) {
        totalVerts = Math.max(totalVerts, this.lightningBoltOffsets[i] + this.lightningBoltCounts[i]);
      }
      if (totalVerts > 0) {
        if (!transparentOrChroma) {
          gl.blendFunc(gl.ONE, gl.ONE); // Crisp additive neon lightning punch
        }
        gl.useProgram(this.lightningProgram);
        gl.uniform2f(this.uLightCanvasSize, this.canvasW, this.canvasH);
        gl.uniform2f(this.uLightViewportSize, viewportW, viewportH);
        gl.uniform1f(this.uLightZoom, zoom);
        gl.uniform2f(this.uLightPan, panX, panY);
        gl.uniform1f(this.uLightTransparent, transparentOrChroma ? 1.0 : 0.0);
        gl.uniform1f(this.uLightFlash, this.lightningFlash);

        gl.bindVertexArray(this.lightningVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.lightningVbo);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.lightningData.subarray(0, totalVerts * 8));

        for (let i = 0; i < this.lightningBoltCounts.length; i++) {
          gl.drawArrays(gl.TRIANGLE_STRIP, this.lightningBoltOffsets[i], this.lightningBoltCounts[i]);
        }
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }
    }

    // 3. Head-anchored SDF Anime Comic Overlays (Anger Vein, Sweatdrop, Radial Shock Lines)
    if (this.angerVein > 0.005 || this.sweatdrop > 0.005 || this.shockLines > 0.005) {
      gl.useProgram(this.comicProgram);
      gl.uniform2f(this.uComicCanvasSize, this.canvasW, this.canvasH);
      gl.uniform2f(this.uComicViewportSize, viewportW, viewportH);
      gl.uniform1f(this.uComicZoom, zoom);
      gl.uniform2f(this.uComicPan, panX, panY);
      gl.uniform1f(this.uComicTime, this.timeSec);
      gl.uniform2f(this.uComicHeadPos, this.headX, this.headY);
      gl.uniform1f(this.uComicHeadRoll, this.headRollRad);
      gl.uniform1f(this.uComicAngerVein, this.angerVein);
      gl.uniform1f(this.uComicSweatdrop, this.sweatdrop);
      gl.uniform1f(this.uComicShockLines, this.shockLines);
      gl.uniform1f(this.uComicTransparent, transparentOrChroma ? 1.0 : 0.0);

      gl.bindVertexArray(this.quadVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    this.restoreGLState();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;

    gl.deleteVertexArray(this.quadVao);
    gl.deleteBuffer(this.quadVbo);

    gl.deleteVertexArray(this.particleVao);
    gl.deleteBuffer(this.particleQuadVbo);
    gl.deleteBuffer(this.particleInstanceVbo);

    gl.deleteVertexArray(this.lightningVao);
    gl.deleteBuffer(this.lightningVbo);

    gl.deleteProgram(this.stageProgram);
    gl.deleteProgram(this.particleProgram);
    gl.deleteProgram(this.lightningProgram);
    gl.deleteProgram(this.comicProgram);
  }
}
