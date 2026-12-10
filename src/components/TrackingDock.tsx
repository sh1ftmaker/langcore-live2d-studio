import React, { useState } from 'react';
import {
  Activity,
  Clapperboard,
  Crosshair,
  FlipHorizontal2,
  Mic,
  MicOff,
  Palette,
  Play,
  Smile,
  Sparkles,
  Square,
  Sun,
  Video,
  VideoOff,
  AlertCircle,
  CheckCircle2,
  Shield,
  Eye,
} from 'lucide-react';
import {
  VOWEL_PRESETS,
  type FaceTrackingConfig,
  type MixelLightingPresetId,
  type MixelMotionId,
  type MixelShowreelId,
  type MixelStudioConfig,
  type TrackingTelemetry,
  type VowelPreset,
} from '../types/live2d';
import {
  MIXEL_EYE_CONTACT_PRESETS,
  MIXEL_LIGHTING_PRESETS,
  MIXEL_MOOD_PRESETS,
  MIXEL_MOTION_PRESETS,
  MIXEL_SHOWREELS,
} from '../engine/mixelDirector';
import { StudioSlider } from './StudioSlider';
import { useI18n } from '../i18n/translations';

type DirectorTabId = 'moods' | 'motions' | 'reels' | 'style';

const DEFAULT_MIXEL_CONFIG: MixelStudioConfig = {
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

const LIGHTING_PRESET_IDS: MixelLightingPresetId[] = [
  'atelier',
  'sunset',
  'cyber',
  'bloodmoon',
  'pastel',
];

export interface TrackingDockProps {
  activeExpressionId: string;
  onSelectExpression: (id: string) => void;
  activeVowelId: VowelPreset['id'] | null;
  onSelectVowel: (vowel: VowelPreset) => void;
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
  mixelConfig?: MixelStudioConfig;
  onChangeMixelConfig?: (patch: Partial<MixelStudioConfig>) => void;
  activeMotionId?: MixelMotionId | null;
  onPlayMotion?: (id: MixelMotionId) => void;
  activeShowreelId?: MixelShowreelId | null;
  onPlayShowreel?: (id: MixelShowreelId) => void;
  onStopShowreel?: () => void;
  onTestBlink?: (doubleBlink?: boolean) => void;
  activeIdleActLabel?: string | null;
}

export const TrackingDock: React.FC<TrackingDockProps> = ({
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
  mixelConfig,
  onChangeMixelConfig,
  activeMotionId = null,
  onPlayMotion,
  activeShowreelId = null,
  onPlayShowreel,
  onStopShowreel,
  onTestBlink,
  activeIdleActLabel = null,
}) => {
  const { locale, t } = useI18n();
  const isZh = locale === 'zh-CN' || locale === 'zh-TW';
  const [directorTab, setDirectorTab] = useState<DirectorTabId>('moods');

  const cfg: MixelStudioConfig = mixelConfig ?? DEFAULT_MIXEL_CONFIG;
  const eyeSatAvg = Number(((cfg.eyeContacts.leftSat + cfg.eyeContacts.rightSat) / 2).toFixed(2));

  const directorTabs: Array<{ id: DirectorTabId; label: string; icon: React.ReactNode }> = [
    { id: 'moods', label: isZh ? '心情' : 'Moods', icon: <Smile className="w-3 h-3" /> },
    { id: 'motions', label: isZh ? '动作' : 'Motions', icon: <Activity className="w-3 h-3" /> },
    { id: 'reels', label: isZh ? '剧场' : 'Reels', icon: <Clapperboard className="w-3 h-3" /> },
    { id: 'style', label: isZh ? '风格' : 'Style', icon: <Palette className="w-3 h-3" /> },
  ];

  return (
    <aside className="fixed top-[76px] bottom-3 left-3 z-20 w-[264px] flex flex-col gap-2.5 pointer-events-none">
      {/* Section 1: 4-Tab Mixel Director Card */}
      <section className="pointer-events-auto rounded-[20px] hig-material p-2.5 flex flex-col gap-2 max-h-[330px] shrink-0 overflow-hidden">
        {/* Compact 4-Tab Segmented Header */}
        <div
          role="tablist"
          aria-label="Mixel Director"
          className="grid grid-cols-4 gap-0.5 p-0.5 rounded-[12px] shrink-0"
          style={{
            background: 'var(--md-sys-color-surface-container-high)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          {directorTabs.map((tab) => {
            const active = directorTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setDirectorTab(tab.id)}
                className="md3-interactive h-7 px-1 rounded-[9px] text-[10.5px] font-semibold flex items-center justify-center gap-1 cursor-pointer truncate"
                style={{
                  background: active ? 'var(--md-sys-color-primary-container)' : 'transparent',
                  color: active
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                {tab.icon}
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Scrollable Tab Body */}
        <div className="flex-1 min-h-0 overflow-y-auto studio-scroll pr-0.5 flex flex-col gap-2">
          {/* TAB 1: MOODS (16 Mixel Moods + Intensity + AIUEO Vowels) */}
          {directorTab === 'moods' && (
            <>
              <div className="grid grid-cols-2 gap-1">
                {MIXEL_MOOD_PRESETS.map((preset) => {
                  const active = activeExpressionId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onSelectExpression(preset.id)}
                      className="md3-interactive h-7 px-2 rounded-[9px] text-[11px] font-medium cursor-pointer flex items-center gap-1.5 min-w-0"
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

              <div
                className="pt-1 border-t"
                style={{ borderColor: 'var(--hig-separator)' }}
              >
                <StudioSlider
                  label={isZh ? '表情强度' : 'Intensity'}
                  value={cfg.expressionIntensity}
                  min={0}
                  max={1.5}
                  step={0.05}
                  defaultValue={1.0}
                  onChange={(v) => onChangeMixelConfig?.({ expressionIntensity: v })}
                />
              </div>

              {/* AIUEO Vowel Quick Row */}
              <div
                className="pt-1.5 border-t flex flex-col gap-1"
                style={{ borderColor: 'var(--hig-separator)' }}
              >
                <span className="text-[10.5px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
                  {t.vowels}
                </span>
                <div className="grid grid-cols-6 gap-1">
                  {VOWEL_PRESETS.map((v) => {
                    const active = activeVowelId === v.id;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => onSelectVowel(v)}
                        className="md3-interactive h-7 rounded-[9px] text-[10.5px] font-semibold flex items-center justify-center cursor-pointer truncate px-0.5"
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
            </>
          )}

          {/* TAB 2: MOTIONS (12 Procedural Motions) */}
          {directorTab === 'motions' && (
            <div className="grid grid-cols-2 gap-1.5">
              {MIXEL_MOTION_PRESETS.map((m) => {
                const active = activeMotionId === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onPlayMotion?.(m.id)}
                    className="md3-interactive px-2 py-1.5 rounded-[10px] text-left cursor-pointer flex flex-col gap-0.5 min-w-0"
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
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[11px] font-semibold truncate">
                        {isZh ? m.labelZh : m.label}
                      </span>
                      {active && (
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                      )}
                    </div>
                    <span className="text-[9.5px] opacity-70 truncate">
                      {m.sublabel} · {(m.durationMs / 1000).toFixed(1)}s
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* TAB 3: REELS (4 Showreels + Autonomous Multi-Act Idle) */}
          {directorTab === 'reels' && (
            <div className="flex flex-col gap-1.5">
              {MIXEL_SHOWREELS.map((reel) => {
                const active = activeShowreelId === reel.id;
                const totalSec = (
                  reel.cues.reduce((acc, c) => acc + c.delayMs, 0) / 1000
                ).toFixed(1);
                return (
                  <button
                    key={reel.id}
                    type="button"
                    onClick={() => (active ? onStopShowreel?.() : onPlayShowreel?.(reel.id))}
                    className="md3-interactive px-2.5 py-2 rounded-[11px] cursor-pointer flex items-center justify-between gap-2 text-left"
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
                    <div className="min-w-0 flex-1">
                      <div className="text-[11.5px] font-semibold truncate">
                        {isZh ? reel.labelZh : reel.label}
                      </div>
                      <div className="text-[9.5px] opacity-70 truncate">
                        {reel.cues.map((c) => (isZh ? c.labelZh : c.label)).join(' → ')} · {totalSec}s
                      </div>
                    </div>
                    <span
                      className="w-6.5 h-6.5 rounded-full flex items-center justify-center shrink-0"
                      style={{
                        background: active
                          ? 'var(--md-sys-color-primary)'
                          : 'var(--md-sys-color-surface-container-high)',
                        color: active
                          ? 'var(--md-sys-color-on-primary)'
                          : 'var(--md-sys-color-on-surface-variant)',
                      }}
                    >
                      {active ? (
                        <Square className="w-2.5 h-2.5 fill-current" />
                      ) : (
                        <Play className="w-3 h-3 fill-current ml-0.5" />
                      )}
                    </span>
                  </button>
                );
              })}

              {/* Autonomous Multi-Act Idle Toggle + Active Act Badge */}
              <div
                className="pt-1.5 mt-0.5 border-t flex flex-col gap-1.5"
                style={{ borderColor: 'var(--hig-separator)' }}
              >
                <button
                  type="button"
                  role="switch"
                  aria-checked={cfg.autonomousIdleActs}
                  onClick={() =>
                    onChangeMixelConfig?.({ autonomousIdleActs: !cfg.autonomousIdleActs })
                  }
                  className="md3-interactive px-2.5 h-8 rounded-[10px] flex items-center justify-between gap-2 cursor-pointer"
                  style={{
                    background: cfg.autonomousIdleActs
                      ? 'var(--md-sys-color-tertiary-container)'
                      : 'var(--md-sys-color-surface-container)',
                    color: cfg.autonomousIdleActs
                      ? 'var(--md-sys-color-on-tertiary-container)'
                      : 'var(--md-sys-color-on-surface)',
                    border: cfg.autonomousIdleActs
                      ? '1px solid var(--md-sys-color-tertiary)'
                      : '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-semibold truncate">
                    <Sparkles className="w-3 h-3 shrink-0" />
                    <span className="truncate">
                      {isZh ? '自主多幕待机剧场' : 'Autonomous Idle Acts'}
                    </span>
                  </span>
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{
                      background: cfg.autonomousIdleActs
                        ? 'var(--md-sys-color-tertiary)'
                        : 'var(--md-sys-color-outline)',
                    }}
                  />
                </button>

                {activeIdleActLabel && (
                  <div
                    className="px-2 py-1 rounded-[8px] text-[10px] font-medium flex items-center gap-1.5"
                    style={{
                      background: 'var(--md-sys-color-surface-container-high)',
                      color: 'var(--md-sys-color-on-surface-variant)',
                    }}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                    <span className="truncate">
                      {isZh ? '当前幕间：' : 'Playing: '}
                      {activeIdleActLabel}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: STYLE (Eye Contacts + Lighting + Eyelid Curtain Blink Tools) */}
          {directorTab === 'style' && (
            <div className="flex flex-col gap-2">
              {/* Eye Contacts & Heterochromia */}
              <div className="flex flex-col gap-1">
                <span className="text-[10.5px] font-semibold text-[var(--md-sys-color-on-surface-variant)]">
                  {isZh ? '异瞳美瞳' : 'Eye Contacts'}
                </span>
                <div className="flex flex-wrap gap-1">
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
                        className="md3-interactive h-6.5 px-2 rounded-full text-[10px] font-medium cursor-pointer"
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

                {cfg.eyeContacts.enabled && (
                  <div className="flex flex-col gap-0.5 pt-0.5">
                    <StudioSlider
                      label={isZh ? '左眼色相' : 'L-Eye Hue'}
                      value={cfg.eyeContacts.leftHueDeg}
                      min={-180}
                      max={180}
                      step={1}
                      defaultValue={0}
                      unit="°"
                      onChange={(v) =>
                        onChangeMixelConfig?.({
                          eyeContacts: { ...cfg.eyeContacts, leftHueDeg: v },
                        })
                      }
                    />
                    <StudioSlider
                      label={isZh ? '右眼色相' : 'R-Eye Hue'}
                      value={cfg.eyeContacts.rightHueDeg}
                      min={-180}
                      max={180}
                      step={1}
                      defaultValue={0}
                      unit="°"
                      onChange={(v) =>
                        onChangeMixelConfig?.({
                          eyeContacts: { ...cfg.eyeContacts, rightHueDeg: v },
                        })
                      }
                    />
                    <StudioSlider
                      label={isZh ? '虹膜饱和度' : 'Saturation'}
                      value={eyeSatAvg}
                      min={0}
                      max={2}
                      step={0.05}
                      defaultValue={1.0}
                      onChange={(v) =>
                        onChangeMixelConfig?.({
                          eyeContacts: { ...cfg.eyeContacts, leftSat: v, rightSat: v },
                        })
                      }
                    />
                  </div>
                )}
              </div>

              {/* 5 Studio Lighting Presets */}
              <div
                className="pt-1.5 border-t flex flex-col gap-1"
                style={{ borderColor: 'var(--hig-separator)' }}
              >
                <span className="text-[10.5px] font-semibold text-[var(--md-sys-color-on-surface-variant)] flex items-center gap-1">
                  <Sun className="w-3 h-3" />
                  <span>{isZh ? '影棚布光预设' : 'Studio Lighting'}</span>
                </span>
                <div className="flex flex-wrap gap-1">
                  {LIGHTING_PRESET_IDS.map((id) => {
                    const preset = MIXEL_LIGHTING_PRESETS[id];
                    const active = cfg.lightingPreset === id;
                    const [r, g, b] = preset.light.rimColor;
                    const swatch = `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onChangeMixelConfig?.({ lightingPreset: id })}
                        className="md3-interactive h-6.5 px-2 rounded-full text-[10px] font-medium cursor-pointer flex items-center gap-1"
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
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ background: swatch }}
                        />
                        <span>{isZh ? preset.labelZh : preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Eyelid Curtain Blink Tools & Brow Over Bangs */}
              <div
                className="pt-1.5 border-t flex flex-col gap-1.5"
                style={{ borderColor: 'var(--hig-separator)' }}
              >
                <span className="text-[10.5px] font-semibold text-[var(--md-sys-color-on-surface-variant)] flex items-center gap-1">
                  <Eye className="w-3 h-3" />
                  <span>{isZh ? '眼睑窗帘与眉透刘海' : 'Blink Curtain & Brows'}</span>
                </span>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => onTestBlink?.(false)}
                    className="md3-interactive h-7 px-2 rounded-[9px] text-[10.5px] font-medium cursor-pointer"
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
                    className="md3-interactive h-7 px-2 rounded-[9px] text-[10.5px] font-medium cursor-pointer"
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
                    className="md3-interactive h-7 px-2 rounded-[9px] text-[10px] font-semibold cursor-pointer truncate"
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
                  <button
                    type="button"
                    role="switch"
                    aria-checked={cfg.browThroughBangs}
                    onClick={() =>
                      onChangeMixelConfig?.({ browThroughBangs: !cfg.browThroughBangs })
                    }
                    className="md3-interactive h-7 px-2 rounded-[9px] text-[10px] font-semibold cursor-pointer truncate"
                    style={{
                      background: cfg.browThroughBangs
                        ? 'var(--md-sys-color-secondary-container)'
                        : 'var(--md-sys-color-surface-container)',
                      color: cfg.browThroughBangs
                        ? 'var(--md-sys-color-on-secondary-container)'
                        : 'var(--md-sys-color-on-surface-variant)',
                      border: cfg.browThroughBangs
                        ? '1px solid var(--md-sys-color-secondary)'
                        : '1px solid var(--md-sys-color-outline-variant)',
                    }}
                  >
                    {isZh ? '眉透刘海' : 'Brow Over Bangs'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Section 2: Face Capture & Privacy Mode */}
      <section className="pointer-events-auto flex-1 min-h-0 rounded-[20px] hig-material p-3 flex flex-col gap-2 overflow-y-auto studio-scroll">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Video className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)]" />
            <h2 className="text-[12.5px] font-semibold tracking-[-0.01em]">{t.tracking}</h2>
          </div>

          <div className="flex items-center gap-1.5">
            {telemetry.active && (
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
        </div>

        {/* Camera / Privacy Landmarks Viewport */}
        <div
          className="relative w-full aspect-[16/10] rounded-[13px] overflow-hidden shrink-0"
          style={{
            background:
              telemetry.active && trackingConfig.privacyMode
                ? 'radial-gradient(circle at 50% 45%, #162238 0%, #0a101c 100%)'
                : 'var(--md-sys-color-surface-container-highest)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            className="w-full h-full object-cover transition-opacity duration-200"
            style={{
              transform: trackingConfig.mirror ? 'scaleX(-1)' : 'none',
              opacity: telemetry.active && !trackingConfig.privacyMode ? 1 : 0,
            }}
          />
          <canvas
            ref={overlayCanvasRef}
            width={320}
            height={200}
            className="absolute inset-0 w-full h-full pointer-events-none"
            style={{
              transform: trackingConfig.mirror ? 'scaleX(-1)' : 'none',
              opacity:
                telemetry.active && (trackingConfig.showLandmarks || trackingConfig.privacyMode)
                  ? 1
                  : 0,
            }}
          />

          {/* Privacy Mode Indicator Pill inside preview */}
          {telemetry.active && trackingConfig.privacyMode && (
            <div
              className="absolute top-2 left-2 px-2 py-0.5 rounded-full text-[10px] font-medium flex items-center gap-1 pointer-events-none"
              style={{
                background: 'rgba(15, 23, 42, 0.72)',
                color: '#76CCF8',
                border: '1px solid rgba(118, 204, 248, 0.28)',
              }}
            >
              <Shield className="w-2.5 h-2.5" />
              <span>{t.privacyLandmarksOnly}</span>
            </div>
          )}

          {!telemetry.active && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5">
              <VideoOff className="w-4 h-4 text-[var(--md-sys-color-on-surface-variant)] opacity-70" />
              <span className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                {t.cameraOff}
              </span>
            </div>
          )}
        </div>

        {telemetry.error && (
          <div
            className="flex items-start gap-1.5 p-2 rounded-[11px] text-[11px] leading-snug"
            style={{
              background: 'var(--md-sys-color-error-container)',
              color: 'var(--md-sys-color-on-error-container)',
            }}
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{telemetry.error}</span>
          </div>
        )}

        <button
          type="button"
          onClick={onToggleCamera}
          disabled={cameraStarting}
          className="md3-interactive w-full h-8.5 rounded-full text-[12px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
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
          {telemetry.active ? <VideoOff className="w-3.5 h-3.5" /> : <Video className="w-3.5 h-3.5" />}
          <span>
            {cameraStarting ? t.startingCamera : telemetry.active ? t.stopTracking : t.startTracking}
          </span>
        </button>

        {/* 4-Button Utility Row: Privacy / Calibrate / Mirror / Audio */}
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            onClick={() =>
              onChangeTrackingConfig({ privacyMode: !trackingConfig.privacyMode })
            }
            className="md3-interactive flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-[11px] text-[10px] font-medium cursor-pointer"
            style={{
              background: trackingConfig.privacyMode
                ? 'var(--md-sys-color-primary-container)'
                : 'var(--md-sys-color-surface-container)',
              color: trackingConfig.privacyMode
                ? 'var(--md-sys-color-on-primary-container)'
                : 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
            title={t.privacyLandmarksOnly}
          >
            <Shield className="w-3.5 h-3.5" />
            <span className="truncate max-w-full px-0.5">{t.privacy}</span>
          </button>

          <button
            type="button"
            onClick={onCalibrate}
            disabled={!telemetry.active}
            className="md3-interactive flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-[11px] text-[10px] font-medium cursor-pointer disabled:opacity-40"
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
            className="md3-interactive flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-[11px] text-[10px] font-medium cursor-pointer"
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
            className="md3-interactive flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-[11px] text-[10px] font-medium cursor-pointer"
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
            className="grid grid-cols-3 gap-1 p-1.5 rounded-[11px] text-center"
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
          className="grid grid-cols-3 gap-1 p-1 rounded-[11px]"
          style={{
            background: 'var(--md-sys-color-surface-container)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
          title="Switch real-time head & lip kinematics solver"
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
                className="md3-interactive h-6.5 rounded-[8px] text-[10px] font-semibold cursor-pointer truncate px-1"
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

        <div
          className="pt-1.5 border-t flex flex-col gap-0.5"
          style={{ borderColor: 'var(--hig-separator)' }}
        >
          <div className="flex items-center justify-between mb-0.5">
            <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
              {t.sensitivity}
            </span>
            {!trackingConfig.privacyMode && (
              <button
                type="button"
                onClick={() =>
                  onChangeTrackingConfig({ showLandmarks: !trackingConfig.showLandmarks })
                }
                className="flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-md cursor-pointer"
                style={{
                  background: trackingConfig.showLandmarks
                    ? 'var(--md-sys-color-primary-container)'
                    : 'var(--md-sys-color-surface-container)',
                  color: trackingConfig.showLandmarks
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                <Eye className="w-3 h-3" />
                <span>{t.landmarks}</span>
              </button>
            )}
          </div>

          <StudioSlider
            label={t.smoothing}
            value={trackingConfig.smoothing}
            min={0.05}
            max={0.95}
            step={0.02}
            defaultValue={0.5}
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
      </section>
    </aside>
  );
};
