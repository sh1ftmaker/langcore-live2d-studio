import React from 'react';
import {
  Crosshair,
  FlipHorizontal2,
  Gamepad2,
  Mic,
  MicOff,
  Radio,
  Smile,
  Video,
  VideoOff,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Shield,
  Eye,
  Sparkles,
} from 'lucide-react';
import {
  EXPRESSION_PRESETS,
  VOWEL_PRESETS,
  type ActionId,
  type BlinkSyncMode,
  type FaceTrackingConfig,
  type TrackingMode,
  type TrackingPresetId,
  type TrackingTelemetry,
  type VowelPreset,
} from '../types/live2d';
import { StudioSlider } from './StudioSlider';
import { useI18n } from '../i18n/translations';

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
  trackingMode?: TrackingMode;
  onPlayAction?: (id: ActionId) => void;
  awayActive?: boolean;
  bridgeConnected?: boolean;
  bridgeSimulating?: 'vmc' | 'ifacial' | null;
  bridgePackets?: number;
  onToggleBridgeConnect?: () => void;
  onToggleBridgeSim?: (protocol: 'vmc' | 'ifacial') => void;
  gamepadName?: string;
}

const QUICK_ACTIONS: Array<{ id: ActionId; en: string; zh: string }> = [
  { id: 'nod', en: 'Nod', zh: '点头' },
  { id: 'shake', en: 'Shake', zh: '摇头' },
  { id: 'tilt', en: 'Tilt', zh: '歪头' },
  { id: 'hop', en: 'Hop', zh: '跳' },
  { id: 'shy', en: 'Shy', zh: '害羞' },
  { id: 'away', en: 'AFK', zh: '暂离' },
];

const CURVE_PRESETS: Array<{ id: TrackingPresetId; en: string; zh: string }> = [
  { id: 'balanced', en: 'Balanced', zh: '均衡' },
  { id: 'snappy_anime', en: 'Snappy', zh: '灵敏' },
  { id: 'wide_vtuber', en: 'Wide', zh: '广域' },
  { id: 'cinematic', en: 'Cinema', zh: '电影' },
];

const BLINK_SYNC_OPTIONS: Array<{ id: BlinkSyncMode; en: string; zh: string }> = [
  { id: 'turn', en: 'Turn', zh: '转头' },
  { id: 'always', en: 'Always', zh: '始终' },
  { id: 'off', en: 'Off', zh: '关闭' },
];

const LIVLIV_TOGGLES: Array<{
  key: 'livelyIdle' | 'talkMotion' | 'talkBounce' | 'cheekPinchEnabled' | 'adaptiveFps';
  en: string;
  zh: string;
}> = [
  { key: 'livelyIdle', en: 'Lively Idle', zh: '灵动待机' },
  { key: 'talkMotion', en: 'Talk Motion', zh: '说话律动' },
  { key: 'talkBounce', en: 'Speech Hop', zh: '说话轻跳' },
  { key: 'cheekPinchEnabled', en: 'Cheek Pinch', zh: '捏脸互动' },
  { key: 'adaptiveFps', en: 'Auto FPS', zh: '自适应帧率' },
];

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
  trackingMode,
  onPlayAction,
  awayActive = false,
  bridgeConnected = false,
  bridgeSimulating = null,
  bridgePackets = 0,
  onToggleBridgeConnect,
  onToggleBridgeSim,
  gamepadName,
}) => {
  const { t, locale } = useI18n();
  const isZh = t.expressions === '表情' && locale !== 'ja';
  const resolvedPackets = bridgePackets || telemetry.bridgePackets || 0;
  const resolvedGamepadName = gamepadName || telemetry.gamepadName || '';
  const showBridgeCard = trackingMode === 'bridge' || bridgeConnected || Boolean(bridgeSimulating);
  const activeBridgeProto = bridgeSimulating
    ? `sim:${bridgeSimulating}`
    : telemetry.activeSource === 'vmc' ||
        telemetry.activeSource === 'ifacial' ||
        telemetry.activeSource === 'sim'
      ? telemetry.activeSource
      : bridgeConnected
        ? 'vmc'
        : 'idle';
  const vowelCuePct =
    telemetry.vowelCue !== undefined
      ? Math.max(0, Math.min(100, ((telemetry.vowelCue + 1) / 2) * 100))
      : 50;
  return (
    <aside className="fixed top-[76px] bottom-3 left-3 z-20 w-[264px] flex flex-col gap-2.5 pointer-events-none">
      {/* Section 1: Clean Expressions & AIUEO Vowels */}
      <section className="pointer-events-auto rounded-[20px] hig-material p-3 flex flex-col gap-2.5">
        <div className="flex items-center gap-1.5">
          <Smile className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)]" />
          <h2 className="text-[12.5px] font-semibold tracking-[-0.01em]">{t.expressions}</h2>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          {EXPRESSION_PRESETS.map((preset) => {
            const active = activeExpressionId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectExpression(preset.id)}
                className="md3-interactive h-8 px-2.5 rounded-[11px] text-[12px] font-medium cursor-pointer flex items-center justify-center truncate"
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
                {t.exprNames[preset.id] ?? preset.nameZh}
              </button>
            );
          })}
        </div>

        {/* AIUEO Vowel Quick Row */}
        <div
          className="pt-2 border-t flex flex-col gap-1.5"
          style={{ borderColor: 'var(--hig-separator)' }}
        >
          <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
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
                  className="md3-interactive h-8 rounded-[10px] text-[11px] font-semibold flex items-center justify-center cursor-pointer truncate px-0.5"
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

        {/* 1-Click Actions Row */}
        <div
          className="pt-2 border-t flex flex-col gap-1.5"
          style={{ borderColor: 'var(--hig-separator)' }}
        >
          <span className="text-[11px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
            {isZh ? '快捷动作' : '1-Click Actions'}
          </span>
          <div className="grid grid-cols-3 gap-1">
            {QUICK_ACTIONS.map((act) => {
              const isAwayActive = act.id === 'away' && awayActive;
              return (
                <button
                  key={act.id}
                  type="button"
                  onClick={() => onPlayAction?.(act.id)}
                  aria-pressed={act.id === 'away' ? awayActive : undefined}
                  className="md3-interactive h-7 rounded-[9px] text-[11px] font-medium flex items-center justify-center cursor-pointer truncate px-1"
                  style={{
                    background: isAwayActive
                      ? 'var(--md-sys-color-tertiary-container)'
                      : 'var(--md-sys-color-surface-container)',
                    color: isAwayActive
                      ? 'var(--md-sys-color-on-tertiary-container)'
                      : 'var(--md-sys-color-on-surface)',
                    border: isAwayActive
                      ? '1px solid var(--md-sys-color-tertiary)'
                      : '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  {isZh ? act.zh : act.en}
                </button>
              );
            })}
          </div>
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

          {/* Low Light Amber Warning Pill */}
          {telemetry.active && telemetry.isDark && (
            <div
              className="absolute top-2 right-2 px-2 py-0.5 rounded-full text-[10px] font-semibold flex items-center gap-1 pointer-events-none"
              style={{
                background: 'rgba(180, 83, 9, 0.88)',
                color: '#FEF3C7',
                border: '1px solid rgba(251, 191, 36, 0.55)',
              }}
            >
              <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
              <span>{isZh ? '光线偏暗' : 'Low Light'}</span>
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

        {/* VMC / iPhone iFacialMocap Bridge Card */}
        {showBridgeCard && (
          <div
            className="p-2 rounded-[12px] flex flex-col gap-1.5 shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1 min-w-0">
                <Radio className="w-3 h-3 text-[var(--md-sys-color-primary)] shrink-0" />
                <span className="text-[10.5px] font-semibold truncate">
                  {isZh ? 'VMC / iPhone 桥接' : 'VMC / iFacialMocap'}
                </span>
              </div>
              <span
                className="font-mono-num text-[9.5px] font-semibold px-1.5 py-0.5 rounded-full shrink-0"
                style={{
                  background:
                    bridgeConnected || bridgeSimulating
                      ? 'var(--md-sys-color-tertiary-container)'
                      : 'var(--md-sys-color-surface-container-high)',
                  color:
                    bridgeConnected || bridgeSimulating
                      ? 'var(--md-sys-color-on-tertiary-container)'
                      : 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                {activeBridgeProto} · {resolvedPackets}
              </span>
            </div>

            <div className="flex items-center gap-1">
              <input
                type="text"
                value={trackingConfig.bridgeUrl || 'ws://127.0.0.1:8765'}
                onChange={(e) => onChangeTrackingConfig({ bridgeUrl: e.target.value })}
                placeholder="ws://127.0.0.1:8765"
                className="flex-1 min-w-0 h-7 px-2 rounded-[8px] font-mono-num text-[10px] outline-none"
                style={{
                  background: 'var(--md-sys-color-surface-container-highest)',
                  color: 'var(--md-sys-color-on-surface)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }}
              />
              <button
                type="button"
                onClick={() => onToggleBridgeConnect?.()}
                className="md3-interactive h-7 px-2 rounded-[8px] text-[10px] font-semibold cursor-pointer shrink-0 whitespace-nowrap"
                style={{
                  background: bridgeConnected
                    ? 'var(--md-sys-color-error-container)'
                    : 'var(--md-sys-color-primary)',
                  color: bridgeConnected
                    ? 'var(--md-sys-color-on-error-container)'
                    : 'var(--md-sys-color-on-primary)',
                }}
              >
                {bridgeConnected ? (isZh ? '断开' : 'Disc.') : isZh ? '连接' : 'Connect'}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => onToggleBridgeSim?.('vmc')}
                aria-pressed={bridgeSimulating === 'vmc'}
                className="md3-interactive h-6.5 rounded-[8px] text-[10px] font-semibold cursor-pointer truncate px-1.5"
                style={{
                  background:
                    bridgeSimulating === 'vmc'
                      ? 'var(--md-sys-color-primary-container)'
                      : 'var(--md-sys-color-surface-container-high)',
                  color:
                    bridgeSimulating === 'vmc'
                      ? 'var(--md-sys-color-on-primary-container)'
                      : 'var(--md-sys-color-on-surface)',
                  border:
                    bridgeSimulating === 'vmc'
                      ? '1px solid var(--md-sys-color-primary)'
                      : '1px solid var(--md-sys-color-outline-variant)',
                }}
              >
                Sim VMC
              </button>
              <button
                type="button"
                onClick={() => onToggleBridgeSim?.('ifacial')}
                aria-pressed={bridgeSimulating === 'ifacial'}
                className="md3-interactive h-6.5 rounded-[8px] text-[10px] font-semibold cursor-pointer truncate px-1.5"
                style={{
                  background:
                    bridgeSimulating === 'ifacial'
                      ? 'var(--md-sys-color-secondary-container)'
                      : 'var(--md-sys-color-surface-container-high)',
                  color:
                    bridgeSimulating === 'ifacial'
                      ? 'var(--md-sys-color-on-secondary-container)'
                      : 'var(--md-sys-color-on-surface)',
                  border:
                    bridgeSimulating === 'ifacial'
                      ? '1px solid var(--md-sys-color-secondary)'
                      : '1px solid var(--md-sys-color-outline-variant)',
                }}
              >
                Sim iPhone
              </button>
            </div>

            <code className="block font-mono-num text-[9px] text-[var(--md-sys-color-on-surface-variant)] truncate opacity-80">
              npm run bridge -- --iphone &lt;IP&gt;
            </code>
          </div>
        )}

        {/* Gamepad Controller Card */}
        {trackingMode === 'gamepad' && (
          <div
            className="p-2 rounded-[12px] flex flex-col gap-1 shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1 min-w-0">
                <Gamepad2 className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)] shrink-0" />
                <span className="text-[10.5px] font-semibold truncate">
                  {isZh ? '手柄控制器' : 'Gamepad Controller'}
                </span>
              </div>
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ background: resolvedGamepadName ? '#49C936' : 'var(--md-sys-color-outline)' }}
              />
            </div>
            <div className="text-[10.5px] font-medium truncate text-[var(--md-sys-color-on-surface)]">
              {resolvedGamepadName || (isZh ? '请按手柄任意键连接' : 'Press any button on controller')}
            </div>
            <div className="text-[9.5px] leading-snug text-[var(--md-sys-color-on-surface-variant)]">
              LS: Head · RS: Tilt/Gaze · LT/RT: Mouth · A/B/X/Y: Actions
            </div>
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

        {/* LivLiv Tuning Block: Response Curves, Blink Sync, Feature Chips & VowelCue */}
        <div
          className="pt-1.5 border-t flex flex-col gap-1.5"
          style={{ borderColor: 'var(--hig-separator)' }}
        >
          <div className="flex items-center gap-1">
            <Sparkles className="w-3 h-3 text-[var(--md-sys-color-primary)]" />
            <span className="text-[10.5px] font-semibold text-[var(--md-sys-color-on-surface-variant)]">
              {isZh ? 'LivLiv 调校' : 'LivLiv Tuning'}
            </span>
          </div>

          {/* Response Curve Preset 4-button pill row */}
          <div className="flex flex-col gap-1">
            <span className="text-[10px] text-[var(--md-sys-color-on-surface-variant)]">
              {isZh ? '响应曲线' : 'Response Curve'}
            </span>
            <div
              className="grid grid-cols-4 gap-0.5 p-0.5 rounded-[10px]"
              style={{
                background: 'var(--md-sys-color-surface-container)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
            >
              {CURVE_PRESETS.map((preset) => {
                const active = trackingConfig.trackingPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onChangeTrackingConfig({ trackingPreset: preset.id })}
                    className="md3-interactive h-6 rounded-[7px] text-[9.5px] font-semibold cursor-pointer truncate px-0.5"
                    style={{
                      background: active ? 'var(--md-sys-color-primary-container)' : 'transparent',
                      color: active
                        ? 'var(--md-sys-color-on-primary-container)'
                        : 'var(--md-sys-color-on-surface-variant)',
                    }}
                  >
                    {isZh ? preset.zh : preset.en}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Blink Sync 3-button pill row */}
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[10px] text-[var(--md-sys-color-on-surface-variant)] shrink-0">
              {isZh ? '眨眼同步' : 'Blink Sync'}
            </span>
            <div
              className="grid grid-cols-3 gap-0.5 p-0.5 rounded-[9px] flex-1"
              style={{
                background: 'var(--md-sys-color-surface-container)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
            >
              {BLINK_SYNC_OPTIONS.map((opt) => {
                const active = trackingConfig.blinkSync === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeTrackingConfig({ blinkSync: opt.id })}
                    className="md3-interactive h-5.5 rounded-[6px] text-[9.5px] font-semibold cursor-pointer truncate px-1"
                    style={{
                      background: active ? 'var(--md-sys-color-secondary-container)' : 'transparent',
                      color: active
                        ? 'var(--md-sys-color-on-secondary-container)'
                        : 'var(--md-sys-color-on-surface-variant)',
                    }}
                  >
                    {isZh ? opt.zh : opt.en}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Feature Toggle Chips */}
          <div className="flex flex-wrap gap-1">
            {LIVLIV_TOGGLES.map((chip) => {
              const enabled = Boolean(trackingConfig[chip.key]);
              return (
                <button
                  key={chip.key}
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  onClick={() => onChangeTrackingConfig({ [chip.key]: !enabled })}
                  className="md3-interactive px-2 py-0.5 rounded-full text-[10px] font-medium cursor-pointer transition-colors"
                  style={{
                    background: enabled
                      ? 'var(--md-sys-color-primary-container)'
                      : 'var(--md-sys-color-surface-container)',
                    color: enabled
                      ? 'var(--md-sys-color-on-primary-container)'
                      : 'var(--md-sys-color-on-surface-variant)',
                    border: enabled
                      ? '1px solid var(--md-sys-color-primary)'
                      : '1px solid var(--md-sys-color-outline-variant)',
                  }}
                >
                  {isZh ? chip.zh : chip.en}
                </button>
              );
            })}
          </div>

          {/* Live VowelCue Bar when Audio Lip-Sync is active */}
          {audioActive && telemetry.vowelCue !== undefined && (
            <div
              className="p-1.5 rounded-[9px] flex flex-col gap-1"
              style={{
                background: 'var(--md-sys-color-surface-container)',
                border: '1px solid var(--md-sys-color-outline-variant)',
              }}
            >
              <div className="flex items-center justify-between text-[9px] font-mono-num text-[var(--md-sys-color-on-surface-variant)]">
                <span>O/U</span>
                <span className="font-semibold text-[var(--md-sys-color-on-surface)]">
                  O/U ← A → I/E
                </span>
                <span>I/E</span>
              </div>
              <div
                className="relative h-1.5 rounded-full overflow-hidden"
                style={{ background: 'var(--md-sys-color-surface-container-highest)' }}
              >
                <div
                  className="absolute top-0 bottom-0 left-1/2 w-px opacity-40"
                  style={{ background: 'var(--md-sys-color-outline)' }}
                />
                <div
                  className="absolute top-0 bottom-0 w-2.5 -translate-x-1/2 rounded-full transition-[left] duration-75"
                  style={{
                    left: `${vowelCuePct}%`,
                    background: 'var(--md-sys-color-tertiary)',
                  }}
                />
              </div>
            </div>
          )}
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
      </section>
    </aside>
  );
};
