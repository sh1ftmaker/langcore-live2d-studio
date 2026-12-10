import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import type {
  AudioReactiveFrame,
  FaceTrackingConfig,
  ParamId,
  ParamValues,
  TrackingTelemetry,
} from '../types/live2d';
import { OneEuroFilter } from './bezierWarp';

interface CalibrationOffsets {
  yaw: number;
  pitch: number;
  roll: number;
  mouthOpen: number;
  lipGap: number;
  lipWidth: number;
  lipCornerLift: number;
  mouthForm: number;
  eyeSpan: number;
  faceCx: number;
  faceCy: number;
}

export interface AudioLipSyncFrame {
  active: boolean;
  open: number;
  form: number;
  funnel: number;
  pucker: number;
  shrug: number;
  press: number;
}

const WASM_LOCAL = './mediapipe/wasm';
const MODEL_LOCAL = './mediapipe/face_landmarker.task';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function matrixToEulerDeg(m: Float32Array | number[]): { yaw: number; pitch: number; roll: number } {
  const r00 = m[0];
  const r01 = m[1];
  const r02 = m[2];
  const r10 = m[4];
  const r11 = m[5];
  const r12 = m[6];
  const r20 = m[8];
  const r21 = m[9];
  const r22 = m[10];

  const sy = Math.sqrt(r00 * r00 + r10 * r10);
  const singular = sy < 1e-6;
  let pitch: number;
  let yaw: number;
  let roll: number;

  if (!singular) {
    pitch = Math.atan2(r21, r22);
    yaw = Math.atan2(-r20, sy);
    roll = Math.atan2(r10, r00);
  } else {
    pitch = Math.atan2(-r12, r11);
    yaw = Math.atan2(-r20, sy);
    roll = 0;
  }

  const rad2deg = 180 / Math.PI;
  return { yaw: yaw * rad2deg, pitch: pitch * rad2deg, roll: roll * rad2deg };
}

/**
 * Kalidokit-style 3D Orthogonal Skull-Frame Pose Solver directly from MediaPipe's 478 3D landmarks.
 * Uses rigid upper-face landmarks (temples 234/454, forehead 10, sub-nose 2) so opening the jaw
 * NEVER introduces fake downward pitch wobble, and tracks smoothly well past ±45°!
 */
function solveSkullPoseFromLandmarks(
  lm: Array<{ x: number; y: number; z: number }>,
  aspect: number
): { yaw: number; pitch: number; roll: number; faceCx: number; faceCy: number } | null {
  const lt = lm[234];
  const rt = lm[454];
  const fh = lm[10];
  const nb = lm[2];
  if (!lt || !rt || !fh || !nb) return null;

  const invAsp = 1 / Math.max(0.5, aspect);
  // Isotropic 3D vectors (+X right, +Y down, -Z toward camera)
  const rx = rt.x - lt.x;
  const ry = (rt.y - lt.y) * invAsp;
  const rz = rt.z - lt.z;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  const ux = rx / rLen;
  const uy = ry / rLen;
  const uz = rz / rLen;

  const dx = nb.x - fh.x;
  const dy = (nb.y - fh.y) * invAsp;
  const dz = nb.z - fh.z;
  const dLen = Math.hypot(dx, dy, dz) || 1;
  const vx = dx / dLen;
  const vy = dy / dLen;
  const vz = dz / dLen;

  // Forward face normal pointing TOWARD camera (-Z): cross(yDown, xRight)
  let fx = vy * uz - vz * uy;
  let fy = vz * ux - vx * uz;
  let fz = vx * uy - vy * ux;
  const fLen = Math.hypot(fx, fy, fz) || 1;
  fx /= fLen;
  fy /= fLen;
  fz /= fLen;

  const rad2deg = 180 / Math.PI;
  const forwardZ = Math.max(0.15, -fz);
  // Exact sign alignment with matrixToEulerDeg:
  // - yaw: turning toward video-right (fx > 0) -> negative rawYaw (matches atan2(-m[8], sy))
  // - pitch: looking down (fy > 0) -> negative pitchDeg (avatar looks down)
  // - roll: tilting CW in video (uy > 0) -> positive rawRoll
  const yaw = -Math.atan2(fx, forwardZ) * rad2deg;
  const pitch = -Math.atan2(fy, forwardZ) * rad2deg;
  const roll = Math.atan2(uy, ux) * rad2deg;

  return {
    yaw,
    pitch,
    roll,
    faceCx: (lt.x + rt.x) * 0.5,
    faceCy: (fh.y + nb.y) * 0.5,
  };
}

/**
 * Commercial Multi-Engine 6-DoF Face & VBridger Lip Tracker
 * Supports 3 live-switchable tracking solvers:
 *  - 'hybrid6dof': Kalidokit 3D Skull Basis + MediaPipe Matrix fusion + 6-DoF (X/Y/Z) body sway
 *  - 'kalido3d':   Pure 3D Landmark Geometry (extra wide anime range & direct iris/lip kinematics)
 *  - 'arkit':      Classic MediaPipe Transformation Matrix + ARKit 52 blendshapes
 */
export class WebcamFaceTracker {
  private landmarker: FaceLandmarker | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private lastVideoTime = -1;
  private lastStepMs = performance.now();
  private frameCounter = 0;
  private fpsTimestamp = performance.now();
  private currentFps = 0;

  private calibration: CalibrationOffsets = {
    yaw: 0,
    pitch: 0,
    roll: 0,
    mouthOpen: 0,
    lipGap: 0.018,
    lipWidth: 0.54,
    lipCornerLift: 0,
    mouthForm: 0,
    eyeSpan: 0.16,
    faceCx: 0.5,
    faceCy: 0.5,
  };
  private autoCalibFrames = 0;
  private lastRawPose: CalibrationOffsets = { ...this.calibration };
  private filters = new Map<ParamId, OneEuroFilter>();
  private leanZFilter = new OneEuroFilter(0.45, 0.04);
  private posXFilter = new OneEuroFilter(0.55, 0.05);
  private posYFilter = new OneEuroFilter(0.55, 0.05);
  private smoothedLeanZ = 0;
  private smoothedPosX = 0;
  private smoothedPosY = 0;
  private targetParams: Partial<ParamValues> = {};
  private presentedParams: Partial<ParamValues> = {};
  private lastPresentMs = performance.now();
  private latestLandmarks: Array<{ x: number; y: number; z: number }> = [];

  private advancePresented(now: number, smoothing: number): Partial<ParamValues> | null {
    const keys = Object.keys(this.targetParams) as ParamId[];
    if (!keys.length) return null;
    const dt = clamp((now - this.lastPresentMs) / 1000, 0.001, 0.05);
    this.lastPresentMs = now;
    const headRate = 12 + (1 - clamp(smoothing, 0, 1)) * 18;
    const fastRate = 18 + (1 - clamp(smoothing, 0, 1)) * 22;
    const aHead = 1 - Math.exp(-headRate * dt);
    const aFast = 1 - Math.exp(-fastRate * dt);
    for (const k of keys) {
      const tv = this.targetParams[k]!;
      const cur = this.presentedParams[k];
      if (cur === undefined) {
        this.presentedParams[k] = tv;
        continue;
      }
      if ((k === 'ParamEyeLOpen' || k === 'ParamEyeROpen') && tv < cur) {
        this.presentedParams[k] = tv;
        continue;
      }
      const isFast = k.includes('Mouth') || k.includes('Eye');
      this.presentedParams[k] = cur + (tv - cur) * (isFast ? aFast : aHead);
    }
    return this.presentedParams;
  }

  public async start(videoEl: HTMLVideoElement): Promise<void> {
    this.stop();
    this.video = videoEl;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('当前浏览器环境不支持摄像头访问（需要 HTTPS 或 localhost）');
    }

    // Request crisp 60 FPS webcam stream when supported by hardware
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        facingMode: 'user',
        frameRate: { ideal: 60 },
      },
      audio: false,
    });

    videoEl.srcObject = this.stream;
    await videoEl.play();

    if (!this.landmarker) {
      const fileset = await FilesetResolver.forVisionTasks(WASM_LOCAL);
      this.landmarker = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: MODEL_LOCAL,
          delegate: 'GPU',
        },
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
        runningMode: 'VIDEO',
        numFaces: 1,
      });
    }

    this.running = true;
    this.lastVideoTime = -1;
    this.lastStepMs = performance.now();
    this.lastPresentMs = performance.now();
    this.fpsTimestamp = performance.now();
    this.frameCounter = 0;
    this.filters.clear();
    this.leanZFilter.reset();
    this.posXFilter.reset();
    this.posYFilter.reset();
    this.smoothedLeanZ = 0;
    this.smoothedPosX = 0;
    this.smoothedPosY = 0;
    this.targetParams = {};
    this.presentedParams = {};
    this.autoCalibFrames = 0;
  }

  public stop(): void {
    this.running = false;
    this.latestLandmarks = [];
    this.filters.clear();
    this.leanZFilter.reset();
    this.smoothedLeanZ = 0;
    this.targetParams = {};
    this.presentedParams = {};
    this.autoCalibFrames = 0;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
  }

  public calibrateNeutral(): void {
    this.calibration = { ...this.lastRawPose };
    this.autoCalibFrames = 999;
  }

  public getLandmarks(): Array<{ x: number; y: number; z: number }> {
    return this.latestLandmarks;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public step(
    config: FaceTrackingConfig
  ): { params: Partial<ParamValues> | null; telemetry: TrackingTelemetry } {
    if (!this.running || !this.video || !this.landmarker || this.video.readyState < 2) {
      return {
        params: null,
        telemetry: {
          active: this.running,
          fps: this.currentFps,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
          leanZ: 0,
        },
      };
    }

    const now = performance.now();
    if (this.video.currentTime === this.lastVideoTime) {
      const bridged = this.advancePresented(now, config.smoothing);
      return {
        params: bridged,
        telemetry: {
          active: true,
          fps: this.currentFps,
          faceDetected: this.latestLandmarks.length > 0,
          confidence: this.latestLandmarks.length > 0 ? 0.96 : 0,
          headYaw: bridged?.ParamAngleX ?? 0,
          headPitch: bridged?.ParamAngleY ?? 0,
          headRoll: bridged?.ParamAngleZ ?? 0,
          jawOpen: bridged?.ParamMouthOpenY ?? 0,
          eyeBlinkL: 1 - (bridged?.ParamEyeLOpen ?? 1),
          eyeBlinkR: 1 - (bridged?.ParamEyeROpen ?? 1),
          leanZ: this.smoothedLeanZ,
          posX: this.smoothedPosX,
          posY: this.smoothedPosY,
        },
      };
    }

    const dt = Math.min(Math.max((now - this.lastStepMs) / 1000, 0.004), 0.1);
    this.lastStepMs = now;
    this.lastVideoTime = this.video.currentTime;
    this.frameCounter++;
    if (now - this.fpsTimestamp >= 1000) {
      this.currentFps = Math.round((this.frameCounter * 1000) / (now - this.fpsTimestamp));
      this.frameCounter = 0;
      this.fpsTimestamp = now;
    }

    const result = this.landmarker.detectForVideo(this.video, now);
    const hasFace = result.faceLandmarks && result.faceLandmarks.length > 0;

    if (!hasFace) {
      this.latestLandmarks = [];
      return {
        params: null,
        telemetry: {
          active: true,
          fps: this.currentFps,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
          leanZ: 0,
        },
      };
    }

    this.latestLandmarks = result.faceLandmarks[0];

    const bs: Record<string, number> = {};
    if (result.faceBlendshapes && result.faceBlendshapes[0]) {
      for (const cat of result.faceBlendshapes[0].categories) {
        bs[cat.categoryName] = cat.score;
      }
    }

    let matYaw = 0;
    let matPitch = 0;
    let matRoll = 0;
    if (result.facialTransformationMatrixes && result.facialTransformationMatrixes[0]) {
      const euler = matrixToEulerDeg(result.facialTransformationMatrixes[0].data);
      matYaw = euler.yaw;
      matPitch = euler.pitch;
      matRoll = euler.roll;
    }

    const lm = this.latestLandmarks;
    const vidAspect =
      this.video.videoWidth > 0 && this.video.videoHeight > 0
        ? this.video.videoWidth / this.video.videoHeight
        : 4 / 3;
    const skull = solveSkullPoseFromLandmarks(lm, vidAspect);

    // Select active Head Pose Engine ('hybrid6dof' | 'kalido3d' | 'arkit')
    const engine = config.trackerEngine ?? 'hybrid6dof';
    let rawYaw = matYaw;
    let rawPitch = matPitch;
    let rawRoll = matRoll;
    if (skull) {
      if (engine === 'kalido3d') {
        rawYaw = skull.yaw;
        rawPitch = skull.pitch;
        rawRoll = skull.roll;
      } else if (engine === 'hybrid6dof') {
        rawYaw = matYaw * 0.82 + skull.yaw * 0.18;
        rawPitch = matPitch * 0.82 + skull.pitch * 0.18;
        rawRoll = matRoll * 0.85 + skull.roll * 0.15;
      }
    }

    const rawJaw = bs.jawOpen ?? 0;

    // Direct 2D/3D MediaPipe lip landmark geometry (isotropic Y-aspect corrected!)
    const invAsp = 1 / Math.max(0.5, vidAspect);
    const lmDist = (a: number, b: number): number => {
      const pa = lm[a];
      const pb = lm[b];
      if (!pa || !pb) return 0;
      return Math.hypot(pa.x - pb.x, (pa.y - pb.y) * invAsp);
    };
    const eyeSpan = Math.max(0.03, lmDist(33, 263));
    const lipGapNorm = lmDist(13, 14) / eyeSpan; // Inner upper lip (13) to inner lower lip (14)
    const lipWidthNorm = lmDist(61, 291) / eyeSpan; // Left mouth corner (61) to right corner (291)
    const lipMidY = lm[13] && lm[14] ? (lm[13].y + lm[14].y) * 0.5 : 0.5;
    const cornerLiftL = lm[61] ? ((lipMidY - lm[61].y) * invAsp) / eyeSpan : 0;
    const cornerLiftR = lm[291] ? ((lipMidY - lm[291].y) * invAsp) / eyeSpan : 0;
    const lipCornerLiftAvg = (cornerLiftL + cornerLiftR) * 0.5;

    const faceCx = skull ? skull.faceCx : 0.5;
    const faceCy = skull ? skull.faceCy : 0.5;

    // Full VBridger ARKit 52 Mouth & Jaw Blendshape Suite
    const smileL = bs.mouthSmileLeft ?? 0;
    const smileR = bs.mouthSmileRight ?? 0;
    const frownL = bs.mouthFrownLeft ?? 0;
    const frownR = bs.mouthFrownRight ?? 0;
    const stretchL = bs.mouthStretchLeft ?? 0;
    const stretchR = bs.mouthStretchRight ?? 0;
    const dimpleL = bs.mouthDimpleLeft ?? 0;
    const dimpleR = bs.mouthDimpleRight ?? 0;
    const pressL = bs.mouthPressLeft ?? 0;
    const pressR = bs.mouthPressRight ?? 0;
    const upperUpL = bs.mouthUpperUpLeft ?? 0;
    const upperUpR = bs.mouthUpperUpRight ?? 0;
    const lowerDownL = bs.mouthLowerDownLeft ?? 0;
    const lowerDownR = bs.mouthLowerDownRight ?? 0;
    const mouthClose = bs.mouthClose ?? 0;
    const rollLower = bs.mouthRollLower ?? 0;
    const rollUpper = bs.mouthRollUpper ?? 0;
    const shrugUpper = bs.mouthShrugUpper ?? 0;
    const shrugLower = bs.mouthShrugLower ?? 0;

    const smileAvg = (smileL + smileR) * 0.5;
    const frownAvg = (frownL + frownR) * 0.5;
    const stretchAvg = (stretchL + stretchR) * 0.5;
    const dimpleAvg = (dimpleL + dimpleR) * 0.5;
    const pressAvg = (pressL + pressR) * 0.5;
    const upperUpAvg = (upperUpL + upperUpR) * 0.5;
    const lowerDownAvg = (lowerDownL + lowerDownR) * 0.5;

    const rawFormUnbiased = smileAvg * 1.45 + stretchAvg * 0.85 + dimpleAvg * 0.5 - frownAvg * 1.45;
    this.lastRawPose = {
      yaw: rawYaw,
      pitch: rawPitch,
      roll: rawRoll,
      mouthOpen: rawJaw,
      lipGap: lipGapNorm,
      lipWidth: lipWidthNorm,
      lipCornerLift: lipCornerLiftAvg,
      mouthForm: rawFormUnbiased,
      eyeSpan,
      faceCx,
      faceCy,
    };

    // Auto-calibrate resting neutral face & mouth geometry cleanly across first 10 frames!
    if (this.autoCalibFrames < 10) {
      const blend = this.autoCalibFrames === 0 ? 1.0 : 0.25;
      this.calibration.eyeSpan += (eyeSpan - this.calibration.eyeSpan) * blend;
      this.calibration.faceCx += (faceCx - this.calibration.faceCx) * blend;
      this.calibration.faceCy += (faceCy - this.calibration.faceCy) * blend;
      // Only settle resting lip baseline when jaw isn't wide open
      if (rawJaw < 0.14) {
        this.calibration.lipGap += (Math.min(0.05, lipGapNorm) - this.calibration.lipGap) * blend;
        this.calibration.lipWidth += (lipWidthNorm - this.calibration.lipWidth) * blend;
        this.calibration.lipCornerLift += (lipCornerLiftAvg - this.calibration.lipCornerLift) * blend;
        this.calibration.mouthForm += (rawFormUnbiased - this.calibration.mouthForm) * blend;
      }
      this.autoCalibFrames++;
    }

    const mirrorSign = config.mirror ? -1 : 1;
    const headSens = config.headSensitivity;
    const eyeSens = config.eyeSensitivity;
    const mouthSens = config.mouthSensitivity;

    // Wide unconstrained head joint limits (Yaw ±48°, Pitch ±42°, Roll ±45°)
    const rangeBoost = engine === 'kalido3d' ? 1.18 : engine === 'hybrid6dof' ? 1.08 : 1.0;
    const yawDeg = clamp((rawYaw - this.calibration.yaw) * 1.48 * rangeBoost * headSens * mirrorSign, -48, 48);
    // Fixed pitch sign: looking DOWN -> negative ParamAngleY (avatar looks down); looking UP -> positive ParamAngleY
    const pitchDeg = clamp((rawPitch - this.calibration.pitch) * 1.58 * rangeBoost * headSens, -42, 42);
    const rollDeg = clamp((rawRoll - this.calibration.roll) * 1.32 * rangeBoost * headSens * mirrorSign, -45, 45);

    const s = clamp(config.smoothing, 0, 1);
    const baseMinCutoff = s <= 0.5 ? 0.52 * Math.pow(5.5, 1 - 2 * s) : 0.52 / Math.pow(3.5, 2 * s - 1);
    const baseBeta = 0.045 * Math.pow(4.0, 1 - 2 * s);
    this.leanZFilter.setParams(baseMinCutoff * 0.8, baseBeta * 0.7);
    this.posXFilter.setParams(baseMinCutoff * 0.9, baseBeta * 0.8);
    this.posYFilter.setParams(baseMinCutoff * 0.9, baseBeta * 0.8);

    const rawLeanZ = clamp(eyeSpan / Math.max(0.04, this.calibration.eyeSpan) - 1.0, -0.35, 0.50);
    const rawPosX = clamp((faceCx - this.calibration.faceCx) * 3.6 * headSens * mirrorSign, -1, 1);
    const rawPosY = clamp((this.calibration.faceCy - faceCy) * 3.6 * headSens, -1, 1);
    this.smoothedLeanZ = this.leanZFilter.filter(rawLeanZ, dt);
    this.smoothedPosX = this.posXFilter.filter(rawPosX, dt);
    this.smoothedPosY = this.posYFilter.filter(rawPosY, dt);

    const use6DofBody = engine !== 'arkit';
    const bodyX = clamp(yawDeg * 0.44 + (use6DofBody ? this.smoothedPosX * 16.0 : 0), -28, 28);
    const bodyY = clamp(
      pitchDeg * 0.32 + this.smoothedLeanZ * 9.5 + (use6DofBody ? this.smoothedPosY * 9.0 : 0),
      -20,
      20
    );
    const bodyZ = clamp(rollDeg * 0.46 + (use6DofBody ? this.smoothedPosX * 10.5 : 0), -24, 24);

    // Eyes
    const blinkL = bs.eyeBlinkLeft ?? 0;
    const blinkR = bs.eyeBlinkRight ?? 0;
    const wideL = bs.eyeWideLeft ?? 0;
    const wideR = bs.eyeWideRight ?? 0;
    const squintL = bs.eyeSquintLeft ?? 0;
    const squintR = bs.eyeSquintRight ?? 0;

    const rawEyeOpenL = clamp(1 - blinkL * 1.38 * eyeSens + wideL * 0.42, 0, 1.25);
    const rawEyeOpenR = clamp(1 - blinkR * 1.38 * eyeSens + wideR * 0.42, 0, 1.25);
    const mappedEyeLOpen = config.mirror ? rawEyeOpenR : rawEyeOpenL;
    const mappedEyeROpen = config.mirror ? rawEyeOpenL : rawEyeOpenR;

    const smileScoreL = clamp(smileL * 0.72 + squintL * 0.65, 0, 1);
    const smileScoreR = clamp(smileR * 0.72 + squintR * 0.65, 0, 1);

    // Gaze (blend ARKit gaze + direct 3D iris ratio in kalido3d mode!)
    const lookOutL = bs.eyeLookOutLeft ?? 0;
    const lookInL = bs.eyeLookInLeft ?? 0;
    const lookOutR = bs.eyeLookOutRight ?? 0;
    const lookInR = bs.eyeLookInRight ?? 0;
    let gazeX = clamp(((lookOutR - lookInR) + (lookInL - lookOutL)) * 1.05 * eyeSens * mirrorSign, -1, 1);
    const lookUp = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
    const lookDown = ((bs.eyeLookDownLeft ?? 0) + (bs.eyeLookDownRight ?? 0)) * 0.5;
    let gazeY = clamp((lookUp - lookDown) * 1.45 * eyeSens, -1, 1);
    if (engine === 'kalido3d' && lm[468] && lm[473] && lm[33] && lm[133] && lm[362] && lm[263]) {
      const irisRx = (lm[468].x - lm[33].x) / Math.max(0.005, lm[133].x - lm[33].x) - 0.5;
      const irisLx = (lm[473].x - lm[362].x) / Math.max(0.005, lm[263].x - lm[362].x) - 0.5;
      const geoGazeX = clamp((irisRx + irisLx) * 3.4 * eyeSens * mirrorSign, -1, 1);
      gazeX = clamp(gazeX * 0.45 + geoGazeX * 0.55, -1, 1);
      gazeY = clamp(gazeY * 1.15, -1, 1);
    }

    // Eyebrows (Y + Angle + Form)
    const browUpInner = bs.browInnerUp ?? 0;
    const browUpL = bs.browOuterUpLeft ?? 0;
    const browUpR = bs.browOuterUpRight ?? 0;
    const browDownL = bs.browDownLeft ?? 0;
    const browDownR = bs.browDownRight ?? 0;
    const rawBrowLY = clamp((browUpL * 0.72 + browUpInner * 0.52 - browDownL * 1.15) * 1.32, -1, 1);
    const rawBrowRY = clamp((browUpR * 0.72 + browUpInner * 0.52 - browDownR * 1.15) * 1.32, -1, 1);
    const rawBrowLAngle = clamp((browUpInner - browDownL) * 0.98, -1, 1);
    const rawBrowRAngle = clamp((browUpInner - browDownR) * 0.98, -1, 1);
    const rawBrowLForm = clamp((browUpL + browUpInner * 0.5 - browDownL) * 0.88, -1, 1);
    const rawBrowRForm = clamp((browUpR + browUpInner * 0.5 - browDownR) * 0.88, -1, 1);

    // =========================================================================
    // HIGH-FIDELITY CONVERSATIONAL LIP-CONTOUR SPEECH SOLVER (Kalido + VBridger)
    // Fixes the double-penalty mouthPress bug & uses auto-calibrated 3D lip geometry!
    // =========================================================================
    const jawDelta = Math.max(0, rawJaw - this.calibration.mouthOpen * 0.45);
    const gapDelta = Math.max(0, lipGapNorm - (this.calibration.lipGap + 0.007));
    const lipPartSignal = lowerDownAvg * 0.65 + upperUpAvg * 0.48;

    // Only apply bilabial M/B/P closure suppression when lips are ACTUALLY pressed shut (gapDelta tiny!)
    const hardBilabialShut = mouthClose > 0.36 && gapDelta < 0.014 ? (mouthClose - 0.32) * 1.1 : 0;
    const rawOpenLinear =
      Math.max(gapDelta * 6.4 + jawDelta * 0.55, jawDelta * 2.15 + lipPartSignal * 0.62) - hardBilabialShut;
    const openScaled = clamp(rawOpenLinear * mouthSens, 0, 1);
    // Crisp conversational curve: small talking syllables (0.06..0.28) lift clearly to 0.16..0.52!
    const mouthOpenY = openScaled > 0.018 ? clamp(Math.pow(openScaled, 0.64), 0, 1) : 0;

    // Relative mouth width change (% narrower -> O/U, % wider -> I/E/smile!)
    const widthPct = (lipWidthNorm - this.calibration.lipWidth) / Math.max(0.24, this.calibration.lipWidth);
    const geoNarrow = clamp(-widthPct * 3.6, 0, 0.85);
    const geoWide = clamp(widthPct * 3.8, 0, 0.95);

    // Rounded O (Funnel) & Pursed U (Pucker) — now triggers crisply during regular talking!
    const rawFunnel = clamp(
      ((bs.mouthFunnel ?? 0) * 2.45 + geoNarrow * (0.45 + mouthOpenY * 0.75)) * mouthSens,
      0,
      1
    );
    const rawPucker = clamp(
      ((bs.mouthPucker ?? 0) * 2.25 + geoNarrow * (0.72 - mouthOpenY * 0.32)) * mouthSens,
      0,
      1
    );
    const funnel = rawFunnel > 0.03 ? clamp(Math.pow(rawFunnel, 0.78), 0, 1) : 0;
    const pucker = rawPucker > 0.03 ? clamp(Math.pow(rawPucker, 0.78), 0, 1) : 0;

    // Direct 3D Geometric Corner Curvature (Smile UP vs Frown DOWN + Smirk Asymmetry!)
    const geoCornerForm = clamp((lipCornerLiftAvg - this.calibration.lipCornerLift) * 11.5, -0.95, 0.95);
    const geoCornerAsym = clamp((cornerLiftR - cornerLiftL) * 12.0 * mirrorSign, -1, 1);

    const mouthForm = clamp(
      ((rawFormUnbiased - this.calibration.mouthForm * 0.55) * 0.75 +
        geoCornerForm * 0.72 +
        geoWide * 0.65 -
        pucker * 0.52 -
        rollLower * 0.35) *
        mouthSens,
      -1,
      1
    );

    // Upper Lip Shrug / Teeth Flash (I / E / F / V / S / SH / excited speech)
    const mouthShrug = clamp(
      (shrugUpper * 1.25 +
        upperUpAvg * 1.2 +
        geoWide * 0.42 * mouthOpenY +
        shrugLower * 0.4 +
        ((bs.noseSneerLeft ?? 0) + (bs.noseSneerRight ?? 0)) * 0.25) *
        mouthSens,
      0,
      1
    );

    // Bilabial Lip Press (ONLY active when mouth is near-closed for crisp M/B/P/F/V compression!)
    const closedGate = clamp(1 - mouthOpenY * 5.5, 0, 1);
    const mouthPress = clamp(
      (Math.max(0, pressAvg - 0.14) * 1.65 +
        Math.max(0, mouthClose - 0.22) * 1.25 +
        Math.max(0, rollLower - 0.12) * 1.2 +
        Math.max(0, rollUpper - 0.12) * 0.7) *
        closedGate *
        mouthSens,
      0,
      1
    );

    // Independent Corner Asymmetry (smirks, talking out of one side of the mouth!)
    const rawAsym =
      (smileR - smileL) * 1.35 +
      (frownL - frownR) * 0.95 +
      (stretchR - stretchL) * 0.75 +
      (dimpleR - dimpleL) * 0.55;
    const mouthSmileAsym = clamp((rawAsym * 0.65 * mirrorSign + geoCornerAsym * 0.65) * mouthSens, -1, 1);

    // Horizontal Mouth & Jaw Shift
    const jawSide = (bs.jawRight ?? 0) - (bs.jawLeft ?? 0);
    const mouthSide = (((bs.mouthRight ?? 0) - (bs.mouthLeft ?? 0)) * 1.7 + jawSide * 0.9) * mouthSens * mirrorSign;

    const cheekPuff = clamp((bs.cheekPuff ?? 0) * 1.55, 0, 1);
    const cheek = clamp(
      0.2 + smileAvg * 0.72 + cheekPuff * 0.35 + ((bs.cheekSquintLeft ?? 0) + (bs.cheekSquintRight ?? 0)) * 0.16,
      0,
      1
    );

    const target: Partial<ParamValues> = {
      ParamAngleX: yawDeg,
      ParamAngleY: pitchDeg,
      ParamAngleZ: rollDeg,
      ParamBodyAngleX: bodyX,
      ParamBodyAngleY: bodyY,
      ParamBodyAngleZ: bodyZ,
      ParamEyeLOpen: mappedEyeLOpen,
      ParamEyeROpen: mappedEyeROpen,
      ParamEyeLSmile: config.mirror ? smileScoreR : smileScoreL,
      ParamEyeRSmile: config.mirror ? smileScoreL : smileScoreR,
      ParamEyeBallX: gazeX,
      ParamEyeBallY: gazeY,
      ParamBrowLY: config.mirror ? rawBrowRY : rawBrowLY,
      ParamBrowRY: config.mirror ? rawBrowLY : rawBrowRY,
      ParamBrowLAngle: config.mirror ? rawBrowRAngle : rawBrowLAngle,
      ParamBrowRAngle: config.mirror ? rawBrowLAngle : rawBrowRAngle,
      ParamBrowLForm: config.mirror ? rawBrowRForm : rawBrowLForm,
      ParamBrowRForm: config.mirror ? rawBrowLForm : rawBrowRForm,
      ParamMouthOpenY: mouthOpenY,
      ParamMouthForm: mouthForm,
      ParamMouthFunnel: funnel,
      ParamMouthPucker: pucker,
      ParamMouthShrug: mouthShrug,
      ParamMouthPress: mouthPress,
      ParamMouthSmileAsym: mouthSmileAsym,
      ParamMouthX: clamp(mouthSide, -1, 1),
      ParamCheekPuff: cheekPuff,
      ParamCheek: cheek,
    };

    // Per-channel One-Euro Adaptive Low-Pass Filtering + Instant Blink Close + 60Hz Presentation Bridge
    for (const key of Object.keys(target) as ParamId[]) {
      const val = target[key]!;
      const prevVal = this.targetParams[key];
      if ((key === 'ParamEyeLOpen' || key === 'ParamEyeROpen') && prevVal !== undefined && val < prevVal) {
        const fEye = this.filters.get(key);
        fEye?.reset();
        this.targetParams[key] = val;
        continue;
      }
      let f = this.filters.get(key);
      const isMouth = key.includes('Mouth');
      const isEye = key.includes('Eye');
      const isHead = key.startsWith('ParamAngle') || key.startsWith('ParamBody');
      const minC = isMouth
        ? baseMinCutoff * 2.4
        : isEye
          ? baseMinCutoff * 2.0
          : isHead
            ? baseMinCutoff
            : baseMinCutoff * 1.4;
      const beta = isMouth
        ? baseBeta * 3.2
        : isEye
          ? baseBeta * 2.2
          : isHead
            ? baseBeta
            : baseBeta * 1.4;
      if (!f) {
        f = new OneEuroFilter(minC, beta);
        this.filters.set(key, f);
      } else {
        f.setParams(minC, beta);
      }
      this.targetParams[key] = f.filter(val, dt);
    }

    const bridged = this.advancePresented(now, config.smoothing) ?? this.targetParams;

    return {
      params: bridged,
      telemetry: {
        active: true,
        fps: this.currentFps,
        faceDetected: true,
        confidence: 0.97,
        headYaw: bridged.ParamAngleX ?? yawDeg,
        headPitch: bridged.ParamAngleY ?? pitchDeg,
        headRoll: bridged.ParamAngleZ ?? rollDeg,
        jawOpen: bridged.ParamMouthOpenY ?? mouthOpenY,
        eyeBlinkL: blinkL,
        eyeBlinkR: blinkR,
        leanZ: this.smoothedLeanZ,
        posX: this.smoothedPosX,
        posY: this.smoothedPosY,
      },
    };
  }
}

const DEMO_BPM = 118;
const DEMO_STEP_SEC = 60 / DEMO_BPM / 4; // 16th-note step duration (~0.1271s)
// Tasteful lo-fi / synthwave bass & arp notes in C minor 9 / Ab maj7 / Fm7 / G7sus4
const DEMO_BASS_HZ = [
  65.41, 0, 65.41, 0, 65.41, 0, 77.78, 0,
  51.91, 0, 51.91, 0, 58.27, 0, 65.41, 0,
  43.65, 0, 43.65, 0, 43.65, 0, 51.91, 0,
  49.0, 0, 49.0, 0, 58.27, 0, 61.74, 0,
];
const DEMO_ARP_HZ = [
  261.63, 311.13, 392.0, 466.16, 523.25, 466.16, 392.0, 311.13,
  207.65, 261.63, 311.13, 392.0, 415.3, 392.0, 311.13, 261.63,
  174.61, 207.65, 261.63, 311.13, 349.23, 311.13, 261.63, 207.65,
  196.0, 261.63, 293.66, 392.0, 349.23, 293.66, 261.63, 246.94,
];

export class AudioLipSyncAnalyzer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private micActive = false;

  // Lip-sync formant smoothers
  private smoothOpen = 0;
  private smoothForm = 0.18;
  private smoothFunnel = 0;
  private smoothPucker = 0;
  private smoothShrug = 0;
  private smoothPress = 0;

  // 32-band spectrum & spectral-flux bass beat detector
  private reactiveBands = new Float32Array(32);
  private prevBass = 0;
  private bassAvg = 0.08;
  private beatPulse = 0;
  private lastReactiveMs = performance.now();
  private lastBeatMs = 0;

  // Built-in 118 BPM synthwave demo beat state
  private demoBeatActive = false;
  private demoBus: GainNode | null = null;
  private demoOutGain: GainNode | null = null;
  private demoNoiseBuf: AudioBuffer | null = null;
  private demoTimerId: number | null = null;
  private demoNextStepTime = 0;
  private demoStepIndex = 0;

  public async start(): Promise<void> {
    this.stop();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.45;
    src.connect(this.analyser);
    this.timeData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
    this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
    this.micActive = true;
    this.lastReactiveMs = performance.now();
  }

  public startDemoBeat(): void {
    this.stop();
    const ctx = new AudioContext();
    this.ctx = ctx;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.45;
    this.analyser = analyser;

    // Full-scale synth bus feeds AnalyserNode cleanly; low-volume gain (0.14) feeds speakers gently
    const bus = ctx.createGain();
    bus.gain.value = 0.92;
    const outGain = ctx.createGain();
    outGain.gain.value = 0.14;

    bus.connect(analyser);
    bus.connect(outGain);
    outGain.connect(ctx.destination);

    this.demoBus = bus;
    this.demoOutGain = outGain;
    this.timeData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    this.freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));

    // Pre-generate short white noise buffer for snare / hi-hat
    const noiseLen = Math.floor(ctx.sampleRate * 0.2);
    const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.demoNoiseBuf = noiseBuf;

    this.demoBeatActive = true;
    this.demoStepIndex = 0;
    this.demoNextStepTime = ctx.currentTime + 0.04;
    this.lastReactiveMs = performance.now();

    this.scheduleDemoNotes();
    this.demoTimerId = window.setInterval(() => {
      this.scheduleDemoNotes();
    }, 40);
  }

  public stopDemoBeat(): void {
    if (!this.demoBeatActive) return;
    this.demoBeatActive = false;
    if (this.demoTimerId !== null) {
      window.clearInterval(this.demoTimerId);
      this.demoTimerId = null;
    }
    if (this.demoBus) {
      try {
        this.demoBus.disconnect();
      } catch {
        // ignore disconnect errors
      }
      this.demoBus = null;
    }
    if (this.demoOutGain) {
      try {
        this.demoOutGain.disconnect();
      } catch {
        // ignore disconnect errors
      }
      this.demoOutGain = null;
    }
    this.demoNoiseBuf = null;
    if (!this.micActive) {
      if (this.ctx) {
        void this.ctx.close();
        this.ctx = null;
      }
      this.analyser = null;
      this.timeData = null;
      this.freqData = null;
      this.reactiveBands.fill(0);
      this.beatPulse = 0;
      this.prevBass = 0;
    }
  }

  public isDemoBeatActive(): boolean {
    return this.demoBeatActive;
  }

  private scheduleDemoNotes(): void {
    if (!this.demoBeatActive || !this.ctx || !this.demoBus) return;
    const lookahead = 0.14;
    while (this.demoNextStepTime < this.ctx.currentTime + lookahead) {
      const t = this.demoNextStepTime;
      const step32 = this.demoStepIndex % 32;
      const step16 = step32 % 16;

      // Four-on-the-floor warm punchy kick (steps 0, 4, 8, 12) + occasional syncopated ghost (14)
      if (step16 % 4 === 0) {
        this.triggerKick(t, 0.95);
      } else if (step16 === 14 && step32 >= 16) {
        this.triggerKick(t, 0.42);
      }

      // Soft lo-fi snare on 4 & 12
      if (step16 === 4 || step16 === 12) {
        this.triggerSnare(t, 0.42);
      }

      // Crisp off-beat hi-hats
      if (step16 % 2 === 0) {
        this.triggerHat(t, step16 % 4 === 2 ? 0.24 : 0.11);
      }

      // Warm analog sub/bass pulse
      const bassHz = DEMO_BASS_HZ[step32];
      if (bassHz > 0) {
        this.triggerBass(t, bassHz, DEMO_STEP_SEC * 1.65);
      }

      // Dreamy synthwave arpeggio pluck
      const arpHz = DEMO_ARP_HZ[step32];
      if (arpHz > 0) {
        this.triggerArp(t, arpHz, DEMO_STEP_SEC * 1.4, step16 % 4 === 0 ? 0.22 : 0.15);
      }

      this.demoNextStepTime += DEMO_STEP_SEC;
      this.demoStepIndex = (this.demoStepIndex + 1) % 32;
    }
  }

  private triggerKick(time: number, amp: number): void {
    if (!this.ctx || !this.demoBus) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(138, time);
    osc.frequency.exponentialRampToValueAtTime(42, time + 0.11);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(amp, time + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.22);
    osc.connect(gain);
    gain.connect(this.demoBus);
    osc.start(time);
    osc.stop(time + 0.24);
  }

  private triggerSnare(time: number, amp: number): void {
    if (!this.ctx || !this.demoBus || !this.demoNoiseBuf) return;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.demoNoiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1850, time);
    filter.Q.setValueAtTime(0.85, time);
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(amp, time);
    nGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.14);
    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.demoBus);
    noise.start(time);
    noise.stop(time + 0.16);

    const body = this.ctx.createOscillator();
    const bGain = this.ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(190, time);
    body.frequency.exponentialRampToValueAtTime(115, time + 0.07);
    bGain.gain.setValueAtTime(amp * 0.45, time);
    bGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.08);
    body.connect(bGain);
    bGain.connect(this.demoBus);
    body.start(time);
    body.stop(time + 0.09);
  }

  private triggerHat(time: number, amp: number): void {
    if (!this.ctx || !this.demoBus || !this.demoNoiseBuf) return;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.demoNoiseBuf;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(6800, time);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(amp, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);
    noise.connect(hp);
    hp.connect(gain);
    gain.connect(this.demoBus);
    noise.start(time);
    noise.stop(time + 0.055);
  }

  private triggerBass(time: number, freq: number, dur: number): void {
    if (!this.ctx || !this.demoBus) return;
    const osc = this.ctx.createOscillator();
    const lp = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, time);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(420, time);
    lp.frequency.exponentialRampToValueAtTime(170, time + dur);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.32, time + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    osc.connect(lp);
    lp.connect(gain);
    gain.connect(this.demoBus);
    osc.start(time);
    osc.stop(time + dur + 0.02);
  }

  private triggerArp(time: number, freq: number, dur: number, amp: number): void {
    if (!this.ctx || !this.demoBus) return;
    const osc = this.ctx.createOscillator();
    const lp = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, time);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2400, time);
    lp.frequency.exponentialRampToValueAtTime(780, time + dur);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(amp, time + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    osc.connect(lp);
    lp.connect(gain);
    gain.connect(this.demoBus);
    osc.start(time);
    osc.stop(time + dur + 0.02);
  }

  public stop(): void {
    this.micActive = false;
    if (this.demoBeatActive) {
      this.demoBeatActive = false;
      if (this.demoTimerId !== null) {
        window.clearInterval(this.demoTimerId);
        this.demoTimerId = null;
      }
      if (this.demoBus) {
        try {
          this.demoBus.disconnect();
        } catch {
          // ignore
        }
        this.demoBus = null;
      }
      if (this.demoOutGain) {
        try {
          this.demoOutGain.disconnect();
        } catch {
          // ignore
        }
        this.demoOutGain = null;
      }
      this.demoNoiseBuf = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.analyser = null;
    this.timeData = null;
    this.freqData = null;
    this.smoothOpen = 0;
    this.smoothForm = 0.18;
    this.smoothFunnel = 0;
    this.smoothPucker = 0;
    this.smoothShrug = 0;
    this.smoothPress = 0;
    this.reactiveBands.fill(0);
    this.prevBass = 0;
    this.bassAvg = 0.08;
    this.beatPulse = 0;
  }

  /**
   * Real-time spectral formant viseme estimator: separates O/U (low F1), A/E (mid F1/F2),
   * I/E (high-mid F2), and S/SH/F sibilants so microphone speech produces natural multi-shape talking!
   */
  public getLipSyncFrame(): AudioLipSyncFrame {
    if (!this.micActive || !this.analyser || !this.timeData || !this.freqData || !this.ctx) {
      return { active: false, open: 0, form: 0.18, funnel: 0, pucker: 0, shrug: 0, press: 0 };
    }
    this.analyser.getByteTimeDomainData(this.timeData);
    this.analyser.getByteFrequencyData(this.freqData);

    let sum = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const n = (this.timeData[i] - 128) / 128;
      sum += n * n;
    }
    const rms = Math.sqrt(sum / this.timeData.length);
    const rawVol = clamp((rms - 0.014) * 7.8, 0, 1);
    const targetOpen = rawVol > 0.02 ? Math.pow(rawVol, 0.72) : 0;

    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    const bandAvg = (loHz: number, hiHz: number): number => {
      const i0 = Math.max(1, Math.floor(loHz / binHz));
      const i1 = Math.min(this.freqData!.length - 1, Math.ceil(hiHz / binHz));
      if (i1 < i0) return 0;
      let acc = 0;
      for (let i = i0; i <= i1; i++) acc += this.freqData![i];
      return acc / ((i1 - i0 + 1) * 255);
    };

    const eLow = bandAvg(160, 620); // O / U fundamental + low F1
    const eMid = bandAvg(620, 1800); // A / E open vowel resonance
    const eHiMid = bandAvg(1800, 3800); // I / E front vowel F2
    const eSib = bandAvg(3800, 8200); // S / SH / F / CH fricatives
    const total = Math.max(0.001, eLow + eMid + eHiMid + eSib);

    const rLow = eLow / total;
    const rMid = eMid / total;
    const rHi = eHiMid / total;
    const rSib = eSib / total;

    const speaking = targetOpen > 0.04;
    // Target viseme shape ratios
    const tFunnel = speaking ? clamp((rLow - 0.34) * 3.1 * targetOpen, 0, 0.92) : 0;
    const tPucker = speaking ? clamp((rLow - 0.44) * 3.4 * (1 - rMid * 0.8), 0, 0.88) : 0;
    const tForm = speaking
      ? clamp(0.12 + (rHi - rLow) * 1.9 + rMid * 0.35 - tPucker * 0.55, -0.55, 0.92)
      : 0.18;
    const tShrug = speaking ? clamp((rSib * 2.4 + rHi * 0.75) * Math.min(1, targetOpen * 1.4), 0, 0.75) : 0;
    const tPress = !speaking && rms > 0.006 ? clamp((0.02 - rms) * 25, 0, 0.25) : 0;

    // Fast attack, slightly smoother release for crisp syllable articulation
    const openRate = targetOpen > this.smoothOpen ? 0.58 : 0.34;
    this.smoothOpen += (targetOpen - this.smoothOpen) * openRate;
    this.smoothForm += (tForm - this.smoothForm) * 0.36;
    this.smoothFunnel += (tFunnel - this.smoothFunnel) * 0.38;
    this.smoothPucker += (tPucker - this.smoothPucker) * 0.38;
    this.smoothShrug += (tShrug - this.smoothShrug) * 0.42;
    this.smoothPress += (tPress - this.smoothPress) * 0.32;

    return {
      active: this.smoothOpen > 0.03,
      open: this.smoothOpen,
      form: this.smoothForm,
      funnel: this.smoothFunnel,
      pucker: this.smoothPucker,
      shrug: this.smoothShrug,
      press: this.smoothPress,
    };
  }

  /**
   * 32-band log-spaced spectrum + spectral-flux bass beat onset detector.
   * Works identically for both live microphone input and built-in 118 BPM demo synth beat.
   */
  public getReactiveFrame(): AudioReactiveFrame {
    const now = performance.now();
    const dt = clamp((now - this.lastReactiveMs) / 1000, 0.001, 0.1);
    this.lastReactiveMs = now;

    if (!this.analyser || !this.timeData || !this.freqData || !this.ctx) {
      for (let i = 0; i < 32; i++) {
        this.reactiveBands[i] *= Math.exp(-dt * 12);
      }
      this.beatPulse *= Math.exp(-dt * 10);
      return {
        active: false,
        rms: 0,
        bass: 0,
        mid: 0,
        high: 0,
        beatPulse: this.beatPulse,
        bands: this.reactiveBands,
      };
    }

    this.analyser.getByteTimeDomainData(this.timeData);
    this.analyser.getByteFrequencyData(this.freqData);

    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const n = (this.timeData[i] - 128) / 128;
      sumSq += n * n;
    }
    const rms = clamp(Math.sqrt(sumSq / this.timeData.length) * 2.4, 0, 1);

    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    const maxBin = this.freqData.length - 1;
    const bandEnergy = (loHz: number, hiHz: number): number => {
      const i0 = Math.max(1, Math.floor(loHz / binHz));
      const i1 = Math.min(maxBin, Math.max(i0, Math.ceil(hiHz / binHz)));
      let acc = 0;
      for (let i = i0; i <= i1; i++) acc += this.freqData![i];
      return acc / ((i1 - i0 + 1) * 255);
    };

    const bass = clamp(bandEnergy(40, 220) * 1.15, 0, 1);
    const mid = clamp(bandEnergy(220, 2000) * 1.25, 0, 1);
    const high = clamp(bandEnergy(2000, 10000) * 1.45, 0, 1);

    // 32 log-spaced frequency bands (45 Hz .. 12000 Hz)
    const minFreq = 45;
    const maxFreq = Math.min(12000, this.ctx.sampleRate * 0.45);
    const logRatio = maxFreq / minFreq;
    for (let b = 0; b < 32; b++) {
      const fLo = minFreq * Math.pow(logRatio, b / 32);
      const fHi = minFreq * Math.pow(logRatio, (b + 1) / 32);
      const val = clamp(bandEnergy(fLo, fHi) * (1.05 + b * 0.015), 0, 1);
      // Crisp attack, smooth silky release for visualizer bars
      const prev = this.reactiveBands[b];
      const rate = val > prev ? 0.65 : 1 - Math.exp(-dt * 11);
      this.reactiveBands[b] = prev + (val - prev) * rate;
    }

    // Spectral-flux bass onset detector with adaptive threshold & refractory cooldown
    const bassFlux = Math.max(0, bass - this.prevBass);
    this.prevBass = bass;
    this.bassAvg += (bass - this.bassAvg) * clamp(dt * 2.5, 0.01, 0.25);

    const threshold = Math.max(0.055, this.bassAvg * 0.36);
    if (bassFlux > threshold && bass > 0.16 && now - this.lastBeatMs > 180) {
      const strength = clamp(0.55 + bassFlux * 2.4, 0, 1);
      this.beatPulse = Math.max(this.beatPulse, strength);
      this.lastBeatMs = now;
    } else {
      this.beatPulse *= Math.exp(-dt * 7.8);
      if (this.beatPulse < 0.005) this.beatPulse = 0;
    }

    return {
      active: this.micActive || this.demoBeatActive,
      rms,
      bass,
      mid,
      high,
      beatPulse: this.beatPulse,
      bands: this.reactiveBands,
    };
  }

  public getMouthOpen(): number {
    return this.getLipSyncFrame().open;
  }
}
