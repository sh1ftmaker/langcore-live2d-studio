import type {
  AudioReactiveFrame,
  CheekDeformState,
  LightRigState,
  Live2DPartMeta,
  ParamValues,
  RenderOptions,
  RigManifest,
  StudioCharacter,
} from '../types/live2d';
import { evalBezierPath1D, evalCubicWarpDelta } from './bezierWarp';
import { StudioFXOverlayRenderer, type FXBurstType, type FXComicState } from './particleSystem';

interface LoadedPart {
  meta: Live2DPartMeta;
  texture: WebGLTexture;
  vertexBuffer: WebGLBuffer;
  uvBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  wireIndexBuffer: WebGLBuffer;
  indexCount: number;
  wireIndexCount: number;
  basePositions: Float32Array;
  deformedPositions: Float32Array;
  uvs: Float32Array;
  texWidth: number;
  texHeight: number;
  role: number; // 0=generic, 1=face, 2=hair, 3=armor/torso, 4=eye_iris, 5=eye_sparkle, 6=cat_ear, 7=cloth
}

export interface RenderFXContext {
  characterId: StudioCharacter['id'];
  light: LightRigState;
  audio: AudioReactiveFrame;
  ultimateIntensity: number;
  glitchPulse: number;
  bloomBoost: number;
  windX: number;
  windY: number;
  comic: FXComicState;
  moodTint: [number, number, number];
  cheekPokeL: number;
  cheekPokeR: number;
  dt: number;
}

const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_uv;

uniform vec2 u_canvasSize;
uniform vec2 u_viewportSize;
uniform float u_zoom;
uniform vec2 u_pan;
uniform vec2 u_offsetPx;

out vec2 v_uv;
out vec2 v_screenUv;

void main() {
  v_uv = a_uv;
  float modelAspect = u_canvasSize.x / u_canvasSize.y;
  float viewAspect = u_viewportSize.x / u_viewportSize.y;

  float scaleX = 1.0;
  float scaleY = 1.0;
  if (viewAspect > modelAspect) {
    scaleX = modelAspect / viewAspect;
  } else {
    scaleY = viewAspect / modelAspect;
  }

  vec2 norm = ((a_pos + u_offsetPx) / u_canvasSize) * 2.0 - 1.0;
  norm.y = -norm.y;

  vec2 fitted = vec2(norm.x * scaleX, norm.y * scaleY) * u_zoom + u_pan;
  v_screenUv = fitted * 0.5 + 0.5;
  gl_Position = vec4(fitted, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec2 v_screenUv;

uniform sampler2D u_tex;
uniform vec2 u_texelSize;
uniform float u_opacity;
uniform float u_alphaCutoff;
uniform float u_ledGlow;
uniform float u_cheekBlush;
uniform float u_sparkleBoost;
uniform float u_gloomShadow;
uniform int u_mode;      // 0 = normal, 1 = wireframe, 2 = stencil-mask, 3 = cast-shadow, 4 = soft-alpha-mask
uniform int u_charId;    // 0 = knight, 1 = goth, 2 = punk, 3 = langcore
uniform int u_partRole;  // 0=generic, 1=face, 2=hair, 3=torso/armor, 4=iris, 5=sparkle/star, 6=cat_ear, 7=cloth
uniform int u_useSoftMask;
uniform sampler2D u_eyeMaskTex;
uniform vec2 u_eyeMaskChannel;
uniform vec2 u_rtSize;
uniform float u_time;
uniform float u_fxLevel; // 0 = classic, 0.5 = balanced, 1 = ultra
uniform vec3 u_lightPos; // screen-space (-1..1, -1..1, 0.2..1.5)
uniform vec3 u_lightColor;
uniform vec3 u_rimColor;
uniform float u_lightIntensity;
uniform float u_rimIntensity;
uniform vec2 u_headAngle; // normalized (-1..1, -1..1)
uniform float u_ultimate;
uniform float u_audioBeat;
uniform vec4 u_eqBands;

layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outEmissive;

void main() {
  if (u_mode == 1) {
    outColor = vec4(0.32, 0.78, 1.0, 0.44);
    outEmissive = vec4(0.0);
    return;
  }

  vec4 c = texture(u_tex, v_uv);
  if (u_mode == 2) {
    if (c.a < u_alphaCutoff) discard;
    outColor = vec4(1.0);
    outEmissive = vec4(0.0);
    return;
  }

  // Soft continuous eye-sclera alpha mask write (filtered into R or G channel via gl.colorMask)
  if (u_mode == 4) {
    outColor = vec4(c.a, c.a, c.a, c.a);
    outEmissive = vec4(0.0);
    return;
  }

  if (c.a <= 0.002) discard;

  // Dynamic anime bangs cast shadow (soft cool-violet skin tint)
  if (u_mode == 3) {
    float sa = c.a * u_opacity;
    vec3 shadowCol = vec3(0.24, 0.19, 0.42);
    outColor = vec4(shadowCol * sa, sa);
    outEmissive = vec4(0.0);
    return;
  }

  vec3 emissive = vec3(0.0);
  float luma = dot(c.rgb, vec3(0.299, 0.587, 0.114));

  // 1. Cybernetic cat-ear cyan/neon-lime live spectral EQ emissive glow (LangCore)
  if (u_ledGlow > 0.001) {
    float cyanMask = smoothstep(0.32, 0.82, c.b) * smoothstep(0.22, 0.72, c.g);
    float limeMask = smoothstep(0.40, 0.84, c.g) * (1.0 - smoothstep(0.34, 0.74, c.r * 0.5));
    float eqWave = 0.75 + 0.55 * sin((1.0 - v_uv.y) * 14.0 - u_time * 7.0);
    float bandLevel = mix(u_eqBands.x, u_eqBands.z, clamp(1.0 - v_uv.y, 0.0, 1.0));
    float vuBoost = 0.85 + (bandLevel * 1.15 + u_audioBeat * 0.65 + u_ultimate * 0.9) * eqWave;
    vec3 cyanAdd = vec3(0.08, 0.34, 0.52) * cyanMask * u_ledGlow * 0.72 * vuBoost;
    vec3 limeAdd = vec3(0.22, 0.52, 0.10) * limeMask * u_ledGlow * 0.72 * vuBoost;
    c.rgb = min(vec3(1.0), c.rgb + cyanAdd + limeAdd);
    emissive += (cyanAdd * 1.45 + limeAdd * 1.45);
  }

  // 2. Glossy Eye Jelly & Starry specular boost + selective bloom (keeps eyes crisp, never washed out!)
  if (u_sparkleBoost > 0.001) {
    float boost = u_sparkleBoost + u_ultimate * 0.30;
    c.rgb = min(vec3(1.0), c.rgb * (1.0 + boost * 0.22));
    if (u_partRole == 5) {
      emissive += c.rgb * (0.28 + u_ultimate * 0.34);
    }
  }

  // 3. Dynamic rosy cheek blush + anime diagonal hatch lines + forehead gloom shadow on face_base
  if (u_partRole == 1) {
    if (u_cheekBlush > 0.001) {
      vec2 leftCheek = vec2(0.23, 0.69);
      vec2 rightCheek = vec2(0.77, 0.69);
      float dL = length((v_uv - leftCheek) * vec2(1.0, 1.55));
      float dR = length((v_uv - rightCheek) * vec2(1.0, 1.55));
      float cheekMask = smoothstep(0.24, 0.02, dL) + smoothstep(0.24, 0.02, dR);
      float blush = cheekMask * u_cheekBlush * 0.38;
      c.rgb = mix(c.rgb, vec3(1.0, 0.44, 0.54), clamp(blush, 0.0, 0.48));

      // Crisp anime diagonal blush hatch lines when strongly blushing!
      if (u_cheekBlush > 0.58 && u_fxLevel > 0.1) {
        float hatch = smoothstep(0.65, 0.92, sin((v_uv.x * 115.0 + v_uv.y * 52.0)));
        float hatchZone = (smoothstep(0.15, 0.04, dL) + smoothstep(0.15, 0.04, dR));
        float hatchAmt = hatch * hatchZone * clamp((u_cheekBlush - 0.58) * 1.6, 0.0, 0.65);
        c.rgb = mix(c.rgb, vec3(0.95, 0.28, 0.44), hatchAmt * 0.55);
      }
    }

    // Classic anime forehead gloom shadow when angry/furrowed
    if (u_gloomShadow > 0.01) {
      float topGrad = smoothstep(0.56, 0.08, v_uv.y);
      float gloom = topGrad * u_gloomShadow * 0.62;
      c.rgb = mix(c.rgb, c.rgb * vec3(0.32, 0.28, 0.52), gloom);
    }
  }

  // 4. 2.5D Pseudo-Normal Key Lighting, Silhouette Fresnel Rim & Per-Character Material Shaders
  if (u_fxLevel > 0.05) {
    vec2 screenPos = v_screenUv * 2.0 - 1.0;
    vec3 lightDir = normalize(vec3(u_lightPos.xy - screenPos * 0.55, max(0.35, u_lightPos.z)));

    // Local 2.5D dome normal + 4-tap alpha edge gradient normal for razor-accurate rim lighting!
    vec2 centered = v_uv * 2.0 - 1.0;
    vec2 stepUv = u_texelSize * 2.4;
    float aL = texture(u_tex, v_uv - vec2(stepUv.x, 0.0)).a;
    float aR = texture(u_tex, v_uv + vec2(stepUv.x, 0.0)).a;
    float aU = texture(u_tex, v_uv - vec2(0.0, stepUv.y)).a;
    float aD = texture(u_tex, v_uv + vec2(0.0, stepUv.y)).a;
    vec2 edgeGrad = vec2(aL - aR, aU - aD);
    float edgeMag = clamp(length(edgeGrad) * 1.85, 0.0, 1.0);

    vec3 domeN = normalize(vec3(centered.x * 0.55 + edgeGrad.x * 1.35, -centered.y * 0.40 - edgeGrad.y * 1.35, 0.85));
    float ndl = dot(domeN, lightDir);
    // Soft anime half-Lambert key lift (keeps skin bright & luminous, never muddy!)
    float keyFactor = (u_partRole == 1 || u_partRole == 4) ? 0.14 : 0.24;
    vec3 litTint = mix(vec3(1.0), u_lightColor, 0.42);
    c.rgb *= mix(1.0 - keyFactor * 0.45 * u_lightIntensity, 1.0 + keyFactor * 0.65 * u_lightIntensity, ndl * 0.5 + 0.5) * mix(vec3(1.0), litTint, 0.22 * u_lightIntensity);

    // Crisp backlit Fresnel rim light along part silhouette facing the key/rim light
    float rimFacing = smoothstep(-0.15, 0.85, dot(normalize(vec3(edgeGrad.x, -edgeGrad.y, 0.25)), lightDir));
    float rimMask = edgeMag * (0.35 + 0.65 * rimFacing) * u_rimIntensity * (1.0 + u_audioBeat * 0.35 + u_ultimate * 0.45);
    vec3 rimCol = u_rimColor;
    if (u_charId == 1) {
      // Goth dual-tone: cool lunar silver on top, blood-crimson underlight from below!
      rimCol = mix(vec3(0.95, 0.12, 0.30), vec3(0.78, 0.88, 1.0), smoothstep(0.15, 0.78, v_screenUv.y));
    }
    float rimApply = (u_partRole == 1 || u_partRole == 0 || u_partRole == 4) ? 0.08 : 0.34;
    c.rgb = min(vec3(1.0), c.rgb + rimCol * rimMask * rimApply);
    // Only outer silhouette / hair / armor / cloth emits rim bloom — never muddies facial features!
    if (u_partRole == 2 || u_partRole == 3 || u_partRole == 7) {
      emissive += rimCol * rimMask * (0.08 + u_ultimate * 0.20);
    }

    // --- PER-CHARACTER SIGNATURE MATERIAL SHADERS ---

    // KNIGHT: Anisotropic Gold Shimmer + Diagonal Glint Sweep + Blonde Hair "Angel Ring" Halo!
    if (u_charId == 0) {
      if (u_partRole == 3 || u_partRole == 2) {
        float goldMask = smoothstep(0.56, 0.82, c.r) * smoothstep(0.42, 0.72, c.g) * (1.0 - smoothstep(0.32, 0.56, c.b)) * smoothstep(0.16, 0.34, c.r - c.b);
        if (u_partRole == 3 && goldMask > 0.05) {
          vec3 halfV = normalize(lightDir + vec3(0.0, 0.0, 1.0));
          float spec = pow(max(0.0, dot(domeN, halfV)), 18.0);
          float sweepPos = fract(u_time * 0.28 + u_headAngle.x * 0.25) * 2.4 - 0.7;
          float glint = exp(-abs((v_uv.x + v_uv.y * 0.75) - sweepPos) * 22.0);
          float goldPower = goldMask * (spec * 0.85 + glint * (0.65 + u_ultimate * 1.1) + u_ultimate * 0.55 + u_audioBeat * 0.35);
          vec3 goldCol = vec3(1.0, 0.86, 0.38);
          c.rgb = min(vec3(1.0), c.rgb + goldCol * goldPower * 0.65);
          emissive += goldCol * goldPower * (0.55 + u_ultimate * 0.95);
        }
        // Anime Golden Hair "Angel Ring" Halo gliding across bangs & side hair!
        if (u_partRole == 2) {
          float ringY = 0.26 + sin(v_uv.x * 9.5 + u_headAngle.x * 2.4) * 0.035 - u_lightPos.y * 0.06;
          float ring = exp(-pow((v_uv.y - ringY) * 14.0, 2.0)) * smoothstep(0.08, 0.32, v_uv.x) * smoothstep(0.92, 0.68, v_uv.x);
          float blondeMask = smoothstep(0.45, 0.82, c.r) * smoothstep(0.35, 0.72, c.g);
          vec3 haloCol = vec3(1.0, 0.94, 0.68) * ring * blondeMask * (0.28 + u_ultimate * 0.22);
          c.rgb = min(vec3(1.0), c.rgb + haloCol);
          emissive += haloCol * (0.16 + u_ultimate * 0.24);
        }
      }
    }

    // GOTH: Faceted Ruby Gem Internal Caustics & Heartbeat Glow!
    if (u_charId == 1) {
      if (u_partRole == 3 || u_partRole == 4 || u_partRole == 2) {
        float rubyMask = smoothstep(0.38, 0.72, c.r) * smoothstep(0.14, 0.42, c.r - c.g) * (1.0 - smoothstep(0.46, 0.68, c.g));
        if (rubyMask > 0.05) {
          vec2 pUv = v_uv * 22.0 + vec2(u_headAngle.x * 2.2, -u_headAngle.y * 1.8) + u_lightPos.xy * 1.5;
          float caustic = 0.5 + 0.5 * sin(pUv.x * 1.7 + sin(pUv.y * 1.9 + u_time * 1.8));
          float pulse = 0.65 + 0.35 * sin(u_time * 2.8) + u_audioBeat * 0.55 + u_ultimate * 1.15;
          vec3 rubyCol = vec3(1.0, 0.09, 0.30);
          float gemPow = rubyMask * (0.25 + caustic * 0.65) * pulse;
          c.rgb = min(vec3(1.0), c.rgb + rubyCol * gemPow * 0.55);
          emissive += rubyCol * gemPow * (0.75 + u_ultimate * 1.0);
        }
      }
    }

    // PUNK: Pulsing EL-Wire Neon Magenta Patches + Glossy Leather Clearcoat + Chrome Spike Glints!
    if (u_charId == 2) {
      if (u_partRole == 3 || u_partRole == 2) {
        float neonPink = smoothstep(0.58, 0.88, c.r) * smoothstep(0.30, 0.66, c.b) * (1.0 - smoothstep(0.32, 0.56, c.g));
        float pulse = 0.72 + 0.28 * sin(u_time * 5.4) + u_audioBeat * 0.85 + u_ultimate * 1.2;
        if (neonPink > 0.05) {
          vec3 neonCol = vec3(1.0, 0.14, 0.72);
          float nPow = neonPink * pulse * (u_partRole == 3 ? 0.95 : 0.32);
          c.rgb = min(vec3(1.0), c.rgb + neonCol * nPow * 0.42);
          emissive += neonCol * nPow * (0.85 + u_ultimate * 0.9);
        }
        // Glossy black leather clearcoat specular + chrome spikes on jacket_torso
        if (u_partRole == 3) {
          vec3 halfV = normalize(lightDir + vec3(0.0, 0.0, 1.0));
          float leatherMask = smoothstep(0.30, 0.06, luma);
          float clearcoat = pow(max(0.0, dot(domeN, halfV)), 26.0) * leatherMask;
          c.rgb = min(vec3(1.0), c.rgb + vec3(0.75, 0.45, 0.95) * clearcoat * 0.48);

          float chromeMask = smoothstep(0.68, 0.92, luma) * (1.0 - smoothstep(0.08, 0.24, max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b))));
          float chromeGlint = pow(max(0.0, dot(domeN, halfV)), 32.0) * chromeMask;
          c.rgb = min(vec3(1.0), c.rgb + vec3(0.95, 0.98, 1.0) * chromeGlint * 0.9);
          emissive += vec3(0.75, 0.92, 1.0) * chromeGlint * 0.65;
        }
      }
    }

    // LANGCORE: Holographic Energy Scan-Pulse on Straps/Ribbons & Jacket Cyan Accents!
    if (u_charId == 3 && (u_partRole == 3 || u_partRole == 7)) {
      float cyanAccent = smoothstep(0.38, 0.78, c.b) * smoothstep(0.28, 0.68, c.g) * (1.0 - smoothstep(0.45, 0.75, c.r));
      if (cyanAccent > 0.05) {
        float scan = exp(-pow(fract(v_uv.y * 1.5 - u_time * 0.75) - 0.5, 2.0) * 32.0);
        float pulse = (0.35 + scan * 0.85 + u_audioBeat * 0.55 + u_ultimate * 1.15) * cyanAccent;
        vec3 holoCol = vec3(0.22, 0.85, 1.0);
        c.rgb = min(vec3(1.0), c.rgb + holoCol * pulse * 0.42);
        emissive += holoCol * pulse * (0.65 + u_ultimate * 0.95);
      }
    }
  }

  float finalA = c.a * u_opacity;
  if (u_useSoftMask == 1) {
    ivec2 maskCoord = clamp(ivec2(gl_FragCoord.xy), ivec2(0), max(ivec2(0), ivec2(u_rtSize) - ivec2(1)));
    float maskAlpha = dot(texelFetch(u_eyeMaskTex, maskCoord, 0).rg, u_eyeMaskChannel);
    if (maskAlpha <= 0.002) discard;
    finalA *= maskAlpha;
  }
  outColor = vec4(c.rgb * finalA, finalA);
  outEmissive = vec4(emissive * finalA, finalA);
}
`;

const FULLSCREEN_VERT = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 v_uv;
void main() {
  vec2 p = POS[gl_VertexID];
  v_uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

// Pass 0: Animated 60 FPS Character-Signature Procedural Stage Backdrop (with optional custom image texture blend!)
const STAGE_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;

uniform int u_charId;
uniform float u_time;
uniform vec2 u_viewportSize;
uniform vec2 u_parallax;    // head yaw/pitch subtle camera shift
uniform vec3 u_lightPos;
uniform float u_audioBass;
uniform float u_ultimate;
uniform vec3 u_moodTint;
uniform sampler2D u_stageTex;
uniform float u_hasStageTex;
uniform vec2 u_stageTexSize;

out vec4 outColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

void main() {
  vec2 uv = v_uv;
  float aspect = u_viewportSize.x / max(1.0, u_viewportSize.y);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  vec2 par = u_parallax * 0.045;
  vec2 pp = p + par;
  vec3 col = vec3(0.06, 0.08, 0.14);

  if (u_charId == 0) {
    // KNIGHT: Grand Royal Stained-Glass Cathedral Sanctum (rich twilight-royal blue & warm amber gold so blonde/white armor POPS!)
    vec3 skyTop = vec3(0.14, 0.19, 0.34);
    vec3 skyMid = vec3(0.32, 0.24, 0.28);
    vec3 floorCol = vec3(0.16, 0.11, 0.14);
    col = mix(floorCol, skyMid, smoothstep(0.02, 0.46, uv.y));
    col = mix(col, skyTop, smoothstep(0.46, 1.0, uv.y));

    // Towering vaulted gothic stained-glass arches along outer flanks
    float archRep = abs(fract((pp.x + 0.5) * 2.2) - 0.5) * 2.0;
    float pillar = smoothstep(0.66, 0.88, archRep) * smoothstep(0.22, 0.58, abs(pp.x));
    float archWindow = smoothstep(0.55, 0.15, length(vec2(archRep * 0.8, (pp.y - 0.18) * 1.1))) * smoothstep(0.20, 0.52, abs(pp.x));
    col = mix(col, vec3(0.09, 0.08, 0.14), pillar * 0.55);
    col += mix(vec3(0.95, 0.68, 0.26), vec3(0.35, 0.55, 0.95), smoothstep(-0.1, 0.4, pp.y)) * archWindow * 0.48;

    // Volumetric golden god-rays streaming diagonally from upper stained-glass clerestory
    vec2 raySrc = vec2(-0.58 + u_lightPos.x * 0.28, 0.88);
    vec2 toP = pp - raySrc;
    float ang = atan(toP.y, toP.x);
    float ray1 = pow(0.5 + 0.5 * sin(ang * 14.0 + u_time * 0.35), 3.0);
    float ray2 = pow(0.5 + 0.5 * sin(ang * 23.0 - u_time * 0.22), 4.0);
    float rays = (ray1 * 0.65 + ray2 * 0.35) * smoothstep(1.9, 0.1, length(toP)) * smoothstep(0.05, 0.65, uv.y);
    col += vec3(1.0, 0.82, 0.42) * rays * (0.32 + u_ultimate * 0.38 + u_audioBass * 0.15);

    // Warm golden sanctuary halo behind her shoulders (rich contrast, zero whiteout!)
    float centerGlow = exp(-dot(pp * vec2(0.9, 1.15), pp * vec2(0.9, 1.15)) * 2.6);
    col += vec3(0.85, 0.62, 0.26) * centerGlow * (0.28 + u_ultimate * 0.28);
  } else if (u_charId == 1) {
    // GOTH: Nocturnal Crimson Blood-Moon Cathedral Balcony + Drifting Twilight Mist!
    vec3 nightTop = vec3(0.05, 0.03, 0.11);
    vec3 nightMid = vec3(0.14, 0.05, 0.16);
    vec3 mistBot = vec3(0.24, 0.06, 0.14);
    col = mix(mistBot, nightMid, smoothstep(0.0, 0.45, uv.y));
    col = mix(col, nightTop, smoothstep(0.45, 1.0, uv.y));

    // Luminous Moon / Blood Moon Eclipse behind upper-center!
    vec2 moonC = vec2(0.0 + u_lightPos.x * 0.12 - par.x * 0.7, 0.24 - par.y * 0.7);
    float md = length(pp - moonC);
    float moonRad = 0.24 + u_ultimate * 0.05;
    float moonDisk = smoothstep(moonRad + 0.015, moonRad - 0.015, md);
    float moonHalo = exp(-md * 3.8) * (0.55 + u_ultimate * 0.75 + u_audioBass * 0.3);
    vec3 moonCol = mix(vec3(0.95, 0.78, 0.85), vec3(0.98, 0.14, 0.28), 0.35 + u_ultimate * 0.6);
    col += moonCol * moonHalo * 0.65;
    // Eclipse core during Ultimate
    float eclipseCore = smoothstep(moonRad * 0.82, moonRad * 0.72, length(pp - (moonC + vec2(0.015, 0.01)))) * u_ultimate;
    col = mix(col, moonCol * 1.15, moonDisk * (1.0 - eclipseCore * 0.85));

    // Outer gothic spires & stained-glass rose window ribs
    float spireMask = smoothstep(0.38, 0.68, abs(pp.x));
    float rib = smoothstep(0.92, 0.98, abs(sin(pp.x * 16.0))) * spireMask;
    col = mix(col, vec3(0.03, 0.02, 0.06), rib * 0.65);

    // Drifting velvet mist along lower third
    float m1 = noise2(vec2(pp.x * 2.6 + u_time * 0.14, pp.y * 3.2 - u_time * 0.05));
    float m2 = noise2(vec2(pp.x * 5.2 - u_time * 0.19, pp.y * 4.5));
    float mist = (m1 * 0.65 + m2 * 0.35) * smoothstep(0.55, 0.0, uv.y);
    col += vec3(0.55, 0.10, 0.28) * mist * (0.32 + u_ultimate * 0.35);
  } else if (u_charId == 2) {
    // PUNK: Electric Neon Cyberpunk Alley / Underground Concert Stage!
    vec3 topDark = vec3(0.05, 0.03, 0.12);
    vec3 midHaze = vec3(0.12, 0.04, 0.22);
    vec3 wetFloor = vec3(0.04, 0.05, 0.14);
    col = mix(wetFloor, midHaze, smoothstep(0.0, 0.42, uv.y));
    col = mix(col, topDark, smoothstep(0.42, 1.0, uv.y));

    // Sweeping magenta & cyan concert spotlight beams!
    vec2 beamL = pp - vec2(-0.78, 0.62);
    vec2 beamR = pp - vec2(0.78, 0.62);
    float aL = atan(beamL.y, beamL.x) + sin(u_time * 0.85) * 0.18;
    float aR = atan(beamR.y, beamR.x) - sin(u_time * 0.72 + 1.1) * 0.18;
    float spotL = exp(-pow((aL + 0.72) * 5.5, 2.0)) * smoothstep(2.2, 0.1, length(beamL));
    float spotR = exp(-pow((aR + 2.42) * 5.5, 2.0)) * smoothstep(2.2, 0.1, length(beamR));
    col += vec3(1.0, 0.12, 0.68) * spotL * (0.34 + u_audioBass * 0.38 + u_ultimate * 0.45);
    col += vec3(0.10, 0.86, 1.0) * spotR * (0.30 + u_audioBass * 0.32 + u_ultimate * 0.42);

    // Distant blurred neon skyscraper sign bars on outer sides
    float sideArea = smoothstep(0.34, 0.62, abs(pp.x));
    float colIdx = floor((pp.x + 2.0) * 9.0);
    float hRand = hash21(vec2(colIdx, 7.3));
    float barMask = step(0.32, hRand) * smoothstep(0.08, 0.48, uv.y) * smoothstep(0.88, 0.52, uv.y) * sideArea;
    float neonStripes = smoothstep(0.72, 0.95, sin(pp.y * 42.0 + hRand * 20.0));
    vec3 signCol = hRand > 0.65 ? vec3(1.0, 0.15, 0.68) : vec3(0.12, 0.90, 1.0);
    col += signCol * barMask * (0.12 + neonStripes * 0.24) * (0.85 + u_audioBass * 0.5);

    // Wet neon horizon reflection grid on bottom floor
    if (uv.y < 0.26) {
      float fy = (0.26 - uv.y) / 0.26;
      float gx = abs(fract(pp.x * (3.5 + fy * 10.0)) - 0.5);
      float gy = abs(fract(fy * 7.0 - u_time * 0.8) - 0.5);
      float grid = (smoothstep(0.46, 0.50, gx) + smoothstep(0.46, 0.50, gy)) * fy;
      col += vec3(0.95, 0.18, 0.65) * grid * (0.22 + u_audioBass * 0.3);
    }
  } else {
    // LANGCORE: Futuristic Holographic AI Core Observatory + Starry Cyber Atrium!
    vec3 deepSpace = vec3(0.03, 0.07, 0.18);
    vec3 horizon = vec3(0.06, 0.22, 0.38);
    vec3 floorGlow = vec3(0.04, 0.12, 0.24);
    col = mix(floorGlow, horizon, smoothstep(0.0, 0.38, uv.y));
    col = mix(col, deepSpace, smoothstep(0.38, 1.0, uv.y));

    // Crisp twinkling starfield in upper sky
    vec2 sg = floor((pp + vec2(0.0, -u_time * 0.004)) * 38.0);
    float sr = hash21(sg);
    if (sr > 0.965 && uv.y > 0.35) {
      float tw = 0.5 + 0.5 * sin(u_time * 3.5 + sr * 120.0);
      col += vec3(0.62, 0.92, 1.0) * tw * 0.65;
    }

    // Subtle luminous holographic orbital rings in background depth
    float rd = length(pp * vec2(1.0, 1.35) - vec2(0.0, 0.05));
    float ring1 = exp(-pow((rd - 0.46) * 65.0, 2.0));
    float ring2 = exp(-pow((rd - 0.66) * 55.0, 2.0));
    col += vec3(0.18, 0.84, 1.0) * ring1 * (0.28 + u_ultimate * 0.45 + u_audioBass * 0.22);
    col += vec3(0.44, 0.95, 0.32) * ring2 * (0.18 + u_ultimate * 0.35);

    // Sleek cyber glass floor horizon grid
    if (uv.y < 0.30) {
      float fy = (0.30 - uv.y) / 0.30;
      float gx = abs(fract(pp.x * (4.0 + fy * 12.0)) - 0.5);
      float gy = abs(fract(fy * 8.0 - u_time * 0.45) - 0.5);
      float grid = (smoothstep(0.47, 0.50, gx) + smoothstep(0.47, 0.50, gy)) * fy;
      col += vec3(0.22, 0.85, 1.0) * grid * (0.25 + u_ultimate * 0.35);
    }
  }

  // Optional custom Nano Banana 3 stage image texture with aspect-ratio COVER fit + head parallax!
  if (u_hasStageTex > 0.5) {
    float viewAsp = u_viewportSize.x / max(1.0, u_viewportSize.y);
    float imgAsp = u_stageTexSize.x / max(1.0, u_stageTexSize.y);
    vec2 coverScale = viewAsp > imgAsp
      ? vec2(1.0, imgAsp / viewAsp)
      : vec2(viewAsp / imgAsp, 1.0);
    // Zoom in ~6% (0.94) so subtle head parallax never hits edges
    vec2 centered = (uv - 0.5) * coverScale * 0.94 + par * 0.35;
    vec2 texUv = clamp(centered + 0.5, 0.002, 0.998);
    vec3 imgCol = texture(u_stageTex, vec2(texUv.x, 1.0 - texUv.y)).rgb;
    // Keep illustrated NB3 artwork crisp while layering live audio-bass & ultimate glow pulse
    imgCol *= (0.94 + u_audioBass * 0.08 + u_ultimate * 0.16);
    col = mix(col, imgCol, 0.91);
  }

  // Subtle mood tint & gentle outer cinema vignette (keeps center crisp for avatar!)
  col *= mix(vec3(1.0), u_moodTint, 0.22);
  float vig = smoothstep(1.25, 0.28, length(p * vec2(0.72, 0.95)));
  col *= (0.72 + 0.28 * vig);

  outColor = vec4(col, 1.0);
}
`;

const BLUR_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_dir;
out vec4 outColor;

void main() {
  vec4 acc = texture(u_tex, v_uv) * 0.227027;
  acc += texture(u_tex, v_uv + u_dir * 1.384615) * 0.316216;
  acc += texture(u_tex, v_uv - u_dir * 1.384615) * 0.316216;
  acc += texture(u_tex, v_uv + u_dir * 3.230769) * 0.070270;
  acc += texture(u_tex, v_uv - u_dir * 3.230769) * 0.070270;
  outColor = acc;
}
`;

const COMPOSITE_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;

uniform sampler2D u_sceneTex;
uniform sampler2D u_bloomTex;
uniform vec2 u_texelSize;
uniform int u_charId;
uniform float u_time;
uniform float u_fxLevel;
uniform float u_bloomStrength;
uniform float u_glitchAmt;
uniform float u_ultimate;
uniform float u_audioBeat;
uniform vec3 u_rimColor;
uniform vec3 u_moodTint;
uniform float u_transparentOrChroma;

out vec4 outColor;

float hash11(float p) {
  return fract(sin(p * 127.1) * 43758.5453123);
}

void main() {
  vec2 uv = v_uv;

  // Optional Punk / Ultimate RGB horizontal slice micro-glitch
  vec4 scene;
  if (u_glitchAmt > 0.01 && u_fxLevel > 0.1) {
    float slice = floor(uv.y * 42.0 + floor(u_time * 18.0));
    float h = hash11(slice);
    float sliceOffset = (h > 0.72 ? (h - 0.86) * 0.032 : 0.0) * u_glitchAmt;
    float rgbSplit = (0.0025 + 0.0045 * u_glitchAmt) * u_glitchAmt;
    vec4 sR = texture(u_sceneTex, uv + vec2(sliceOffset + rgbSplit, 0.0));
    vec4 sG = texture(u_sceneTex, uv + vec2(sliceOffset, 0.0));
    vec4 sB = texture(u_sceneTex, uv + vec2(sliceOffset - rgbSplit, 0.0));
    float a = max(sG.a, max(sR.a, sB.a) * 0.75);
    scene = vec4(sR.r, sG.g, sB.b, a);
  } else {
    scene = texture(u_sceneTex, uv);
  }

  // Punk Spider-Verse subtle Ben-Day halftone dots in deep shadows on avatar
  if (u_charId == 2 && u_fxLevel > 0.55 && scene.a > 0.15 && (u_ultimate > 0.05 || u_audioBeat > 0.25)) {
    vec3 straight = scene.rgb / max(0.001, scene.a);
    float luma = dot(straight, vec3(0.299, 0.587, 0.114));
    float shadowMask = smoothstep(0.36, 0.12, luma);
    vec2 cell = fract(gl_FragCoord.xy * 0.18) - 0.5;
    float dotMask = smoothstep(0.34, 0.18, length(cell));
    float htAmt = shadowMask * dotMask * (0.14 * u_audioBeat + 0.24 * u_ultimate);
    straight = mix(straight, straight + vec3(0.45, 0.05, 0.35), htAmt);
    scene.rgb = straight * scene.a;
  }

  // Soft outer backlit silhouette aura (skipped cleanly in transparent/chroma OBS mode!)
  vec3 auraRgb = vec3(0.0);
  float auraA = 0.0;
  if (u_fxLevel > 0.1 && u_transparentOrChroma < 0.5) {
    float auraRadius = (3.5 + u_ultimate * 4.5 + u_audioBeat * 2.0);
    float aSum = 0.0;
    aSum += texture(u_sceneTex, uv + vec2(auraRadius, 0.0) * u_texelSize).a;
    aSum += texture(u_sceneTex, uv - vec2(auraRadius, 0.0) * u_texelSize).a;
    aSum += texture(u_sceneTex, uv + vec2(0.0, auraRadius) * u_texelSize).a;
    aSum += texture(u_sceneTex, uv - vec2(0.0, auraRadius) * u_texelSize).a;
    aSum += texture(u_sceneTex, uv + vec2(auraRadius, auraRadius) * 0.707 * u_texelSize).a;
    aSum += texture(u_sceneTex, uv + vec2(-auraRadius, auraRadius) * 0.707 * u_texelSize).a;
    aSum += texture(u_sceneTex, uv + vec2(auraRadius, -auraRadius) * 0.707 * u_texelSize).a;
    aSum += texture(u_sceneTex, uv + vec2(-auraRadius, -auraRadius) * 0.707 * u_texelSize).a;
    float outerHalo = clamp((aSum * 0.125) - scene.a, 0.0, 1.0);
    float auraStrength = (0.20 + u_ultimate * 0.65 + u_audioBeat * 0.25) * u_fxLevel;
    auraRgb = u_rimColor * outerHalo * auraStrength;
    auraA = outerHalo * auraStrength * 0.45;
  }

  // Selective Emissive Bloom
  vec3 bloom = vec3(0.0);
  if (u_fxLevel > 0.1 && u_bloomStrength > 0.001) {
    bloom = texture(u_bloomTex, uv).rgb * u_bloomStrength;
    if (u_transparentOrChroma > 0.5) {
      // Keep alpha clean for OBS chroma/transparent capture
      bloom *= scene.a;
    }
  }

  // Subtle expression mood grade on avatar
  vec3 gradedRgb = scene.rgb * mix(vec3(1.0), u_moodTint, 0.14 * u_fxLevel);
  vec3 finalRgb = gradedRgb + auraRgb + bloom;
  float finalA = clamp(scene.a + auraA, 0.0, 1.0);
  if (u_transparentOrChroma > 0.5) {
    finalRgb = min(finalRgb, vec3(finalA));
  }

  outColor = vec4(finalRgb, finalA);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error('Failed to create shader');
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${log}`);
  }
  return sh;
}

function linkProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error('Failed to create program');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(new Error(`Failed to load ${url}: ${String(e)}`));
    img.src = url;
  });
}

function rotate2D(x: number, y: number, px: number, py: number, rad: number): [number, number] {
  const dx = x - px;
  const dy = y - py;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [px + dx * c - dy * s, py + dx * s + dy * c];
}

function charIdToIndex(id: StudioCharacter['id']): number {
  if (id === 'knight') return 0;
  if (id === 'goth') return 1;
  if (id === 'punk') return 2;
  return 3;
}

function classifyPartRole(id: string): number {
  if (id === 'face_base') return 1;
  if (id.includes('hair') || id === 'ahoge' || id.includes('twintail')) return 2;
  if (id === 'jacket_torso' || id.includes('pauldron') || id === 'headgear_crown' || id.startsWith('ear_')) return 3;
  if (id.includes('iris')) return 4;
  if (id.includes('starry') || id.includes('highlight')) return 5;
  if (id.startsWith('cat_ear')) return 6;
  if (id.includes('skirt') || id.includes('cape') || id.includes('strap') || id.includes('ribbon') || id.includes('pouch')) return 7;
  return 0;
}

interface BustProfile {
  cx: number;
  cy: number;
  lobeDx: number;
  rx: number;
  ry: number;
  maxDx: number;
  maxDy: number;
}

const BUST_PROFILES: Record<StudioCharacter['id'], BustProfile> = {
  knight: { cx: 446, cy: 514, lobeDx: 48, rx: 66, ry: 58, maxDx: 6.2, maxDy: 9.0 },
  goth: { cx: 438, cy: 482, lobeDx: 46, rx: 66, ry: 58, maxDx: 9.0, maxDy: 13.5 },
  punk: { cx: 428, cy: 554, lobeDx: 50, rx: 70, ry: 62, maxDx: 9.5, maxDy: 14.0 },
  langcore: { cx: 432, cy: 536, lobeDx: 44, rx: 60, ry: 52, maxDx: 7.2, maxDy: 10.5 },
};

const DEFAULT_FX_CTX: RenderFXContext = {
  characterId: 'knight',
  light: {
    x: 0.45,
    y: 0.55,
    z: 0.9,
    intensity: 0.72,
    rimIntensity: 0.75,
    color: [1.0, 0.96, 0.88],
    rimColor: [1.0, 0.86, 0.48],
    autoOrbit: false,
    preset: 'studio',
  },
  audio: {
    active: false,
    rms: 0,
    bass: 0,
    mid: 0,
    high: 0,
    beatPulse: 0,
    bands: new Float32Array(32),
  },
  ultimateIntensity: 0,
  glitchPulse: 0,
  bloomBoost: 0,
  windX: 0,
  windY: 0,
  comic: { angerVein: 0, sweatdrop: 0, shockLines: 0, gloomShadow: 0, heartEyes: 0 },
  moodTint: [1, 1, 1],
  cheekPokeL: 0,
  cheekPokeR: 0,
  dt: 1 / 60,
};

export class Live2DWebGLRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private stageProgram: WebGLProgram;
  private blurProgram: WebGLProgram;
  private compositeProgram: WebGLProgram;
  private fxOverlay: StudioFXOverlayRenderer;

  private manifest: RigManifest | null = null;
  private parts: LoadedPart[] = [];
  private partMap = new Map<string, LoadedPart>();
  private disposed = false;
  private emptyVao: WebGLVertexArrayObject;
  private stageTex: WebGLTexture | null = null;
  private hasStageTex = false;
  private stageTexSize: [number, number] = [1920, 1080];

  // Offscreen FBOs for Multi-Pass MRT + Selective Emissive Bloom
  private fboW = 0;
  private fboH = 0;
  private sceneFbo: WebGLFramebuffer | null = null;
  private sceneColorTex: WebGLTexture | null = null;
  private sceneEmissiveTex: WebGLTexture | null = null;
  private sceneDepthStencil: WebGLRenderbuffer | null = null;
  private bloomFboA: WebGLFramebuffer | null = null;
  private bloomTexA: WebGLTexture | null = null;
  private bloomFboB: WebGLFramebuffer | null = null;
  private bloomTexB: WebGLTexture | null = null;

  // Dedicated soft alpha-channel eye sclera mask FBO (R = left sclera alpha, G = right sclera alpha)
  private eyeMaskFbo: WebGLFramebuffer | null = null;
  private eyeMaskTex: WebGLTexture | null = null;
  private eyeMaskW = 0;
  private eyeMaskH = 0;

  // Tactile cheek pinch/dent state & action/speech vertical hop offset
  private cheekDeform: CheekDeformState | null = null;
  private verticalOffsetNorm = 0;
  private lastRenderOptions: RenderOptions | null = null;

  private warpDx = new Float32Array(16);
  private warpDy = new Float32Array(16);
  private mouthWarpDx = new Float32Array(16);
  private mouthWarpDy = new Float32Array(16);

  // Live head/torso positions cached for FX & hit-testing
  private liveHeadCenter: [number, number] = [432, 282];
  private liveTorsoCenter: [number, number] = [432, 460];
  private liveHeadRollRad = 0;
  private prevHeadAngleX = 0;
  private prevHeadAngleZ = 0;

  // Main shader uniforms
  private uCanvasSize: WebGLUniformLocation | null = null;
  private uViewportSize: WebGLUniformLocation | null = null;
  private uZoom: WebGLUniformLocation | null = null;
  private uPan: WebGLUniformLocation | null = null;
  private uOffsetPx: WebGLUniformLocation | null = null;
  private uTex: WebGLUniformLocation | null = null;
  private uTexelSize: WebGLUniformLocation | null = null;
  private uOpacity: WebGLUniformLocation | null = null;
  private uAlphaCutoff: WebGLUniformLocation | null = null;
  private uLedGlow: WebGLUniformLocation | null = null;
  private uCheekBlush: WebGLUniformLocation | null = null;
  private uSparkleBoost: WebGLUniformLocation | null = null;
  private uGloomShadow: WebGLUniformLocation | null = null;
  private uMode: WebGLUniformLocation | null = null;
  private uCharId: WebGLUniformLocation | null = null;
  private uPartRole: WebGLUniformLocation | null = null;
  private uTime: WebGLUniformLocation | null = null;
  private uFxLevel: WebGLUniformLocation | null = null;
  private uLightPos: WebGLUniformLocation | null = null;
  private uLightColor: WebGLUniformLocation | null = null;
  private uRimColor: WebGLUniformLocation | null = null;
  private uLightIntensity: WebGLUniformLocation | null = null;
  private uRimIntensity: WebGLUniformLocation | null = null;
  private uHeadAngle: WebGLUniformLocation | null = null;
  private uUltimate: WebGLUniformLocation | null = null;
  private uAudioBeat: WebGLUniformLocation | null = null;
  private uEqBands: WebGLUniformLocation | null = null;
  private uUseSoftMask: WebGLUniformLocation | null = null;
  private uEyeMaskTex: WebGLUniformLocation | null = null;
  private uEyeMaskChannel: WebGLUniformLocation | null = null;
  private uRtSize: WebGLUniformLocation | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      stencil: true,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error('WebGL2 is not supported in this browser.');
    this.gl = gl;

    this.program = linkProgram(gl, VERT_SRC, FRAG_SRC);
    this.stageProgram = linkProgram(gl, FULLSCREEN_VERT, STAGE_FRAG_SRC);
    this.blurProgram = linkProgram(gl, FULLSCREEN_VERT, BLUR_FRAG_SRC);
    this.compositeProgram = linkProgram(gl, FULLSCREEN_VERT, COMPOSITE_FRAG_SRC);
    this.emptyVao = gl.createVertexArray()!;
    this.fxOverlay = new StudioFXOverlayRenderer(gl);

    this.uCanvasSize = gl.getUniformLocation(this.program, 'u_canvasSize');
    this.uViewportSize = gl.getUniformLocation(this.program, 'u_viewportSize');
    this.uZoom = gl.getUniformLocation(this.program, 'u_zoom');
    this.uPan = gl.getUniformLocation(this.program, 'u_pan');
    this.uOffsetPx = gl.getUniformLocation(this.program, 'u_offsetPx');
    this.uTex = gl.getUniformLocation(this.program, 'u_tex');
    this.uTexelSize = gl.getUniformLocation(this.program, 'u_texelSize');
    this.uOpacity = gl.getUniformLocation(this.program, 'u_opacity');
    this.uAlphaCutoff = gl.getUniformLocation(this.program, 'u_alphaCutoff');
    this.uLedGlow = gl.getUniformLocation(this.program, 'u_ledGlow');
    this.uCheekBlush = gl.getUniformLocation(this.program, 'u_cheekBlush');
    this.uSparkleBoost = gl.getUniformLocation(this.program, 'u_sparkleBoost');
    this.uGloomShadow = gl.getUniformLocation(this.program, 'u_gloomShadow');
    this.uMode = gl.getUniformLocation(this.program, 'u_mode');
    this.uCharId = gl.getUniformLocation(this.program, 'u_charId');
    this.uPartRole = gl.getUniformLocation(this.program, 'u_partRole');
    this.uTime = gl.getUniformLocation(this.program, 'u_time');
    this.uFxLevel = gl.getUniformLocation(this.program, 'u_fxLevel');
    this.uLightPos = gl.getUniformLocation(this.program, 'u_lightPos');
    this.uLightColor = gl.getUniformLocation(this.program, 'u_lightColor');
    this.uRimColor = gl.getUniformLocation(this.program, 'u_rimColor');
    this.uLightIntensity = gl.getUniformLocation(this.program, 'u_lightIntensity');
    this.uRimIntensity = gl.getUniformLocation(this.program, 'u_rimIntensity');
    this.uHeadAngle = gl.getUniformLocation(this.program, 'u_headAngle');
    this.uUltimate = gl.getUniformLocation(this.program, 'u_ultimate');
    this.uAudioBeat = gl.getUniformLocation(this.program, 'u_audioBeat');
    this.uEqBands = gl.getUniformLocation(this.program, 'u_eqBands');
    this.uUseSoftMask = gl.getUniformLocation(this.program, 'u_useSoftMask');
    this.uEyeMaskTex = gl.getUniformLocation(this.program, 'u_eyeMaskTex');
    this.uEyeMaskChannel = gl.getUniformLocation(this.program, 'u_eyeMaskChannel');
    this.uRtSize = gl.getUniformLocation(this.program, 'u_rtSize');
  }

  private ensureFramebuffers(w: number, h: number): void {
    if (this.fboW === w && this.fboH === h && this.sceneFbo) return;
    const gl = this.gl;

    this.disposeFramebuffers();
    this.fboW = w;
    this.fboH = h;

    const makeTex = (tw: number, th: number): WebGLTexture => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      return tex;
    };

    // Pass 2 Scene FBO: RT0 (Color) + RT1 (Emissive) + DEPTH24_STENCIL8 (for Live2D clipping!)
    this.sceneFbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    this.sceneColorTex = makeTex(w, h);
    this.sceneEmissiveTex = makeTex(w, h);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneColorTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.sceneEmissiveTex, 0);

    this.sceneDepthStencil = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.sceneDepthStencil);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, this.sceneDepthStencil);

    // Pass 3 Quarter-Res Bloom FBOs
    const bw = Math.max(2, Math.floor(w / 4));
    const bh = Math.max(2, Math.floor(h / 4));
    this.bloomFboA = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboA);
    this.bloomTexA = makeTex(bw, bh);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.bloomTexA, 0);

    this.bloomFboB = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboB);
    this.bloomTexB = makeTex(bw, bh);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.bloomTexB, 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private disposeFramebuffers(): void {
    const gl = this.gl;
    if (this.sceneFbo) gl.deleteFramebuffer(this.sceneFbo);
    if (this.sceneColorTex) gl.deleteTexture(this.sceneColorTex);
    if (this.sceneEmissiveTex) gl.deleteTexture(this.sceneEmissiveTex);
    if (this.sceneDepthStencil) gl.deleteRenderbuffer(this.sceneDepthStencil);
    if (this.bloomFboA) gl.deleteFramebuffer(this.bloomFboA);
    if (this.bloomTexA) gl.deleteTexture(this.bloomTexA);
    if (this.bloomFboB) gl.deleteFramebuffer(this.bloomFboB);
    if (this.bloomTexB) gl.deleteTexture(this.bloomTexB);
    this.sceneFbo = null;
    this.sceneColorTex = null;
    this.sceneEmissiveTex = null;
    this.sceneDepthStencil = null;
    this.bloomFboA = null;
    this.bloomTexA = null;
    this.bloomFboB = null;
    this.bloomTexB = null;
  }

  private ensureEyeMaskFbo(w: number, h: number): void {
    if (this.eyeMaskW === w && this.eyeMaskH === h && this.eyeMaskFbo && this.eyeMaskTex) return;
    const gl = this.gl;
    this.disposeEyeMaskFbo();
    this.eyeMaskW = w;
    this.eyeMaskH = h;

    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    this.eyeMaskTex = tex;

    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    this.eyeMaskFbo = fbo;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private disposeEyeMaskFbo(): void {
    const gl = this.gl;
    if (this.eyeMaskFbo) gl.deleteFramebuffer(this.eyeMaskFbo);
    if (this.eyeMaskTex) gl.deleteTexture(this.eyeMaskTex);
    this.eyeMaskFbo = null;
    this.eyeMaskTex = null;
    this.eyeMaskW = 0;
    this.eyeMaskH = 0;
  }

  /**
   * Sets live tactile cheek pinch / pull / press-dent deformation state (driven by SoftPartsRig).
   */
  public setCheekDeform(state: CheekDeformState | null): void {
    this.cheekDeform = state;
  }

  /**
   * Sets normalized vertical action/speech hop offset (+ = hop up, - = crouch/talk dip).
   * Applied cleanly to viewport pan while keeping half-body cut bottom edges off-frame.
   */
  public setVerticalOffset(normY: number): void {
    this.verticalOffsetNorm = Number.isFinite(normY) ? Math.max(-0.35, Math.min(0.35, normY)) : 0;
  }

  private getEffectiveViewTransform(
    options: Pick<RenderOptions, 'zoom' | 'panX' | 'panY'>,
    viewW: number,
    viewH: number
  ): { zoom: number; panX: number; panY: number } {
    const manifest = this.manifest;
    const baseZoom = options.zoom;
    const basePanX = options.panX;
    const basePanY = options.panY;
    const hopNdc = this.verticalOffsetNorm * 2.0;
    if (!manifest || Math.abs(hopNdc) < 1e-6 || viewW <= 0 || viewH <= 0) {
      return { zoom: baseZoom, panX: basePanX, panY: basePanY };
    }

    const modelAspect = manifest.canvasWidth / manifest.canvasHeight;
    const viewAspect = viewW / viewH;
    const scaleY = viewAspect > modelAspect ? 1.0 : viewAspect / modelAspect;

    const baseBottom = -scaleY * baseZoom + basePanY;
    const rawPanY = basePanY + hopNdc;
    const rawBottom = -scaleY * baseZoom + rawPanY;

    // Prevent positive hops from lifting a half-body character's cut bottom edge into view
    if (hopNdc > 0 && baseBottom <= -0.999 && rawBottom > -1.0) {
      const overshoot = rawBottom + 1.0;
      const safePanY = rawPanY - overshoot * 0.5;
      const safeZoom = baseZoom + (overshoot * 0.5) / Math.max(0.25, scaleY);
      return { zoom: safeZoom, panX: basePanX, panY: safePanY };
    }

    return { zoom: baseZoom, panX: basePanX, panY: rawPanY };
  }

  /**
   * Converts CSS pointer coordinates (clientX, clientY) to model canvas space
   * (0..canvasWidth, 0..canvasHeight), accounting for zoom, pan, aspect fit, and vertical hop offset.
   */
  public canvasToModel(
    clientX: number,
    clientY: number,
    options?: Pick<RenderOptions, 'zoom' | 'panX' | 'panY'>
  ): [number, number] | null {
    const manifest = this.manifest;
    const rect = this.canvas.getBoundingClientRect();
    if (!manifest || rect.width <= 0 || rect.height <= 0) return null;

    const viewOpts = options ?? this.lastRenderOptions ?? { zoom: 1, panX: 0, panY: 0 };
    const { zoom, panX, panY } = this.getEffectiveViewTransform(viewOpts, rect.width, rect.height);

    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((clientY - rect.top) / rect.height) * 2 - 1);

    const modelAspect = manifest.canvasWidth / manifest.canvasHeight;
    const viewAspect = rect.width / rect.height;
    let scaleX = 1;
    let scaleY = 1;
    if (viewAspect > modelAspect) scaleX = modelAspect / viewAspect;
    else scaleY = viewAspect / modelAspect;

    const unpanX = (ndcX - panX) / Math.max(0.05, zoom * scaleX);
    const unpanY = (ndcY - panY) / Math.max(0.05, zoom * scaleY);

    const mx = (unpanX * 0.5 + 0.5) * manifest.canvasWidth;
    const my = (-unpanY * 0.5 + 0.5) * manifest.canvasHeight;
    if (!Number.isFinite(mx) || !Number.isFinite(my)) return null;
    return [mx, my];
  }

  public async loadOptionalStageImage(url: string | null): Promise<void> {
    const gl = this.gl;
    if (this.stageTex) {
      gl.deleteTexture(this.stageTex);
      this.stageTex = null;
      this.hasStageTex = false;
    }
    if (!url) return;
    try {
      const img = await loadImage(url);
      if (this.disposed) return;
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      this.stageTex = tex;
      this.stageTexSize = [img.naturalWidth || img.width || 1920, img.naturalHeight || img.height || 1080];
      this.hasStageTex = true;
    } catch {
      this.hasStageTex = false;
    }
  }

  public spawnFXBurst(
    type: FXBurstType,
    canvasX: number,
    canvasY: number,
    count: number,
    color?: [number, number, number]
  ): void {
    this.fxOverlay.spawnBurst(type, canvasX, canvasY, count, color);
  }

  public injectParticleVortex(canvasX: number, canvasY: number, vx: number, vy: number): void {
    this.fxOverlay.injectCursorVortex(canvasX, canvasY, vx, vy);
  }

  public applyParticleScatter(originX: number, originY: number, ix: number, iy: number, strength = 1): void {
    this.fxOverlay.applyScatterImpulse(originX, originY, ix, iy, strength);
  }

  public clearParticles(): void {
    this.fxOverlay.clearParticles();
  }

  /**
   * Projects client pointer coordinates into 864x1152 Live2D canvas space and identifies
   * which interactive character part (ahoge, hair, cape, skirt, cheek, bust) was touched.
   */
  public hitTestPointer(
    clientX: number,
    clientY: number,
    options: RenderOptions,
    characterId: StudioCharacter['id']
  ): { canvasX: number; canvasY: number; partId: string | null } {
    const pt = this.canvasToModel(clientX, clientY, options);
    if (!pt) {
      return { canvasX: 432, canvasY: 576, partId: null };
    }
    const [cx, cy] = pt;

    // Priority check: delicate hero parts first (ahoge, cat ears, cheeks, hair, bust, cape/skirt)
    const inPart = (id: string, pad = 10): boolean => {
      const p = this.partMap.get(id);
      if (!p || !p.meta.visible) return false;
      const b = p.meta.bounds;
      return cx >= b.x - pad && cx <= b.x + b.w + pad && cy >= b.y - pad && cy <= b.y + b.h + pad;
    };

    if (inPart('ahoge', 14)) return { canvasX: cx, canvasY: cy, partId: 'ahoge' };
    if (inPart('cat_ear_L', 12) || inPart('cat_ear_R', 12)) return { canvasX: cx, canvasY: cy, partId: 'cat_ear' };

    const facePart = this.partMap.get('face_base');
    if (facePart) {
      const fb = facePart.meta.bounds;
      const cheekY = fb.y + fb.h * 0.68;
      if (Math.hypot(cx - (fb.x + fb.w * 0.25), cy - cheekY) < 42) {
        return { canvasX: cx, canvasY: cy, partId: 'cheek_R' };
      }
      if (Math.hypot(cx - (fb.x + fb.w * 0.75), cy - cheekY) < 42) {
        return { canvasX: cx, canvasY: cy, partId: 'cheek_L' };
      }
    }

    if (inPart('hair_bangs', 6)) return { canvasX: cx, canvasY: cy, partId: 'hair_bangs' };
    if (inPart('hair_side_L', 10)) return { canvasX: cx, canvasY: cy, partId: 'hair_side_L' };
    if (inPart('hair_side_R', 10)) return { canvasX: cx, canvasY: cy, partId: 'hair_side_R' };

    const bust = BUST_PROFILES[characterId];
    if (Math.abs(cx - bust.cx) < bust.lobeDx + bust.rx * 0.85 && Math.abs(cy - bust.cy) < bust.ry * 0.95) {
      return { canvasX: cx, canvasY: cy, partId: 'bust' };
    }

    if (inPart('skirt_pleated', 8)) return { canvasX: cx, canvasY: cy, partId: 'skirt_pleated' };
    if (inPart('cape_back', 8)) return { canvasX: cx, canvasY: cy, partId: 'cape_back' };
    if (inPart('back_hair', 8)) return { canvasX: cx, canvasY: cy, partId: 'back_hair' };

    return { canvasX: cx, canvasY: cy, partId: null };
  }

  public async loadRig(manifest: RigManifest): Promise<void> {
    const gl = this.gl;
    for (const old of this.parts) {
      gl.deleteTexture(old.texture);
      gl.deleteBuffer(old.vertexBuffer);
      gl.deleteBuffer(old.uvBuffer);
      gl.deleteBuffer(old.indexBuffer);
      gl.deleteBuffer(old.wireIndexBuffer);
    }
    this.manifest = manifest;
    this.parts = [];
    this.partMap.clear();
    this.fxOverlay.clearParticles();

    const sorted = [...manifest.parts].sort((a, b) => a.zIndex - b.zIndex);
    const images = await Promise.all(sorted.map((p) => loadImage(p.src)));
    if (this.disposed) return;

    for (let i = 0; i < sorted.length; i++) {
      const meta = sorted[i];
      const img = images[i];

      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);

      const cols = Math.max(2, meta.meshCols);
      const rows = Math.max(2, meta.meshRows);
      const vertCount = (cols + 1) * (rows + 1);
      const basePositions = new Float32Array(vertCount * 2);
      const deformedPositions = new Float32Array(vertCount * 2);
      const uvs = new Float32Array(vertCount * 2);

      let vi = 0;
      for (let r = 0; r <= rows; r++) {
        const v = r / rows;
        const py = meta.bounds.y + v * meta.bounds.h;
        for (let c = 0; c <= cols; c++) {
          const u = c / cols;
          const px = meta.bounds.x + u * meta.bounds.w;
          basePositions[vi] = px;
          basePositions[vi + 1] = py;
          deformedPositions[vi] = px;
          deformedPositions[vi + 1] = py;
          uvs[vi] = u;
          uvs[vi + 1] = v;
          vi += 2;
        }
      }

      const indices: number[] = [];
      const wireIndices: number[] = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const tl = r * (cols + 1) + c;
          const tr = tl + 1;
          const bl = tl + (cols + 1);
          const br = bl + 1;
          indices.push(tl, bl, tr, tr, bl, br);
          wireIndices.push(tl, tr, tr, br, br, bl, bl, tl, tl, br);
        }
      }

      const vertexBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, deformedPositions, gl.DYNAMIC_DRAW);

      const uvBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);

      const indexBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

      const wireIndexBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIndexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(wireIndices), gl.STATIC_DRAW);

      const loaded: LoadedPart = {
        meta: { ...meta },
        texture: tex,
        vertexBuffer,
        uvBuffer,
        indexBuffer,
        wireIndexBuffer,
        indexCount: indices.length,
        wireIndexCount: wireIndices.length,
        basePositions,
        deformedPositions,
        uvs,
        texWidth: Math.max(1, img.naturalWidth || img.width || meta.bounds.w),
        texHeight: Math.max(1, img.naturalHeight || img.height || meta.bounds.h),
        role: classifyPartRole(meta.id),
      };
      this.parts.push(loaded);
      this.partMap.set(meta.id, loaded);
    }
  }

  public updatePartState(partStates: Record<string, { visible: boolean; opacity: number }>): void {
    for (const p of this.parts) {
      const st = partStates[p.meta.id];
      if (st) {
        p.meta.visible = st.visible;
        p.meta.opacity = st.opacity;
      }
    }
  }

  private deformPart(
    part: LoadedPart,
    p: ParamValues,
    manifest: RigManifest,
    timeSec: number,
    fx: RenderFXContext
  ): { opacity: number; ledGlow: number; cheekBlush: number; sparkleBoost: number; gloomShadow: number } {
    const W = manifest.canvasWidth;
    const H = manifest.canvasHeight;
    const id = part.meta.id;

    const ax = p.ParamAngleX / 30;
    const ay = p.ParamAngleY / 30;
    const azRad = (p.ParamAngleZ * Math.PI) / 180;
    const bx = p.ParamBodyAngleX / 15;
    const by = p.ParamBodyAngleY / 10;
    const bzRad = (p.ParamBodyAngleZ * Math.PI) / 180;
    const breath = p.ParamBreath;
    const hipSway = p.ParamHipSway ?? 0;
    const shoulderLift = p.ParamShoulderLift ?? 0;
    const bustX = p.ParamBustX ?? 0;
    const bustY = p.ParamBustY ?? 0;
    const hairBounceY = p.ParamHairBounceY ?? 0;
    const windMag = Math.hypot(fx.windX, fx.windY);

    const bodyPivotX = W * 0.5;
    const bodyPivotY = H * 0.88;
    const neckBase0X = manifest.neckPivot[0] * W;
    const neckBase0Y = manifest.neckPivot[1] * H;
    const headBase0X = manifest.headPivot[0] * W;
    const headBase0Y = manifest.headPivot[1] * H;

    // ------------------------------------------------------------------
    // 1. UNIFIED BODY FORWARD KINEMATICS (with subtle hip weight-shift!)
    // ------------------------------------------------------------------
    const calcUpperW = (canvasY: number): number =>
      Math.max(0, Math.min(1.05, (bodyPivotY - canvasY) / (bodyPivotY - headBase0Y)));

    const evalBodyPoint = (
      xIn: number,
      yIn: number,
      depthParallax = 1.0,
      applyBreathLift = true
    ): [number, number] => {
      const uw = calcUpperW(yIn);
      const hipShift = hipSway * 6.5 * (1 - uw * 0.62);
      let nx = xIn + bx * 22 * uw * depthParallax + hipShift;
      let ny = yIn - by * 12.5 * uw * depthParallax - (applyBreathLift ? breath * 7.2 * uw : 0);
      const relX = nx - bodyPivotX;
      nx = bodyPivotX + relX * Math.max(0.86, 1 - Math.abs(bx) * 0.045 * uw);
      const rollTheta = bzRad * 0.68 * Math.min(1, 0.32 + 0.68 * uw);
      return rotate2D(nx, ny, bodyPivotX, bodyPivotY, rollTheta);
    };

    const [liveNeckBaseX, liveNeckBaseY] = evalBodyPoint(neckBase0X, neckBase0Y, 1.0, true);
    const neckBaseUW = calcUpperW(neckBase0Y);
    const liveBodyRollAtNeck = bzRad * 0.68 * Math.min(1, 0.32 + 0.68 * neckBaseUW);

    // ------------------------------------------------------------------
    // 2. TWO-TIER NECK → HEAD FORWARD KINEMATICS (Wide Unconstrained Range!)
    // ------------------------------------------------------------------
    const neckRoll = azRad * 0.34;
    const neckFollowX = Math.max(-15, Math.min(15, ax * 9.0));
    const neckLenScale = 1 + Math.max(-0.22, Math.min(0.24, ay * 0.16));
    const neckVecX = headBase0X - neckBase0X + neckFollowX;
    const neckVecY = (headBase0Y - neckBase0Y) * neckLenScale;
    const [liveHeadPivotX, liveHeadPivotY] = rotate2D(
      liveNeckBaseX + neckVecX,
      liveNeckBaseY + neckVecY,
      liveNeckBaseX,
      liveNeckBaseY,
      liveBodyRollAtNeck + neckRoll
    );
    const totalHeadRoll = liveBodyRollAtNeck + azRad * 0.88;
    if (id === 'face_base') {
      this.liveHeadCenter = [liveHeadPivotX, liveHeadPivotY - 82];
      this.liveTorsoCenter = [liveNeckBaseX, liveNeckBaseY + 70];
      this.liveHeadRollRad = totalHeadRoll;
    }

    // ------------------------------------------------------------------
    // 3. SHARED DUAL-LOBE SOFT-BODY BUST JIGGLE DEFORMER
    //    Sampled identically by body_inner AND jacket_torso so skin, lace,
    //    armor & ribbons move 100% locked together while neck/waist stay 0px pinned!
    // ------------------------------------------------------------------
    const bustProf = BUST_PROFILES[fx.characterId] ?? BUST_PROFILES.knight;
    const bustTopLockY = neckBase0Y + 30;
    const bustBotLockY = bustProf.cy + bustProf.ry * 1.45;
    const evalBustDelta = (xIn: number, yIn: number): [number, number] => {
      if (yIn <= bustTopLockY || yIn >= bustBotLockY) return [0, 0];
      if (Math.abs(bustX) < 0.001 && Math.abs(bustY) < 0.001) return [0, 0];

      // Smooth vertical envelope pinning collarbone & waist strictly to 0
      const topRamp = Math.min(1, Math.max(0, (yIn - bustTopLockY) / 48));
      const botRamp = Math.min(1, Math.max(0, (bustBotLockY - yIn) / 52));
      const vertPin = topRamp * topRamp * (3 - 2 * topRamp) * botRamp * botRamp * (3 - 2 * botRamp);

      const lxR = (xIn - (bustProf.cx - bustProf.lobeDx)) / bustProf.rx;
      const lxL = (xIn - (bustProf.cx + bustProf.lobeDx)) / bustProf.rx;
      const ly = (yIn - bustProf.cy) / bustProf.ry;
      const wR = Math.exp(-(lxR * lxR + ly * ly) * 1.35) * vertPin;
      const wL = Math.exp(-(lxL * lxL + ly * ly) * 1.35) * vertPin;
      const wTotal = Math.min(1, wR + wL);
      if (wTotal < 0.002) return [0, 0];

      // Subtle phase asymmetry between left & right lobes during lateral sway
      const sideSign = wL >= wR ? 1 : -1;
      const asymY = bustY + bustX * sideSign * 0.14;
      // Volume-preserving squash & stretch: downward bounce gently widens outer silhouette!
      const squashSpreadX = sideSign * Math.max(-0.5, Math.min(1.0, asymY)) * 2.4 * wTotal;
      const dx = bustX * bustProf.maxDx * wTotal + squashSpreadX;
      const dy = asymY * bustProf.maxDy * wTotal;
      return [dx, dy];
    };

    // ------------------------------------------------------------------
    // 4. ARC-LENGTH PRESERVING 2-SEGMENT ROTATIONAL HAIR SPINE HELPER
    //    Sign convention from physics.ts:
    //      +angle => swings viewer-RIGHT (+X), which is CCW (-angle) in canvas +Y-down coords!
    //    Therefore CW head tilt (+totalHeadRoll) + gravity (+totalHeadRoll) -> CCW (-totalHeadRoll)
    //    -> net world angle = 0° (TRUE VERTICAL HANG TOWARD FLOOR!!).
    // ------------------------------------------------------------------
    const evalChainedSpinePoint = (
      xIn: number,
      yIn: number,
      rootX: number,
      rootY: number,
      partH: number,
      ang1: number, // upper-segment deflection (+ = swings right)
      ang2: number, // lower-segment deflection (+ = swings right)
      maxRad1: number,
      maxRad2: number,
      bounceScale = 1.0,
      pitchDrape = 1.0
    ): [number, number] => {
      const relY = Math.max(0, yIn - rootY);
      const t = Math.min(1, relY / Math.max(24, partH));
      const splitY = rootY + partH * 0.44;

      // Exact CCW rotation (-rad) so +angle swings toward viewer's RIGHT (+X)!
      const rad1 = -ang1 * maxRad1;
      const rad2 = -(ang2 - ang1 * 0.55) * maxRad2;

      // Vertical bounce loft & pitch forward/back drape
      let px = xIn;
      let py = yIn + hairBounceY * 9.0 * Math.pow(t, 1.35) * bounceScale;
      py += -ay * 6.5 * Math.pow(t, 1.25) * pitchDrape;

      // Rotate entire strand cleanly around root by upper segment angle rad1
      [px, py] = rotate2D(px, py, rootX, rootY, rad1 * Math.min(1, t * 2.2));

      // Lower cascade: rotate vertices below mid-hinge around live mid-hinge by rad2 (authentic S-wave!)
      if (relY > partH * 0.32) {
        const [midX, midY] = rotate2D(rootX, splitY, rootX, rootY, rad1);
        const lowerBlend = Math.min(1, (t - 0.32) / 0.68);
        const smoothLower = lowerBlend * lowerBlend * (3 - 2 * lowerBlend);
        [px, py] = rotate2D(px, py, midX, midY, rad2 * smoothLower);
      }

      // Continuous traveling studio wind ripple along length
      if (windMag > 0.04) {
        const wave = Math.sin(timeSec * (5.2 + windMag * 2.6) - t * 4.8) * windMag * 7.5 * Math.pow(t, 1.45);
        px += wave + fx.windX * 8.0 * Math.pow(t, 1.5);
        py += fx.windY * 12.0 * Math.pow(t, 1.35);
      }

      return [px, py];
    };

    const base = part.basePositions;
    const dst = part.deformedPositions;
    const uvs = part.uvs;
    const b = part.meta.bounds;

    let opacity = part.meta.opacity;
    let ledGlow = 0;
    let cheekBlush = 0;
    let sparkleBoost = 0;
    let gloomShadow = 0;

    const openL = Math.max(0, Math.min(1.25, p.ParamEyeLOpen));
    const openR = Math.max(0, Math.min(1.25, p.ParamEyeROpen));
    const smileL = Math.max(0, Math.min(1, p.ParamEyeLSmile));
    const smileR = Math.max(0, Math.min(1, p.ParamEyeRSmile));
    const starry = Math.max(0, Math.min(1, p.ParamEyeStarry));
    const mouthOpenRaw = Math.max(0, Math.min(1, p.ParamMouthOpenY));
    const mouthForm = Math.max(-1, Math.min(1, p.ParamMouthForm));
    const mouthFunnel = Math.max(0, Math.min(1, p.ParamMouthFunnel));
    const mouthPucker = Math.max(0, Math.min(1, p.ParamMouthPucker));
    const mouthShrug = Math.max(0, Math.min(1, p.ParamMouthShrug ?? 0));
    const mouthPress = Math.max(0, Math.min(1, p.ParamMouthPress ?? 0));
    const mouthSmileAsym = Math.max(-1, Math.min(1, p.ParamMouthSmileAsym ?? 0));
    const mouthX = Math.max(-1, Math.min(1, p.ParamMouthX));
    const cheekPuff = Math.max(0, Math.min(1, p.ParamCheekPuff));
    // Never crush an open conversational mouth with mouthPress (mouthPress tightens closed lips only!)
    const mouthOpen = mouthOpenRaw;

    const closedFactorL = Math.max(
      openL < 0.22 ? (0.22 - openL) / 0.12 : 0,
      smileL > 0.78 && openL < 0.34 ? (smileL - 0.78) / 0.22 : 0
    );
    const closedFactorR = Math.max(
      openR < 0.22 ? (0.22 - openR) / 0.12 : 0,
      smileR > 0.78 && openR < 0.34 ? (smileR - 0.78) / 0.22 : 0
    );

    if (id === 'eye_L_closed') opacity *= Math.min(1, closedFactorL * 1.15);
    if (id === 'eye_R_closed') opacity *= Math.min(1, closedFactorR * 1.15);
    if (
      id === 'eye_L_sclera' ||
      id === 'eye_L_iris' ||
      id === 'eye_L_highlight_main' ||
      id === 'eye_L_highlight_sub'
    ) {
      opacity *= Math.max(0, 1 - closedFactorL * 2.2);
    }
    if (
      id === 'eye_R_sclera' ||
      id === 'eye_R_iris' ||
      id === 'eye_R_highlight_main' ||
      id === 'eye_R_highlight_sub'
    ) {
      opacity *= Math.max(0, 1 - closedFactorR * 2.2);
    }
    if (id === 'eye_L_lashes_upper' || id === 'eye_L_lashes_lower') {
      opacity *= Math.max(0, 1 - closedFactorL * 1.35);
    }
    if (id === 'eye_R_lashes_upper' || id === 'eye_R_lashes_lower') {
      opacity *= Math.max(0, 1 - closedFactorR * 1.35);
    }
    if (id === 'eye_L_starry') opacity *= starry * Math.max(0, 1 - closedFactorL * 1.2);
    if (id === 'eye_R_starry') opacity *= starry * Math.max(0, 1 - closedFactorR * 1.2);
    if (id === 'eye_L_crease') opacity *= Math.max(0.28, 1 - closedFactorL * 0.7);
    if (id === 'eye_R_crease') opacity *= Math.max(0.28, 1 - closedFactorR * 0.7);

    // Commercial VBridger 3-Mode Expressive Talking Mouth Crossfade (tuned for conversational O/U!)
    const poutBlend = Math.max(
      0,
      Math.min(1, Math.max((mouthPucker - 0.28) * 2.2, (mouthFunnel - 0.38) * 2.1))
    );
    const openAlpha = Math.max(0, Math.min(1, (mouthOpen - 0.045) * 8.5));

    if (id === 'mouth_closed') opacity *= Math.max(0, Math.min(1, 1 - (mouthOpen - 0.035) * 9.0));
    if (id === 'mouth_pout') opacity *= openAlpha * poutBlend;
    if (
      id === 'mouth_cavity' ||
      id === 'mouth_tongue' ||
      id === 'mouth_teeth' ||
      id === 'mouth_lip_open'
    ) {
      opacity *= openAlpha * (1 - poutBlend * 0.96);
    }
    if (id === 'mouth_teeth') {
      const teethShow = Math.max(
        0.15,
        Math.min(1, 0.72 + Math.max(0, mouthForm) * 0.32 + mouthShrug * 0.48 - mouthPucker * 0.65 - mouthFunnel * 0.38)
      );
      opacity *= teethShow;
    }

    if (id === 'cat_ear_L' || id === 'cat_ear_R') {
      ledGlow = Math.max(0, (p.ParamCatEarGlow - 0.45) * 0.95);
    }
    if (id === 'butterfly_L' || id === 'butterfly_R') {
      sparkleBoost = 0.25 + (smileL + smileR) * 0.2 + Math.abs(p.ParamCatEarBounce) * 0.35;
    }
    const smoothstep01 = (edge0: number, edge1: number, val: number): number => {
      if (edge1 === edge0) return val < edge0 ? 0 : 1;
      const t = Math.max(0, Math.min(1, (val - edge0) / (edge1 - edge0)));
      return t * t * (3 - 2 * t);
    };

    const faceBounds = this.partMap.get('face_base')?.meta.bounds;
    const faceW = faceBounds ? faceBounds.w : W * 0.25;
    const faceH = faceBounds ? faceBounds.h : H * 0.23;
    const chinY = faceBounds ? faceBounds.y + faceBounds.h * 0.94 : neckBase0Y - 12;
    const headEllCx = faceBounds ? faceBounds.x + faceBounds.w * 0.5 : headBase0X;
    const headEllCy = faceBounds ? faceBounds.y + faceBounds.h * 0.54 : headBase0Y - 82;
    const headEllRx = Math.max(60, faceBounds ? faceBounds.w * 0.56 : W * 0.13);
    const headEllRy = Math.max(70, faceBounds ? faceBounds.h * 0.56 : H * 0.12);

    const torsoBounds =
      this.partMap.get('jacket_torso')?.meta.bounds ?? this.partMap.get('body_inner')?.meta.bounds;
    const torsoCx = torsoBounds ? torsoBounds.x + torsoBounds.w * 0.5 : neckBase0X;
    const torsoHalfW = torsoBounds ? torsoBounds.w * 0.52 : faceW * 0.72;

    const cd = this.cheekDeform;
    const cheekActive = Boolean(
      cd &&
        cd.active &&
        (Math.abs(cd.offset[0]) > 1e-4 || Math.abs(cd.offset[1]) > 1e-4 || Math.abs(cd.press) > 1e-4) &&
        cd.radius[0] > 1 &&
        cd.radius[1] > 1
    );
    const evalCheekDelta = (rx0: number, ry0: number): [number, number] => {
      if (!cheekActive || !cd) return [0, 0];
      const qx = (rx0 - cd.center[0]) / cd.radius[0];
      const qy = (ry0 - cd.center[1]) / cd.radius[1];
      const q = Math.sqrt(qx * qx + qy * qy);
      if (q >= 1) return [0, 0];
      const w = 1 - smoothstep01(0.4, 1.0, q);
      let dx = cd.offset[0] * w;
      let dy = cd.offset[1] * w;
      if (Math.abs(cd.press) > 1e-4 && cd.dentRadius > 1e-3) {
        const env = 1 - smoothstep01(0.8, 1.0, q);
        const px = rx0 - cd.pressAt[0];
        const py = ry0 - cd.pressAt[1];
        const d2 = (px * px + py * py) / (cd.dentRadius * cd.dentRadius);
        const g = Math.exp(-d2) * env * cd.press;
        dx -= g * px;
        dy -= g * py;
      }
      return [dx, dy];
    };

    if (id === 'face_base') {
      const pinchBlush =
        cheekActive && cd
          ? Math.min(0.42, Math.hypot(cd.offset[0], cd.offset[1]) * 0.015 + Math.abs(cd.press) * 0.5)
          : 0;
      cheekBlush = Math.max(
        0,
        Math.min(1, p.ParamCheek + (fx.cheekPokeL + fx.cheekPokeR) * 0.45 + pinchBlush)
      );
      gloomShadow = fx.comic.gloomShadow ?? 0;
    }
    if (id.includes('highlight_main') || id.includes('highlight_sub') || id.includes('starry')) {
      sparkleBoost = 0.7 + (smileL + smileR) * 0.35 + starry * 0.45;
    }
    if (id === 'neck_shadow') {
      opacity *= Math.max(0.35, Math.min(1.0, 0.72 - ay * 0.35));
    }

    const clampedAx = Math.max(-1.65, Math.min(1.65, ax));
    const clampedAy = Math.max(-1.45, Math.min(1.45, ay));
    const jawDropFollow = mouthOpen * 6.5 + mouthFunnel * 1.6;

    const applyHeadTransform = (
      x: number,
      y: number,
      depthParallaxX: number,
      depthParallaxY: number,
      perspScale = 0.055
    ): [number, number] => {
      // Super-ellipsoid 2.5D head bulge (bulge_shape = 1.38): keeps the eye plane crisp
      // and undistorted while cheeks foreshorten cleanly on wide ±48° head turns!
      const hu = (x - headEllCx) / headEllRx;
      const hv = (y - headEllCy) / headEllRy;
      const r2 = hu * hu + hv * hv;
      const superBulge = 1 - Math.pow(Math.min(1, r2), 1.38);
      const bulgeMaskX = Math.max(0, Math.min(1, depthParallaxX / 0.35));
      const bulgeMaskY = Math.max(0, Math.min(1, depthParallaxY / 0.35));
      const effGainX = 17.5 - 6.0 * bulgeMaskX;
      const effGainY = 13.5 - 4.0 * bulgeMaskY;
      let rx =
        x -
        headBase0X +
        clampedAx * (effGainX * depthParallaxX + 8.0 * superBulge * bulgeMaskX);
      let ry =
        y -
        headBase0Y -
        clampedAy * (effGainY * depthParallaxY + 5.5 * superBulge * bulgeMaskY);
      const shrinkX = Math.max(0.84, 1 - Math.abs(clampedAx) * perspScale);
      const symCurveY = -Math.pow(rx / 180, 2) * clampedAy * 2.4 * depthParallaxX;
      rx = rx * shrinkX;
      ry = ry + symCurveY;
      const [rotX, rotY] = rotate2D(rx, ry, 0, 0, totalHeadRoll);
      return [liveHeadPivotX + rotX, liveHeadPivotY + rotY];
    };

    const neckCollarY = neckBase0Y + 8;
    const evalNeckTwistAndChinFollow = (
      xIn: number,
      yIn: number,
      alreadyMovedRatio = 0
    ): [number, number] => {
      const neckWx = 1 - smoothstep01(faceW * 0.24, faceW * 0.56, Math.abs(xIn - neckBase0X));
      if (neckWx <= 0.0001) return [0, 0];
      const wyTwist = 1 - smoothstep01(chinY, chinY + 0.45 * faceH, yIn);
      const wyChin = 1 - smoothstep01(chinY - 0.04 * faceH, chinY + 0.26 * faceH, yIn);
      if (wyTwist <= 0.0001 && wyChin <= 0.0001) return [0, 0];
      const wTwist = Math.max(0, 0.58 * wyTwist * neckWx - alreadyMovedRatio * 0.58);
      const wChin = wyChin * neckWx;
      const dx = (clampedAx * 11.0 + Math.sin(azRad * 0.35) * 8.0) * wTwist;
      const dy = (-clampedAy * 6.0 + jawDropFollow * 0.65) * wChin;
      return [dx, dy];
    };

    const applyNeckDeform = (xIn: number, yIn: number): [number, number] => {
      const neckSpan = Math.max(24, neckCollarY - headBase0Y);
      const neckT = Math.max(0, Math.min(1.4, (neckCollarY - yIn) / neckSpan));
      if (neckT <= 0.0001) return evalBodyPoint(xIn, yIn, 1.0, true);
      const clampedT = Math.min(1, neckT);
      const smoothW = clampedT * clampedT * (3 - 2 * clampedT);
      const overTab = Math.max(0, neckT - 1);

      let lx = xIn - neckBase0X;
      let ly = yIn - neckBase0Y;
      const tabTaper = 1 - overTab * (0.14 + Math.abs(ax) * 0.16);
      lx *= tabTaper;
      ly *= 1 + ay * 0.14 * clampedT;
      lx += neckFollowX * smoothW;

      const localBend = neckRoll * smoothW + azRad * 0.36 * overTab;
      const [bxLocal, byLocal] = rotate2D(lx, ly, 0, 0, localBend);
      const [rootX, rootY] = evalBodyPoint(neckBase0X, neckBase0Y, 1.0, true);
      const [finalDx, finalDy] = rotate2D(bxLocal, byLocal, 0, 0, liveBodyRollAtNeck);
      return [rootX + finalDx, rootY + finalDy];
    };

    // Precompute 4x4 Cubic Bezier Grids for face_base & skirt_pleated / cape_back
    if (id === 'face_base') {
      this.warpDx.fill(0);
      this.warpDy.fill(0);
      const smileCheek = Math.max(0, mouthForm);
      const puckerPull = mouthPucker * 4.5 + mouthFunnel * 2.5;
      const puffX = cheekPuff * 12.0 + smileCheek * 3.4 - puckerPull;
      const jawDrop = mouthOpen * 7.8 + mouthFunnel * 2.0 - mouthPress * 1.4;
      const turnCheek = ax * 6.2;
      // Interactive cheek poke indent!
      const pokeInR = fx.cheekPokeR * 11.5;
      const pokeInL = fx.cheekPokeL * 11.5;
      this.warpDx[8] = -puffX + turnCheek * 0.65 + pokeInR;
      this.warpDx[9] = -puffX * 0.3 + turnCheek + pokeInR * 0.35;
      this.warpDx[10] = puffX * 0.3 + turnCheek - pokeInL * 0.35;
      this.warpDx[11] = puffX + turnCheek * 0.65 - pokeInL;
      this.warpDy[8] = cheekPuff * 2.5 - smileCheek * 3.0 + pokeInR * 0.2;
      this.warpDy[11] = cheekPuff * 2.5 - smileCheek * 3.0 + pokeInL * 0.2;
      this.warpDx[12] = -puffX * 0.38 + turnCheek * 0.22;
      this.warpDx[13] = turnCheek * 0.18 + mouthX * 2.2;
      this.warpDx[14] = turnCheek * 0.18 + mouthX * 2.2;
      this.warpDx[15] = puffX * 0.38 + turnCheek * 0.22;
      this.warpDy[12] = jawDrop * 0.38;
      this.warpDy[13] = jawDrop;
      this.warpDy[14] = jawDrop;
      this.warpDy[15] = jawDrop * 0.38;
    } else if (id === 'skirt_pleated' || id === 'cape_back') {
      this.warpDx.fill(0);
      this.warpDy.fill(0);
      const isCape = id === 'cape_back';
      // +ParamSkirtSway swings RIGHT (+X) cleanly under true gravity + wind!
      const sway1 = p.ParamSkirtSway * (isCape ? 22 : 18) + (isCape ? p.ParamRibbonSway * 12 : 0) + fx.windX * (isCape ? 26 : 14);
      const sway2 = p.ParamSkirtSway * (isCape ? 48 : 38) + (isCape ? p.ParamRibbonSway * 26 : 0) + fx.windX * (isCape ? 52 : 28);
      const updraft = Math.min(0, fx.windY) * (isCape ? 38 : 20); // Negative windY lifts cape heroically!
      const flare = Math.abs(p.ParamSkirtSway) * (isCape ? 20 : 16) + breath * 4.0 + Math.abs(updraft) * 0.65;
      for (let c = 0; c < 4; c++) {
        const side = (c - 1.5) / 1.5;
        const wave1 = Math.sin(timeSec * 4.5 + c * 1.1) * windMag * (isCape ? 9.0 : 5.0);
        const wave2 = Math.sin(timeSec * 5.2 + c * 1.3 - 1.2) * windMag * (isCape ? 16.0 : 9.0);
        this.warpDx[4 + c] = sway1 * 0.45 + side * flare * 0.28 + wave1 * 0.45;
        this.warpDx[8 + c] = sway1 * 0.95 + side * flare * 0.68 + wave1;
        this.warpDx[12 + c] = sway2 + side * flare + wave2;
        this.warpDy[8 + c] = -Math.abs(sway1) * 0.14 + updraft * 0.45 - side * p.ParamSkirtSway * 3.5;
        this.warpDy[12 + c] = -Math.abs(sway2) * 0.20 + updraft - side * p.ParamSkirtSway * 6.0;
      }
    }

    // Unified VBridger 4x4 Cubic Bezier Open-Mouth Deformer
    const isOpenMouthPart =
      id === 'mouth_cavity' ||
      id === 'mouth_lip_open' ||
      id === 'mouth_teeth' ||
      id === 'mouth_tongue';
    const cavBounds = this.partMap.get('mouth_cavity')?.meta.bounds ?? b;
    const closedBounds = this.partMap.get('mouth_closed')?.meta.bounds;
    const mouthAnchorCx = closedBounds ? closedBounds.x + closedBounds.w * 0.5 : cavBounds.x + cavBounds.w * 0.5;
    const closedMouthLineY = closedBounds ? closedBounds.y + closedBounds.h * 0.5 : cavBounds.y + cavBounds.h * 0.45;
    const closedMouthW = closedBounds ? closedBounds.w : cavBounds.w * 0.78;
    const cavUpperLipY = cavBounds.y + cavBounds.h * 0.22;
    // Anchor upper lip directly onto the closed neutral mouth line so opening drops the JAW DOWNWARD
    // instead of jumping 8-14 px upward toward the nose!
    const mouthDropAlignY = closedMouthLineY - cavUpperLipY - 1.5;
    const mouthW = Math.max(20, cavBounds.w);
    const mouthH = Math.max(16, cavBounds.h);
    // Normalize open mouth size proportionally against each character's neutral closed mouth width
    // (fixes oversized open mouth on Knight where cavBounds.w=69 vs closedBounds.w=46!)
    const mouthPropScale = Math.min(1.0, (closedMouthW * 1.10) / mouthW);

    const smileAmt = Math.max(0, mouthForm);
    const frownAmt = Math.max(0, -mouthForm);
    const roundAmt = Math.min(1, mouthFunnel * 0.85 + mouthPucker * 0.95);
    const openWeight = Math.min(1, mouthOpen * 1.35);

    const mouthScaleX =
      mouthPropScale *
      Math.max(
        0.36,
        0.70 + smileAmt * 0.26 - frownAmt * 0.06 - mouthFunnel * 0.24 - mouthPucker * 0.34
      );
    const mouthScaleY =
      mouthPropScale *
      Math.max(
        0.14,
        0.14 + Math.pow(mouthOpen, 0.92) * 0.74 + mouthFunnel * 0.14 + mouthShrug * 0.08 - mouthPucker * 0.12
      );
    const mouthShiftX = mouthX * 7.5;

    if (isOpenMouthPart) {
      this.mouthWarpDx.fill(0);
      this.mouthWarpDy.fill(0);
      const cornerSmileY = -smileAmt * mouthH * 0.11 * mouthPropScale;
      const cornerFrownY = frownAmt * mouthH * 0.22 * mouthPropScale;
      const cornerRoundY = roundAmt * mouthH * 0.08 * mouthPropScale;
      const asymY = mouthSmileAsym * mouthH * 0.15 * mouthPropScale;
      const cornerOutX = (smileAmt * mouthW * 0.05 - roundAmt * mouthW * 0.11) * mouthPropScale;
      const upperCenterArchY =
        (smileAmt * mouthH * 0.04 - frownAmt * mouthH * 0.15 - mouthShrug * mouthH * 0.11 - roundAmt * mouthH * 0.05) *
        mouthPropScale;
      const lowerFlareX =
        (frownAmt * openWeight * mouthW * 0.12 - smileAmt * mouthW * 0.04 - roundAmt * mouthW * 0.07) *
        mouthPropScale;
      const lowerCenterLiftY =
        (-frownAmt * (1 - openWeight * 0.45) * mouthH * 0.12 +
          smileAmt * openWeight * mouthH * 0.04 +
          roundAmt * mouthH * 0.04) *
        mouthPropScale;

      this.mouthWarpDx[0] = -cornerOutX;
      this.mouthWarpDx[3] = cornerOutX;
      this.mouthWarpDy[0] = cornerSmileY + cornerFrownY + cornerRoundY + asymY;
      this.mouthWarpDy[1] = upperCenterArchY + asymY * 0.15;
      this.mouthWarpDy[2] = upperCenterArchY - asymY * 0.15;
      this.mouthWarpDy[3] = cornerSmileY + cornerFrownY + cornerRoundY - asymY;

      this.mouthWarpDx[4] = -cornerOutX * 0.5 + lowerFlareX * 0.25;
      this.mouthWarpDx[7] = cornerOutX * 0.5 - lowerFlareX * 0.25;
      this.mouthWarpDy[4] = (cornerSmileY + cornerFrownY) * 0.65 + asymY * 0.72;
      this.mouthWarpDy[5] = upperCenterArchY * 0.48;
      this.mouthWarpDy[6] = upperCenterArchY * 0.48;
      this.mouthWarpDy[7] = (cornerSmileY + cornerFrownY) * 0.65 - asymY * 0.72;

      this.mouthWarpDx[8] = -lowerFlareX * 0.85;
      this.mouthWarpDx[11] = lowerFlareX * 0.85;
      this.mouthWarpDy[8] = cornerFrownY * 0.35 + asymY * 0.32;
      this.mouthWarpDy[9] = lowerCenterLiftY * 0.55;
      this.mouthWarpDy[10] = lowerCenterLiftY * 0.55;
      this.mouthWarpDy[11] = cornerFrownY * 0.35 - asymY * 0.32;

      this.mouthWarpDx[12] = -lowerFlareX;
      this.mouthWarpDx[15] = lowerFlareX;
      this.mouthWarpDy[12] = frownAmt * openWeight * mouthH * 0.08 * mouthPropScale + asymY * 0.15;
      this.mouthWarpDy[13] = lowerCenterLiftY;
      this.mouthWarpDy[14] = lowerCenterLiftY;
      this.mouthWarpDy[15] = frownAmt * openWeight * mouthH * 0.08 * mouthPropScale - asymY * 0.15;
    }

    const evalOpenMouthPoint = (xIn: number, yIn: number): [number, number] => {
      const mu = Math.max(0, Math.min(1, (xIn - cavBounds.x) / mouthW));
      const mv = Math.max(0, Math.min(1, (yIn - cavBounds.y) / mouthH));
      const [wdx, wdy] = evalCubicWarpDelta(mu, mv, this.mouthWarpDx, this.mouthWarpDy);
      const cavCx = cavBounds.x + cavBounds.w * 0.5;
      let mx = mouthAnchorCx + (xIn - cavCx) * mouthScaleX + wdx + mouthShiftX;
      let my = cavUpperLipY + mouthDropAlignY + (yIn - cavUpperLipY) * mouthScaleY + wdy;
      my -= mouthX * (mu - 0.5) * 3.5;
      return [mx, my];
    };

    for (let i = 0; i < base.length; i += 2) {
      const bx0 = base[i];
      const by0 = base[i + 1];
      const u = uvs[i];
      const v = uvs[i + 1];

      let x = bx0;
      let y = by0;

      if (id === 'body_inner') {
        if (by0 < neckCollarY) {
          const neckSpan = Math.max(24, neckCollarY - headBase0Y);
          const clampedT = Math.min(1, Math.max(0, (neckCollarY - by0) / neckSpan));
          const smoothW = clampedT * clampedT * (3 - 2 * clampedT);
          const [ntDx, ntDy] = evalNeckTwistAndChinFollow(bx0, by0, smoothW);
          [x, y] = applyNeckDeform(x + ntDx, y + ntDy);
        } else {
          const chestBell = Math.sin(Math.min(1, Math.max(0, (by0 - neckCollarY) / 240)) * Math.PI);
          x += (u - 0.5) * chestBell * breath * 4.8;
          const [bdx, bdy] = evalBustDelta(bx0, by0);
          const [ntDx, ntDy] = evalNeckTwistAndChinFollow(bx0, by0, 0);
          x += bdx + ntDx;
          y += bdy + ntDy;
          [x, y] = evalBodyPoint(x, y, 1.0, true);
        }
      } else if (id === 'jacket_torso') {
        const lapelSpread = (u - 0.5) * (breath * 7.8 + Math.abs(bx) * 3.5) * (0.35 + v * 0.65);
        const hemFloat = p.ParamSkirtSway * 7.0 * Math.pow(v, 1.5);
        const [bdx, bdy] = evalBustDelta(bx0, by0);
        const [ntDx, ntDy] = evalNeckTwistAndChinFollow(bx0, by0, 0);
        x += lapelSpread + hemFloat + bdx + ntDx * 0.65;
        y += bdy + ntDy * 0.45;
        [x, y] = evalBodyPoint(x, y, 1.1, true);
      } else if (id === 'skirt_pleated' || id === 'cape_back') {
        const [wdx, wdy] = evalCubicWarpDelta(u, v, this.warpDx, this.warpDy);
        x += wdx;
        y += wdy;
        [x, y] = evalBodyPoint(x, y, id === 'cape_back' ? 0.94 : 1.05, true);
      } else if (id === 'strap_R' || id === 'strap_L') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const isLeft = id === 'strap_L';
        const tipPow = Math.pow(v, 1.55);
        x += p.ParamRibbonSway * 22 * tipPow + (isLeft ? 1 : -1) * breath * 2.2 * tipPow;
        y -= Math.abs(p.ParamRibbonSway) * 4.5 * tipPow;
        [x, y] = rotate2D(x, y, rootX, rootY, -p.ParamRibbonSway * 0.14);
        [x, y] = evalBodyPoint(x, y, 1.14, true);
      } else if (id === 'hip_pouch_ribbon_L') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const pouchWeight = Math.min(1, v / 0.42);
        const ribbonExtra = Math.pow(Math.max(0, (v - 0.32) / 0.68), 1.45);
        x += p.ParamSkirtSway * 14 * pouchWeight + p.ParamRibbonSway * 32 * ribbonExtra;
        y -= Math.abs(p.ParamRibbonSway) * 5.5 * ribbonExtra;
        [x, y] = rotate2D(x, y, rootX, rootY, -(p.ParamSkirtSway * 0.09 + p.ParamRibbonSway * 0.11));
        [x, y] = evalBodyPoint(x, y, 1.12, true);
      } else if (id === 'waist_ribbon') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const midW = Math.sin(v * Math.PI * 0.85);
        const tipPow = Math.pow(Math.max(0, (v - 0.16) / 0.84), 1.45);
        x += p.ParamSkirtSway * 16 * midW + p.ParamRibbonSway * 38 * tipPow + breath * 3.0 * tipPow;
        y -= Math.abs(p.ParamRibbonSway) * 7.5 * tipPow;
        [x, y] = rotate2D(x, y, rootX, rootY, -(p.ParamSkirtSway * 0.07 + p.ParamRibbonSway * 0.14));
        [x, y] = evalBodyPoint(x, y, 1.09, true);
      } else if (id === 'ribbon_R') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const tipPow = Math.pow(v, 1.35);
        x += Math.sin(v * Math.PI) * p.ParamSkirtSway * 10 + p.ParamRibbonSway * 34 * tipPow;
        y -= Math.abs(p.ParamRibbonSway) * 6.5 * tipPow;
        [x, y] = rotate2D(x, y, rootX, rootY, -p.ParamRibbonSway * 0.16);
        [x, y] = evalBodyPoint(x, y, 0.96, true);
      } else if (id === 'pauldron_R' || id === 'pauldron_L') {
        const isLeft = id === 'pauldron_L';
        const shoulderX = part.meta.pivot[0] * W;
        const shoulderY = part.meta.pivot[1] * H;
        const armParam = isLeft ? p.ParamArmL : p.ParamArmR;
        const breathSwing = (breath - 0.5) * 0.032 * (isLeft ? -1 : 1);
        // Counter-rotate (-bzRad) under gravity so shoulders/arms settle vertically instead of lifting uphill!
        const physicsSwing = -p.ParamSkirtSway * 0.03 - bzRad * 0.16;
        const manualSwing = armParam * 0.12 * (isLeft ? -1 : 1);

        y -= shoulderLift * 6.5;
        [x, y] = rotate2D(x, y, shoulderX, shoulderY, breathSwing + physicsSwing + manualSwing);
        const [liveShX, liveShY] = evalBodyPoint(shoulderX, shoulderY, 1.06, true);
        const shRoll = bzRad * 0.68 * Math.min(1, 0.32 + 0.68 * calcUpperW(shoulderY));
        const [rxP, ryP] = rotate2D(x - shoulderX, y - shoulderY, 0, 0, shRoll);
        x = liveShX + rxP;
        y = liveShY + ryP;
      } else if (id === 'arm_R' || id === 'arm_L') {
        const isLeft = id === 'arm_L';
        const shoulderX = part.meta.pivot[0] * W;
        const shoulderY = part.meta.pivot[1] * H;
        const armParam = isLeft ? p.ParamArmL : p.ParamArmR;

        const breathSwing = (breath - 0.5) * 0.048 * (isLeft ? -1 : 1);
        const physicsSwing = -p.ParamSkirtSway * 0.058 - bzRad * 0.32;
        const manualSwing = armParam * 0.28 * (isLeft ? -1 : 1);

        const cuffWeight = Math.pow(v, 1.65);
        x += p.ParamRibbonSway * 9.5 * cuffWeight;
        y -= shoulderLift * 7.5 * (1 - v * 0.35);

        [x, y] = rotate2D(x, y, shoulderX, shoulderY, breathSwing + physicsSwing + manualSwing);
        const [liveShX, liveShY] = evalBodyPoint(shoulderX, shoulderY, 1.0, true);
        const shRoll = bzRad * 0.68 * Math.min(1, 0.32 + 0.68 * calcUpperW(shoulderY));
        const [rxArm, ryArm] = rotate2D(x - shoulderX, y - shoulderY, 0, 0, shRoll);
        x = liveShX + rxArm;
        y = liveShY + ryArm;
      } else if (id === 'neck_shadow') {
        const lightShiftX = -fx.light.x * 5.0 + ax * 4.0;
        const lightShiftY = fx.light.y * 3.5 - ay * 4.5;
        const [ntDx, ntDy] = evalNeckTwistAndChinFollow(bx0, by0, 0.35);
        [x, y] = applyNeckDeform(x + lightShiftX + ntDx * 0.85, y + lightShiftY + ntDy * 0.9);
      } else if (id === 'twintail_L' || id === 'twintail_R') {
        const isLeft = id === 'twintail_L';
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const sideSign = isLeft ? 1 : -1;
        const s1 = isLeft ? (p.ParamHairSideL1 ?? p.ParamHairBack1) : (p.ParamHairSideR1 ?? p.ParamHairBack1);
        const s2 = isLeft ? (p.ParamHairSideL2 ?? p.ParamHairBack2) : (p.ParamHairSideR2 ?? p.ParamHairBack2);
        [x, y] = evalChainedSpinePoint(x, y, rootX, rootY, b.h, s1, s2, 0.42, 0.36, 1.2, 0.8);
        x += sideSign * (breath * 5.0 + Math.abs(s2) * 6.5) * Math.pow(v, 1.5);
        const parallaxX = -0.34 + ax * sideSign * 0.08;
        [x, y] = applyHeadTransform(x, y, parallaxX, -0.22, 0.045);
      } else if (id === 'butterfly_L' || id === 'butterfly_R') {
        const isLeft = id === 'butterfly_L';
        const bPivotX = part.meta.pivot[0] * W;
        const bPivotY = part.meta.pivot[1] * H;
        const sideSign = isLeft ? 1 : -1;
        const flutter = ((smileL + smileR) * 0.5 * 0.1 + p.ParamCatEarBounce * 0.19) * sideSign;
        const wingStretch = 1 + p.ParamCatEarBounce * 0.06;
        x = bPivotX + (x - bPivotX) * wingStretch;
        y = bPivotY + (y - bPivotY) * (1 + Math.abs(p.ParamCatEarBounce) * 0.04);
        [x, y] = rotate2D(x, y, bPivotX, bPivotY, flutter);
        [x, y] = applyHeadTransform(x, y, -0.22, 0.06, 0.05);
      } else if (id === 'back_hair' || id === 'hair_back') {
        // True world-gravity 2-segment chained rotational spine!
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        [x, y] = evalChainedSpinePoint(
          x,
          y,
          rootX,
          rootY,
          b.h,
          p.ParamHairBack1,
          p.ParamHairBack2,
          0.56,
          0.32,
          1.1,
          0.65
        );
        // Subtle breathing spread & pitch volume
        const sideSpread = (u - 0.5) * (breath * 8.0 + Math.max(0, -ay) * 14.0 + Math.abs(fx.windY) * 12.0) * Math.pow(v, 1.3);
        x += sideSpread;
        [x, y] = applyHeadTransform(x, y, -0.45, -0.32, 0.04);

        // Hair-on-body rest dampening: below neck within central torso width, smoothly
        // dampen head-driven lateral translation (~45%) while preserving outer-tip gravity swing!
        const belowNeck = smoothstep01(neckBase0Y - 12, neckBase0Y + 55, by0);
        if (belowNeck > 0.001) {
          const inTorsoW =
            1 - smoothstep01(torsoHalfW * 0.55, torsoHalfW * 1.15, Math.abs(bx0 - torsoCx));
          const hairRestW = 0.45 * belowNeck * inTorsoW;
          if (hairRestW > 0.001) {
            const [hRestX, hRestY] = applyHeadTransform(bx0, by0, -0.45, -0.32, 0.04);
            const [bRestX, bRestY] = evalBodyPoint(bx0, by0, 0.92, true);
            x -= (hRestX - bRestX) * hairRestW;
            y -= (hRestY - bRestY) * (hairRestW * 0.25);
          }
        }
      } else if (id === 'cat_ear_L' || id === 'cat_ear_R') {
        const isLeft = id === 'cat_ear_L';
        const earPivotX = part.meta.pivot[0] * W;
        const earPivotY = part.meta.pivot[1] * H;
        const perk = ((smileL + smileR) * 0.5 * 0.12 + p.ParamCatEarBounce * 0.17) * (isLeft ? 1 : -1);
        const tiltLagDroop = p.ParamAhoge * 0.16;
        const squash = 1 + p.ParamCatEarBounce * 0.055;
        y = earPivotY + (y - earPivotY) * squash;
        [x, y] = rotate2D(x, y, earPivotX, earPivotY, perk + tiltLagDroop);
        const sideFactor = isLeft ? 1 : -1;
        x = earPivotX + (x - earPivotX) * (1 + ax * sideFactor * 0.09);
        [x, y] = applyHeadTransform(x, y, -0.14, 0.1, 0.05);
      } else if (id === 'ear_L' || id === 'ear_R') {
        const isLeft = id === 'ear_L';
        const sideSign = isLeft ? 1 : -1;
        const epX = part.meta.pivot[0] * W;
        x = epX + (x - epX) * Math.max(0.62, 1 + ax * sideSign * 0.2);
        [x, y] = applyHeadTransform(x, y, -0.32, -0.18, 0.04);
      } else if (id === 'face_base') {
        const [wdx, wdy] = evalCubicWarpDelta(u, v, this.warpDx, this.warpDy);
        x += wdx;
        y += wdy;
        if (cheekActive) {
          const [cdx, cdy] = evalCheekDelta(bx0, by0);
          x += cdx;
          y += cdy;
        }
        const chinLock = 1 - Math.pow(Math.max(0, (v - 0.58) / 0.42), 1.5) * 0.68;
        [x, y] = applyHeadTransform(x, y, 0.42 * chinLock, 0.36 * chinLock, 0.055);
      } else if (id === 'nose') {
        [x, y] = applyHeadTransform(x, y, 0.88, 0.78, 0.04);
      } else if (id === 'eye_L_sclera' || id === 'eye_R_sclera') {
        const isLeft = id === 'eye_L_sclera';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const eyeCx = b.x + b.w * 0.5;
        const eyeCy = b.y + b.h * 0.56;
        const lidScaleY = 0.04 + Math.max(0.03, open) * 0.96;
        y = eyeCy + (y - eyeCy) * lidScaleY;
        if (smile > 0.01 && v > 0.50) {
          const arch = evalBezierPath1D(u, 0, 1.0, 1.0, 0);
          y -= smile * 4.2 * arch * ((v - 0.50) / 0.50);
        }
        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.10);
        [x, y] = applyHeadTransform(x, y, 0.72, 0.68, 0.05);
      } else if (id === 'eye_L_iris' || id === 'eye_R_iris') {
        const isLeft = id === 'eye_L_iris';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const eyeCx = b.x + b.w * 0.5;
        const eyeCy = b.y + b.h * 0.5;
        const gazeX = p.ParamEyeBallX * 9.5 + p.ParamEyeJellyX * 1.2;
        const gazeY = -p.ParamEyeBallY * 6.5 + p.ParamEyeJellyY * 1.0;
        // Surprise pupil contraction + happy warmth subtle dilation!
        const shockShrink = open > 1.02 ? -(open - 1.02) * 0.24 - (fx.comic.shockLines ?? 0) * 0.08 : 0;
        const happyDilate = smile * 0.045 + fx.ultimateIntensity * 0.04;
        const pupilScale = Math.max(0.76, Math.min(1.12, 1.0 + shockShrink + happyDilate));
        const jellySquashX = 1 + p.ParamEyeJellyX * 0.038 - p.ParamEyeJellyY * 0.028;
        const jellySquashY = 1 - p.ParamEyeJellyX * 0.028 + p.ParamEyeJellyY * 0.042;
        x = eyeCx + (x - eyeCx) * pupilScale * jellySquashX + gazeX;
        y = eyeCy + (y - eyeCy) * pupilScale * jellySquashY + gazeY;
        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.09);
        [x, y] = applyHeadTransform(x, y, 0.74, 0.69, 0.05);
      } else if (id === 'eye_L_highlight_main' || id === 'eye_R_highlight_main') {
        const isLeft = id === 'eye_L_highlight_main';
        const open = isLeft ? openL : openR;
        const eyeCx = b.x + b.w * 0.5;
        const eyeCy = b.y + b.h * 0.5;
        const gazeX = p.ParamEyeBallX * 10.0 + p.ParamEyeJellyX * 3.6;
        const gazeY = -p.ParamEyeBallY * 6.8 + p.ParamEyeJellyY * 3.0;
        const blinkSquishY = 0.68 + Math.min(1, open) * 0.32;
        const blinkSpreadX = 1 + (1 - Math.min(1, open)) * 0.18;
        x = eyeCx + (x - eyeCx) * blinkSpreadX + gazeX;
        y = eyeCy + (y - eyeCy) * blinkSquishY + gazeY;
        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.09);
        [x, y] = applyHeadTransform(x, y, 0.76, 0.70, 0.05);
      } else if (id === 'eye_L_highlight_sub' || id === 'eye_R_highlight_sub') {
        const isLeft = id === 'eye_L_highlight_sub';
        const eyeCx = b.x + b.w * 0.5;
        x += p.ParamEyeBallX * 9.0 - p.ParamEyeJellyX * 1.8;
        y += -p.ParamEyeBallY * 6.0 + p.ParamEyeJellyY * 2.2;
        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.09);
        [x, y] = applyHeadTransform(x, y, 0.75, 0.70, 0.05);
      } else if (id === 'eye_L_starry' || id === 'eye_R_starry') {
        const isLeft = id === 'eye_L_starry';
        const eyeCx = b.x + b.w * 0.5;
        const eyeCy = b.y + b.h * 0.5;
        const twinkle = 0.62 + 0.08 * Math.sin(timeSec * 5.2 + (isLeft ? 0.8 : 0)) + fx.ultimateIntensity * 0.12;
        const starRot = Math.sin(timeSec * 2.4 + (isLeft ? 0.5 : 0)) * 0.07;
        const gazeX = p.ParamEyeBallX * 9.6 + p.ParamEyeJellyX * 3.0;
        const gazeY = -p.ParamEyeBallY * 6.5 + p.ParamEyeJellyY * 2.6;
        x = eyeCx + (x - eyeCx) * twinkle;
        y = eyeCy + (y - eyeCy) * twinkle;
        [x, y] = rotate2D(x, y, eyeCx, eyeCy, starRot);
        x += gazeX;
        y += gazeY;
        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.09);
        [x, y] = applyHeadTransform(x, y, 0.76, 0.70, 0.05);
      } else if (id === 'eye_L_lashes_upper' || id === 'eye_R_lashes_upper') {
        const isLeft = id === 'eye_L_lashes_upper';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const eyeCx = b.x + b.w * 0.5;
        const scMeta = this.partMap.get(isLeft ? 'eye_L_sclera' : 'eye_R_sclera')?.meta.bounds ?? b;
        const scleraCy = scMeta.y + scMeta.h * 0.56;
        const closeAmt = Math.max(0, 1 - open);
        const wideAmt = Math.max(0, open - 1);
        const dropCurve = evalBezierPath1D(u, 0.15, 1.0, 1.0, 0.15);
        const lashScaleY = 0.16 + Math.min(1.18, Math.max(0.04, open)) * 0.84;
        y = scleraCy + (y - scleraCy) * lashScaleY;
        y += closeAmt * 1.8 * dropCurve - wideAmt * 2.2 * dropCurve;
        if (smile > 0.01) {
          const smileArc = evalBezierPath1D(u, 0.15, -0.45, -0.45, 0.15);
          y += smile * 2.8 * smileArc;
        }
        const wingWeight = isLeft ? Math.pow(u, 2.2) : Math.pow(1 - u, 2.2);
        y += p.ParamLashWiggle * 2.6 * wingWeight;
        x += p.ParamLashWiggle * 1.0 * wingWeight * (isLeft ? 1 : -1);
        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.10);
        [x, y] = applyHeadTransform(x, y, 0.73, 0.69, 0.05);
      } else if (id === 'eye_L_lashes_lower' || id === 'eye_R_lashes_lower') {
        const isLeft = id === 'eye_L_lashes_lower';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const eyeCx = b.x + b.w * 0.5;
        const scMeta = this.partMap.get(isLeft ? 'eye_L_sclera' : 'eye_R_sclera')?.meta.bounds ?? b;
        const scleraCy = scMeta.y + scMeta.h * 0.56;
        const lidScaleY = 0.04 + Math.max(0.03, open) * 0.96;
        y = scleraCy + (y - scleraCy) * lidScaleY;
        const arch = evalBezierPath1D(u, 0.1, 1.0, 1.0, 0.1);
        y -= smile * 4.2 * arch;
        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.10);
        [x, y] = applyHeadTransform(x, y, 0.72, 0.68, 0.05);
      } else if (id === 'eye_L_crease' || id === 'eye_R_crease') {
        const isLeft = id === 'eye_L_crease';
        const open = isLeft ? openL : openR;
        const smile = isLeft ? smileL : smileR;
        const eyeCx = b.x + b.w * 0.5;
        const closeAmt = Math.max(0, 1 - open);
        const wideAmt = Math.max(0, open - 1);
        const curve = evalBezierPath1D(u, 0.5, 1.08, 1.08, 0.5);
        y += closeAmt * 11.0 * curve - wideAmt * 5.0 * curve - smile * 1.8 * curve;
        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.10);
        [x, y] = applyHeadTransform(x, y, 0.74, 0.70, 0.05);
      } else if (id === 'eye_L_closed' || id === 'eye_R_closed') {
        const isLeft = id === 'eye_L_closed';
        const smile = isLeft ? smileL : smileR;
        const eyeCx = b.x + b.w * 0.5;
        const arch = evalBezierPath1D(u, 0.1, 1.1, 1.1, 0.1);
        y += (0.55 - smile) * 6.0 * arch;
        const sideSign = isLeft ? 1 : -1;
        x = eyeCx + (x - eyeCx) * (1 - Math.max(0, -ax * sideSign) * 0.10);
        [x, y] = applyHeadTransform(x, y, 0.73, 0.69, 0.05);
      } else if (id === 'brow_L' || id === 'brow_R') {
        const isLeft = id === 'brow_L';
        const browY = isLeft ? p.ParamBrowLY : p.ParamBrowRY;
        const browAngle = isLeft ? p.ParamBrowLAngle : p.ParamBrowRAngle;
        const browForm = isLeft ? p.ParamBrowLForm : p.ParamBrowRForm;
        const cx = b.x + b.w * 0.5;
        const cy = b.y + b.h * 0.5;
        const archCurve = evalBezierPath1D(u, -0.3, 1.0, 1.0, -0.3);
        y -= browForm * 3.8 * archCurve;
        const angleRad = browAngle * 0.22 * (isLeft ? -1 : 1);
        [x, y] = rotate2D(x, y, cx, cy, angleRad);
        y -= browY * 10.5;
        [x, y] = applyHeadTransform(x, y, 0.76, 0.74, 0.05);
      } else if (id === 'mouth_closed') {
        const cx = b.x + b.w * 0.5;
        const cy = b.y + b.h * 0.5;
        const cornerCurve = evalBezierPath1D(u, 1.0, -0.22, -0.22, 1.0);
        const centerArch = evalBezierPath1D(u, 0.0, 1.0, 1.0, 0.0);
        const widthFactor = Math.max(
          0.44,
          0.90 + smileAmt * 0.26 - frownAmt * 0.08 - mouthPucker * 0.40 - mouthFunnel * 0.18 + mouthPress * 0.07
        );
        const pressSquishY = 1 - mouthPress * 0.42;
        x = cx + (x - cx) * widthFactor + mouthShiftX;
        y = cy + (y - cy) * pressSquishY;
        const closedCornerY = mouthForm >= 0 ? -mouthForm * 8.2 : -mouthForm * 12.8;
        const closedCenterY = mouthForm >= 0 ? mouthForm * 1.8 : mouthForm * 3.8;
        y += closedCornerY * cornerCurve;
        y += closedCenterY * centerArch;
        y -= mouthSmileAsym * (u - 0.5) * 12.5;
        y -= (mouthPucker * 2.6 + mouthShrug * 3.8) * centerArch;
        y -= mouthX * (u - 0.5) * 5.2;
        if (cheekActive) {
          const [cdx, cdy] = evalCheekDelta(bx0, by0);
          x += cdx * 0.35;
          y += cdy * 0.35;
        }
        [x, y] = applyHeadTransform(x, y, 0.76, 0.70, 0.05);
      } else if (id === 'mouth_pout') {
        const cx = b.x + b.w * 0.5;
        const poutUpperY = b.y + b.h * 0.24;
        const poutAlignY = closedMouthLineY - poutUpperY - 1.5;
        const poutPropScale = Math.min(1.0, (closedMouthW * 0.90) / Math.max(16, b.w));
        const poutScaleX =
          poutPropScale * Math.max(0.42, 0.58 + mouthFunnel * 0.32 - mouthPucker * 0.18 + smileAmt * 0.08);
        const poutScaleY =
          poutPropScale * Math.max(0.32, 0.34 + mouthOpen * 0.52 + mouthFunnel * 0.14 - mouthPucker * 0.12);
        const cornerCurve = evalBezierPath1D(u, 1.0, 0.0, 0.0, 1.0);
        x = mouthAnchorCx + (x - cx) * poutScaleX + mouthShiftX * 0.85;
        y =
          poutUpperY +
          poutAlignY +
          (y - poutUpperY) * poutScaleY -
          mouthForm * 2.2 * cornerCurve -
          mouthShrug * 1.4 * (1 - v);
        y -= mouthSmileAsym * (u - 0.5) * 4.5;
        if (cheekActive) {
          const [cdx, cdy] = evalCheekDelta(bx0, by0);
          x += cdx * 0.35;
          y += cdy * 0.35;
        }
        [x, y] = applyHeadTransform(x, y, 0.77, 0.71, 0.05);
      } else if (id === 'mouth_cavity' || id === 'mouth_lip_open') {
        [x, y] = evalOpenMouthPoint(x, y);
        if (cheekActive) {
          const [cdx, cdy] = evalCheekDelta(bx0, by0);
          x += cdx * 0.35;
          y += cdy * 0.35;
        }
        [x, y] = applyHeadTransform(x, y, 0.76, 0.70, 0.05);
      } else if (id === 'mouth_teeth') {
        const [mx, my] = evalOpenMouthPoint(x, y);
        x = mx;
        y = my - mouthShrug * 1.2 + frownAmt * 0.8;
        if (cheekActive) {
          const [cdx, cdy] = evalCheekDelta(bx0, by0);
          x += cdx * 0.35;
          y += cdy * 0.35;
        }
        [x, y] = applyHeadTransform(x, y, 0.76, 0.70, 0.05);
      } else if (id === 'mouth_tongue') {
        const [mx, my] = evalOpenMouthPoint(x, y);
        x = mx;
        y = my + mouthOpen * 2.4 + mouthPucker * 2.0 - mouthShrug * 1.6;
        if (cheekActive) {
          const [cdx, cdy] = evalCheekDelta(bx0, by0);
          x += cdx * 0.35;
          y += cdy * 0.35;
        }
        [x, y] = applyHeadTransform(x, y, 0.76, 0.70, 0.05);
      } else if (id === 'hair_side_R' || id === 'hair_side_L') {
        // Independent Left/Right True-Gravity Chained Rotational Pendulum Spine!
        const isLeft = id === 'hair_side_L';
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const s1 = isLeft ? (p.ParamHairSideL1 ?? p.ParamHairSide1) : (p.ParamHairSideR1 ?? p.ParamHairSide1);
        const s2 = isLeft ? (p.ParamHairSideL2 ?? p.ParamHairSide2) : (p.ParamHairSideR2 ?? p.ParamHairSide2);
        [x, y] = evalChainedSpinePoint(x, y, rootX, rootY, b.h, s1, s2, 0.60, 0.34, 1.15, 0.95);
        if (cheekActive) {
          const [cdx, cdy] = evalCheekDelta(bx0, by0);
          x += cdx * 0.45;
          y += cdy * 0.45;
        }
        const sideSign = isLeft ? 1 : -1;
        const parallaxX = 0.76 + ax * sideSign * 0.12;
        [x, y] = applyHeadTransform(x, y, parallaxX, 0.76, 0.05);
      } else if (id === 'hair_bangs') {
        // Rotational bangs root swing + pitch forward drape + vertical bounce!
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const tipW = Math.pow(Math.max(0, (v - 0.14) / 0.86), 1.55);
        const bangRad = -p.ParamHairFront * 0.36 * tipW;
        [x, y] = rotate2D(x, y, rootX, rootY, bangRad);
        y += hairBounceY * 7.5 * tipW - ay * 5.0 * tipW + fx.windY * 6.5 * tipW;
        x += fx.windX * 8.5 * tipW + Math.sin(timeSec * 5.0 + u * 3.5) * windMag * 3.5 * tipW;
        [x, y] = applyHeadTransform(x, y, 0.88, 0.82, 0.05);
      } else if (id === 'headgear_crown') {
        const cPivotX = part.meta.pivot[0] * W;
        const cPivotY = part.meta.pivot[1] * H;
        y = cPivotY + (y - cPivotY) * (1 + p.ParamCatEarBounce * 0.045);
        [x, y] = rotate2D(x, y, cPivotX, cPivotY, p.ParamAhoge * 0.06);
        [x, y] = applyHeadTransform(x, y, 0.56, 0.86, 0.05);
      } else if (id === 'headgear_roses') {
        const rPivotX = part.meta.pivot[0] * W;
        const rPivotY = part.meta.pivot[1] * H;
        const ribbonTip = Math.pow(v, 1.5);
        // Hanging ribbon rotates cleanly CCW (-ParamHairBack1) under world gravity to hang straight down!
        [x, y] = rotate2D(x, y, rPivotX, rPivotY, -p.ParamHairBack1 * 0.42);
        x += (p.ParamHairBack2 - p.ParamHairBack1) * 14 * ribbonTip + fx.windX * 12 * ribbonTip;
        y += fx.windY * 8 * ribbonTip;
        [x, y] = applyHeadTransform(x, y, -0.18, 0.14, 0.05);
      } else if (id === 'ahoge') {
        const rootX = part.meta.pivot[0] * W;
        const rootY = part.meta.pivot[1] * H;
        const tipFlex = 1 - v;
        y = rootY + (y - rootY) * (1 + p.ParamCatEarBounce * 0.095 - hairBounceY * 0.12);
        x += (p.ParamAhoge * 14 + fx.windX * 10) * tipFlex * tipFlex;
        // Upright stalk: +ParamAhoge leans RIGHT (+X) = CLOCKWISE (+rad) above root!
        [x, y] = rotate2D(x, y, rootX, rootY, p.ParamAhoge * 0.42);
        [x, y] = applyHeadTransform(x, y, 0.72, 0.88, 0.04);
      } else if (id.includes('cheek') || id.includes('blush')) {
        if (cheekActive) {
          const [cdx, cdy] = evalCheekDelta(bx0, by0);
          x += cdx;
          y += cdy;
        }
        [x, y] = applyHeadTransform(x, y, 0.56, 0.48, 0.055);
      }

      dst[i] = x;
      dst[i + 1] = y;
    }

    return { opacity, ledGlow, cheekBlush, sparkleBoost, gloomShadow };
  }

  private drawPartMesh(
    part: LoadedPart,
    opacity: number,
    ledGlow: number,
    cheekBlush: number,
    sparkleBoost: number,
    gloomShadow: number,
    mode: 0 | 1 | 2 | 3 | 4,
    offsetX = 0,
    offsetY = 0
  ): void {
    const gl = this.gl;

    gl.bindBuffer(gl.ARRAY_BUFFER, part.vertexBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, part.deformedPositions);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, part.uvBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, part.texture);
    gl.uniform1i(this.uTex, 0);
    gl.uniform2f(this.uTexelSize, 1 / part.texWidth, 1 / part.texHeight);
    gl.uniform2f(this.uOffsetPx, offsetX, offsetY);
    gl.uniform1f(this.uOpacity, opacity);
    gl.uniform1f(this.uAlphaCutoff, 0.32);
    gl.uniform1f(this.uLedGlow, ledGlow);
    gl.uniform1f(this.uCheekBlush, cheekBlush);
    gl.uniform1f(this.uSparkleBoost, sparkleBoost);
    gl.uniform1f(this.uGloomShadow, gloomShadow);
    gl.uniform1i(this.uMode, mode);
    gl.uniform1i(this.uPartRole, part.role);

    if (mode === 1) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.wireIndexBuffer);
      gl.drawElements(gl.LINES, part.wireIndexCount, gl.UNSIGNED_SHORT, 0);
    } else {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.indexBuffer);
      gl.drawElements(gl.TRIANGLES, part.indexCount, gl.UNSIGNED_SHORT, 0);
    }
  }

  public render(params: ParamValues, options: RenderOptions, fxInput?: Partial<RenderFXContext>): void {
    const gl = this.gl;
    const manifest = this.manifest;
    if (!manifest || this.parts.length === 0) return;

    const fx: RenderFXContext = fxInput ? { ...DEFAULT_FX_CTX, ...fxInput } : DEFAULT_FX_CTX;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const displayW = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const displayH = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== displayW || this.canvas.height !== displayH) {
      this.canvas.width = displayW;
      this.canvas.height = displayH;
    }

    const timeSec = performance.now() / 1000;
    const charIdx = charIdToIndex(fx.characterId);
    const fxLevel = options.fxQuality === 'ultra' ? 1.0 : options.fxQuality === 'balanced' ? 0.55 : 0.0;
    const isTransparentOrChroma =
      options.backgroundStyle === 'transparent' || options.backgroundStyle === 'chroma';
    const useMultiPass = fxLevel > 0.05;
    this.lastRenderOptions = { ...options };
    const { zoom: effZoom, panX: effPanX, panY: effPanY } = this.getEffectiveViewTransform(
      options,
      displayW,
      displayH
    );

    // Deform all Live2D meshes & update cached head/torso anchors
    const states = new Map<
      string,
      { opacity: number; ledGlow: number; cheekBlush: number; sparkleBoost: number; gloomShadow: number }
    >();
    for (const part of this.parts) {
      states.set(part.meta.id, this.deformPart(part, params, manifest, timeSec, fx));
    }

    // Update GPU Instanced Particle & FX Overlay system
    const headVx = (params.ParamAngleX - this.prevHeadAngleX) / Math.max(0.004, fx.dt);
    const headVz = (params.ParamAngleZ - this.prevHeadAngleZ) / Math.max(0.004, fx.dt);
    this.prevHeadAngleX = params.ParamAngleX;
    this.prevHeadAngleZ = params.ParamAngleZ;

    this.fxOverlay.update(fx.dt, {
      characterId: fx.characterId,
      quality: options.particlesEnabled ? options.fxQuality : 'classic',
      canvasWidth: manifest.canvasWidth,
      canvasHeight: manifest.canvasHeight,
      windX: fx.windX,
      windY: fx.windY,
      headVx,
      headVz,
      headX: this.liveHeadCenter[0],
      headY: this.liveHeadCenter[1],
      headRollRad: this.liveHeadRollRad,
      torsoX: this.liveTorsoCenter[0],
      torsoY: this.liveTorsoCenter[1],
      ultimateIntensity: fx.ultimateIntensity,
      audio: {
        active: fx.audio.active,
        level: fx.audio.rms,
        beatPulse: fx.audio.beatPulse,
        bands: fx.audio.bands,
      },
      comic: fx.comic,
      ambientEnabled: options.particlesEnabled && fxLevel > 0.05,
    });

    const axNorm = params.ParamAngleX / 30;
    const ayNorm = params.ParamAngleY / 30;
    const bangsPart = this.partMap.get('hair_bangs');
    const bands = fx.audio.bands;
    const eq0 = bands.length >= 4 ? bands[2] : fx.audio.bass;
    const eq1 = bands.length >= 12 ? bands[10] : fx.audio.mid;
    const eq2 = bands.length >= 22 ? bands[20] : fx.audio.high;
    const eq3 = fx.audio.rms;

    // ------------------------------------------------------------------
    // PRE-PASS: Soft Alpha-Channel Eye Sclera Mask FBO (R = Left Eye, G = Right Eye)
    // Rendered before Pass 0/2 so tiled GPUs avoid mid-pass FBO switches & irises
    // get buttery-smooth antialiased clipping instead of 1-bit stencil staircases!
    // ------------------------------------------------------------------
    const leftScleraPart = this.partMap.get('eye_L_sclera') ?? this.partMap.get('eye_white_l') ?? null;
    const rightScleraPart = this.partMap.get('eye_R_sclera') ?? this.partMap.get('eye_white_r') ?? null;
    const leftScleraState = leftScleraPart ? states.get(leftScleraPart.meta.id) : null;
    const rightScleraState = rightScleraPart ? states.get(rightScleraPart.meta.id) : null;
    const hasLeftEyeMask = Boolean(
      leftScleraPart && leftScleraPart.meta.visible && leftScleraState && leftScleraState.opacity > 0.01
    );
    const hasRightEyeMask = Boolean(
      rightScleraPart && rightScleraPart.meta.visible && rightScleraState && rightScleraState.opacity > 0.01
    );

    if (hasLeftEyeMask || hasRightEyeMask) {
      this.ensureEyeMaskFbo(displayW, displayH);
      // Unbind eyeMaskTex from TEXTURE1 before writing into it (avoid WebGL2 feedback loop)
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.eyeMaskFbo);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      gl.viewport(0, 0, displayW, displayH);
      gl.disable(gl.BLEND);
      gl.disable(gl.STENCIL_TEST);
      gl.colorMask(true, true, true, true);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      gl.useProgram(this.program);
      gl.uniform2f(this.uCanvasSize, manifest.canvasWidth, manifest.canvasHeight);
      gl.uniform2f(this.uViewportSize, displayW, displayH);
      gl.uniform1f(this.uZoom, effZoom);
      gl.uniform2f(this.uPan, effPanX, effPanY);
      gl.uniform1i(this.uUseSoftMask, 0);

      if (hasLeftEyeMask && leftScleraPart) {
        gl.colorMask(true, false, false, false);
        this.drawPartMesh(leftScleraPart, 1, 0, 0, 0, 0, 4);
      }
      if (hasRightEyeMask && rightScleraPart) {
        gl.colorMask(false, true, false, false);
        this.drawPartMesh(rightScleraPart, 1, 0, 0, 0, 0, 4);
      }
      gl.colorMask(true, true, true, true);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // ------------------------------------------------------------------
    // PASS 0: Screen clear + Animated Character Signature Stage Backdrop
    // ------------------------------------------------------------------
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, displayW, displayH);
    gl.clearStencil(0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    if (options.backgroundStyle === 'stage') {
      gl.disable(gl.BLEND);
      gl.useProgram(this.stageProgram);
      gl.bindVertexArray(this.emptyVao);
      gl.uniform1i(gl.getUniformLocation(this.stageProgram, 'u_charId'), charIdx);
      gl.uniform1f(gl.getUniformLocation(this.stageProgram, 'u_time'), timeSec);
      gl.uniform2f(gl.getUniformLocation(this.stageProgram, 'u_viewportSize'), displayW, displayH);
      gl.uniform2f(gl.getUniformLocation(this.stageProgram, 'u_parallax'), axNorm, ayNorm);
      gl.uniform3f(gl.getUniformLocation(this.stageProgram, 'u_lightPos'), fx.light.x, fx.light.y, fx.light.z);
      gl.uniform1f(gl.getUniformLocation(this.stageProgram, 'u_audioBass'), fx.audio.bass + fx.audio.beatPulse * 0.5);
      gl.uniform1f(gl.getUniformLocation(this.stageProgram, 'u_ultimate'), fx.ultimateIntensity);
      gl.uniform3f(gl.getUniformLocation(this.stageProgram, 'u_moodTint'), fx.moodTint[0], fx.moodTint[1], fx.moodTint[2]);
      gl.uniform1f(gl.getUniformLocation(this.stageProgram, 'u_hasStageTex'), this.hasStageTex ? 1.0 : 0.0);
      gl.uniform2f(
        gl.getUniformLocation(this.stageProgram, 'u_stageTexSize'),
        this.stageTexSize[0],
        this.stageTexSize[1]
      );
      if (this.stageTex) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.stageTex);
        gl.uniform1i(gl.getUniformLocation(this.stageProgram, 'u_stageTex'), 0);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    }

    // ------------------------------------------------------------------
    // PASS 1: Back GPU Particles + 32-Band Audio EQ Halo + Ultimate Sigil
    // ------------------------------------------------------------------
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (options.particlesEnabled || fx.audio.active || fx.ultimateIntensity > 0.01) {
      this.fxOverlay.renderBack(displayW, displayH, effZoom, effPanX, effPanY, isTransparentOrChroma);
    }

    // ------------------------------------------------------------------
    // PASS 2: Render Live2D Avatar (into MRT Scene FBO when FX active, else directly to screen)
    // ------------------------------------------------------------------
    if (useMultiPass) {
      this.ensureFramebuffers(displayW, displayH);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      gl.viewport(0, 0, displayW, displayH);
      gl.clearStencil(0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, displayW, displayH);
    }

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program);
    gl.uniform2f(this.uCanvasSize, manifest.canvasWidth, manifest.canvasHeight);
    gl.uniform2f(this.uViewportSize, displayW, displayH);
    gl.uniform1f(this.uZoom, effZoom);
    gl.uniform2f(this.uPan, effPanX, effPanY);
    gl.uniform1i(this.uCharId, charIdx);
    gl.uniform1f(this.uTime, timeSec);
    gl.uniform1f(this.uFxLevel, fxLevel);
    gl.uniform3f(this.uLightPos, fx.light.x, fx.light.y, fx.light.z);
    gl.uniform3f(this.uLightColor, fx.light.color[0], fx.light.color[1], fx.light.color[2]);
    gl.uniform3f(this.uRimColor, fx.light.rimColor[0], fx.light.rimColor[1], fx.light.rimColor[2]);
    gl.uniform1f(this.uLightIntensity, fx.light.intensity);
    gl.uniform1f(this.uRimIntensity, fx.light.rimIntensity);
    gl.uniform2f(this.uHeadAngle, axNorm, ayNorm);
    gl.uniform1f(this.uUltimate, fx.ultimateIntensity);
    gl.uniform1f(this.uAudioBeat, fx.audio.beatPulse);
    gl.uniform4f(this.uEqBands, eq0, eq1, eq2, eq3);
    gl.uniform1i(this.uUseSoftMask, 0);
    gl.uniform2f(this.uEyeMaskChannel, 0, 0);
    gl.uniform2f(this.uRtSize, displayW, displayH);
    if (this.eyeMaskTex) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.eyeMaskTex);
      gl.uniform1i(this.uEyeMaskTex, 1);
      gl.activeTexture(gl.TEXTURE0);
    }

    for (const part of this.parts) {
      if (!part.meta.visible) continue;
      const st = states.get(part.meta.id)!;
      if (st.opacity <= 0.004) continue;

      if (part.meta.clipBy) {
        const isLeftEyeMask =
          part.meta.clipBy === 'eye_L_sclera' || part.meta.clipBy === 'eye_white_l';
        const isRightEyeMask =
          part.meta.clipBy === 'eye_R_sclera' || part.meta.clipBy === 'eye_white_r';

        if ((isLeftEyeMask && hasLeftEyeMask && this.eyeMaskTex) || (isRightEyeMask && hasRightEyeMask && this.eyeMaskTex)) {
          gl.disable(gl.STENCIL_TEST);
          gl.uniform1i(this.uUseSoftMask, 1);
          gl.uniform2f(this.uEyeMaskChannel, isLeftEyeMask ? 1 : 0, isRightEyeMask ? 1 : 0);
          this.drawPartMesh(part, st.opacity, st.ledGlow, st.cheekBlush, st.sparkleBoost, st.gloomShadow, 0);
          gl.uniform1i(this.uUseSoftMask, 0);
        } else {
          const maskPart = this.partMap.get(part.meta.clipBy);
          const maskState = maskPart ? states.get(maskPart.meta.id) : null;
          if (maskPart && maskPart.meta.visible && maskState && maskState.opacity > 0.01) {
            gl.enable(gl.STENCIL_TEST);
            gl.clear(gl.STENCIL_BUFFER_BIT);
            gl.colorMask(false, false, false, false);
            gl.stencilFunc(gl.ALWAYS, 1, 0xff);
            gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
            this.drawPartMesh(maskPart, 1, 0, 0, 0, 0, 2);

            gl.colorMask(true, true, true, true);
            gl.stencilFunc(gl.EQUAL, 1, 0xff);
            gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
            this.drawPartMesh(part, st.opacity, st.ledGlow, st.cheekBlush, st.sparkleBoost, st.gloomShadow, 0);
            gl.disable(gl.STENCIL_TEST);
          }
        }
      } else {
        this.drawPartMesh(part, st.opacity, st.ledGlow, st.cheekBlush, st.sparkleBoost, st.gloomShadow, 0);
      }

      // Anime Pass 1: Dynamic Forehead Cast Shadow from Bangs (angled live by Light Orb + Head Yaw!)
      if (part.meta.id === 'face_base' && bangsPart && bangsPart.meta.visible) {
        gl.enable(gl.STENCIL_TEST);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.colorMask(false, false, false, false);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        this.drawPartMesh(part, 1, 0, 0, 0, 0, 2);

        gl.colorMask(true, true, true, true);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
        const shOffX = -axNorm * 4.5 - fx.light.x * 7.5 * fxLevel;
        const shOffY = 10.5 + Math.max(-3, Math.min(7, fx.light.y * 5.0 * fxLevel));
        this.drawPartMesh(bangsPart, 0.2 * bangsPart.meta.opacity, 0, 0, 0, 0, 3, shOffX, shOffY);
        gl.disable(gl.STENCIL_TEST);
      }

      // Anime Pass 2: Translucent "透眉 & 透眼" Over-Bangs Pass
      if (part.meta.id === 'hair_bangs') {
        gl.enable(gl.STENCIL_TEST);
        gl.clear(gl.STENCIL_BUFFER_BIT);
        gl.colorMask(false, false, false, false);
        gl.stencilFunc(gl.ALWAYS, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        this.drawPartMesh(part, 1, 0, 0, 0, 0, 2);

        gl.colorMask(true, true, true, true);
        gl.stencilFunc(gl.EQUAL, 1, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);

        const lashThroughIds = [
          'eye_R_lashes_upper',
          'eye_L_lashes_upper',
          'eye_R_crease',
          'eye_L_crease',
          'eye_R_closed',
          'eye_L_closed',
        ];
        for (const tid of lashThroughIds) {
          const tp = this.partMap.get(tid);
          const tst = tp ? states.get(tid) : null;
          if (tp && tp.meta.visible && tst && tst.opacity > 0.02) {
            this.drawPartMesh(tp, tst.opacity * 0.28, 0, 0, 0, 0, 0);
          }
        }
        for (const bid of ['brow_R', 'brow_L']) {
          const bp = this.partMap.get(bid);
          const bst = bp ? states.get(bid) : null;
          if (bp && bp.meta.visible && bst && bst.opacity > 0.02) {
            this.drawPartMesh(bp, bst.opacity * 0.68, 0, 0, 0, 0, 0);
          }
        }
        gl.disable(gl.STENCIL_TEST);
      }
    }

    if (options.showMeshWireframe) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (const part of this.parts) {
        if (!part.meta.visible) continue;
        const st = states.get(part.meta.id)!;
        if (st.opacity <= 0.05) continue;
        this.drawPartMesh(part, 0.45, 0, 0, 0, 0, 1);
      }
    }

    // ------------------------------------------------------------------
    // PASS 3 & 4: Selective Emissive Bloom + Final Composite onto Screen
    // ------------------------------------------------------------------
    if (useMultiPass && this.sceneColorTex && this.sceneEmissiveTex && this.bloomFboA && this.bloomFboB && this.bloomTexA && this.bloomTexB) {
      const bw = Math.max(2, Math.floor(displayW / 4));
      const bh = Math.max(2, Math.floor(displayH / 4));
      gl.disable(gl.BLEND);
      gl.useProgram(this.blurProgram);
      gl.bindVertexArray(this.emptyVao);

      // Horizontal blur: sceneEmissiveTex -> bloomFboA
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboA);
      gl.viewport(0, 0, bw, bh);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.sceneEmissiveTex);
      gl.uniform1i(gl.getUniformLocation(this.blurProgram, 'u_tex'), 0);
      gl.uniform2f(gl.getUniformLocation(this.blurProgram, 'u_dir'), 2.2 / bw, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Vertical blur: bloomTexA -> bloomFboB
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomFboB);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomTexA);
      gl.uniform2f(gl.getUniformLocation(this.blurProgram, 'u_dir'), 0, 2.2 / bh);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Final Composite onto Default Framebuffer over Stage + Back Particles!
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, displayW, displayH);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      gl.useProgram(this.compositeProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.sceneColorTex);
      gl.uniform1i(gl.getUniformLocation(this.compositeProgram, 'u_sceneTex'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomTexB);
      gl.uniform1i(gl.getUniformLocation(this.compositeProgram, 'u_bloomTex'), 1);

      gl.uniform2f(gl.getUniformLocation(this.compositeProgram, 'u_texelSize'), 1 / displayW, 1 / displayH);
      gl.uniform1i(gl.getUniformLocation(this.compositeProgram, 'u_charId'), charIdx);
      gl.uniform1f(gl.getUniformLocation(this.compositeProgram, 'u_time'), timeSec);
      gl.uniform1f(gl.getUniformLocation(this.compositeProgram, 'u_fxLevel'), fxLevel);
      gl.uniform1f(
        gl.getUniformLocation(this.compositeProgram, 'u_bloomStrength'),
        (0.46 + fx.bloomBoost * 0.26 + fx.ultimateIntensity * 0.24) * fxLevel
      );
      gl.uniform1f(
        gl.getUniformLocation(this.compositeProgram, 'u_glitchAmt'),
        fx.glitchPulse + (charIdx === 2 ? fx.audio.beatPulse * 0.35 : 0)
      );
      gl.uniform1f(gl.getUniformLocation(this.compositeProgram, 'u_ultimate'), fx.ultimateIntensity);
      gl.uniform1f(gl.getUniformLocation(this.compositeProgram, 'u_audioBeat'), fx.audio.beatPulse);
      gl.uniform3f(gl.getUniformLocation(this.compositeProgram, 'u_rimColor'), fx.light.rimColor[0], fx.light.rimColor[1], fx.light.rimColor[2]);
      gl.uniform3f(gl.getUniformLocation(this.compositeProgram, 'u_moodTint'), fx.moodTint[0], fx.moodTint[1], fx.moodTint[2]);
      gl.uniform1f(gl.getUniformLocation(this.compositeProgram, 'u_transparentOrChroma'), isTransparentOrChroma ? 1.0 : 0.0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    }

    // ------------------------------------------------------------------
    // PASS 5: Front GPU Particles + Punk Lightning + SDF Anime Comic Overlays
    // ------------------------------------------------------------------
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (options.particlesEnabled || fx.ultimateIntensity > 0.01 || fx.comic.angerVein > 0.02 || fx.comic.sweatdrop > 0.02 || fx.comic.shockLines > 0.02) {
      this.fxOverlay.renderFront(displayW, displayH, effZoom, effPanX, effPanY, isTransparentOrChroma);
    }
  }

  public captureSnapshot(): string {
    return this.canvas.toDataURL('image/png');
  }

  public dispose(): void {
    this.disposed = true;
    const gl = this.gl;
    for (const p of this.parts) {
      gl.deleteTexture(p.texture);
      gl.deleteBuffer(p.vertexBuffer);
      gl.deleteBuffer(p.uvBuffer);
      gl.deleteBuffer(p.indexBuffer);
      gl.deleteBuffer(p.wireIndexBuffer);
    }
    this.disposeFramebuffers();
    this.disposeEyeMaskFbo();
    if (this.stageTex) gl.deleteTexture(this.stageTex);
    gl.deleteVertexArray(this.emptyVao);
    gl.deleteProgram(this.program);
    gl.deleteProgram(this.stageProgram);
    gl.deleteProgram(this.blurProgram);
    gl.deleteProgram(this.compositeProgram);
    this.fxOverlay.dispose();
  }
}
