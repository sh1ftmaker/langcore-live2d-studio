import React, { useRef, useState } from 'react';
import {
  Camera,
  Circle,
  Clapperboard,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  FlipHorizontal2,
  Grid3X3,
  Hand,
  ImagePlus,
  Layers,
  Lightbulb,
  Maximize2,
  Mic,
  MicOff,
  Moon,
  Music,
  Play,
  RotateCcw,
  Shield,
  Sliders,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Square,
  Sun,
  Tv,
  Video,
  VideoOff,
  Wind,
  X,
  Zap,
  AlertCircle,
  CheckCircle2,
  ZoomIn,
} from 'lucide-react';
import {
  PARAM_DEFINITIONS,
  STUDIO_CHARACTERS,
  VOWEL_PRESETS,
  type FaceTrackingConfig,
  type Live2DPartMeta,
  type MixelMotionId,
  type MixelShowreelId,
  type MixelStudioConfig,
  type ParamGroupId,
  type ParamId,
  type ParamValues,
  type PhysicsConfig,
  type RenderOptions,
  type RigManifest,
  type StudioCharacter,
  type TrackingMode,
  type TrackingTelemetry,
  type VowelPreset,
} from '../types/live2d';
import {
  MIXEL_EYE_CONTACT_PRESETS,
  MIXEL_MOOD_PRESETS,
  MIXEL_MOTION_PRESETS,
  MIXEL_SHOWREELS,
} from '../engine/mixelDirector';
import { StudioSlider } from './StudioSlider';
import { useI18n } from '../i18n/translations';
import { LanguageSwitcher } from './LanguageSwitcher';
import { BrandLinkWithGuide, GitHubLogoIcon, GITHUB_REPO_URL, XLogoIcon, X_POST_URL } from './BrandLinkWithGuide';
import { PartPreviewModal } from './PartPreviewModal';

export type MobileSheetId = 'expr' | 'tracking' | 'params' | 'parts' | 'physics' | null;
type PartFilter = 'all' | 'face' | 'hair' | 'body' | 'accessory';

export interface MobileStudioChromeProps {
  activeCharacterId: StudioCharacter['id'];
  onSelectCharacter: (id: StudioCharacter['id']) => void;
  activeSheet: MobileSheetId;
  onChangeSheet: (sheet: MobileSheetId) => void;
  trackingMode: TrackingMode;
  onChangeMode: (mode: TrackingMode) => void;
  renderOptions: RenderOptions;
  onChangeRenderOptions: (patch: Partial<RenderOptions>) => void;
  onResetView: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onSnapshot: () => void;
  renderFps: number;
  // Stage FX controls
  ultimateActive?: boolean;
  onTriggerUltimate?: () => void;
  demoBeatActive?: boolean;
  onToggleDemoBeat?: () => void;
  onToggleLightOrb?: () => void;
  onCycleFxQuality?: () => void;
  // Expressions & vowels
  activeExpressionId: string;
  onSelectExpression: (id: string) => void;
  activeVowelId: VowelPreset['id'] | null;
  onSelectVowel: (vowel: VowelPreset) => void;
  // Face tracking
  trackingConfig: FaceTrackingConfig;
  onChangeTrackingConfig: (patch: Partial<FaceTrackingConfig>) => void;
  telemetry: TrackingTelemetry;
  cameraStarting: boolean;
  onToggleCamera: () => void;
  onCalibrate: () => void;
  onToggleAudioLipSync: () => void;
  audioActive: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  overlayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  // Inspector (params / parts / physics)
  params: ParamValues;
  onChangeParam: (id: ParamId, value: number) => void;
  onResetParams: () => void;
  manifest: RigManifest | null;
  partStates: Record<string, { visible: boolean; opacity: number }>;
  onChangePartState: (id: string, patch: { visible?: boolean; opacity?: number }) => void;
  physicsConfig: PhysicsConfig;
  onChangePhysics: (patch: Partial<PhysicsConfig>) => void;
  onExportRigJson: () => void;
  // Mixel Lab controls
  isRecording?: boolean;
  recordingMs?: number;
  onToggleRecord?: () => void;
  onUploadLocalImage?: (file: File) => void;
  onCopyObsUrl?: () => void;
  mixelConfig?: MixelStudioConfig;
  onChangeMixelConfig?: (patch: Partial<MixelStudioConfig>) => void;
  activeMotionId?: MixelMotionId | null;
  onPlayMotion?: (id: MixelMotionId) => void;
  activeShowreelId?: MixelShowreelId | null;
  onPlayShowreel?: (id: MixelShowreelId) => void;
  onStopShowreel?: () => void;
  onTestBlink?: (doubleBlink?: boolean) => void;
}

const DEFAULT_MOBILE_MIXEL_CONFIG: MixelStudioConfig = {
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
};

function formatMobileRecTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

const MODE_ITEMS: Array<{ id: TrackingMode; label: string; icon: React.ReactNode }> = [
  { id: 'cursor', label: '跟随', icon: <Hand className="w-3.5 h-3.5" /> },
  { id: 'demo', label: '演示', icon: <Sparkles className="w-3.5 h-3.5" /> },
  { id: 'webcam', label: '面捕', icon: <Video className="w-3.5 h-3.5" /> },
  { id: 'manual', label: '手动', icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
];

const BG_CYCLE: Array<{ id: RenderOptions['backgroundStyle']; label: string }> = [
  { id: 'stage', label: '舞台' },
  { id: 'studio', label: '网格' },
  { id: 'dark', label: '暗夜' },
  { id: 'transparent', label: '透明' },
  { id: 'chroma', label: '绿幕' },
];

const FX_CYCLE: Array<{ id: RenderOptions['fxQuality']; code: string; label: string }> = [
  { id: 'ultra', code: 'U', label: 'Ultra' },
  { id: 'balanced', code: 'B', label: 'Balanced' },
  { id: 'classic', code: 'C', label: 'Classic' },
];

const ULTIMATE_ACCENTS: Record<
  StudioCharacter['id'],
  { primary: string; end: string; glow: string; softBg: string; softBorder: string }
> = {
  knight: {
    primary: '#D97706',
    end: '#F59E0B',
    glow: '0 0 14px rgba(217, 119, 6, 0.48)',
    softBg: 'rgba(217, 119, 6, 0.12)',
    softBorder: 'rgba(217, 119, 6, 0.38)',
  },
  goth: {
    primary: '#BE123C',
    end: '#E11D48',
    glow: '0 0 14px rgba(190, 18, 60, 0.48)',
    softBg: 'rgba(190, 18, 60, 0.12)',
    softBorder: 'rgba(190, 18, 60, 0.38)',
  },
  punk: {
    primary: '#DB2777',
    end: '#EC4899',
    glow: '0 0 14px rgba(219, 39, 119, 0.5)',
    softBg: 'rgba(219, 39, 119, 0.12)',
    softBorder: 'rgba(219, 39, 119, 0.38)',
  },
  langcore: {
    primary: '#0284C7',
    end: '#38BDF8',
    glow: '0 0 14px rgba(2, 132, 199, 0.48)',
    softBg: 'rgba(2, 132, 199, 0.12)',
    softBorder: 'rgba(2, 132, 199, 0.36)',
  },
};

const PARAM_GROUPS: Array<{ id: ParamGroupId; title: string }> = [
  { id: 'head', title: '头部' },
  { id: 'eyes', title: '眼部' },
  { id: 'mouth', title: '口部' },
  { id: 'brows', title: '眉毛' },
  { id: 'body', title: '身体' },
  { id: 'physics', title: '物理' },
];

const PART_FILTERS: Array<{ id: PartFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'face', label: '面部' },
  { id: 'hair', label: '头发' },
  { id: 'body', label: '身体' },
  { id: 'accessory', label: '配饰' },
];

const DOCK_TABS: Array<{ id: Exclude<MobileSheetId, null>; label: string; icon: React.ReactNode }> = [
  { id: 'expr', label: '表情', icon: <Smile className="w-[18px] h-[18px]" /> },
  { id: 'tracking', label: '面捕', icon: <Video className="w-[18px] h-[18px]" /> },
  { id: 'params', label: '参数', icon: <Sliders className="w-[18px] h-[18px]" /> },
  { id: 'parts', label: '图层', icon: <Layers className="w-[18px] h-[18px]" /> },
  { id: 'physics', label: '物理', icon: <Wind className="w-[18px] h-[18px]" /> },
];

function cleanPartLabel(nameZh: string): string {
  return nameZh.replace(/（[^）]*）/g, '').trim();
}

export const MobileStudioChrome: React.FC<MobileStudioChromeProps> = ({
  activeCharacterId,
  onSelectCharacter,
  activeSheet,
  onChangeSheet,
  trackingMode,
  onChangeMode,
  renderOptions,
  onChangeRenderOptions,
  onResetView,
  theme,
  onToggleTheme,
  onSnapshot,
  renderFps,
  ultimateActive = false,
  onTriggerUltimate,
  demoBeatActive = false,
  onToggleDemoBeat,
  onToggleLightOrb,
  onCycleFxQuality,
  activeExpressionId,
  onSelectExpression,
  activeVowelId,
  onSelectVowel,
  trackingConfig,
  onChangeTrackingConfig,
  telemetry,
  cameraStarting,
  onToggleCamera,
  onCalibrate,
  onToggleAudioLipSync,
  audioActive,
  videoRef,
  overlayCanvasRef,
  params,
  onChangeParam,
  onResetParams,
  manifest,
  partStates,
  onChangePartState,
  physicsConfig,
  onChangePhysics,
  onExportRigJson,
  isRecording = false,
  recordingMs = 0,
  onToggleRecord,
  onUploadLocalImage,
  onCopyObsUrl,
  mixelConfig,
  onChangeMixelConfig,
  activeMotionId = null,
  onPlayMotion,
  activeShowreelId = null,
  onPlayShowreel,
  onStopShowreel,
  onTestBlink,
}) => {
  const { locale, t, getModeLabel, getPartLabel } = useI18n();
  const isZh = locale === 'zh-CN' || locale === 'zh-TW';
  const cfg: MixelStudioConfig = mixelConfig ?? DEFAULT_MOBILE_MIXEL_CONFIG;
  const [paramGroup, setParamGroup] = useState<ParamGroupId>('head');
  const [partFilter, setPartFilter] = useState<PartFilter>('all');
  const [previewPartId, setPreviewPartId] = useState<string | null>(null);
  const sheetDragStartY = useRef<number | null>(null);
  const mobileFileInputRef = useRef<HTMLInputElement | null>(null);

  const currentBgIdx = BG_CYCLE.findIndex((b) => b.id === renderOptions.backgroundStyle);
  const nextBg = BG_CYCLE[(currentBgIdx >= 0 ? currentBgIdx + 1 : 0) % BG_CYCLE.length];

  const ultimateAccent = ULTIMATE_ACCENTS[activeCharacterId];
  const fxQuality = renderOptions.fxQuality ?? 'ultra';
  const currentFxIdx = FX_CYCLE.findIndex((f) => f.id === fxQuality);
  const currentFx = FX_CYCLE[currentFxIdx >= 0 ? currentFxIdx : 0];
  const nextFx = FX_CYCLE[(currentFxIdx >= 0 ? currentFxIdx + 1 : 0) % FX_CYCLE.length];
  const lightOrbVisible = Boolean(renderOptions.lightOrbVisible);

  const handleToggleLightOrb = () => {
    if (onToggleLightOrb) {
      onToggleLightOrb();
    } else {
      onChangeRenderOptions({ lightOrbVisible: !lightOrbVisible });
    }
  };

  const handleCycleFxQuality = () => {
    if (onCycleFxQuality) {
      onCycleFxQuality();
    } else {
      onChangeRenderOptions({ fxQuality: nextFx.id });
    }
  };

  const sortedParts: Live2DPartMeta[] = manifest
    ? [...manifest.parts]
        .sort((a, b) => b.zIndex - a.zIndex)
        .filter((p) => {
          if (partFilter === 'all') return true;
          if (partFilter === 'face') return p.group === 'face' || p.group === 'head';
          return p.group === partFilter;
        })
    : [];

  const activeParams = PARAM_DEFINITIONS.filter((d) => d.group === paramGroup);

  const showPiP = telemetry.active;
  const pipExpanded = activeSheet === 'tracking';

  const handleHeaderTouchStart = (e: React.TouchEvent) => {
    sheetDragStartY.current = e.touches[0].clientY;
  };

  const handleHeaderTouchEnd = (e: React.TouchEvent) => {
    if (sheetDragStartY.current === null) return;
    const dy = e.changedTouches[0].clientY - sheetDragStartY.current;
    sheetDragStartY.current = null;
    if (dy > 42) {
      onChangeSheet(null);
    }
  };

  return (
    <>
      {/* 1. Compact Apple HIG Mobile Top Bar */}
      <header
        className="fixed left-2.5 right-2.5 z-30 h-12 px-2.5 rounded-[16px] hig-material flex items-center justify-between gap-1.5"
        style={{ top: 'max(8px, env(safe-area-inset-top))' }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <BrandLinkWithGuide />
          <span
            className="hidden sm:flex font-mono-num text-[10px] font-medium px-1.5 py-0.5 rounded-full items-center gap-1 shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container-high)',
              color: 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: '#49C936' }} />
            {renderFps}
          </span>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => onToggleRecord?.()}
            aria-label={isZh ? '录制 60fps 视频' : 'Record 60fps Video'}
            aria-pressed={isRecording}
            className={`md3-interactive h-8.5 rounded-full flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap ${
              isRecording ? 'px-2 animate-pulse' : 'w-8.5'
            }`}
            style={{
              background: isRecording
                ? 'rgba(239, 68, 68, 0.22)'
                : 'var(--md-sys-color-surface-container)',
              color: isRecording ? '#EF4444' : 'var(--md-sys-color-on-surface-variant)',
              border: isRecording ? '1px solid rgba(239, 68, 68, 0.45)' : '1px solid transparent',
            }}
          >
            {isRecording ? (
              <>
                <Square className="w-2.5 h-2.5 fill-current shrink-0" />
                <span className="font-mono-num text-[10px] font-semibold leading-none">
                  {formatMobileRecTime(recordingMs)}
                </span>
              </>
            ) : (
              <Circle className="w-3.5 h-3.5 fill-red-500/80 text-red-500" />
            )}
          </button>

          <button
            type="button"
            onClick={() =>
              onChangeRenderOptions({ showMeshWireframe: !renderOptions.showMeshWireframe })
            }
            aria-label={t.wireframe}
            className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: renderOptions.showMeshWireframe
                ? 'var(--md-sys-color-secondary-container)'
                : 'var(--md-sys-color-surface-container)',
              color: renderOptions.showMeshWireframe
                ? 'var(--md-sys-color-on-secondary-container)'
                : 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            <Grid3X3 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => onChangeRenderOptions({ backgroundStyle: nextBg.id })}
            aria-label={t.switchBg}
            className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            <Layers className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onSnapshot}
            aria-label={t.snapshot}
            className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: 'var(--md-sys-color-primary-container)',
              color: 'var(--md-sys-color-on-primary-container)',
            }}
          >
            <Camera className="w-4 h-4" />
          </button>

          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.githubTooltip}
            title={t.githubTooltip}
            className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
            }}
          >
            <GitHubLogoIcon className="w-4 h-4" />
          </a>

          <a
            href={X_POST_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.xPostTooltip}
            title={t.xPostTooltip}
            className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
            }}
          >
            <XLogoIcon className="w-3.5 h-3.5" />
          </a>

          <LanguageSwitcher compact />

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={t.toggleTheme}
            className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
            }}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* 1.5 Compact Floating Avatar Switcher Pill (Top-Left below top bar, clear of PiP & character head) */}
      <div
        role="tablist"
        aria-label="Avatar"
        className="fixed left-2.5 z-20 flex items-center p-0.5 rounded-full hig-material gap-0.5"
        style={{ top: 'calc(max(8px, env(safe-area-inset-top)) + 56px)' }}
      >
        {STUDIO_CHARACTERS.map((char) => {
          const active = activeCharacterId === char.id;
          return (
            <button
              key={char.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onSelectCharacter(char.id)}
              className="md3-interactive px-2.5 h-7 rounded-full text-[11px] font-medium cursor-pointer whitespace-nowrap"
              style={{
                background: active ? 'var(--md-sys-color-primary)' : 'transparent',
                color: active
                  ? 'var(--md-sys-color-on-primary)'
                  : 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              {t.charNames[char.id].name}
            </button>
          );
        })}
      </div>

      {/* 1.6 Compact Floating Ultimate Pill (Placed cleanly on Row 2 below Avatar Switcher, never overlapping!) */}
      <button
        type="button"
        onClick={() => onTriggerUltimate?.()}
        aria-pressed={ultimateActive}
        title={t.ultimateBtn[activeCharacterId]}
        className="fixed left-2.5 z-20 md3-interactive h-8 px-3 max-w-[168px] rounded-full hig-material flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer transition-all duration-200"
        style={{
          top: 'calc(max(8px, env(safe-area-inset-top)) + 96px)',
          background: ultimateActive
            ? `linear-gradient(135deg, ${ultimateAccent.primary} 0%, ${ultimateAccent.end} 100%)`
            : undefined,
          color: ultimateActive ? '#ffffff' : 'var(--md-sys-color-on-surface)',
          border: ultimateActive
            ? '1px solid transparent'
            : `1px solid ${ultimateAccent.softBorder}`,
          boxShadow: ultimateActive ? ultimateAccent.glow : 'var(--hig-shadow-sm)',
        }}
      >
        <Zap
          className="w-3.5 h-3.5 shrink-0"
          style={{ color: ultimateActive ? '#ffffff' : ultimateAccent.primary }}
          fill={ultimateActive ? 'currentColor' : 'none'}
        />
        <span className="truncate">{t.ultimateBtn[activeCharacterId]}</span>
      </button>

      {/* 2. Persistent Webcam / Privacy Landmarks Floating PiP (NEVER unmounts <video>!) */}
      <div
        onClick={() => {
          if (activeSheet !== 'tracking') onChangeSheet('tracking');
        }}
        className="fixed right-2.5 z-25 rounded-[14px] overflow-hidden transition-all duration-200"
        style={{
          top: 'calc(max(8px, env(safe-area-inset-top)) + 56px)',
          width: showPiP ? (pipExpanded ? '116px' : '96px') : '1px',
          height: showPiP ? (pipExpanded ? '72px' : '60px') : '1px',
          opacity: showPiP ? 1 : 0,
          pointerEvents: showPiP ? 'auto' : 'none',
          background:
            telemetry.active && trackingConfig.privacyMode
              ? 'radial-gradient(circle at 50% 45%, #162238 0%, #0a101c 100%)'
              : 'var(--md-sys-color-surface-container-highest)',
          border: showPiP ? '1px solid var(--hig-glass-border)' : 'none',
          boxShadow: showPiP ? 'var(--hig-shadow-md)' : 'none',
        }}
      >
        <video
          ref={videoRef}
          playsInline
          autoPlay
          muted
          className="w-full h-full object-cover"
          style={{
            transform: trackingConfig.mirror ? 'scaleX(-1)' : 'none',
            opacity: telemetry.active && !trackingConfig.privacyMode ? 1 : 0,
          }}
        />
        <canvas
          ref={overlayCanvasRef}
          width={240}
          height={150}
          className="absolute inset-0 w-full h-full pointer-events-none"
          style={{
            transform: trackingConfig.mirror ? 'scaleX(-1)' : 'none',
            opacity:
              telemetry.active && (trackingConfig.showLandmarks || trackingConfig.privacyMode)
                ? 1
                : 0,
          }}
        />
        {telemetry.active && (
          <div
            className="absolute top-1 left-1 px-1.5 py-0.5 rounded-full text-[9px] font-mono-num font-semibold flex items-center gap-1"
            style={{
              background: 'rgba(10, 16, 28, 0.72)',
              color: telemetry.faceDetected ? '#6EF24C' : '#FFB4AB',
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{ background: telemetry.faceDetected ? '#6EF24C' : '#FFB4AB' }}
            />
            {trackingConfig.privacyMode ? t.privacy : telemetry.faceDetected ? `${telemetry.fps || 30}` : t.waitingFace}
          </div>
        )}
        {!telemetry.active && showPiP && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1">
            <VideoOff className="w-3.5 h-3.5 text-[var(--md-sys-color-on-surface-variant)] opacity-70" />
            <span className="text-[9.5px] text-[var(--md-sys-color-on-surface-variant)]">
              未开启
            </span>
          </div>
        )}
      </div>

      {/* 3. Quick Floating Mode Switcher Pill (visible when no bottom sheet is open) */}
      {!activeSheet && (
        <div
          className="fixed left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5"
          style={{ bottom: 'calc(max(10px, env(safe-area-inset-bottom)) + 68px)' }}
        >
          <div
            className="flex items-center p-1 rounded-full hig-material gap-0.5"
            role="tablist"
            aria-label="追踪模式"
          >
            {MODE_ITEMS.map((item) => {
              const active = trackingMode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onChangeMode(item.id)}
                  className="md3-interactive flex items-center gap-1 px-3 h-8 rounded-full text-[11.5px] font-medium cursor-pointer whitespace-nowrap"
                  style={{
                    background: active ? 'var(--md-sys-color-primary)' : 'transparent',
                    color: active
                      ? 'var(--md-sys-color-on-primary)'
                      : 'var(--md-sys-color-on-surface-variant)',
                  }}
                >
                  {item.icon}
                  <span>{getModeLabel(item.id, true)}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onResetView}
            aria-label={t.recenter}
            className="md3-interactive w-10 h-10 rounded-full hig-material flex items-center justify-center cursor-pointer shrink-0"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 4. Non-Blocking Translucent Bottom Sheet (Character stays visible above!) */}
      {activeSheet && (
        <section
          aria-label="控制面板"
          className="fixed left-2.5 right-2.5 z-25 rounded-[22px] hig-material-elevated mobile-sheet-enter flex flex-col overflow-hidden"
          style={{
            bottom: 'calc(max(10px, env(safe-area-inset-bottom)) + 66px)',
            maxHeight: '42dvh',
          }}
        >
          {/* Apple HIG Grab Handle + Sheet Header (swipe down to dismiss) */}
          <div
            className="pt-2 pb-1.5 px-3.5 border-b flex flex-col gap-1.5 shrink-0 touch-none"
            style={{ borderColor: 'var(--hig-separator)' }}
            onTouchStart={handleHeaderTouchStart}
            onTouchEnd={handleHeaderTouchEnd}
          >
            <div className="w-9 h-1 rounded-full mx-auto bg-[var(--md-sys-color-outline)] opacity-35" />
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h2 className="text-[13px] font-semibold">
                  {activeSheet === 'expr' && t.expressionsTitle}
                  {activeSheet === 'tracking' && t.liveTracking}
                  {activeSheet === 'params' && t.tabParams}
                  {activeSheet === 'parts' && `${t.layersCount} (${sortedParts.length})`}
                  {activeSheet === 'physics' && t.physicsEngine}
                </h2>
                {activeSheet === 'tracking' && telemetry.active && (
                  <span
                    className="font-mono-num text-[10px] font-semibold px-2 py-0.5 rounded-full flex items-center gap-1"
                    style={{
                      background: telemetry.faceDetected
                        ? 'var(--md-sys-color-tertiary-container)'
                        : 'var(--md-sys-color-error-container)',
                      color: telemetry.faceDetected
                        ? 'var(--md-sys-color-on-tertiary-container)'
                        : 'var(--md-sys-color-on-error-container)',
                    }}
                  >
                    {telemetry.faceDetected ? (
                      <>
                        <CheckCircle2 className="w-3 h-3" />
                        {telemetry.fps > 0 ? `${telemetry.fps} FPS` : t.captured}
                      </>
                    ) : (
                      t.waitingFace
                    )}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {activeSheet === 'params' && (
                  <button
                    type="button"
                    onClick={onResetParams}
                    className="md3-interactive flex items-center gap-1 px-2.5 h-7 rounded-full text-[11px] font-medium cursor-pointer"
                    style={{
                      background: 'var(--md-sys-color-surface-container-high)',
                      color: 'var(--md-sys-color-on-surface)',
                    }}
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{t.reset}</span>
                  </button>
                )}
                {activeSheet === 'parts' && (
                  <button
                    type="button"
                    onClick={onExportRigJson}
                    className="md3-interactive flex items-center gap-1 px-2.5 h-7 rounded-full text-[11px] font-medium cursor-pointer"
                    style={{
                      background: 'var(--md-sys-color-primary-container)',
                      color: 'var(--md-sys-color-on-primary-container)',
                    }}
                  >
                    <Download className="w-3 h-3" />
                    <span>{t.exportJson}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onChangeSheet(null)}
                  aria-label="收起面板"
                  className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer"
                  style={{
                    background: 'var(--md-sys-color-surface-container-high)',
                    color: 'var(--md-sys-color-on-surface-variant)',
                  }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Sheet Scrollable Content */}
          <div className="flex-1 overflow-y-auto studio-scroll p-3 overscroll-contain">
            {/* TAB: Expressions & AIUEO */}
            {activeSheet === 'expr' && (
              <div className="flex flex-col gap-3">
                {/* Stage FX Quick-Actions Row (Ultimate + Light Orb + Demo Beat + FX Quality) */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onTriggerUltimate?.()}
                    aria-pressed={ultimateActive}
                    className="md3-interactive flex-1 h-9 px-3 rounded-full text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer truncate"
                    style={{
                      background: ultimateActive
                        ? `linear-gradient(135deg, ${ultimateAccent.primary} 0%, ${ultimateAccent.end} 100%)`
                        : ultimateAccent.softBg,
                      color: ultimateActive ? '#ffffff' : 'var(--md-sys-color-on-surface)',
                      border: ultimateActive
                        ? '1px solid transparent'
                        : `1px solid ${ultimateAccent.softBorder}`,
                      boxShadow: ultimateActive ? ultimateAccent.glow : 'none',
                    }}
                  >
                    <Zap
                      className="w-3.5 h-3.5 shrink-0"
                      style={{ color: ultimateActive ? '#ffffff' : ultimateAccent.primary }}
                      fill={ultimateActive ? 'currentColor' : 'none'}
                    />
                    <span className="truncate">{t.ultimateBtn[activeCharacterId]}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleToggleLightOrb}
                    aria-label={t.lightOrb}
                    aria-pressed={lightOrbVisible}
                    title={t.lightOrb}
                    className="md3-interactive w-9 h-9 rounded-full flex items-center justify-center cursor-pointer shrink-0"
                    style={{
                      background: lightOrbVisible
                        ? 'var(--md-sys-color-secondary-container)'
                        : 'var(--md-sys-color-surface-container)',
                      color: lightOrbVisible
                        ? 'var(--md-sys-color-on-secondary-container)'
                        : 'var(--md-sys-color-on-surface-variant)',
                      border: '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    <Lightbulb className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleDemoBeat?.()}
                    aria-label={t.demoBeat}
                    aria-pressed={demoBeatActive}
                    title={t.demoBeat}
                    className="md3-interactive relative w-9 h-9 rounded-full flex items-center justify-center cursor-pointer shrink-0"
                    style={{
                      background: demoBeatActive
                        ? 'var(--md-sys-color-tertiary-container)'
                        : 'var(--md-sys-color-surface-container)',
                      color: demoBeatActive
                        ? 'var(--md-sys-color-on-tertiary-container)'
                        : 'var(--md-sys-color-on-surface-variant)',
                      border: '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    <Music className="w-4 h-4" />
                    {demoBeatActive && (
                      <span
                        className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full"
                        style={{ background: 'var(--md-sys-color-tertiary)' }}
                      />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleCycleFxQuality}
                    aria-label={`${t.fxQuality}: ${currentFx.label}`}
                    title={`${t.fxQuality}: ${currentFx.label}`}
                    className="md3-interactive h-9 px-2.5 rounded-full font-mono-num text-[11px] font-semibold flex items-center gap-0.5 cursor-pointer shrink-0"
                    style={{
                      background:
                        fxQuality === 'ultra'
                          ? 'var(--md-sys-color-primary-container)'
                          : fxQuality === 'balanced'
                            ? 'var(--md-sys-color-secondary-container)'
                            : 'var(--md-sys-color-surface-container)',
                      color:
                        fxQuality === 'ultra'
                          ? 'var(--md-sys-color-on-primary-container)'
                          : fxQuality === 'balanced'
                            ? 'var(--md-sys-color-on-secondary-container)'
                            : 'var(--md-sys-color-on-surface-variant)',
                      border: '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    <span className="opacity-70">FX</span>
                    <span>{currentFx.code}</span>
                  </button>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {MIXEL_MOOD_PRESETS.map((preset) => {
                    const active = activeExpressionId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => onSelectExpression(preset.id)}
                        className="md3-interactive h-9 px-1.5 rounded-[11px] text-[11px] font-medium cursor-pointer flex items-center justify-center gap-1 truncate"
                        style={{
                          background: active
                            ? 'var(--md-sys-color-primary-container)'
                            : 'var(--md-sys-color-surface-container)',
                          color: active
                            ? 'var(--md-sys-color-on-primary-container)'
                            : 'var(--md-sys-color-on-surface)',
                          border: active
                            ? '1px solid var(--md-sys-color-primary)'
                            : '1px solid var(--md-sys-color-outline-variant)',
                        }}
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ background: preset.accent }}
                        />
                        <span className="truncate">{isZh ? preset.nameZh : preset.name}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Mixel Showreels */}
                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)] flex items-center gap-1">
                    <Clapperboard className="w-3 h-3" />
                    <span>{isZh ? 'Mixel 舞台剧场' : 'Mixel Showreels'}</span>
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {MIXEL_SHOWREELS.map((reel) => {
                      const active = activeShowreelId === reel.id;
                      return (
                        <button
                          key={reel.id}
                          type="button"
                          onClick={() =>
                            active ? onStopShowreel?.() : onPlayShowreel?.(reel.id)
                          }
                          className="md3-interactive h-9 px-2.5 rounded-[11px] text-[11.5px] font-semibold flex items-center justify-between gap-1.5 cursor-pointer"
                          style={{
                            background: active
                              ? 'var(--md-sys-color-primary-container)'
                              : 'var(--md-sys-color-surface-container)',
                            color: active
                              ? 'var(--md-sys-color-on-primary-container)'
                              : 'var(--md-sys-color-on-surface)',
                            border: active
                              ? '1px solid var(--md-sys-color-primary)'
                              : '1px solid var(--md-sys-color-outline-variant)',
                          }}
                        >
                          <span className="truncate">{isZh ? reel.labelZh : reel.label}</span>
                          {active ? (
                            <Square className="w-3 h-3 fill-current shrink-0" />
                          ) : (
                            <Play className="w-3 h-3 fill-current shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Quick Motions Strip */}
                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
                    {isZh ? '快捷动作' : 'Quick Motions'}
                  </span>
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                    {MIXEL_MOTION_PRESETS.map((m) => {
                      const active = activeMotionId === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => onPlayMotion?.(m.id)}
                          className="md3-interactive h-8 px-2.5 rounded-full text-[11px] font-medium shrink-0 cursor-pointer whitespace-nowrap"
                          style={{
                            background: active
                              ? 'var(--md-sys-color-secondary-container)'
                              : 'var(--md-sys-color-surface-container)',
                            color: active
                              ? 'var(--md-sys-color-on-secondary-container)'
                              : 'var(--md-sys-color-on-surface)',
                            border: active
                              ? '1px solid var(--md-sys-color-secondary)'
                              : '1px solid var(--md-sys-color-outline-variant)',
                          }}
                        >
                          {isZh ? m.labelZh : m.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Test Blink & Eyelid Curtain Tools */}
                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
                    {isZh ? '眨眼测试与工具' : 'Blink Test & Tools'}
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => onTestBlink?.(false)}
                      className="md3-interactive h-8.5 px-2 rounded-[10px] text-[11px] font-medium cursor-pointer truncate"
                      style={{
                        background: 'var(--md-sys-color-surface-container)',
                        color: 'var(--md-sys-color-on-surface)',
                        border: '1px solid var(--md-sys-color-outline-variant)',
                      }}
                    >
                      {isZh ? '测试眨眼' : 'Test Blink'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onTestBlink?.(true)}
                      className="md3-interactive h-8.5 px-2 rounded-[10px] text-[11px] font-medium cursor-pointer truncate"
                      style={{
                        background: 'var(--md-sys-color-surface-container)',
                        color: 'var(--md-sys-color-on-surface)',
                        border: '1px solid var(--md-sys-color-outline-variant)',
                      }}
                    >
                      {isZh ? '双连眨眼' : 'Double Blink'}
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={cfg.blinkSlowMo}
                      onClick={() => onChangeMixelConfig?.({ blinkSlowMo: !cfg.blinkSlowMo })}
                      className="md3-interactive h-8.5 px-2 rounded-[10px] text-[11px] font-semibold cursor-pointer truncate"
                      style={{
                        background: cfg.blinkSlowMo
                          ? 'var(--md-sys-color-primary-container)'
                          : 'var(--md-sys-color-surface-container)',
                        color: cfg.blinkSlowMo
                          ? 'var(--md-sys-color-on-primary-container)'
                          : 'var(--md-sys-color-on-surface-variant)',
                        border: cfg.blinkSlowMo
                          ? '1px solid var(--md-sys-color-primary)'
                          : '1px solid var(--md-sys-color-outline-variant)',
                      }}
                    >
                      {isZh ? '0.25x 慢放' : '0.25x Slow-Mo'}
                    </button>
                  </div>
                </div>

                {/* Eye Contact Presets */}
                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
                    {isZh ? '异瞳美瞳预设' : 'Eye Contact Presets'}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {MIXEL_EYE_CONTACT_PRESETS.map((preset) => {
                      const active =
                        cfg.eyeContacts.enabled === preset.config.enabled &&
                        (!preset.config.enabled ||
                          (cfg.eyeContacts.leftHueDeg === preset.config.leftHueDeg &&
                            cfg.eyeContacts.rightHueDeg === preset.config.rightHueDeg));
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            onChangeMixelConfig?.({ eyeContacts: { ...preset.config } })
                          }
                          className="md3-interactive h-8 px-2.5 rounded-full text-[11px] font-medium cursor-pointer"
                          style={{
                            background: active
                              ? 'var(--md-sys-color-primary-container)'
                              : 'var(--md-sys-color-surface-container)',
                            color: active
                              ? 'var(--md-sys-color-on-primary-container)'
                              : 'var(--md-sys-color-on-surface)',
                            border: active
                              ? '1px solid var(--md-sys-color-primary)'
                              : '1px solid var(--md-sys-color-outline-variant)',
                          }}
                        >
                          {isZh ? preset.labelZh : preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Zero-Key Local Image Split + OBS Browser Source Quick Row */}
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    ref={mobileFileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        onUploadLocalImage?.(file);
                      }
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => mobileFileInputRef.current?.click()}
                    className="md3-interactive h-8.5 px-2.5 rounded-[10px] text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{
                      background: 'var(--md-sys-color-surface-container)',
                      color: 'var(--md-sys-color-on-surface)',
                      border: '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    <ImagePlus className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{isZh ? '本地立绘拆分' : 'Local Image'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onCopyObsUrl?.()}
                    className="md3-interactive h-8.5 px-2.5 rounded-[10px] text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{
                      background: 'var(--md-sys-color-surface-container)',
                      color: 'var(--md-sys-color-on-surface)',
                      border: '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    <Tv className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{isZh ? '复制 OBS 链接' : 'Copy OBS URL'}</span>
                  </button>
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
                    {t.vowelsAiueo}
                  </span>
                  <div className="grid grid-cols-6 gap-1.5">
                    {VOWEL_PRESETS.map((v) => {
                      const active = activeVowelId === v.id;
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => onSelectVowel(v)}
                          className="md3-interactive h-10 rounded-[11px] text-[11.5px] font-semibold flex items-center justify-center cursor-pointer truncate px-0.5"
                          style={{
                            background: active
                              ? 'var(--md-sys-color-secondary-container)'
                              : 'var(--md-sys-color-surface-container)',
                            color: active
                              ? 'var(--md-sys-color-on-secondary-container)'
                              : 'var(--md-sys-color-on-surface)',
                            border: active
                              ? '1px solid var(--md-sys-color-secondary)'
                              : '1px solid var(--md-sys-color-outline-variant)',
                          }}
                        >
                          {v.id === 'REST' ? t.vowelRest : v.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* TAB: Real-Time Face Tracking */}
            {activeSheet === 'tracking' && (
              <div className="flex flex-col gap-2.5">
                {telemetry.error && (
                  <div
                    className="flex items-start gap-1.5 p-2 rounded-[11px] text-[11px]"
                    style={{
                      background: 'var(--md-sys-color-error-container)',
                      color: 'var(--md-sys-color-on-error-container)',
                    }}
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{telemetry.error}</span>
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onToggleCamera}
                    disabled={cameraStarting}
                    className="md3-interactive flex-1 h-10 rounded-full text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{
                      background: telemetry.active
                        ? 'var(--md-sys-color-error-container)'
                        : 'var(--md-sys-color-primary)',
                      color: telemetry.active
                        ? 'var(--md-sys-color-on-error-container)'
                        : 'var(--md-sys-color-on-primary)',
                      opacity: cameraStarting ? 0.7 : 1,
                    }}
                  >
                    {telemetry.active ? <VideoOff className="w-4 h-4" /> : <Video className="w-4 h-4" />}
                    <span>
                      {cameraStarting ? t.startingCamera : telemetry.active ? t.stopTracking : t.startFrontTracking}
                    </span>
                  </button>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onChangeTrackingConfig({ privacyMode: !trackingConfig.privacyMode })
                    }
                    className="md3-interactive h-11 rounded-[12px] flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium cursor-pointer"
                    style={{
                      background: trackingConfig.privacyMode
                        ? 'var(--md-sys-color-primary-container)'
                        : 'var(--md-sys-color-surface-container)',
                      color: trackingConfig.privacyMode
                        ? 'var(--md-sys-color-on-primary-container)'
                        : 'var(--md-sys-color-on-surface)',
                      border: '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    <Shield className="w-3.5 h-3.5" />
                    <span className="truncate max-w-full px-0.5">{t.privacy}</span>
                  </button>

                  <button
                    type="button"
                    onClick={onCalibrate}
                    disabled={!telemetry.active}
                    className="md3-interactive h-11 rounded-[12px] flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium cursor-pointer disabled:opacity-40"
                    style={{
                      background: 'var(--md-sys-color-surface-container)',
                      color: 'var(--md-sys-color-on-surface)',
                      border: '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                    <span className="truncate max-w-full px-0.5">{t.calibrate}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onChangeTrackingConfig({ mirror: !trackingConfig.mirror })}
                    className="md3-interactive h-11 rounded-[12px] flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium cursor-pointer"
                    style={{
                      background: trackingConfig.mirror
                        ? 'var(--md-sys-color-secondary-container)'
                        : 'var(--md-sys-color-surface-container)',
                      color: trackingConfig.mirror
                        ? 'var(--md-sys-color-on-secondary-container)'
                        : 'var(--md-sys-color-on-surface)',
                      border: '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    <FlipHorizontal2 className="w-3.5 h-3.5" />
                    <span className="truncate max-w-full px-0.5">{t.mirror}</span>
                  </button>

                  <button
                    type="button"
                    onClick={onToggleAudioLipSync}
                    className="md3-interactive h-11 rounded-[12px] flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium cursor-pointer"
                    style={{
                      background: audioActive
                        ? 'var(--md-sys-color-tertiary-container)'
                        : 'var(--md-sys-color-surface-container)',
                      color: audioActive
                        ? 'var(--md-sys-color-on-tertiary-container)'
                        : 'var(--md-sys-color-on-surface)',
                      border: '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    {audioActive ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
                    <span className="truncate max-w-full px-0.5">{t.audioLipSync}</span>
                  </button>
                </div>

                {telemetry.active && (
                  <div
                    className="grid grid-cols-3 gap-1 p-1.5 rounded-[12px] text-center"
                    style={{ background: 'var(--md-sys-color-surface-container)' }}
                  >
                    <div>
                      <div className="text-[9px] text-[var(--md-sys-color-on-surface-variant)]">YAW</div>
                      <div className="font-mono-num text-[11px] font-semibold">
                        {telemetry.headYaw.toFixed(1)}°
                      </div>
                    </div>
                    <div>
                      <div className="text-[9px] text-[var(--md-sys-color-on-surface-variant)]">PITCH</div>
                      <div className="font-mono-num text-[11px] font-semibold">
                        {telemetry.headPitch.toFixed(1)}°
                      </div>
                    </div>
                    <div>
                      <div className="text-[9px] text-[var(--md-sys-color-on-surface-variant)]">ROLL</div>
                      <div className="font-mono-num text-[11px] font-semibold">
                        {telemetry.headRoll.toFixed(1)}°
                      </div>
                    </div>
                  </div>
                )}

                {/* Pluggable 6-DoF Tracking Solver Selector */}
                <div
                  className="grid grid-cols-3 gap-1 p-1 rounded-[12px]"
                  style={{
                    background: 'var(--md-sys-color-surface-container)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  {(
                    [
                      { id: 'hybrid6dof', label: '6-DoF Pro' },
                      { id: 'kalido3d', label: 'Kalido 3D' },
                      { id: 'arkit', label: 'ARKit' },
                    ] as const
                  ).map((eng) => {
                    const active = trackingConfig.trackerEngine === eng.id;
                    return (
                      <button
                        key={eng.id}
                        type="button"
                        onClick={() => onChangeTrackingConfig({ trackerEngine: eng.id })}
                        className="md3-interactive h-7.5 rounded-[9px] text-[11px] font-semibold cursor-pointer truncate px-1"
                        style={{
                          background: active ? 'var(--md-sys-color-primary-container)' : 'transparent',
                          color: active
                            ? 'var(--md-sys-color-on-primary-container)'
                            : 'var(--md-sys-color-on-surface-variant)',
                        }}
                      >
                        {eng.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-col gap-0.5">
                  <StudioSlider
                    label={t.smoothing}
                    value={trackingConfig.smoothing}
                    min={0.05}
                    max={0.85}
                    step={0.02}
                    defaultValue={0.26}
                    onChange={(v) => onChangeTrackingConfig({ smoothing: v })}
                  />
                  <StudioSlider
                    label={t.headGain}
                    value={trackingConfig.headSensitivity}
                    min={0.5}
                    max={2.5}
                    step={0.05}
                    defaultValue={1.25}
                    onChange={(v) => onChangeTrackingConfig({ headSensitivity: v })}
                  />
                  <StudioSlider
                    label={t.exprGain}
                    value={trackingConfig.mouthSensitivity}
                    min={0.5}
                    max={2.5}
                    step={0.05}
                    defaultValue={1.25}
                    onChange={(v) => onChangeTrackingConfig({ mouthSensitivity: v, eyeSensitivity: v })}
                  />
                </div>
              </div>
            )}

            {/* TAB: Parameters (Categorized horizontal pills for fast thumb navigation) */}
            {activeSheet === 'params' && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-1 overflow-x-auto pb-1 no-scrollbar">
                  {PARAM_GROUPS.map((g) => {
                    const active = paramGroup === g.id;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => setParamGroup(g.id)}
                        className="md3-interactive px-3 h-7.5 rounded-full text-[11.5px] font-medium shrink-0 cursor-pointer"
                        style={{
                          background: active
                            ? 'var(--md-sys-color-primary-container)'
                            : 'var(--md-sys-color-surface-container)',
                          color: active
                            ? 'var(--md-sys-color-on-primary-container)'
                            : 'var(--md-sys-color-on-surface-variant)',
                          border: active
                            ? '1px solid var(--md-sys-color-primary)'
                            : '1px solid var(--md-sys-color-outline-variant)',
                        }}
                      >
                        {t.paramGroups[g.id]}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-col gap-0.5">
                  {activeParams.map((def) => (
                    <StudioSlider
                      key={def.id}
                      label={t.paramLabels[def.id] ?? def.labelZh}
                      value={params[def.id]}
                      min={def.min}
                      max={def.max}
                      step={def.step}
                      defaultValue={def.defaultValue}
                      unit={def.unit}
                      readOnly={def.readOnlyPhysics}
                      onChange={(v) => onChangeParam(def.id, v)}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* TAB: Parts / Layers */}
            {activeSheet === 'parts' && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-1 overflow-x-auto pb-1">
                  {PART_FILTERS.map((f) => {
                    const active = partFilter === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setPartFilter(f.id)}
                        className="md3-interactive px-3 h-7.5 rounded-full text-[11.5px] font-medium shrink-0 cursor-pointer"
                        style={{
                          background: active
                            ? 'var(--md-sys-color-secondary-container)'
                            : 'var(--md-sys-color-surface-container)',
                          color: active
                            ? 'var(--md-sys-color-on-secondary-container)'
                            : 'var(--md-sys-color-on-surface-variant)',
                          border: '1px solid var(--md-sys-color-outline-variant)',
                        }}
                      >
                        {f.id === 'all'
                          ? t.filterAll
                          : f.id === 'face'
                            ? t.filterFace
                            : f.id === 'hair'
                              ? t.filterHair
                              : f.id === 'body'
                                ? t.filterBody
                                : t.filterAccessory}
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {sortedParts.map((part) => {
                    const st = partStates[part.id] ?? { visible: true, opacity: 1 };
                    return (
                      <div
                        key={part.id}
                        className="p-2 rounded-[12px] flex items-center gap-2.5"
                        style={{
                          background: 'var(--md-sys-color-surface-container-low)',
                          border: '1px solid var(--md-sys-color-outline-variant)',
                          opacity: st.visible ? 1 : 0.52,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setPreviewPartId(part.id)}
                          aria-label={t.previewLayer}
                          className="w-9 h-9 rounded-[8px] checker-backdrop overflow-hidden flex items-center justify-center shrink-0 cursor-pointer"
                          style={{ border: '1px solid var(--md-sys-color-outline-variant)' }}
                        >
                          <img
                            src={part.src}
                            alt={getPartLabel(part)}
                            className="max-w-full max-h-full object-contain"
                          />
                        </button>
                        <div className="flex-1 min-w-0">
                          <div
                            onClick={() => setPreviewPartId(part.id)}
                            className="flex items-center gap-1 cursor-pointer"
                          >
                            <span className="text-[12px] font-medium truncate">
                              {getPartLabel(part)}
                            </span>
                            <span className="font-mono-num text-[10px] text-[var(--md-sys-color-on-surface-variant)] shrink-0">
                              Z{part.zIndex}
                            </span>
                          </div>
                          {st.visible && (
                            <input
                              type="range"
                              className="studio-slider"
                              min={0}
                              max={1}
                              step={0.02}
                              value={st.opacity}
                              onChange={(e) =>
                                onChangePartState(part.id, { opacity: parseFloat(e.target.value) })
                              }
                            />
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setPreviewPartId(part.id)}
                          aria-label={t.previewLayer}
                          className="md3-interactive w-8 h-8 rounded-full flex items-center justify-center cursor-pointer shrink-0"
                          style={{
                            background: 'var(--md-sys-color-surface-container)',
                            color: 'var(--md-sys-color-on-surface-variant)',
                          }}
                        >
                          <ZoomIn className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onChangePartState(part.id, { visible: !st.visible })}
                          className="md3-interactive w-8 h-8 rounded-full flex items-center justify-center cursor-pointer shrink-0"
                          style={{
                            background: st.visible
                              ? 'var(--md-sys-color-surface-container-high)'
                              : 'transparent',
                            color: st.visible
                              ? 'var(--md-sys-color-on-surface)'
                              : 'var(--md-sys-color-outline)',
                          }}
                        >
                          {st.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* TAB: Physics */}
            {activeSheet === 'physics' && (
              <div className="flex flex-col gap-2.5">
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      { key: 'enabled', title: t.physicsEngine },
                      { key: 'breathEnabled', title: t.autoBreath },
                      { key: 'autoBlink', title: t.autoBlink },
                      { key: 'ledPulse', title: t.ledGlow },
                    ] as const
                  ).map((item) => {
                    const on = physicsConfig[item.key];
                    return (
                      <button
                        key={item.key}
                        type="button"
                        role="switch"
                        aria-checked={on}
                        onClick={() => onChangePhysics({ [item.key]: !on })}
                        className="md3-interactive px-3 h-10 rounded-[12px] flex items-center justify-between gap-2 cursor-pointer"
                        style={{
                          background: on
                            ? 'var(--md-sys-color-primary-container)'
                            : 'var(--md-sys-color-surface-container)',
                          color: on
                            ? 'var(--md-sys-color-on-primary-container)'
                            : 'var(--md-sys-color-on-surface)',
                          border: on
                            ? '1px solid var(--md-sys-color-primary)'
                            : '1px solid var(--md-sys-color-outline-variant)',
                        }}
                      >
                        <span className="text-[12px] font-medium">{item.title}</span>
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{
                            background: on
                              ? 'var(--md-sys-color-primary)'
                              : 'var(--md-sys-color-outline)',
                          }}
                        />
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-col gap-0.5">
                  <StudioSlider
                    label={t.eyeJelly}
                    value={physicsConfig.eyeJellyIntensity}
                    min={0}
                    max={2.0}
                    step={0.05}
                    defaultValue={1.15}
                    onChange={(v) => onChangePhysics({ eyeJellyIntensity: v })}
                  />
                  <StudioSlider
                    label={t.clothIntensity}
                    value={physicsConfig.clothIntensity}
                    min={0}
                    max={2.0}
                    step={0.05}
                    defaultValue={1.15}
                    onChange={(v) => onChangePhysics({ clothIntensity: v })}
                  />
                  <StudioSlider
                    label={t.bustPhysics}
                    value={physicsConfig.bustIntensity ?? 1.0}
                    min={0}
                    max={2.0}
                    step={0.05}
                    defaultValue={1.0}
                    onChange={(v) => onChangePhysics({ bustIntensity: v })}
                  />
                  <StudioSlider
                    label={t.gravityStrength}
                    value={physicsConfig.gravityStrength ?? 1.0}
                    min={0}
                    max={1.5}
                    step={0.05}
                    defaultValue={1.0}
                    onChange={(v) => onChangePhysics({ gravityStrength: v })}
                  />
                  <StudioSlider
                    label={t.windStrength}
                    value={physicsConfig.windStrength ?? 0.18}
                    min={0}
                    max={1.5}
                    step={0.05}
                    defaultValue={0.18}
                    onChange={(v) => onChangePhysics({ windStrength: v })}
                  />
                  <StudioSlider
                    label={t.hairStiffness}
                    value={physicsConfig.hairStiffness}
                    min={0.2}
                    max={2.0}
                    step={0.05}
                    defaultValue={1.0}
                    onChange={(v) => onChangePhysics({ hairStiffness: v })}
                  />
                  <StudioSlider
                    label={t.hairDamping}
                    value={physicsConfig.hairDamping}
                    min={0.2}
                    max={1.5}
                    step={0.05}
                    defaultValue={0.72}
                    onChange={(v) => onChangePhysics({ hairDamping: v })}
                  />
                  <StudioSlider
                    label={t.earBounce}
                    value={physicsConfig.earBounce}
                    min={0}
                    max={2.0}
                    step={0.05}
                    defaultValue={1.1}
                    onChange={(v) => onChangePhysics({ earBounce: v })}
                  />
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* 5. MD3 Floating Bottom Navigation Dock */}
      <nav
        aria-label="移动端工具栏"
        className="fixed left-2.5 right-2.5 z-30 h-[56px] px-1.5 rounded-[20px] hig-material grid grid-cols-5 items-center"
        style={{ bottom: 'max(10px, env(safe-area-inset-bottom))' }}
      >
        {DOCK_TABS.map((tabItem) => {
          const active = activeSheet === tabItem.id;
          const dockLabel =
            tabItem.id === 'expr'
              ? t.expressions
              : tabItem.id === 'tracking'
                ? t.tracking
                : tabItem.id === 'params'
                  ? t.tabParams
                  : tabItem.id === 'parts'
                    ? t.tabParts
                    : t.tabPhysics;
          return (
            <button
              key={tabItem.id}
              type="button"
              onClick={() => onChangeSheet(active ? null : tabItem.id)}
              className="md3-interactive h-full flex flex-col items-center justify-center gap-0.5 cursor-pointer relative"
              style={{
                color: active
                  ? 'var(--md-sys-color-primary)'
                  : 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              <span
                className="w-12 h-7 rounded-full flex items-center justify-center transition-colors relative"
                style={{
                  background: active
                    ? 'var(--md-sys-color-primary-container)'
                    : 'transparent',
                  color: active
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'inherit',
                }}
              >
                {tabItem.icon}
                {tabItem.id === 'tracking' && telemetry.active && (
                  <span
                    className="absolute top-1 right-2.5 w-2 h-2 rounded-full"
                    style={{ background: telemetry.faceDetected ? '#49C936' : '#BA1A1A' }}
                  />
                )}
              </span>
              <span className="text-[10.5px] font-medium leading-none truncate max-w-full px-0.5">
                {dockLabel}
              </span>
            </button>
          );
        })}
      </nav>

      <PartPreviewModal
        parts={sortedParts}
        activePartId={previewPartId}
        onSelectPart={setPreviewPartId}
        onClose={() => setPreviewPartId(null)}
      />
    </>
  );
};
