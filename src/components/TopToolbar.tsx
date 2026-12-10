import React, { useRef } from 'react';
import {
  Camera,
  Circle,
  Grid3X3,
  ImagePlus,
  Lightbulb,
  MousePointer2,
  Moon,
  Music,
  SlidersHorizontal,
  Sparkles,
  Square,
  Sun,
  Tv,
  Video,
  Layers,
  Zap,
} from 'lucide-react';
import { STUDIO_CHARACTERS, type RenderOptions, type StudioCharacter, type TrackingMode } from '../types/live2d';
import { useI18n } from '../i18n/translations';
import { LanguageSwitcher } from './LanguageSwitcher';
import { BrandLinkWithGuide, GitHubLogoIcon, GITHUB_REPO_URL, XLogoIcon, X_POST_URL } from './BrandLinkWithGuide';

export interface TopToolbarProps {
  activeCharacterId: StudioCharacter['id'];
  onSelectCharacter: (id: StudioCharacter['id']) => void;
  trackingMode: TrackingMode;
  onChangeMode: (mode: TrackingMode) => void;
  renderOptions: RenderOptions;
  onChangeRenderOptions: (patch: Partial<RenderOptions>) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onSnapshot: () => void;
  faceDetected: boolean;
  ultimateActive?: boolean;
  onTriggerUltimate?: () => void;
  demoBeatActive?: boolean;
  onToggleDemoBeat?: () => void;
  onToggleLightOrb?: () => void;
  onCycleFxQuality?: () => void;
  isRecording?: boolean;
  recordingMs?: number;
  onToggleRecord?: () => void;
  onUploadLocalImage?: (file: File) => void;
  onCopyObsUrl?: () => void;
  customRigName?: string | null;
}

function formatRecordingTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

const MODE_ITEMS: Array<{ id: TrackingMode; label: string; icon: React.ReactNode }> = [
  { id: 'cursor', label: '光标跟随', icon: <MousePointer2 className="w-3.5 h-3.5" /> },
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
    softBg: 'rgba(217, 119, 6, 0.11)',
    softBorder: 'rgba(217, 119, 6, 0.36)',
  },
  goth: {
    primary: '#BE123C',
    end: '#E11D48',
    glow: '0 0 14px rgba(190, 18, 60, 0.48)',
    softBg: 'rgba(190, 18, 60, 0.11)',
    softBorder: 'rgba(190, 18, 60, 0.38)',
  },
  punk: {
    primary: '#DB2777',
    end: '#EC4899',
    glow: '0 0 14px rgba(219, 39, 119, 0.5)',
    softBg: 'rgba(219, 39, 119, 0.11)',
    softBorder: 'rgba(219, 39, 119, 0.38)',
  },
  langcore: {
    primary: '#0284C7',
    end: '#38BDF8',
    glow: '0 0 14px rgba(2, 132, 199, 0.48)',
    softBg: 'rgba(2, 132, 199, 0.11)',
    softBorder: 'rgba(2, 132, 199, 0.36)',
  },
};

export const TopToolbar: React.FC<TopToolbarProps> = ({
  activeCharacterId,
  onSelectCharacter,
  trackingMode,
  onChangeMode,
  renderOptions,
  onChangeRenderOptions,
  theme,
  onToggleTheme,
  onSnapshot,
  faceDetected,
  ultimateActive = false,
  onTriggerUltimate,
  demoBeatActive = false,
  onToggleDemoBeat,
  onToggleLightOrb,
  onCycleFxQuality,
  isRecording = false,
  recordingMs = 0,
  onToggleRecord,
  onUploadLocalImage,
  onCopyObsUrl,
  customRigName = null,
}) => {
  const { locale, t, getBgLabel, getModeLabel } = useI18n();
  const isZh = locale === 'zh-CN' || locale === 'zh-TW';
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const currentBgIdx = BG_CYCLE.findIndex((b) => b.id === renderOptions.backgroundStyle);
  const nextBg = BG_CYCLE[(currentBgIdx >= 0 ? currentBgIdx + 1 : 0) % BG_CYCLE.length];
  const activeCharMeta = t.charNames[activeCharacterId];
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

  return (
    <header className="fixed top-3 left-3 right-3 z-30 h-13 px-2.5 rounded-[18px] hig-material flex items-center justify-between gap-2">
      {/* Left: Minimal Studio Title + Mixel Lab Badge + Avatar Switcher Pill */}
      <div className="flex items-center gap-1.5 min-w-0 pl-1">
        <BrandLinkWithGuide suffix={activeCharMeta.studioTitle.replace(/^LangCore\s*/i, '')} />
        <a
          href="../"
          title="Back to Main Studio"
          className="md3-interactive hidden lg:inline-flex items-center gap-1 h-6 px-2 rounded-full text-[10.5px] font-semibold tracking-tight whitespace-nowrap shrink-0"
          style={{
            background:
              'linear-gradient(135deg, rgba(245, 158, 11, 0.16) 0%, rgba(139, 92, 246, 0.18) 100%)',
            color: theme === 'dark' ? '#FDE68A' : '#6D28D9',
            border:
              theme === 'dark'
                ? '1px solid rgba(251, 191, 36, 0.32)'
                : '1px solid rgba(139, 92, 246, 0.3)',
          }}
        >
          <Sparkles className="w-2.5 h-2.5 shrink-0" style={{ color: '#F59E0B' }} />
          <span>Mixel Lab</span>
        </a>
        <div
          role="tablist"
          aria-label="Avatar"
          className="flex items-center p-0.5 rounded-full gap-0.5 shrink-0"
          style={{
            background: 'var(--md-sys-color-surface-container-high)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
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
                className="md3-interactive px-1.5 xl:px-2 2xl:px-2.5 py-1 rounded-full text-[11px] 2xl:text-[11.5px] font-medium cursor-pointer whitespace-nowrap"
                style={{
                  background: active ? 'var(--md-sys-color-primary-container)' : 'transparent',
                  color: active
                    ? 'var(--md-sys-color-on-primary-container)'
                    : 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                {t.charNames[char.id].name}
              </button>
            );
          })}
        </div>
        {customRigName && (
          <span
            title={customRigName}
            className="inline-flex items-center gap-1 h-6 px-2 max-w-[104px] rounded-full text-[10.5px] font-semibold shrink-0"
            style={{
              background: 'rgba(139, 92, 246, 0.14)',
              color: theme === 'dark' ? '#DDD6FE' : '#5B21B6',
              border: '1px solid rgba(139, 92, 246, 0.32)',
            }}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-violet-400 shrink-0" />
            <span className="truncate">{customRigName}</span>
          </span>
        )}
      </div>

      {/* Center: Segmented Mode Switcher */}
      <nav
        aria-label="Mode"
        className="flex items-center p-1 rounded-full gap-0.5 shrink-0"
        style={{
          background: 'var(--md-sys-color-surface-container-high)',
          border: '1px solid var(--md-sys-color-outline-variant)',
        }}
      >
        {MODE_ITEMS.map((item) => {
          const active = trackingMode === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeMode(item.id)}
              className="md3-interactive relative flex items-center gap-1 2xl:gap-1.5 px-2 xl:px-2.5 2xl:px-3.5 py-1.5 rounded-full text-[11px] 2xl:text-[12px] font-medium cursor-pointer whitespace-nowrap"
              style={{
                background: active ? 'var(--md-sys-color-primary)' : 'transparent',
                color: active
                  ? 'var(--md-sys-color-on-primary)'
                  : 'var(--md-sys-color-on-surface-variant)',
                boxShadow: active ? 'var(--hig-shadow-sm)' : 'none',
              }}
            >
              {item.icon}
              <span>{getModeLabel(item.id)}</span>
              {item.id === 'webcam' && faceDetected && (
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ background: active ? '#6EF24C' : '#238626' }}
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* Right: FX Controls + Stage Actions + Language Switcher */}
      <div className="flex items-center gap-1 shrink-0">
        {/* Glowing Character Ultimate Pill */}
        <button
          type="button"
          onClick={() => onTriggerUltimate?.()}
          aria-pressed={ultimateActive}
          title={t.ultimateBtn[activeCharacterId]}
          className="md3-interactive flex items-center gap-1 h-8 px-2.5 rounded-full text-[11.5px] font-semibold cursor-pointer whitespace-nowrap"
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
          <span>{t.ultimateBtn[activeCharacterId]}</span>
        </button>

        {/* Compact FX Capsule: Light Orb + Demo Beat + FX Quality */}
        <div
          className="flex items-center p-0.5 rounded-full gap-0.5 shrink-0"
          style={{
            background: 'var(--md-sys-color-surface-container)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          <button
            type="button"
            onClick={handleToggleLightOrb}
            aria-label={t.lightOrb}
            aria-pressed={lightOrbVisible}
            title={t.lightOrb}
            className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: lightOrbVisible
                ? 'var(--md-sys-color-secondary-container)'
                : 'transparent',
              color: lightOrbVisible
                ? 'var(--md-sys-color-on-secondary-container)'
                : 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            <Lightbulb className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => onToggleDemoBeat?.()}
            aria-label={t.demoBeat}
            aria-pressed={demoBeatActive}
            title={t.demoBeat}
            className="md3-interactive relative w-7 h-7 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: demoBeatActive
                ? 'var(--md-sys-color-tertiary-container)'
                : 'transparent',
              color: demoBeatActive
                ? 'var(--md-sys-color-on-tertiary-container)'
                : 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            <Music className="w-3.5 h-3.5" />
            {demoBeatActive && (
              <span
                className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full"
                style={{ background: 'var(--md-sys-color-tertiary)' }}
              />
            )}
          </button>

          <button
            type="button"
            onClick={handleCycleFxQuality}
            aria-label={`${t.fxQuality}: ${currentFx.label}`}
            title={`${t.fxQuality}: ${currentFx.label}`}
            className="md3-interactive h-7 px-2 rounded-full font-mono-num text-[10.5px] font-semibold flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
            style={{
              background:
                fxQuality === 'ultra'
                  ? 'var(--md-sys-color-primary-container)'
                  : fxQuality === 'balanced'
                    ? 'var(--md-sys-color-secondary-container)'
                    : 'transparent',
              color:
                fxQuality === 'ultra'
                  ? 'var(--md-sys-color-on-primary-container)'
                  : fxQuality === 'balanced'
                    ? 'var(--md-sys-color-on-secondary-container)'
                    : 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            <span className="opacity-70">FX</span>
            <span>{currentFx.code}</span>
          </button>
        </div>

        {/* Mixel Studio Tools Capsule: Record 60fps + Local Image Split + OBS URL */}
        <div
          className="flex items-center p-0.5 rounded-full gap-0.5 shrink-0"
          style={{
            background: 'var(--md-sys-color-surface-container)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          <button
            type="button"
            onClick={() => onToggleRecord?.()}
            aria-label={isZh ? '录制 60fps 视频' : 'Record 60fps Video'}
            aria-pressed={isRecording}
            title={
              isRecording
                ? isZh
                  ? '停止录制'
                  : 'Stop Recording'
                : isZh
                  ? '录制 60fps 视频'
                  : 'Record 60fps Video'
            }
            className={`md3-interactive h-7 rounded-full flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap ${
              isRecording ? 'px-2 animate-pulse' : 'w-7'
            }`}
            style={{
              background: isRecording ? 'rgba(239, 68, 68, 0.2)' : 'transparent',
              color: isRecording ? '#EF4444' : 'var(--md-sys-color-on-surface-variant)',
              border: isRecording ? '1px solid rgba(239, 68, 68, 0.45)' : '1px solid transparent',
            }}
          >
            {isRecording ? (
              <>
                <Square className="w-2.5 h-2.5 fill-current shrink-0" />
                <span className="font-mono-num text-[10.5px] font-semibold leading-none">
                  {formatRecordingTime(recordingMs)}
                </span>
              </>
            ) : (
              <Circle className="w-3.5 h-3.5 fill-red-500/80 text-red-500" />
            )}
          </button>

          <input
            ref={fileInputRef}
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
            onClick={() => fileInputRef.current?.click()}
            aria-label={isZh ? '本地立绘零配置拆分' : 'Zero-Key Local Image Split'}
            title={isZh ? '本地立绘零配置拆分' : 'Zero-Key Local Image Split'}
            className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: 'transparent',
              color: 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            <ImagePlus className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => onCopyObsUrl?.()}
            aria-label="Copy OBS Browser Source URL (?clean=1&bg=chroma)"
            title="Copy OBS Browser Source URL (?clean=1&bg=chroma)"
            className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: 'transparent',
              color: 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            <Tv className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={() =>
            onChangeRenderOptions({ showMeshWireframe: !renderOptions.showMeshWireframe })
          }
          className="md3-interactive flex items-center justify-center gap-1.5 h-8 w-8 2xl:w-auto 2xl:px-2.5 rounded-full text-[12px] font-medium cursor-pointer"
          style={{
            background: renderOptions.showMeshWireframe
              ? 'var(--md-sys-color-secondary-container)'
              : 'var(--md-sys-color-surface-container)',
            color: renderOptions.showMeshWireframe
              ? 'var(--md-sys-color-on-secondary-container)'
              : 'var(--md-sys-color-on-surface-variant)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
          aria-label={t.wireframe}
          title={t.wireframe}
        >
          <Grid3X3 className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden 2xl:inline whitespace-nowrap">{t.wireframe}</span>
        </button>

        <button
          type="button"
          onClick={() => onChangeRenderOptions({ backgroundStyle: nextBg.id })}
          className="md3-interactive flex items-center justify-center gap-1.5 h-8 w-8 2xl:w-auto 2xl:px-2.5 rounded-full text-[12px] font-medium cursor-pointer whitespace-nowrap"
          style={{
            background: 'var(--md-sys-color-surface-container)',
            color: 'var(--md-sys-color-on-surface-variant)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
          title={t.switchBg}
        >
          <Layers className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden 2xl:inline">{getBgLabel(renderOptions.backgroundStyle)}</span>
        </button>

        <button
          type="button"
          onClick={onSnapshot}
          className="md3-interactive flex items-center justify-center gap-1.5 h-8 w-8 2xl:w-auto 2xl:px-2.5 rounded-full text-[12px] font-medium cursor-pointer"
          style={{
            background: 'var(--md-sys-color-primary-container)',
            color: 'var(--md-sys-color-on-primary-container)',
          }}
          aria-label={t.snapshot}
          title={t.snapshot}
        >
          <Camera className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden 2xl:inline whitespace-nowrap">{t.snapshot}</span>
        </button>

        <a
          href={GITHUB_REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t.githubTooltip}
          title={t.githubTooltip}
          className="md3-interactive w-8 h-8 rounded-full flex items-center justify-center cursor-pointer"
          style={{
            background: 'var(--md-sys-color-surface-container)',
            color: 'var(--md-sys-color-on-surface)',
            border: '1px solid var(--md-sys-color-outline-variant)',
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
          className="md3-interactive w-8 h-8 rounded-full flex items-center justify-center cursor-pointer"
          style={{
            background: 'var(--md-sys-color-surface-container)',
            color: 'var(--md-sys-color-on-surface)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          <XLogoIcon className="w-3.5 h-3.5" />
        </a>

        <LanguageSwitcher />

        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={t.toggleTheme}
          className="md3-interactive w-8 h-8 rounded-full flex items-center justify-center cursor-pointer"
          style={{
            background: 'var(--md-sys-color-surface-container)',
            color: 'var(--md-sys-color-on-surface)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </div>
    </header>
  );
};
