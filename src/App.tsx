import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, ZoomIn, ZoomOut, Sparkles, Sun } from 'lucide-react';
import {
  createDefaultParams,
  PARAM_DEFINITIONS,
  STUDIO_CHARACTERS,
  type FaceTrackingConfig,
  type LightRigState,
  type MixelLightingPresetId,
  type MixelMotionId,
  type MixelShowreelId,
  type MixelStudioConfig,
  type ParamId,
  type ParamValues,
  type PhysicsConfig,
  type RenderOptions,
  type RigManifest,
  type StudioCharacter,
  type TrackingMode,
  type TrackingTelemetry,
  type VowelPreset,
} from './types/live2d';
import { Live2DPhysicsEngine } from './engine/physics';
import { Live2DWebGLRenderer } from './engine/webglRenderer';
import { AudioLipSyncAnalyzer, WebcamFaceTracker } from './engine/faceTracker';
import { FacialGestureDetector, UltimateDirector } from './engine/gestureTriggers';
import { createBlinkDirector, stepBlinkDirector, triggerManualBlink } from './engine/mixelBlink';
import {
  MIXEL_EYE_CONTACT_PRESETS,
  MIXEL_LIGHTING_PRESETS,
  MIXEL_MOOD_PRESETS,
  MixelIdleDirector,
  MixelMotionPlayer,
  MixelShowreelDirector,
  resolveMixelExpression,
} from './engine/mixelDirector';
import { downloadRecording, StageVideoRecorder } from './engine/stageRecorder';
import { decomposeImageToRigManifest } from './engine/localImageRig';
import { TopToolbar } from './components/TopToolbar';
import { TrackingDock } from './components/TrackingDock';
import { InspectorPanel } from './components/InspectorPanel';
import { MobileStudioChrome, type MobileSheetId } from './components/MobileStudioChrome';
import { useI18n } from './i18n/translations';

const CHARACTER_LIGHT_PRESETS: Record<StudioCharacter['id'], LightRigState> = {
  knight: {
    x: -0.45,
    y: 0.58,
    z: 0.9,
    intensity: 0.78,
    rimIntensity: 0.85,
    color: [1.0, 0.96, 0.86],
    rimColor: [1.0, 0.86, 0.44],
    autoOrbit: false,
    preset: 'studio',
  },
  goth: {
    x: 0.32,
    y: 0.62,
    z: 0.85,
    intensity: 0.72,
    rimIntensity: 0.92,
    color: [0.92, 0.90, 1.0],
    rimColor: [0.96, 0.16, 0.36],
    autoOrbit: false,
    preset: 'bloodmoon',
  },
  punk: {
    x: -0.52,
    y: 0.44,
    z: 0.85,
    intensity: 0.82,
    rimIntensity: 0.95,
    color: [1.0, 0.88, 0.98],
    rimColor: [1.0, 0.18, 0.74],
    autoOrbit: false,
    preset: 'cyber',
  },
  langcore: {
    x: 0.48,
    y: 0.54,
    z: 0.92,
    intensity: 0.76,
    rimIntensity: 0.88,
    color: [0.90, 0.98, 1.0],
    rimColor: [0.24, 0.88, 1.0],
    autoOrbit: false,
    preset: 'cyber',
  },
};

const EXPRESSION_MOOD_TINTS: Record<string, [number, number, number]> = {
  default: [1.0, 1.0, 1.0],
  happy: [1.05, 1.02, 0.95],
  focused: [0.92, 0.96, 1.06],
  amused: [1.04, 0.99, 1.03],
  sleepy: [0.93, 0.92, 1.05],
  shy: [1.07, 0.95, 0.99],
  surprised: [1.02, 1.05, 1.08],
  smug: [1.03, 0.96, 1.06],
};

const PARAM_BOUNDS: Record<ParamId, [number, number]> = Object.fromEntries(
  PARAM_DEFINITIONS.map((d) => [d.id, [d.min, d.max]])
) as Record<ParamId, [number, number]>;

function clampParam(id: ParamId, value: number): number {
  const b = PARAM_BOUNDS[id];
  return b ? Math.max(b[0], Math.min(b[1], value)) : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function getInitialQueryOptions(): {
  clean: boolean;
  bg: RenderOptions['backgroundStyle'];
  mode: TrackingMode;
} {
  if (typeof window === 'undefined') {
    return { clean: false, bg: 'stage', mode: 'cursor' };
  }
  const sp = new URLSearchParams(window.location.search);
  const clean = sp.get('clean') === '1' || sp.get('obs') === '1';
  const rawBg = sp.get('bg');
  const bg: RenderOptions['backgroundStyle'] =
    rawBg === 'stage' || rawBg === 'studio' || rawBg === 'dark' || rawBg === 'transparent' || rawBg === 'chroma'
      ? rawBg
      : 'stage';
  const rawMode = sp.get('mode');
  const mode: TrackingMode =
    rawMode === 'webcam' || rawMode === 'demo' || rawMode === 'manual' || rawMode === 'cursor'
      ? rawMode
      : 'cursor';
  return { clean, bg, mode };
}

function getIsMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < 1024;
}

function getInitialCharacterId(): StudioCharacter['id'] {
  if (typeof window !== 'undefined') {
    const q = new URLSearchParams(window.location.search).get('avatar');
    if (q && STUDIO_CHARACTERS.some((c) => c.id === q)) {
      return q as StudioCharacter['id'];
    }
  }
  return 'knight';
}

export function App() {
  const { t } = useI18n();
  const [activeCharacterId, setActiveCharacterId] = useState<StudioCharacter['id']>(getInitialCharacterId);
  const [isMobile, setIsMobile] = useState<boolean>(getIsMobileViewport);
  const [mobileSheet, setMobileSheet] = useState<MobileSheetId>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [manifest, setManifest] = useState<RigManifest | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const initialQuery = getInitialQueryOptions();
  const [cleanMode, setCleanMode] = useState<boolean>(initialQuery.clean);
  const [customRigName, setCustomRigName] = useState<string | null>(null);
  const [trackingMode, setTrackingMode] = useState<TrackingMode>(initialQuery.mode);
  const [activeExpressionId, setActiveExpressionId] = useState<string>('default');
  const [activeVowelId, setActiveVowelId] = useState<VowelPreset['id'] | null>('REST');
  const [renderOptions, setRenderOptions] = useState<RenderOptions>(() => ({
    showMeshWireframe: false,
    showPivots: false,
    showBounds: false,
    backgroundStyle: initialQuery.bg,
    fxQuality: 'ultra',
    lightOrbVisible: false,
    particlesEnabled: true,
    zoom: getIsMobileViewport() ? 1.18 : 0.88,
    panX: 0,
    panY: getIsMobileViewport() ? -0.02 : -0.06,
  }));

  const [mixelConfig, setMixelConfig] = useState<MixelStudioConfig>({
    expressionIntensity: 1.0,
    blinkSlowMo: false,
    autonomousIdleActs: true,
    browThroughBangs: true,
    lightingPreset: 'atelier',
    eyeContacts: {
      enabled: false,
      leftHueDeg: 0,
      leftSat: 1.0,
      rightHueDeg: 0,
      rightSat: 1.0,
    },
  });
  const [activeMotionId, setActiveMotionId] = useState<MixelMotionId | null>(null);
  const [activeShowreelId, setActiveShowreelId] = useState<MixelShowreelId | null>(null);
  const [activeIdleActLabel, setActiveIdleActLabel] = useState<string | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingMs, setRecordingMs] = useState(0);

  const [physicsConfig, setPhysicsConfig] = useState<PhysicsConfig>({
    enabled: true,
    hairStiffness: 1.0,
    hairDamping: 0.72,
    eyeJellyIntensity: 1.15,
    clothIntensity: 1.15,
    earBounce: 1.1,
    bustIntensity: 1.0,
    windStrength: 0.18,
    gravityStrength: 1.0,
    breathEnabled: true,
    breathSpeed: 1.0,
    breathAmp: 1.0,
    autoBlink: true,
    blinkInterval: 3.4,
    ledPulse: true,
  });

  const [trackingConfig, setTrackingConfig] = useState<FaceTrackingConfig>({
    mode: 'cursor',
    trackerEngine: 'hybrid6dof',
    mirror: true,
    privacyMode: false,
    smoothing: 0.5,
    headSensitivity: 1.25,
    eyeSensitivity: 1.25,
    mouthSensitivity: 1.25,
    showLandmarks: true,
    audioLipSync: false,
  });

  const [partStates, setPartStates] = useState<Record<string, { visible: boolean; opacity: number }>>({});
  const [uiParams, setUiParams] = useState<ParamValues>(() => createDefaultParams());
  const [renderFps, setRenderFps] = useState(60);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [audioActive, setAudioActive] = useState(false);
  const [demoBeatActive, setDemoBeatActive] = useState(false);
  const [ultimateActive, setUltimateActive] = useState(false);
  const [lightOrbUiPos, setLightOrbUiPos] = useState<{ x: number; y: number; autoOrbit: boolean }>({
    x: 0.28,
    y: 0.22,
    autoOrbit: false,
  });
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [telemetry, setTelemetry] = useState<TrackingTelemetry>({
    active: false,
    fps: 0,
    faceDetected: false,
    confidence: 0,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    jawOpen: 0,
    eyeBlinkL: 0,
    eyeBlinkR: 0,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const rendererRef = useRef<Live2DWebGLRenderer | null>(null);
  const physicsRef = useRef<Live2DPhysicsEngine>(new Live2DPhysicsEngine());
  const trackerRef = useRef<WebcamFaceTracker>(new WebcamFaceTracker());
  const audioRef = useRef<AudioLipSyncAnalyzer>(new AudioLipSyncAnalyzer());
  const gestureRef = useRef<FacialGestureDetector>(new FacialGestureDetector());
  const ultimateRef = useRef<UltimateDirector>(new UltimateDirector());
  const blinkDirectorRef = useRef(createBlinkDirector(performance.now()));
  const motionPlayerRef = useRef(new MixelMotionPlayer());
  const showreelRef = useRef(new MixelShowreelDirector());
  const idleDirectorRef = useRef(new MixelIdleDirector());
  const recorderRef = useRef(new StageVideoRecorder());
  const lightRef = useRef<LightRigState>({ ...CHARACTER_LIGHT_PRESETS[getInitialCharacterId()] });
  const isDraggingOrbRef = useRef(false);
  const cheekPokeRef = useRef<{ l: number; r: number }>({ l: 0, r: 0 });
  const leanZoomRef = useRef(0);
  const headPosPanRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const webcamEaseRef = useRef(0);
  const prevPointerRef = useRef<{ x: number; y: number; t: number }>({ x: 0, y: 0, t: 0 });
  const activeCharacterRef = useRef<StudioCharacter['id']>(activeCharacterId);
  activeCharacterRef.current = activeCharacterId;
  const activeExpressionRef = useRef<string>(activeExpressionId);
  activeExpressionRef.current = activeExpressionId;
  const manifestRef = useRef<RigManifest | null>(null);
  manifestRef.current = manifest;

  const manualParamsRef = useRef<ParamValues>(createDefaultParams());
  const targetExprRef = useRef<Partial<ParamValues> | null>(null);
  const liveParamsRef = useRef<ParamValues>(createDefaultParams());
  const cursorTargetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const cursorSmoothRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const touchGestureRef = useRef<{
    mode: 'none' | 'single' | 'pinch';
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    startDist: number;
    startZoom: number;
    lastTapTime: number;
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    startDist: 1,
    startZoom: 1,
    lastTapTime: 0,
  });

  const sheetAutoOffsetRef = useRef({ panY: 0, zoomAdd: 0 });
  const mockTrackingRef = useRef<{
    enabled: boolean;
    params: Partial<ParamValues>;
    telemetry: TrackingTelemetry;
    landmarks: Array<{ x: number; y: number; z: number }>;
  } | null>(null);

  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;
  const mobileSheetRef = useRef(mobileSheet);
  mobileSheetRef.current = mobileSheet;
  const trackingModeRef = useRef(trackingMode);
  trackingModeRef.current = trackingMode;
  const physicsConfigRef = useRef(physicsConfig);
  physicsConfigRef.current = physicsConfig;
  const trackingConfigRef = useRef(trackingConfig);
  trackingConfigRef.current = trackingConfig;
  const renderOptionsRef = useRef(renderOptions);
  renderOptionsRef.current = renderOptions;
  const mixelConfigRef = useRef(mixelConfig);
  mixelConfigRef.current = mixelConfig;
  const audioActiveRef = useRef(audioActive);
  audioActiveRef.current = audioActive;

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 2400);
  }, []);

  // Responsive breakpoint listener (switches cleanly between desktop >=1024px & mobile <1024px)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1023px)');
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
      setRenderOptions((p) => ({
        ...p,
        zoom: e.matches ? 1.18 : 0.88,
        panX: 0,
        panY: e.matches ? -0.02 : -0.06,
      }));
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Initialize persistent WebGL2 renderer once
  useEffect(() => {
    if (canvasRef.current && !rendererRef.current) {
      try {
        rendererRef.current = new Live2DWebGLRenderer(canvasRef.current);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    }
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
      trackerRef.current.stop();
      audioRef.current.stop();
      recorderRef.current.dispose();
    };
  }, []);

  // Keep browser document.title synced with active character & locale
  useEffect(() => {
    document.title = t.charNames[activeCharacterId].studioTitle;
  }, [activeCharacterId, t]);

  // Load or hot-swap active Live2D character rig
  useEffect(() => {
    let cancelled = false;
    const activeChar = STUDIO_CHARACTERS.find((c) => c.id === activeCharacterId) ?? STUDIO_CHARACTERS[0];

    async function loadCharacter() {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await fetch(activeChar.rigUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: RigManifest = await res.json();
        if (cancelled) return;

        setManifest(data);
        setCustomRigName(null);
        const initialParts: Record<string, { visible: boolean; opacity: number }> = {};
        for (const p of data.parts) {
          initialParts[p.id] = { visible: p.visible, opacity: p.opacity };
        }
        setPartStates(initialParts);
        physicsRef.current.reset();
        physicsRef.current.setCharacterProfile(activeCharacterId);
        gestureRef.current.reset();
        ultimateRef.current.forceStop();
        setUltimateActive(false);

        const nextLight = { ...CHARACTER_LIGHT_PRESETS[activeCharacterId] };
        lightRef.current = nextLight;
        setLightOrbUiPos({
          x: nextLight.x * 0.5 + 0.5,
          y: 0.5 - nextLight.y * 0.5,
          autoOrbit: nextLight.autoOrbit,
        });

        if (rendererRef.current) {
          await Promise.all([
            rendererRef.current.loadRig(data),
            rendererRef.current.loadOptionalStageImage(`./backgrounds/${activeCharacterId}.jpg?v=20261209nb3`),
          ]);
        }
        if (!cancelled) {
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    }
    void loadCharacter();
    return () => {
      cancelled = true;
    };
  }, [activeCharacterId]);

  useEffect(() => {
    rendererRef.current?.updatePartState(partStates);
  }, [partStates]);

  // Mouse pointer look-at + silky cursor particle vortex & hair/cape swipe physics!
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const nx = (e.clientX / window.innerWidth) * 2 - 1;
      const ny = -((e.clientY / window.innerHeight) * 2 - 1);
      cursorTargetRef.current = {
        x: Math.max(-1, Math.min(1, nx)),
        y: Math.max(-1, Math.min(1, ny)),
      };

      if (isDraggingOrbRef.current) {
        const lx = Math.max(-0.95, Math.min(0.95, nx));
        const ly = Math.max(-0.92, Math.min(0.92, ny));
        lightRef.current.x = lx;
        lightRef.current.y = ly;
        lightRef.current.autoOrbit = false;
        setLightOrbUiPos({ x: lx * 0.5 + 0.5, y: 0.5 - ly * 0.5, autoOrbit: false });
        return;
      }

      const now = performance.now();
      const prev = prevPointerRef.current;
      const dtMs = Math.max(8, now - prev.t);
      const vx = ((e.clientX - prev.x) / dtMs) * 16;
      const vy = ((e.clientY - prev.y) / dtMs) * 16;
      prevPointerRef.current = { x: e.clientX, y: e.clientY, t: now };

      const speed = Math.hypot(vx, vy);
      if (rendererRef.current && speed > 1.5 && !isDraggingRef.current) {
        const hit = rendererRef.current.hitTestPointer(
          e.clientX,
          e.clientY,
          renderOptionsRef.current,
          activeCharacterRef.current
        );
        rendererRef.current.injectParticleVortex(hit.canvasX, hit.canvasY, vx * 12, vy * 12);
        if (hit.partId && speed > 7 && hit.partId !== 'cheek_L' && hit.partId !== 'cheek_R') {
          physicsRef.current.injectPoke(hit.partId, vx * 0.14, vy * 0.14);
        }
      }
    };
    const onPointerUp = () => {
      isDraggingOrbRef.current = false;
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  // Optional showcase demo bridge (inert unless explicitly invoked)
  useEffect(() => {
    const win = window as unknown as Record<string, unknown>;
    win.__studioDemo = {
      setMockTracking: (
        payload: {
          enabled: boolean;
          params?: Partial<ParamValues>;
          telemetry?: TrackingTelemetry;
          landmarks?: Array<{ x: number; y: number; z: number }>;
        } | null
      ) => {
        if (!payload || !payload.enabled) {
          mockTrackingRef.current = null;
          setTelemetry((prev) => ({ ...prev, active: false, faceDetected: false, fps: 0 }));
          return;
        }
        mockTrackingRef.current = {
          enabled: true,
          params: payload.params ?? {},
          telemetry: payload.telemetry ?? {
            active: true,
            fps: 30,
            faceDetected: true,
            confidence: 0.98,
            headYaw: 0,
            headPitch: 0,
            headRoll: 0,
            jawOpen: 0,
            eyeBlinkL: 0,
            eyeBlinkR: 0,
          },
          landmarks: payload.landmarks ?? [],
        };
        setTrackingMode('webcam');
        setTrackingConfig((c) => ({ ...c, privacyMode: true, showLandmarks: true }));
      },
      setRenderView: (zoom: number, panX = 0, panY = -0.06) => {
        setRenderOptions((p) => ({ ...p, zoom, panX, panY }));
      },
      setCursorTarget: (x: number, y: number) => {
        cursorTargetRef.current = { x, y };
      },
      setCharacter: (id: StudioCharacter['id']) => {
        setActiveCharacterId(id);
      },
      setExpression: (id: string, intensity?: number) => {
        const effIntensity = intensity ?? mixelConfigRef.current.expressionIntensity;
        setActiveExpressionId(id);
        setActiveVowelId(null);
        targetExprRef.current = resolveMixelExpression(id, effIntensity);
      },
      playMixelMotion: (id: MixelMotionId) => {
        motionPlayerRef.current.play(id);
        setActiveMotionId(id);
      },
      startShowreel: (id: MixelShowreelId) => {
        showreelRef.current.start(id, {
          onExpression: (exprId) => {
            setActiveExpressionId(exprId);
            setActiveVowelId(null);
            targetExprRef.current = resolveMixelExpression(exprId, mixelConfigRef.current.expressionIntensity);
          },
          onMotion: (motionId) => {
            motionPlayerRef.current.play(motionId);
            setActiveMotionId(motionId);
          },
        });
        setActiveShowreelId(id);
      },
      stopShowreel: () => {
        showreelRef.current.stop();
        setActiveShowreelId(null);
      },
      setEyeContacts: (presetId: string) => {
        const preset = MIXEL_EYE_CONTACT_PRESETS.find((p) => p.id === presetId);
        if (preset) {
          setMixelConfig((prev) => ({ ...prev, eyeContacts: { ...preset.config } }));
        }
      },
      setLightingPreset: (presetId: MixelLightingPresetId) => {
        const lp = MIXEL_LIGHTING_PRESETS[presetId];
        if (lp) {
          lightRef.current = { ...lp.light };
          setMixelConfig((prev) => ({ ...prev, lightingPreset: presetId }));
        }
      },
      triggerTestBlink: (doubleBlink = false) => {
        triggerManualBlink(blinkDirectorRef.current, doubleBlink);
      },
      setCleanMode: (clean: boolean) => {
        setCleanMode(clean);
      },
      loadLocalSplitFromUrl: async (url: string, label = 'Custom Split') => {
        const rig = await decomposeImageToRigManifest(url, label);
        setManifest(rig);
        setCustomRigName(label);
        const nextParts: Record<string, { visible: boolean; opacity: number }> = {};
        for (const p of rig.parts) nextParts[p.id] = { visible: p.visible, opacity: p.opacity };
        setPartStates(nextParts);
        physicsRef.current.reset();
        await rendererRef.current?.loadRig(rig);
      },
      setParams: (patch: Partial<ParamValues>) => {
        setTrackingMode('manual');
        targetExprRef.current = null;
        Object.assign(manualParamsRef.current, patch);
        setUiParams({ ...manualParamsRef.current });
      },
      setWireframe: (show: boolean) => {
        setRenderOptions((p) => ({ ...p, showMeshWireframe: show }));
      },
      setTheme: (next: 'light' | 'dark') => {
        setTheme(next);
      },
      triggerUltimate: (hold = false) => {
        ultimateRef.current.trigger(activeCharacterRef.current, hold);
        setUltimateActive(true);
      },
      stopUltimate: () => {
        ultimateRef.current.forceStop();
        setUltimateActive(false);
      },
      setLightOrb: (x: number, y: number, visible = true, autoOrbit = false) => {
        lightRef.current.x = x;
        lightRef.current.y = y;
        lightRef.current.autoOrbit = autoOrbit;
        setLightOrbUiPos({ x: x * 0.5 + 0.5, y: 0.5 - y * 0.5, autoOrbit });
        setRenderOptions((p) => ({ ...p, lightOrbVisible: visible }));
      },
      setFxQuality: (fxQuality: RenderOptions['fxQuality']) => {
        setRenderOptions((p) => ({ ...p, fxQuality }));
      },
      setBackgroundStyle: (backgroundStyle: RenderOptions['backgroundStyle']) => {
        setRenderOptions((p) => ({ ...p, backgroundStyle }));
      },
      injectPoke: (partId: string, vx = 6, vy = 2) => {
        physicsRef.current.injectPoke(partId, vx, vy);
      },
    };
    return () => {
      delete win.__studioDemo;
    };
  }, []);

  const drawLandmarksOverlay = useCallback(
    (landmarks: Array<{ x: number; y: number; z: number }>, privacyMode: boolean) => {
      const cv = overlayCanvasRef.current;
      if (!cv) return;
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, cv.width, cv.height);
      if (!landmarks.length) return;

      const drawContour = (indices: number[], color: string, lineWidth: number, closed = false) => {
        ctx.beginPath();
        let started = false;
        for (const idx of indices) {
          const lm = landmarks[idx];
          if (!lm) continue;
          const x = lm.x * cv.width;
          const y = lm.y * cv.height;
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        if (closed) ctx.closePath();
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
      };

      if (privacyMode) {
        const faceOval = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
        const leftEye = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7];
        const rightEye = [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382];
        const leftBrow = [70, 63, 105, 66, 107];
        const rightBrow = [300, 293, 334, 296, 336];
        const outerLip = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
        const noseBridge = [168, 6, 197, 195, 5, 4, 1];

        drawContour(faceOval, 'rgba(95, 211, 243, 0.45)', 1.2, true);
        drawContour(leftBrow, 'rgba(118, 204, 248, 0.85)', 1.5, false);
        drawContour(rightBrow, 'rgba(118, 204, 248, 0.85)', 1.5, false);
        drawContour(leftEye, 'rgba(110, 242, 76, 0.92)', 1.4, true);
        drawContour(rightEye, 'rgba(110, 242, 76, 0.92)', 1.4, true);
        drawContour(outerLip, 'rgba(95, 211, 243, 0.9)', 1.4, true);
        drawContour(noseBridge, 'rgba(95, 211, 243, 0.55)', 1.1, false);
      }

      ctx.fillStyle = privacyMode ? 'rgba(95, 211, 243, 0.5)' : 'rgba(95, 211, 243, 0.78)';
      const step = privacyMode ? 4 : 3;
      for (let i = 0; i < landmarks.length; i += step) {
        const lm = landmarks[i];
        ctx.beginPath();
        ctx.arc(lm.x * cv.width, lm.y * cv.height, privacyMode ? 1.1 : 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#6EF24C';
      const keyIndices = [33, 133, 159, 145, 362, 263, 386, 374, 13, 14, 61, 291, 1, 468, 473];
      for (const idx of keyIndices) {
        const lm = landmarks[idx];
        if (!lm) continue;
        ctx.beginPath();
        ctx.arc(lm.x * cv.width, lm.y * cv.height, privacyMode ? 2.4 : 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    []
  );

  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();
    let uiSyncAccum = 0;
    let lastDetectedState = false;
    let fpsFrames = 0;
    let fpsTimer = performance.now();

    const frame = (now: number) => {
      rafId = requestAnimationFrame(frame);
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      fpsFrames++;
      if (now - fpsTimer >= 600) {
        setRenderFps(Math.round((fpsFrames * 1000) / (now - fpsTimer)));
        fpsFrames = 0;
        fpsTimer = now;
      }

      if (targetExprRef.current) {
        const alpha = 1 - Math.exp(-11 * dt);
        let maxDiff = 0;
        for (const [k, targetVal] of Object.entries(targetExprRef.current)) {
          const id = k as ParamId;
          const cur = manualParamsRef.current[id];
          const next = lerp(cur, targetVal as number, alpha);
          manualParamsRef.current[id] = next;
          maxDiff = Math.max(maxDiff, Math.abs(next - (targetVal as number)));
        }
        if (maxDiff < 0.004) {
          for (const [k, targetVal] of Object.entries(targetExprRef.current)) {
            manualParamsRef.current[k as ParamId] = targetVal as number;
          }
          targetExprRef.current = null;
        }
      }

      const mode = trackingModeRef.current;
      const working: ParamValues = { ...manualParamsRef.current };
      let allowAutoBlink = true;

      if (mode === 'cursor') {
        const cAlpha = 1 - Math.exp(-8.5 * dt);
        cursorSmoothRef.current.x = lerp(cursorSmoothRef.current.x, cursorTargetRef.current.x, cAlpha);
        cursorSmoothRef.current.y = lerp(cursorSmoothRef.current.y, cursorTargetRef.current.y, cAlpha);
        const cx = cursorSmoothRef.current.x;
        const cy = cursorSmoothRef.current.y;

        working.ParamAngleX = cx * 36;
        working.ParamAngleY = cy * 26;
        working.ParamAngleZ = cx * -13.5;
        working.ParamBodyAngleX = cx * 16.5;
        working.ParamBodyAngleY = cy * 8.5;
        working.ParamBodyAngleZ = cx * -10.5;
        working.ParamEyeBallX = cx * 0.92;
        working.ParamEyeBallY = cy * 0.80;
        working.ParamArmL = -cx * 0.18 + cy * 0.10;
        working.ParamArmR = cx * 0.18 + cy * 0.10;
      } else if (mode === 'demo') {
        const t = now / 1000;
        working.ParamAngleX = Math.sin(t * 0.92) * 16 + Math.sin(t * 0.37) * 4;
        working.ParamAngleY = Math.sin(t * 1.2) * 8;
        working.ParamAngleZ = Math.cos(t * 0.78) * 7.5;
        working.ParamBodyAngleX = Math.sin(t * 0.92 - 0.35) * 7.5;
        working.ParamBodyAngleY = Math.sin(t * 1.2 - 0.4) * 3.5;
        working.ParamBodyAngleZ = Math.cos(t * 0.78 - 0.32) * 5.2;
        working.ParamArmL = Math.sin(t * 1.15) * 0.2;
        working.ParamArmR = Math.sin(t * 1.15 + 0.6) * 0.2;
        working.ParamEyeBallX = Math.sin(t * 1.35) * 0.7;
        working.ParamEyeBallY = Math.sin(t * 0.85) * 0.32;
        // Expressive multi-syllable conversational talking cadence (cycles A / I / U / E / O / M-B-P / smirk!)
        const phrasePhase = t * 0.72;
        const talkGate = Math.max(0, Math.min(1, (Math.sin(phrasePhase) + 0.25) * 1.4));
        const sylWave = Math.sin(t * 6.4) * 0.55 + Math.sin(t * 10.3 + 0.7) * 0.45;
        const syllable = Math.max(0, sylWave) * talkGate;
        const vowelCycle = (t * 1.35) % 5;
        const oWeight = Math.max(0, 1 - Math.abs(vowelCycle - 3.6) * 1.4) * talkGate;
        const uWeight = Math.max(0, 1 - Math.abs(vowelCycle - 2.3) * 1.6) * talkGate;
        const iWeight = Math.max(0, 1 - Math.abs(vowelCycle - 1.1) * 1.5) * talkGate;
        const mbpClosure = talkGate > 0.2 && sylWave < -0.35 ? Math.min(1, (-sylWave - 0.35) * 2.1) : 0;

        working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, syllable * 0.78 * (1 - mbpClosure * 0.9));
        working.ParamMouthFunnel = Math.max(working.ParamMouthFunnel, oWeight * 0.82);
        working.ParamMouthPucker = Math.max(working.ParamMouthPucker, uWeight * 0.76);
        working.ParamMouthShrug = Math.max(working.ParamMouthShrug, (iWeight * 0.52 + syllable * 0.16));
        working.ParamMouthPress = Math.max(working.ParamMouthPress, mbpClosure * 0.72);
        working.ParamMouthForm = lerp(
          working.ParamMouthForm,
          0.22 + iWeight * 0.65 - uWeight * 0.42 + Math.sin(t * 0.55) * 0.35,
          talkGate * 0.72
        );
        working.ParamMouthSmileAsym = Math.sin(t * 0.88) * 0.28 * talkGate;
      }

      let latestTelemetry: TrackingTelemetry | null = null;
      if (mode === 'webcam' && mockTrackingRef.current?.enabled) {
        const mock = mockTrackingRef.current;
        latestTelemetry = mock.telemetry;
        allowAutoBlink = false;
        Object.assign(working, mock.params);
        drawLandmarksOverlay(mock.landmarks, trackingConfigRef.current.privacyMode);
      } else if (mode === 'webcam' && trackerRef.current.isRunning()) {
        const { params: tracked, telemetry: tel } = trackerRef.current.step(
          trackingConfigRef.current
        );
        latestTelemetry = tel;
        const faceSeen = Boolean(tracked && tel.faceDetected);
        webcamEaseRef.current = Math.max(
          0,
          Math.min(1, webcamEaseRef.current + (faceSeen ? dt / 0.28 : -dt / 0.45))
        );
        const k = webcamEaseRef.current * webcamEaseRef.current * (3 - 2 * webcamEaseRef.current);
        if (tracked && k > 0.001) {
          allowAutoBlink = !faceSeen;
          for (const [key, val] of Object.entries(tracked)) {
            const id = key as ParamId;
            if (typeof val === 'number') {
              working[id] = lerp(working[id], val, k);
            }
          }
        }
        drawLandmarksOverlay(
          trackerRef.current.getLandmarks(),
          trackingConfigRef.current.privacyMode
        );
      } else {
        webcamEaseRef.current = 0;
      }

      if (audioActiveRef.current) {
        const lip = audioRef.current.getLipSyncFrame();
        if (lip.active) {
          working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, lip.open);
          working.ParamMouthFunnel = Math.max(working.ParamMouthFunnel, lip.funnel);
          working.ParamMouthPucker = Math.max(working.ParamMouthPucker, lip.pucker);
          working.ParamMouthShrug = Math.max(working.ParamMouthShrug, lip.shrug);
          working.ParamMouthPress = Math.max(working.ParamMouthPress, lip.press);
          const blendW = mode === 'webcam' ? 0.35 : 0.78;
          working.ParamMouthForm = lerp(working.ParamMouthForm, lip.form, blendW);
        }
      }

      // Mixel Showreel Director + 12 Procedural Motions + Multi-Act Autonomous Idle + 3-Phase Blink Curtain
      const mixelCfg = mixelConfigRef.current;
      showreelRef.current.step(dt * 1000);
      const motionOut = motionPlayerRef.current.step(dt);
      const isMotionOrUltBusy = Boolean(motionOut.activeId || showreelRef.current.activeId || ultimateRef.current.isActive());

      if (motionOut.activeId) {
        for (const [k, v] of Object.entries(motionOut.offsets)) {
          const id = k as ParamId;
          if (id === 'ParamEyeLOpen' || id === 'ParamEyeROpen') {
            working[id] = Math.min(working[id], v as number);
          } else {
            working[id] = clampParam(id, working[id] + (v as number));
          }
        }
      }

      const idleActOut = idleDirectorRef.current.step(
        dt,
        mixelCfg.autonomousIdleActs && mode === 'cursor',
        isMotionOrUltBusy
      );
      if (idleActOut.activeActLabel) {
        for (const [k, v] of Object.entries(idleActOut.offsets)) {
          const id = k as ParamId;
          working[id] = clampParam(id, working[id] + (v as number));
        }
        working.ParamEyeLOpen = clampParam('ParamEyeLOpen', working.ParamEyeLOpen * idleActOut.eyeLMul);
        working.ParamEyeROpen = clampParam('ParamEyeROpen', working.ParamEyeROpen * idleActOut.eyeRMul);
      }

      // Commercial 3-Phase Asymmetric Eyelid Curtain Blink Engine (replaces naive sine blink!)
      const blinkSample = stepBlinkDirector(blinkDirectorRef.current, now, dt, {
        enabled: physicsConfigRef.current.autoBlink && allowAutoBlink,
        slowMoScale: mixelCfg.blinkSlowMo ? 0.25 : 1.0,
      });
      if (blinkSample.isBlinking) {
        working.ParamEyeLOpen = clampParam('ParamEyeLOpen', working.ParamEyeLOpen * blinkSample.eyeLMul);
        working.ParamEyeROpen = clampParam('ParamEyeROpen', working.ParamEyeROpen * blinkSample.eyeRMul);
      }

      // 1-Click Per-Character Ultimate Choreography Timeline
      const ult = ultimateRef.current.step(dt);
      if (ult.active) {
        for (const [k, v] of Object.entries(ult.paramOverrides)) {
          const id = k as ParamId;
          working[id] = lerp(working[id], v as number, ult.intensity * 0.85);
        }
        if (ult.burstNow && rendererRef.current) {
          rendererRef.current.spawnFXBurst(
            ult.burstNow.type,
            ult.burstNow.canvasX,
            ult.burstNow.canvasY,
            ult.burstNow.count,
            ult.burstNow.color
          );
        }
      }

      // Audio-Reactive 32-Band Spectrum + Beat Pulse (works for Mic OR Built-in Demo Synth Beat!)
      const audioReactive = audioRef.current.getReactiveFrame();
      const combinedBeat = Math.min(
        1,
        audioReactive.beatPulse + ult.beatBoost * 0.75 + motionOut.bouncePulse + idleActOut.bouncePulse
      );
      if (combinedBeat > 0.05) {
        physicsRef.current.injectBeat(combinedBeat);
      }

      // Apply Ultimate + Mixel Motion/Idle Wind Gusts to true-gravity physics
      const windX = ult.windX + motionOut.windAdd * 2.2 + idleActOut.windAdd * 1.8;
      const windY = ult.windY;
      physicsRef.current.setExternalWind(windX, windY);

      // Mixel 3-phase blink director already applied blink envelope above -> pass allowAutoBlink=false to physics
      const finalParams = physicsRef.current.update(
        dt,
        working,
        physicsConfigRef.current,
        false
      );
      liveParamsRef.current = finalParams;

      // Automatic Facial Gesture Triggers (Wink -> Sparkles, Cheek Puff -> Steam, Surprise -> Shock, Angry -> Vein!)
      const curManifest = manifestRef.current;
      const gestureOut = gestureRef.current.update(
        dt,
        finalParams,
        curManifest
          ? {
              canvasWidth: curManifest.canvasWidth,
              canvasHeight: curManifest.canvasHeight,
              eyeLX: curManifest.eyeLCenter[0] * curManifest.canvasWidth,
              eyeLY: curManifest.eyeLCenter[1] * curManifest.canvasHeight,
              eyeRX: curManifest.eyeRCenter[0] * curManifest.canvasWidth,
              eyeRY: curManifest.eyeRCenter[1] * curManifest.canvasHeight,
              mouthX: curManifest.mouthCenter[0] * curManifest.canvasWidth,
              mouthY: curManifest.mouthCenter[1] * curManifest.canvasHeight,
            }
          : undefined
      );
      if (rendererRef.current && gestureOut.events.length > 0) {
        for (const ev of gestureOut.events) {
          if (ev.burstType === 'scatter') {
            rendererRef.current.applyParticleScatter(
              ev.canvasX,
              ev.canvasY,
              ev.impulseX ?? 0,
              ev.impulseY ?? 0,
              1.2
            );
          } else {
            rendererRef.current.spawnFXBurst(ev.burstType, ev.canvasX, ev.canvasY, ev.count, ev.color);
          }
        }
      }

      // Smoothly decay interactive cheek poke springs
      const pokeDecay = Math.exp(-8.5 * dt);
      cheekPokeRef.current.l *= pokeDecay;
      cheekPokeRef.current.r *= pokeDecay;

      // Optional Auto-Orbit Light Orb
      if (lightRef.current.autoOrbit) {
        const lt = now / 1000;
        lightRef.current.x = Math.sin(lt * 0.9) * 0.72;
        lightRef.current.y = 0.25 + Math.sin(lt * 1.8) * 0.36;
      }

      // Full 6-DoF Webcam Spatial Tracking (Z lean-in zoom + X/Y sway across the stage!)
      const isWebcamActive = mode === 'webcam' && latestTelemetry?.faceDetected;
      const targetLeanZoom = isWebcamActive && latestTelemetry?.leanZ ? latestTelemetry.leanZ * 0.24 : 0;
      const targetPosX = isWebcamActive && latestTelemetry?.posX ? latestTelemetry.posX * 0.095 : 0;
      const targetPosY = isWebcamActive && latestTelemetry?.posY ? latestTelemetry.posY * 0.065 : 0;
      const dofAlpha = 1 - Math.exp(-7.5 * dt);
      leanZoomRef.current = lerp(leanZoomRef.current, targetLeanZoom, dofAlpha);
      headPosPanRef.current.x = lerp(headPosPanRef.current.x, targetPosX, dofAlpha);
      headPosPanRef.current.y = lerp(headPosPanRef.current.y, targetPosY, dofAlpha);

      // Smart mobile auto-framing + Ultimate camera choreography + 6-DoF Webcam Lean/Sway!
      const sheetOpen = isMobileRef.current && mobileSheetRef.current !== null;
      const targetPanYOffset = sheetOpen
        ? mobileSheetRef.current === 'expr' || mobileSheetRef.current === 'params'
          ? 0.1
          : 0.08
        : 0;
      const camAlpha = 1 - Math.exp(-9 * dt);
      sheetAutoOffsetRef.current.panY = lerp(sheetAutoOffsetRef.current.panY, targetPanYOffset, camAlpha);
      sheetAutoOffsetRef.current.zoomAdd = lerp(sheetAutoOffsetRef.current.zoomAdd, 0, camAlpha);

      const baseOpts = renderOptionsRef.current;
      const effectiveOpts: RenderOptions = {
        ...baseOpts,
        zoom: baseOpts.zoom + sheetAutoOffsetRef.current.zoomAdd + ult.cameraZoomAdd + leanZoomRef.current,
        panX: baseOpts.panX + ult.cameraPanXAdd + headPosPanRef.current.x,
        panY: baseOpts.panY + sheetAutoOffsetRef.current.panY + ult.cameraPanYAdd + headPosPanRef.current.y,
      };

      const moodTint = EXPRESSION_MOOD_TINTS[activeExpressionRef.current] ?? [1, 1, 1];
      rendererRef.current?.render(finalParams, effectiveOpts, {
        characterId: activeCharacterRef.current,
        light: lightRef.current,
        audio: { ...audioReactive, beatPulse: combinedBeat },
        ultimateIntensity: ult.intensity,
        glitchPulse: ult.glitchPulse,
        bloomBoost: ult.bloomBoost,
        windX,
        windY,
        comic: {
          angerVein: gestureOut.angerVein,
          sweatdrop: gestureOut.sweatdrop,
          shockLines: gestureOut.shockLines,
          gloomShadow: gestureOut.gloomShadow,
          heartEyes: gestureOut.heartEyes,
        },
        moodTint,
        cheekPokeL: cheekPokeRef.current.l,
        cheekPokeR: cheekPokeRef.current.r,
        eyeContacts: mixelCfg.eyeContacts,
        browThroughBangs: mixelCfg.browThroughBangs,
        dt,
      });

      uiSyncAccum += dt;
      const detectedChanged =
        latestTelemetry !== null && latestTelemetry.faceDetected !== lastDetectedState;
      if (uiSyncAccum >= 0.066 || detectedChanged) {
        if (uiSyncAccum >= 0.066) {
          uiSyncAccum = 0;
          setUiParams({ ...finalParams });
          setUltimateActive(ultimateRef.current.isActive());
          setActiveMotionId(motionPlayerRef.current.activeId);
          setActiveShowreelId(showreelRef.current.activeId);
          setActiveIdleActLabel(idleActOut.activeActLabel);
          if (recorderRef.current.isRecording) {
            setRecordingMs(recorderRef.current.elapsedMs);
          }
          if (lightRef.current.autoOrbit && renderOptionsRef.current.lightOrbVisible) {
            setLightOrbUiPos({
              x: lightRef.current.x * 0.5 + 0.5,
              y: 0.5 - lightRef.current.y * 0.5,
              autoOrbit: true,
            });
          }
        }
        if (latestTelemetry) {
          lastDetectedState = latestTelemetry.faceDetected;
          setTelemetry(latestTelemetry);
        }
      }
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [drawLandmarksOverlay]);

  const startWebcam = useCallback(async () => {
    if (!videoRef.current) return;
    setCameraStarting(true);
    setTelemetry((prev) => ({ ...prev, error: undefined }));
    try {
      await trackerRef.current.start(videoRef.current);
      setTrackingMode('webcam');
      setTelemetry((prev) => ({ ...prev, active: true, error: undefined }));
      showToast(t.toastTrackingOn);
    } catch (err) {
      const msg = err instanceof Error ? err.message : t.toastCameraFailed;
      setTelemetry((prev) => ({ ...prev, active: false, faceDetected: false, error: msg }));
      showToast(t.toastCameraFailed);
    } finally {
      setCameraStarting(false);
    }
  }, [showToast, t.toastCameraFailed, t.toastTrackingOn]);

  const stopWebcam = useCallback(() => {
    trackerRef.current.stop();
    setTelemetry((prev) => ({
      ...prev,
      active: false,
      faceDetected: false,
      fps: 0,
      error: undefined,
    }));
    if (trackingModeRef.current === 'webcam') {
      setTrackingMode('cursor');
    }
    showToast(t.toastTrackingOff);
  }, [showToast, t.toastTrackingOff]);

  const handleToggleCamera = useCallback(() => {
    if (trackerRef.current.isRunning()) {
      stopWebcam();
    } else {
      void startWebcam();
    }
  }, [startWebcam, stopWebcam]);

  const handleChangeMode = useCallback(
    (mode: TrackingMode) => {
      setTrackingMode(mode);
      if (mode === 'webcam' && !trackerRef.current.isRunning()) {
        if (isMobileRef.current) {
          setMobileSheet('tracking');
        }
        void startWebcam();
      }
    },
    [startWebcam]
  );

  const handleSelectExpression = useCallback((id: string) => {
    setActiveExpressionId(id);
    setActiveVowelId(null);
    targetExprRef.current = resolveMixelExpression(id, mixelConfigRef.current.expressionIntensity);
  }, []);

  const handleChangeMixelConfig = useCallback((patch: Partial<MixelStudioConfig>) => {
    setMixelConfig((prev) => {
      const next = { ...prev, ...patch };
      if (patch.expressionIntensity !== undefined) {
        targetExprRef.current = resolveMixelExpression(activeExpressionRef.current, patch.expressionIntensity);
      }
      if (patch.lightingPreset && MIXEL_LIGHTING_PRESETS[patch.lightingPreset]) {
        const lp = MIXEL_LIGHTING_PRESETS[patch.lightingPreset].light;
        lightRef.current = { ...lp };
        setLightOrbUiPos({ x: lp.x * 0.5 + 0.5, y: 0.5 - lp.y * 0.5, autoOrbit: lp.autoOrbit });
      }
      return next;
    });
  }, []);

  const handlePlayMotion = useCallback((id: MixelMotionId) => {
    motionPlayerRef.current.play(id);
    setActiveMotionId(id);
  }, []);

  const handlePlayShowreel = useCallback((id: MixelShowreelId) => {
    showreelRef.current.start(id, {
      onExpression: (exprId) => {
        setActiveExpressionId(exprId);
        setActiveVowelId(null);
        targetExprRef.current = resolveMixelExpression(exprId, mixelConfigRef.current.expressionIntensity);
      },
      onMotion: (motionId) => {
        motionPlayerRef.current.play(motionId);
        setActiveMotionId(motionId);
      },
    });
    setActiveShowreelId(id);
  }, []);

  const handleStopShowreel = useCallback(() => {
    showreelRef.current.stop();
    setActiveShowreelId(null);
  }, []);

  const handleTestBlink = useCallback((doubleBlink = false) => {
    triggerManualBlink(blinkDirectorRef.current, doubleBlink);
  }, []);

  const handleToggleRecord = useCallback(async () => {
    if (recorderRef.current.isRecording) {
      try {
        const res = await recorderRef.current.stop();
        setIsRecording(false);
        setRecordingMs(0);
        downloadRecording(res, `${customRigName ?? activeCharacterId}-mixel-${Date.now()}`);
        showToast(`Saved ${res.ext.toUpperCase()} (${(res.durationMs / 1000).toFixed(1)}s)`);
      } catch (err) {
        setIsRecording(false);
        showToast(err instanceof Error ? err.message : 'Recording failed');
      }
    } else if (canvasRef.current) {
      try {
        const info = recorderRef.current.start(canvasRef.current, { fps: 60, tightCrop: false });
        setIsRecording(true);
        setRecordingMs(0);
        showToast(`Recording ${info.width}x${info.height} ${info.ext.toUpperCase()}...`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Recorder unavailable');
      }
    }
  }, [activeCharacterId, customRigName, showToast]);

  const handleUploadLocalImage = useCallback(
    async (file: File) => {
      try {
        setLoading(true);
        const rig = await decomposeImageToRigManifest(file, file.name.replace(/\.[^.]+$/, ''));
        setManifest(rig);
        setCustomRigName(rig.modelName);
        const nextParts: Record<string, { visible: boolean; opacity: number }> = {};
        for (const p of rig.parts) nextParts[p.id] = { visible: p.visible, opacity: p.opacity };
        setPartStates(nextParts);
        physicsRef.current.reset();
        await rendererRef.current?.loadRig(rig);
        showToast(`Zero-Key 5-Layer Rig Ready: ${rig.modelName}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Local split failed');
      } finally {
        setLoading(false);
      }
    },
    [showToast]
  );

  const handleCopyObsUrl = useCallback(() => {
    const url = new URL(window.location.href);
    url.searchParams.set('clean', '1');
    url.searchParams.set('bg', 'chroma');
    url.searchParams.set('mode', 'webcam');
    url.searchParams.set('avatar', activeCharacterId);
    void navigator.clipboard?.writeText(url.toString());
    showToast('Copied OBS Browser Source URL (?clean=1&bg=chroma)');
  }, [activeCharacterId, showToast]);

  // Global hotkeys (1-9 Moods, B = Test Blink, H = Clean OBS Mode) + Ctrl+V Paste Image Local Split!
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'h' || e.key === 'H') {
        setCleanMode((v) => !v);
        return;
      }
      if (e.key === 'b' || e.key === 'B') {
        triggerManualBlink(blinkDirectorRef.current, false);
        return;
      }
      const mood = MIXEL_MOOD_PRESETS.find((m) => m.hotkey === e.key);
      if (mood) {
        handleSelectExpression(mood.id);
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) {
            void handleUploadLocalImage(f);
            break;
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onPaste);
    };
  }, [handleSelectExpression, handleUploadLocalImage]);

  const handleSelectVowel = useCallback((vowel: VowelPreset) => {
    setActiveVowelId(vowel.id);
    targetExprRef.current = { ...vowel.params };
  }, []);

  const handleChangeParam = useCallback((id: ParamId, value: number) => {
    targetExprRef.current = null;
    manualParamsRef.current[id] = value;
    setUiParams((prev) => ({ ...prev, [id]: value }));
    if (
      (trackingModeRef.current === 'cursor' || trackingModeRef.current === 'demo') &&
      (id.startsWith('ParamAngle') ||
        id.startsWith('ParamBody') ||
        id.startsWith('ParamEyeBall') ||
        id.startsWith('ParamArm'))
    ) {
      setTrackingMode('manual');
    }
  }, []);

  const handleResetParams = useCallback(() => {
    const def = createDefaultParams();
    manualParamsRef.current = def;
    targetExprRef.current = null;
    physicsRef.current.reset();
    setActiveExpressionId('default');
    setActiveVowelId('REST');
    setUiParams(def);
    showToast(t.toastParamsReset);
  }, [showToast, t.toastParamsReset]);

  const handleResetView = useCallback(() => {
    setRenderOptions((p) => ({
      ...p,
      zoom: isMobileRef.current ? 1.18 : 0.88,
      panX: 0,
      panY: isMobileRef.current ? -0.02 : -0.06,
    }));
  }, []);

  const handleToggleAudioLipSync = useCallback(async () => {
    if (audioActive) {
      audioRef.current.stop();
      setAudioActive(false);
      setDemoBeatActive(false);
      showToast(t.toastAudioOff);
    } else {
      try {
        if (demoBeatActive) {
          audioRef.current.stopDemoBeat();
          setDemoBeatActive(false);
        }
        await audioRef.current.start();
        setAudioActive(true);
        showToast(t.toastAudioOn);
      } catch {
        showToast(t.toastMicDenied);
      }
    }
  }, [audioActive, demoBeatActive, showToast, t.toastAudioOff, t.toastAudioOn, t.toastMicDenied]);

  const handleToggleDemoBeat = useCallback(() => {
    if (demoBeatActive) {
      audioRef.current.stopDemoBeat();
      setDemoBeatActive(false);
    } else {
      if (audioActive) {
        audioRef.current.stop();
        setAudioActive(false);
      }
      audioRef.current.startDemoBeat();
      setDemoBeatActive(true);
    }
  }, [audioActive, demoBeatActive]);

  const handleTriggerUltimate = useCallback(() => {
    if (ultimateRef.current.isActive()) {
      ultimateRef.current.stop();
      setUltimateActive(false);
    } else {
      ultimateRef.current.trigger(activeCharacterRef.current, false);
      setUltimateActive(true);
    }
  }, []);

  const handleToggleLightOrb = useCallback(() => {
    setRenderOptions((prev) => ({ ...prev, lightOrbVisible: !prev.lightOrbVisible }));
  }, []);

  const handleCycleFxQuality = useCallback(() => {
    setRenderOptions((prev) => {
      const next = prev.fxQuality === 'ultra' ? 'balanced' : prev.fxQuality === 'balanced' ? 'classic' : 'ultra';
      return { ...prev, fxQuality: next, particlesEnabled: next !== 'classic' };
    });
  }, []);

  const handleSnapshot = useCallback(() => {
    const dataUrl = rendererRef.current?.captureSnapshot();
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${activeCharacterId}-live2d-${Date.now()}.png`;
    a.click();
    showToast('已保存快照');
  }, [activeCharacterId, showToast]);

  const handleExportRigJson = useCallback(() => {
    if (!manifest) return;
    const payload = {
      ...manifest,
      currentParams: liveParamsRef.current,
      physicsConfig,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeCharacterId}-live2d-rig.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出 Rig 配置');
  }, [activeCharacterId, manifest, physicsConfig, showToast]);

  // Desktop mouse wheel & drag pan
  const handleStageWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.07 : 0.93;
    setRenderOptions((prev) => ({
      ...prev,
      zoom: Math.max(0.55, Math.min(2.6, prev.zoom * factor)),
    }));
  };

  const handleStageMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    isDraggingRef.current = true;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: renderOptions.panX,
      panY: renderOptions.panY,
    };
  };

  const handleStageMouseMove = (e: React.MouseEvent) => {
    if (!isDraggingRef.current) return;
    const dx = ((e.clientX - dragStartRef.current.x) / window.innerWidth) * 2;
    const dy = -((e.clientY - dragStartRef.current.y) / window.innerHeight) * 2;
    setRenderOptions((prev) => ({
      ...prev,
      panX: Math.max(-0.8, Math.min(0.8, dragStartRef.current.panX + dx)),
      panY: Math.max(-0.8, Math.min(0.8, dragStartRef.current.panY + dy)),
    }));
  };

  const handleStageMouseUp = (e: React.MouseEvent) => {
    if (isDraggingRef.current && Math.hypot(e.clientX - dragStartRef.current.x, e.clientY - dragStartRef.current.y) < 6) {
      // Quick click poke interaction on avatar (cheek poke / ahoge flick / hair / cape / bust!)
      if (rendererRef.current) {
        const hit = rendererRef.current.hitTestPointer(
          e.clientX,
          e.clientY,
          renderOptionsRef.current,
          activeCharacterRef.current
        );
        if (hit.partId === 'cheek_L' || hit.partId === 'cheek_R') {
          if (hit.partId === 'cheek_L') cheekPokeRef.current.l = 1.0;
          else cheekPokeRef.current.r = 1.0;
          rendererRef.current.spawnFXBurst('hearts', hit.canvasX, hit.canvasY, 8);
          physicsRef.current.injectPoke('hair_bangs', hit.partId === 'cheek_L' ? -3.5 : 3.5, -2.0);
        } else if (hit.partId) {
          physicsRef.current.injectPoke(hit.partId, (Math.random() - 0.5) * 9, -4.5);
          rendererRef.current.spawnFXBurst(
            activeCharacterRef.current === 'goth' ? 'petals' : activeCharacterRef.current === 'punk' ? 'sparks' : 'sparkle',
            hit.canvasX,
            hit.canvasY,
            10
          );
        }
      }
    }
    isDraggingRef.current = false;
  };

  // Mobile native multi-touch gestures: 1-finger follow/pan, 2-finger pinch-zoom & pan, double-tap reset
  const handleStageTouchStart = (e: React.TouchEvent) => {
    const g = touchGestureRef.current;
    if (e.touches.length === 1) {
      const t = e.touches[0];
      const now = Date.now();
      if (now - g.lastTapTime < 280) {
        handleResetView();
        g.lastTapTime = 0;
        g.mode = 'none';
        return;
      }
      g.lastTapTime = now;
      g.mode = 'single';
      g.startX = t.clientX;
      g.startY = t.clientY;
      g.startPanX = renderOptionsRef.current.panX;
      g.startPanY = renderOptionsRef.current.panY;

      if (trackingModeRef.current === 'cursor') {
        const nx = (t.clientX / window.innerWidth) * 2 - 1;
        const ny = -((t.clientY / window.innerHeight) * 2 - 1);
        cursorTargetRef.current = {
          x: Math.max(-1, Math.min(1, nx)),
          y: Math.max(-1, Math.min(1, ny)),
        };
      }
    } else if (e.touches.length === 2) {
      const [t0, t1] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      g.mode = 'pinch';
      g.startDist = Math.max(10, dist);
      g.startZoom = renderOptionsRef.current.zoom;
      g.startX = (t0.clientX + t1.clientX) * 0.5;
      g.startY = (t0.clientY + t1.clientY) * 0.5;
      g.startPanX = renderOptionsRef.current.panX;
      g.startPanY = renderOptionsRef.current.panY;
    }
  };

  const handleStageTouchMove = (e: React.TouchEvent) => {
    const g = touchGestureRef.current;
    if (g.mode === 'single' && e.touches.length === 1) {
      const t = e.touches[0];
      if (trackingModeRef.current === 'cursor') {
        const nx = (t.clientX / window.innerWidth) * 2 - 1;
        const ny = -((t.clientY / window.innerHeight) * 2 - 1);
        cursorTargetRef.current = {
          x: Math.max(-1, Math.min(1, nx)),
          y: Math.max(-1, Math.min(1, ny)),
        };
      } else {
        const dx = ((t.clientX - g.startX) / window.innerWidth) * 2;
        const dy = -((t.clientY - g.startY) / window.innerHeight) * 2;
        setRenderOptions((prev) => ({
          ...prev,
          panX: Math.max(-0.85, Math.min(0.85, g.startPanX + dx)),
          panY: Math.max(-0.85, Math.min(0.85, g.startPanY + dy)),
        }));
      }
    } else if (g.mode === 'pinch' && e.touches.length === 2) {
      const [t0, t1] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      const midX = (t0.clientX + t1.clientX) * 0.5;
      const midY = (t0.clientY + t1.clientY) * 0.5;
      const nextZoom = Math.max(0.55, Math.min(2.6, g.startZoom * (dist / g.startDist)));
      const dx = ((midX - g.startX) / window.innerWidth) * 2;
      const dy = -((midY - g.startY) / window.innerHeight) * 2;
      setRenderOptions((prev) => ({
        ...prev,
        zoom: nextZoom,
        panX: Math.max(-0.85, Math.min(0.85, g.startPanX + dx)),
        panY: Math.max(-0.85, Math.min(0.85, g.startPanY + dy)),
      }));
    }
  };

  const handleStageTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length === 0) {
      touchGestureRef.current.mode = 'none';
    }
  };

  const stageBgClass =
    renderOptions.backgroundStyle === 'transparent'
      ? 'checker-backdrop'
      : renderOptions.backgroundStyle === 'studio'
        ? 'studio-stage-grid'
        : '';

  const stageBgStyle: React.CSSProperties =
    renderOptions.backgroundStyle === 'dark'
      ? { background: 'radial-gradient(circle at 50% 40%, #17223a 0%, #090d16 100%)' }
      : renderOptions.backgroundStyle === 'chroma'
        ? { background: '#00b140' }
        : {};

  return (
    <div className="relative w-screen h-[100dvh] overflow-hidden select-none">
      {/* Desktop Chrome (>= 1024px) — Hidden cleanly in OBS Clean Mode (?clean=1 or hotkey H) */}
      {!cleanMode && !isMobile && (
        <>
          <TopToolbar
            activeCharacterId={activeCharacterId}
            onSelectCharacter={setActiveCharacterId}
            trackingMode={trackingMode}
            onChangeMode={handleChangeMode}
            renderOptions={renderOptions}
            onChangeRenderOptions={(patch) => setRenderOptions((p) => ({ ...p, ...patch }))}
            theme={theme}
            onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            onSnapshot={handleSnapshot}
            faceDetected={telemetry.faceDetected}
            ultimateActive={ultimateActive}
            onTriggerUltimate={handleTriggerUltimate}
            demoBeatActive={demoBeatActive}
            onToggleDemoBeat={handleToggleDemoBeat}
            onToggleLightOrb={handleToggleLightOrb}
            onCycleFxQuality={handleCycleFxQuality}
            isRecording={isRecording}
            recordingMs={recordingMs}
            onToggleRecord={() => void handleToggleRecord()}
            onUploadLocalImage={(file) => void handleUploadLocalImage(file)}
            onCopyObsUrl={handleCopyObsUrl}
            customRigName={customRigName}
          />

          <TrackingDock
            activeExpressionId={activeExpressionId}
            onSelectExpression={handleSelectExpression}
            activeVowelId={activeVowelId}
            onSelectVowel={handleSelectVowel}
            mixelConfig={mixelConfig}
            onChangeMixelConfig={handleChangeMixelConfig}
            activeMotionId={activeMotionId}
            onPlayMotion={handlePlayMotion}
            activeShowreelId={activeShowreelId}
            onPlayShowreel={handlePlayShowreel}
            onStopShowreel={handleStopShowreel}
            onTestBlink={handleTestBlink}
            activeIdleActLabel={activeIdleActLabel}
            trackingConfig={trackingConfig}
            onChangeTrackingConfig={(patch) => setTrackingConfig((c) => ({ ...c, ...patch }))}
            telemetry={telemetry}
            cameraStarting={cameraStarting}
            onToggleCamera={handleToggleCamera}
            onCalibrate={() => {
              trackerRef.current.calibrateNeutral();
              showToast('已校准');
            }}
            onToggleAudioLipSync={() => void handleToggleAudioLipSync()}
            audioActive={audioActive}
            videoRef={videoRef}
            overlayCanvasRef={overlayCanvasRef}
          />

          <InspectorPanel
            params={uiParams}
            onChangeParam={handleChangeParam}
            onResetParams={handleResetParams}
            manifest={manifest}
            partStates={partStates}
            onChangePartState={(id, patch) =>
              setPartStates((prev) => ({
                ...prev,
                [id]: { ...(prev[id] ?? { visible: true, opacity: 1 }), ...patch },
              }))
            }
            physicsConfig={physicsConfig}
            onChangePhysics={(patch) => setPhysicsConfig((p) => ({ ...p, ...patch }))}
            onExportRigJson={handleExportRigJson}
          />
        </>
      )}

      {/* Mobile & Compact Tablet Chrome (< 1024px) */}
      {!cleanMode && isMobile && (
        <MobileStudioChrome
          activeCharacterId={activeCharacterId}
          onSelectCharacter={setActiveCharacterId}
          activeSheet={mobileSheet}
          onChangeSheet={setMobileSheet}
          trackingMode={trackingMode}
          onChangeMode={handleChangeMode}
          renderOptions={renderOptions}
          onChangeRenderOptions={(patch) => setRenderOptions((p) => ({ ...p, ...patch }))}
          onResetView={handleResetView}
          theme={theme}
          onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          onSnapshot={handleSnapshot}
          renderFps={renderFps}
          ultimateActive={ultimateActive}
          onTriggerUltimate={handleTriggerUltimate}
          demoBeatActive={demoBeatActive}
          onToggleDemoBeat={handleToggleDemoBeat}
          onToggleLightOrb={handleToggleLightOrb}
          onCycleFxQuality={handleCycleFxQuality}
          isRecording={isRecording}
          recordingMs={recordingMs}
          onToggleRecord={() => void handleToggleRecord()}
          onUploadLocalImage={(file) => void handleUploadLocalImage(file)}
          onCopyObsUrl={handleCopyObsUrl}
          mixelConfig={mixelConfig}
          onChangeMixelConfig={handleChangeMixelConfig}
          activeMotionId={activeMotionId}
          onPlayMotion={handlePlayMotion}
          activeShowreelId={activeShowreelId}
          onPlayShowreel={handlePlayShowreel}
          onStopShowreel={handleStopShowreel}
          onTestBlink={handleTestBlink}
          activeExpressionId={activeExpressionId}
          onSelectExpression={handleSelectExpression}
          activeVowelId={activeVowelId}
          onSelectVowel={handleSelectVowel}
          trackingConfig={trackingConfig}
          onChangeTrackingConfig={(patch) => setTrackingConfig((c) => ({ ...c, ...patch }))}
          telemetry={telemetry}
          cameraStarting={cameraStarting}
          onToggleCamera={handleToggleCamera}
          onCalibrate={() => {
            trackerRef.current.calibrateNeutral();
            showToast('已校准');
          }}
          onToggleAudioLipSync={() => void handleToggleAudioLipSync()}
          audioActive={audioActive}
          videoRef={videoRef}
          overlayCanvasRef={overlayCanvasRef}
          params={uiParams}
          onChangeParam={handleChangeParam}
          onResetParams={handleResetParams}
          manifest={manifest}
          partStates={partStates}
          onChangePartState={(id, patch) =>
            setPartStates((prev) => ({
              ...prev,
              [id]: { ...(prev[id] ?? { visible: true, opacity: 1 }), ...patch },
            }))
          }
          physicsConfig={physicsConfig}
          onChangePhysics={(patch) => setPhysicsConfig((p) => ({ ...p, ...patch }))}
          onExportRigJson={handleExportRigJson}
        />
      )}

      {/* Full-Bleed Live2D WebGL2 Stage (Mouse + Multi-Touch + Drag-and-Drop Zero-Key Image Split!) */}
      <main
        className={`relative w-full h-full flex items-center justify-center touch-none cursor-grab active:cursor-grabbing ${stageBgClass}`}
        style={stageBgStyle}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer?.files?.[0];
          if (f && f.type.startsWith('image/')) {
            void handleUploadLocalImage(f);
          }
        }}
        onWheel={handleStageWheel}
        onMouseDown={handleStageMouseDown}
        onMouseMove={handleStageMouseMove}
        onMouseUp={handleStageMouseUp}
        onMouseLeave={handleStageMouseUp}
        onDoubleClick={handleResetView}
        onTouchStart={handleStageTouchStart}
        onTouchMove={handleStageTouchMove}
        onTouchEnd={handleStageTouchEnd}
        onTouchCancel={handleStageTouchEnd}
      >
        <canvas ref={canvasRef} className="w-full h-full block relative z-10" />

        {/* Interactive Draggable 2.5D Studio Light Orb */}
        {renderOptions.lightOrbVisible && (
          <div
            className="fixed z-30 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-1.5 pointer-events-auto"
            style={{
              left: `${Math.max(12, Math.min(88, lightOrbUiPos.x * 100))}%`,
              top: `${Math.max(14, Math.min(84, lightOrbUiPos.y * 100))}%`,
            }}
          >
            <button
              type="button"
              onMouseDown={(e) => {
                e.stopPropagation();
                isDraggingOrbRef.current = true;
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                lightRef.current.autoOrbit = !lightRef.current.autoOrbit;
                setLightOrbUiPos((prev) => ({ ...prev, autoOrbit: lightRef.current.autoOrbit }));
              }}
              title="Drag to orbit 2.5D light · Double-click for Auto-Orbit"
              className="w-11 h-11 rounded-full flex items-center justify-center cursor-move transition-transform hover:scale-110 active:scale-95"
              style={{
                background: 'radial-gradient(circle at 35% 35%, #ffffff 0%, #fde68a 45%, rgba(251,191,36,0.45) 100%)',
                boxShadow: '0 0 28px rgba(251, 191, 36, 0.85), inset 0 0 8px rgba(255,255,255,0.9)',
                border: '2px solid rgba(255,255,255,0.92)',
              }}
            >
              <Sun className="w-5 h-5 text-amber-700" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                lightRef.current.autoOrbit = !lightRef.current.autoOrbit;
                setLightOrbUiPos((prev) => ({ ...prev, autoOrbit: lightRef.current.autoOrbit }));
              }}
              className="px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer hig-material"
              style={{
                color: lightOrbUiPos.autoOrbit
                  ? 'var(--md-sys-color-primary)'
                  : 'var(--md-sys-color-on-surface)',
              }}
            >
              {lightOrbUiPos.autoOrbit ? 'Orbit ON' : 'Auto-Orbit'}
            </button>
          </div>
        )}

        {loading && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3">
            <div className="w-10 h-10 rounded-full border-[3px] border-[var(--md-sys-color-primary)] border-t-transparent animate-spin" />
            <p className="text-[13px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              {t.loadingModel}
            </p>
          </div>
        )}

        {loadError && (
          <div
            className="absolute z-20 px-4 py-3 rounded-[16px] text-[13px] font-medium"
            style={{
              background: 'var(--md-sys-color-error-container)',
              color: 'var(--md-sys-color-on-error-container)',
            }}
          >
            {t.loadFailed}: {loadError}
          </div>
        )}

        {/* Desktop Floating Bottom Stage HUD Pill */}
        {!cleanMode && !isMobile && (
          <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 h-10 px-2 rounded-full hig-material flex items-center gap-1">
            <button
              type="button"
              onClick={() =>
                setRenderOptions((p) => ({ ...p, zoom: Math.max(0.55, p.zoom - 0.12) }))
              }
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              title={t.zoomOut}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>

            <span className="font-mono-num text-[11px] font-semibold w-11 text-center">
              {Math.round(renderOptions.zoom * 100)}%
            </span>

            <button
              type="button"
              onClick={() =>
                setRenderOptions((p) => ({ ...p, zoom: Math.min(2.6, p.zoom + 0.12) }))
              }
              className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              title={t.zoomIn}
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>

            <div className="w-px h-4 mx-1" style={{ background: 'var(--hig-separator)' }} />

            <button
              type="button"
              onClick={handleResetView}
              className="md3-interactive px-2 h-7 rounded-full text-[11px] font-medium flex items-center gap-1 cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
              title={t.recenter}
            >
              <Maximize2 className="w-3 h-3" />
              <span>{t.recenter}</span>
            </button>

            <div className="w-px h-4 mx-1" style={{ background: 'var(--hig-separator)' }} />

            <div className="flex items-center gap-1.5 px-2 text-[11px] font-mono-num text-[var(--md-sys-color-on-surface-variant)]">
              <span className="w-2 h-2 rounded-full" style={{ background: '#49C936' }} />
              <span>{renderFps} FPS</span>
            </div>
          </div>
        )}
      </main>

      {/* Adaptive Toast Notification (Top on mobile so never blocked by sheets, bottom on desktop) */}
      {toastMsg && (
        <div
          className="fixed left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-full hig-material-elevated flex items-center gap-2 text-[12px] font-medium whitespace-nowrap"
          style={{
            color: 'var(--md-sys-color-on-surface)',
            ...(isMobile
              ? { top: 'calc(max(8px, env(safe-area-inset-top)) + 58px)' }
              : { bottom: '64px' }),
          }}
        >
          <Sparkles className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)]" />
          <span>{toastMsg}</span>
        </div>
      )}
    </div>
  );
}

export default App;
