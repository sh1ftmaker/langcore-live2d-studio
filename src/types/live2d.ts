export type ParamId =
  | 'ParamAngleX'
  | 'ParamAngleY'
  | 'ParamAngleZ'
  | 'ParamEyeLOpen'
  | 'ParamEyeROpen'
  | 'ParamEyeLSmile'
  | 'ParamEyeRSmile'
  | 'ParamEyeBallX'
  | 'ParamEyeBallY'
  | 'ParamEyeStarry'
  | 'ParamBrowLY'
  | 'ParamBrowRY'
  | 'ParamBrowLAngle'
  | 'ParamBrowRAngle'
  | 'ParamBrowLForm'
  | 'ParamBrowRForm'
  | 'ParamMouthOpenY'
  | 'ParamMouthForm'
  | 'ParamMouthFunnel'
  | 'ParamMouthPucker'
  | 'ParamMouthShrug'
  | 'ParamMouthPress'
  | 'ParamMouthSmileAsym'
  | 'ParamMouthX'
  | 'ParamCheekPuff'
  | 'ParamCheek'
  | 'ParamBodyAngleX'
  | 'ParamBodyAngleY'
  | 'ParamBodyAngleZ'
  | 'ParamArmL'
  | 'ParamArmR'
  | 'ParamBreath'
  | 'ParamCatEarGlow'
  // Live2D Physics3 Multi-Stage Pendulum Outputs
  | 'ParamHairFront'
  | 'ParamHairSide1'
  | 'ParamHairSide2'
  | 'ParamHairSideL1'
  | 'ParamHairSideL2'
  | 'ParamHairSideR1'
  | 'ParamHairSideR2'
  | 'ParamHairBounceY'
  | 'ParamHairBack1'
  | 'ParamHairBack2'
  | 'ParamAhoge'
  | 'ParamCatEarBounce'
  | 'ParamEyeJellyX'
  | 'ParamEyeJellyY'
  | 'ParamLashWiggle'
  | 'ParamSkirtSway'
  | 'ParamRibbonSway'
  | 'ParamBustX'
  | 'ParamBustY'
  | 'ParamShoulderLift'
  | 'ParamHipSway';

export type ParamGroupId = 'head' | 'eyes' | 'brows' | 'mouth' | 'body' | 'physics';

export interface ParamDefinition {
  id: ParamId;
  label: string;
  labelZh: string;
  group: ParamGroupId;
  min: number;
  max: number;
  defaultValue: number;
  step: number;
  unit?: string;
  readOnlyPhysics?: boolean;
}

export type ParamValues = Record<ParamId, number>;

export interface PartRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StudioCharacter {
  id: 'knight' | 'goth' | 'punk' | 'langcore';
  name: string;
  studioTitle: string;
  rigUrl: string;
}

export const STUDIO_CHARACTERS: StudioCharacter[] = [
  { id: 'knight', name: 'Knight', studioTitle: 'Knight Studio', rigUrl: './models/knight/rig.json?v=20261209v7' },
  { id: 'goth', name: 'Goth', studioTitle: 'Goth Studio', rigUrl: './models/goth/rig.json?v=20261209v7' },
  { id: 'punk', name: 'Punk', studioTitle: 'Punk Studio', rigUrl: './models/punk/rig.json?v=20261209v7' },
  { id: 'langcore', name: '语核酱', studioTitle: '语核酱 Studio', rigUrl: './model/rig.json' },
];

export interface Live2DPartMeta {
  id: string;
  name: string;
  nameZh: string;
  group: 'hair' | 'head' | 'face' | 'accessory' | 'body';
  src: string;
  zIndex: number;
  pivot: [number, number];
  bounds: PartRect;
  meshCols: number;
  meshRows: number;
  visible: boolean;
  opacity: number;
  clipBy?: string;
}

export interface RigManifest {
  modelName: string;
  version: string;
  canvasWidth: number;
  canvasHeight: number;
  headPivot: [number, number];
  neckPivot: [number, number];
  eyeLCenter: [number, number];
  eyeRCenter: [number, number];
  mouthCenter: [number, number];
  parts: Live2DPartMeta[];
}

export interface ExpressionPreset {
  id: string;
  name: string;
  nameZh: string;
  accent: string;
  description: string;
  params: Partial<ParamValues>;
}

export interface VowelPreset {
  id: 'A' | 'I' | 'U' | 'E' | 'O' | 'REST';
  label: string;
  kana: string;
  params: Partial<ParamValues>;
}

export interface PhysicsConfig {
  enabled: boolean;
  hairStiffness: number;
  hairDamping: number;
  eyeJellyIntensity: number;
  clothIntensity: number;
  earBounce: number;
  bustIntensity: number;
  windStrength: number;
  gravityStrength: number;
  breathEnabled: boolean;
  breathSpeed: number;
  breathAmp: number;
  autoBlink: boolean;
  blinkInterval: number;
  ledPulse: boolean;
}

export type TrackingMode = 'manual' | 'cursor' | 'demo' | 'webcam' | 'gamepad' | 'bridge';
export type TrackerEngineId = 'hybrid6dof' | 'kalido3d' | 'arkit';
export type BlinkSyncMode = 'turn' | 'always' | 'off';
export type TrackingPresetId = 'balanced' | 'snappy_anime' | 'wide_vtuber' | 'cinematic';
export type ActionId = 'nod' | 'shake' | 'tilt' | 'hop' | 'shy' | 'away';

export interface FaceTrackingConfig {
  mode: TrackingMode;
  trackerEngine: TrackerEngineId;
  mirror: boolean;
  privacyMode: boolean;
  smoothing: number;
  headSensitivity: number;
  eyeSensitivity: number;
  mouthSensitivity: number;
  showLandmarks: boolean;
  audioLipSync: boolean;
  blinkSync: BlinkSyncMode;
  trackingPreset: TrackingPresetId;
  talkMotion: boolean;
  talkBounce: boolean;
  livelyIdle: boolean;
  adaptiveFps: boolean;
  cheekPinchEnabled: boolean;
  bridgeUrl: string;
}

export interface TrackingTelemetry {
  active: boolean;
  fps: number;
  faceDetected: boolean;
  confidence: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  jawOpen: number;
  eyeBlinkL: number;
  eyeBlinkR: number;
  leanZ?: number;
  posX?: number;
  posY?: number;
  isDark?: boolean;
  vowelCue?: number;
  talkActive?: boolean;
  activeSource?: 'webcam' | 'gamepad' | 'vmc' | 'ifacial' | 'sim' | 'idle';
  bridgeConnected?: boolean;
  bridgePackets?: number;
  gamepadName?: string;
  error?: string;
}

export interface CheekDeformState {
  active: boolean;
  side: 'L' | 'R' | null;
  center: [number, number];
  radius: [number, number];
  offset: [number, number];
  press: number;
  pressAt: [number, number];
  dentRadius: number;
}

export interface TouchReactionEvent {
  expression: string | null;
  stage: 'none' | 'tap' | 'poke' | 'many' | 'hold';
  pressCount: number;
  held: boolean;
}

export interface FaceTelemetryExtended extends TrackingTelemetry {
  leanZ: number;
  eyeSpan?: number;
}

export interface LightRigState {
  x: number;
  y: number;
  z: number;
  intensity: number;
  rimIntensity: number;
  color: [number, number, number];
  rimColor: [number, number, number];
  autoOrbit: boolean;
  preset: 'studio' | 'sunset' | 'cyber' | 'bloodmoon' | 'cursor';
}

export interface AudioReactiveFrame {
  active: boolean;
  rms: number;
  bass: number;
  mid: number;
  high: number;
  beatPulse: number;
  bands: Float32Array;
}

export interface PokeImpulse {
  partId: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  strength: number;
}

export interface RenderOptions {
  showMeshWireframe: boolean;
  showPivots: boolean;
  showBounds: boolean;
  backgroundStyle: 'stage' | 'studio' | 'transparent' | 'dark' | 'chroma';
  fxQuality: 'ultra' | 'balanced' | 'classic';
  lightOrbVisible: boolean;
  particlesEnabled: boolean;
  zoom: number;
  panX: number;
  panY: number;
}

export const PARAM_DEFINITIONS: ParamDefinition[] = [
  // Head (Expanded Wide-Range 6-DoF Limits)
  { id: 'ParamAngleX', label: 'Angle X', labelZh: '左右转 (X)', group: 'head', min: -48, max: 48, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamAngleY', label: 'Angle Y', labelZh: '上下抬 (Y)', group: 'head', min: -42, max: 42, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamAngleZ', label: 'Angle Z', labelZh: '倾斜 (Z)', group: 'head', min: -45, max: 45, defaultValue: 0, step: 0.5, unit: '°' },

  // Eyes
  { id: 'ParamEyeLOpen', label: 'Left Eye Open', labelZh: '左眼开合', group: 'eyes', min: 0, max: 1.25, defaultValue: 1, step: 0.01 },
  { id: 'ParamEyeROpen', label: 'Right Eye Open', labelZh: '右眼开合', group: 'eyes', min: 0, max: 1.25, defaultValue: 1, step: 0.01 },
  { id: 'ParamEyeLSmile', label: 'Left Eye Smile', labelZh: '左眼微笑', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeRSmile', label: 'Right Eye Smile', labelZh: '右眼微笑', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeBallX', label: 'Gaze X', labelZh: '视线水平', group: 'eyes', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeBallY', label: 'Gaze Y', labelZh: '视线垂直', group: 'eyes', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeStarry', label: 'Starry Eyes', labelZh: '星星眼', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },

  // Brows
  { id: 'ParamBrowLY', label: 'Left Brow Y', labelZh: '左眉高低', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowRY', label: 'Right Brow Y', labelZh: '右眉高低', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowLAngle', label: 'Left Brow Angle', labelZh: '左眉倾角', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowRAngle', label: 'Right Brow Angle', labelZh: '右眉倾角', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowLForm', label: 'Left Brow Arch', labelZh: '左眉弯曲', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowRForm', label: 'Right Brow Arch', labelZh: '右眉弯曲', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },

  // Mouth (VBridger Expressive Speech)
  { id: 'ParamMouthOpenY', label: 'Mouth Open', labelZh: '张口幅度', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthForm', label: 'Mouth Form', labelZh: '嘴角弧度', group: 'mouth', min: -1, max: 1, defaultValue: 0.18, step: 0.01 },
  { id: 'ParamMouthFunnel', label: 'Mouth Funnel', labelZh: '圆唇 (O)', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthPucker', label: 'Mouth Pucker', labelZh: '嘟嘴 (U)', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthShrug', label: 'Lip Shrug / Teeth', labelZh: '上唇抬起', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthPress', label: 'Lip Press (M/B/P)', labelZh: '抿唇闭合', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthSmileAsym', label: 'Corner Asym', labelZh: '单侧嘴角', group: 'mouth', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthX', label: 'Mouth X', labelZh: '嘴角偏移', group: 'mouth', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamCheekPuff', label: 'Cheek Puff', labelZh: '鼓腮', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamCheek', label: 'Cheek Blush', labelZh: '脸颊红晕', group: 'mouth', min: 0, max: 1, defaultValue: 0.22, step: 0.01 },

  // Body & FX (Expanded Expressive Torso Range)
  { id: 'ParamBodyAngleX', label: 'Body X', labelZh: '身体左右转', group: 'body', min: -28, max: 28, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamBodyAngleY', label: 'Body Y', labelZh: '身体前后仰', group: 'body', min: -20, max: 20, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamBodyAngleZ', label: 'Body Z', labelZh: '身体倾斜', group: 'body', min: -24, max: 24, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamArmL', label: 'Left Arm', labelZh: '左臂摆动', group: 'body', min: -1, max: 1, defaultValue: 0, step: 0.02 },
  { id: 'ParamArmR', label: 'Right Arm', labelZh: '右臂摆动', group: 'body', min: -1, max: 1, defaultValue: 0, step: 0.02 },
  { id: 'ParamBreath', label: 'Breath', labelZh: '呼吸', group: 'body', min: 0, max: 1, defaultValue: 0.5, step: 0.01 },
  { id: 'ParamCatEarGlow', label: 'Cat Ear LED', labelZh: '猫耳灯效', group: 'body', min: 0, max: 1.5, defaultValue: 0.9, step: 0.01 },

  // Physics Outputs
  { id: 'ParamHairFront', label: 'Bangs', labelZh: '前刘海', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSide1', label: 'Side Hair Mid', labelZh: '侧发中段', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSide2', label: 'Side Hair Tip', labelZh: '侧发发梢', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSideL1', label: 'Side Hair L Mid', labelZh: '左侧发中段', group: 'physics', min: -1.25, max: 1.25, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSideL2', label: 'Side Hair L Tip', labelZh: '左侧发发梢', group: 'physics', min: -1.25, max: 1.25, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSideR1', label: 'Side Hair R Mid', labelZh: '右侧发中段', group: 'physics', min: -1.25, max: 1.25, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSideR2', label: 'Side Hair R Tip', labelZh: '右侧发发梢', group: 'physics', min: -1.25, max: 1.25, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairBounceY', label: 'Hair Bounce Y', labelZh: '发丝纵弹', group: 'physics', min: -1.25, max: 1.25, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairBack1', label: 'Back Hair Mid', labelZh: '后发中段', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairBack2', label: 'Back Hair Tip', labelZh: '后发发尾', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamAhoge', label: 'Ahoge', labelZh: '呆毛', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamCatEarBounce', label: 'Cat Ear', labelZh: '猫耳弹性', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamEyeJellyX', label: 'Eye Jelly X', labelZh: '眼部高光 X', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamEyeJellyY', label: 'Eye Jelly Y', labelZh: '眼部高光 Y', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamLashWiggle', label: 'Lash Wiggle', labelZh: '睫毛微颤', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamSkirtSway', label: 'Skirt', labelZh: '裙摆', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamRibbonSway', label: 'Ribbon', labelZh: '飘带与腰包', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamBustX', label: 'Bust Sway X', labelZh: '胸部水平', group: 'physics', min: -1.25, max: 1.25, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamBustY', label: 'Bust Bounce Y', labelZh: '胸部弹性', group: 'physics', min: -1.25, max: 1.25, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamShoulderLift', label: 'Shoulder Lift', labelZh: '肩部起伏', group: 'physics', min: -1.25, max: 1.25, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHipSway', label: 'Hip Sway', labelZh: '胯部律动', group: 'physics', min: -1.25, max: 1.25, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
];

export function createDefaultParams(): ParamValues {
  const out = {} as ParamValues;
  for (const def of PARAM_DEFINITIONS) {
    out[def.id] = def.defaultValue;
  }
  return out;
}

export const VOWEL_PRESETS: VowelPreset[] = [
  { id: 'REST', label: '闭', kana: '–', params: { ParamMouthOpenY: 0, ParamMouthForm: 0.18, ParamMouthFunnel: 0, ParamMouthPucker: 0, ParamMouthShrug: 0, ParamMouthPress: 0, ParamMouthSmileAsym: 0, ParamMouthX: 0 } },
  { id: 'A', label: 'A', kana: 'あ', params: { ParamMouthOpenY: 0.94, ParamMouthForm: 0.32, ParamMouthFunnel: 0.14, ParamMouthPucker: 0, ParamMouthShrug: 0.15, ParamMouthPress: 0, ParamMouthSmileAsym: 0, ParamMouthX: 0 } },
  { id: 'I', label: 'I', kana: 'い', params: { ParamMouthOpenY: 0.34, ParamMouthForm: 1.0, ParamMouthFunnel: 0, ParamMouthPucker: 0, ParamMouthShrug: 0.62, ParamMouthPress: 0, ParamMouthSmileAsym: 0, ParamMouthX: 0 } },
  { id: 'U', label: 'U', kana: 'う', params: { ParamMouthOpenY: 0.38, ParamMouthForm: -0.45, ParamMouthFunnel: 0.45, ParamMouthPucker: 0.95, ParamMouthShrug: 0.18, ParamMouthPress: 0, ParamMouthSmileAsym: 0, ParamMouthX: 0 } },
  { id: 'E', label: 'E', kana: 'え', params: { ParamMouthOpenY: 0.56, ParamMouthForm: 0.62, ParamMouthFunnel: 0.06, ParamMouthPucker: 0, ParamMouthShrug: 0.34, ParamMouthPress: 0, ParamMouthSmileAsym: 0, ParamMouthX: 0 } },
  { id: 'O', label: 'O', kana: 'お', params: { ParamMouthOpenY: 0.84, ParamMouthForm: -0.32, ParamMouthFunnel: 0.96, ParamMouthPucker: 0.42, ParamMouthShrug: 0.08, ParamMouthPress: 0, ParamMouthSmileAsym: 0, ParamMouthX: 0 } },
];

export const EXPRESSION_PRESETS: ExpressionPreset[] = [
  {
    id: 'default',
    name: 'Neutral',
    nameZh: '默认',
    accent: '#2E66E5',
    description: '标准 Live2D 中性待机表情',
    params: {
      ParamEyeLOpen: 1,
      ParamEyeROpen: 1,
      ParamEyeLSmile: 0,
      ParamEyeRSmile: 0,
      ParamEyeStarry: 0,
      ParamBrowLY: 0,
      ParamBrowRY: 0,
      ParamBrowLAngle: 0,
      ParamBrowRAngle: 0,
      ParamBrowLForm: 0,
      ParamBrowRForm: 0,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.18,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthShrug: 0,
      ParamMouthPress: 0,
      ParamMouthSmileAsym: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.22,
      ParamCatEarGlow: 0.9,
    },
  },
  {
    id: 'happy',
    name: 'Happy',
    nameZh: '开心',
    accent: '#3BA0F2',
    description: '元气开口笑 · 设定集 HAPPY',
    params: {
      ParamEyeLOpen: 0.94,
      ParamEyeROpen: 0.94,
      ParamEyeLSmile: 0.72,
      ParamEyeRSmile: 0.72,
      ParamEyeStarry: 0.35,
      ParamBrowLY: 0.45,
      ParamBrowRY: 0.45,
      ParamBrowLAngle: 0.22,
      ParamBrowRAngle: 0.22,
      ParamBrowLForm: 0.35,
      ParamBrowRForm: 0.35,
      ParamMouthOpenY: 0.86,
      ParamMouthForm: 1.0,
      ParamMouthFunnel: 0.1,
      ParamMouthPucker: 0,
      ParamMouthShrug: 0.32,
      ParamMouthPress: 0,
      ParamMouthSmileAsym: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.85,
      ParamCatEarGlow: 1.38,
    },
  },
  {
    id: 'focused',
    name: 'Focused',
    nameZh: '专注',
    accent: '#1D2C59',
    description: '冷静思索 · 设定集 FOCUSED',
    params: {
      ParamEyeLOpen: 0.82,
      ParamEyeROpen: 0.82,
      ParamEyeLSmile: 0,
      ParamEyeRSmile: 0,
      ParamEyeStarry: 0,
      ParamBrowLY: -0.35,
      ParamBrowRY: -0.35,
      ParamBrowLAngle: -0.45,
      ParamBrowRAngle: -0.45,
      ParamBrowLForm: -0.35,
      ParamBrowRForm: -0.35,
      ParamMouthOpenY: 0,
      ParamMouthForm: -0.48,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0.18,
      ParamMouthShrug: 0,
      ParamMouthPress: 0.42,
      ParamMouthSmileAsym: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.1,
      ParamCatEarGlow: 1.05,
    },
  },
  {
    id: 'amused',
    name: 'Amused',
    nameZh: '俏皮眨眼',
    accent: '#6EF24C',
    description: '单眼 Wink + 歪嘴俏皮笑 · AMUSED',
    params: {
      ParamEyeLOpen: 0.0,
      ParamEyeROpen: 1.02,
      ParamEyeLSmile: 1.0,
      ParamEyeRSmile: 0.4,
      ParamEyeStarry: 0.25,
      ParamBrowLY: 0.22,
      ParamBrowRY: 0.45,
      ParamBrowLAngle: 0.32,
      ParamBrowRAngle: 0.15,
      ParamBrowLForm: 0.25,
      ParamBrowRForm: 0.35,
      ParamMouthOpenY: 0.52,
      ParamMouthForm: 0.92,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthShrug: 0.24,
      ParamMouthPress: 0,
      ParamMouthSmileAsym: 0.48,
      ParamMouthX: 0.45,
      ParamCheekPuff: 0,
      ParamCheek: 0.72,
      ParamCatEarGlow: 1.28,
    },
  },
  {
    id: 'sleepy',
    name: 'Sleepy',
    nameZh: '困倦',
    accent: '#7E93BE',
    description: '轻闭双眼微张嘴 · SLEEPY',
    params: {
      ParamEyeLOpen: 0.0,
      ParamEyeROpen: 0.0,
      ParamEyeLSmile: 0.12,
      ParamEyeRSmile: 0.12,
      ParamEyeStarry: 0,
      ParamBrowLY: -0.28,
      ParamBrowRY: -0.28,
      ParamBrowLAngle: 0.45,
      ParamBrowRAngle: 0.45,
      ParamBrowLForm: -0.15,
      ParamBrowRForm: -0.15,
      ParamMouthOpenY: 0.24,
      ParamMouthForm: -0.22,
      ParamMouthFunnel: 0.55,
      ParamMouthPucker: 0.35,
      ParamMouthShrug: 0,
      ParamMouthPress: 0,
      ParamMouthSmileAsym: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.52,
      ParamCatEarGlow: 0.32,
    },
  },
  {
    id: 'shy',
    name: 'Pout / Shy',
    nameZh: '鼓腮害羞',
    accent: '#F472B6',
    description: '脸颊鼓起 + 泛红害羞嘟嘴',
    params: {
      ParamEyeLOpen: 0.92,
      ParamEyeROpen: 0.92,
      ParamEyeLSmile: 0.25,
      ParamEyeRSmile: 0.25,
      ParamEyeStarry: 0,
      ParamBrowLY: 0.2,
      ParamBrowRY: 0.2,
      ParamBrowLAngle: 0.55,
      ParamBrowRAngle: 0.55,
      ParamBrowLForm: 0.4,
      ParamBrowRForm: 0.4,
      ParamMouthOpenY: 0.18,
      ParamMouthForm: -0.5,
      ParamMouthFunnel: 0.4,
      ParamMouthPucker: 0.95,
      ParamMouthShrug: 0.28,
      ParamMouthPress: 0.2,
      ParamMouthSmileAsym: -0.15,
      ParamMouthX: -0.25,
      ParamCheekPuff: 0.92,
      ParamCheek: 1.0,
      ParamCatEarGlow: 0.72,
    },
  },
  {
    id: 'surprised',
    name: 'Starry / Wow',
    nameZh: '星芒惊喜',
    accent: '#5FD3F3',
    description: '语核四芒星亮眼 + 圆唇 O 型 + 猫耳高亮',
    params: {
      ParamEyeLOpen: 1.22,
      ParamEyeROpen: 1.22,
      ParamEyeLSmile: 0.15,
      ParamEyeRSmile: 0.15,
      ParamEyeStarry: 1.0,
      ParamBrowLY: 0.9,
      ParamBrowRY: 0.9,
      ParamBrowLAngle: 0.35,
      ParamBrowRAngle: 0.35,
      ParamBrowLForm: 0.65,
      ParamBrowRForm: 0.65,
      ParamMouthOpenY: 0.82,
      ParamMouthForm: -0.25,
      ParamMouthFunnel: 0.92,
      ParamMouthPucker: 0.45,
      ParamMouthShrug: 0.12,
      ParamMouthPress: 0,
      ParamMouthSmileAsym: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.58,
      ParamCatEarGlow: 1.5,
    },
  },
  {
    id: 'smug',
    name: 'Smug',
    nameZh: '得意坏笑',
    accent: '#A78BFA',
    description: '半眯眼 + 歪嘴自信笑',
    params: {
      ParamEyeLOpen: 0.72,
      ParamEyeROpen: 0.66,
      ParamEyeLSmile: 0.45,
      ParamEyeRSmile: 0.45,
      ParamEyeStarry: 0,
      ParamBrowLY: 0.32,
      ParamBrowRY: -0.22,
      ParamBrowLAngle: -0.35,
      ParamBrowRAngle: -0.15,
      ParamBrowLForm: 0.25,
      ParamBrowRForm: -0.25,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.85,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthShrug: 0.18,
      ParamMouthPress: 0.15,
      ParamMouthSmileAsym: 0.82,
      ParamMouthX: 0.72,
      ParamCheekPuff: 0,
      ParamCheek: 0.32,
      ParamCatEarGlow: 1.2,
    },
  },
];
