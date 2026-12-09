import React, { useEffect, useState } from 'react';
import { ArrowUpRight, Sparkles, X } from 'lucide-react';
import { useI18n } from '../i18n/translations';

export const LANGCORE_CN_URL = 'https://langcore.cn/?s=misaka';
export const NOUMI_GLOBAL_URL = 'https://noumi.ai/?s=misaka';
export const X_POST_URL = 'https://x.com/misakagogogo/status/2130546112713179347';
export const GITHUB_REPO_URL = 'https://github.com/sh1ftmaker/langcore-live2d-studio';

export const XLogoIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
    <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
  </svg>
);

export const GitHubLogoIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
    />
  </svg>
);

interface BrandLinkWithGuideProps {
  suffix?: string;
}

export const BrandLinkWithGuide: React.FC<BrandLinkWithGuideProps> = ({ suffix }) => {
  const { locale, t } = useI18n();
  const [showGuide, setShowGuide] = useState(false);

  const isChinese = locale === 'zh-CN' || locale === 'zh-TW';
  const targetUrl = isChinese ? LANGCORE_CN_URL : NOUMI_GLOBAL_URL;

  useEffect(() => {
    // Keep initial studio chrome ultra-clean without an auto-popping promo dialog
    setShowGuide(false);
  }, []);

  const dismiss = () => {
    setShowGuide(false);
  };

  return (
    <div className="relative flex items-center gap-1.5 min-w-0">
      <a
        href={targetUrl}
        target="_blank"
        rel="noopener noreferrer"
        onClick={dismiss}
        className="relative inline-flex items-center gap-0.5 text-[14px] font-bold tracking-[-0.015em] hover:underline shrink-0 rounded-full px-1.5 py-0.5 -ml-1.5 transition-shadow"
        style={{
          color: 'var(--md-sys-color-primary)',
          boxShadow: showGuide ? '0 0 0 2px var(--md-sys-color-primary-container)' : 'none',
          background: showGuide ? 'var(--md-sys-color-primary-container)' : 'transparent',
        }}
        title={targetUrl}
      >
        <span>LangCore</span>
        <ArrowUpRight className="w-3.5 h-3.5 opacity-80" />
      </a>

      {suffix && (
        <h1 className="text-[14px] font-semibold tracking-[-0.015em] truncate">{suffix}</h1>
      )}

      {showGuide && (
        <div
          role="dialog"
          aria-label={t.guideTitle}
          className="absolute left-0 top-full mt-3 z-50 w-[238px] p-3 rounded-[16px]"
          style={{
            background: 'var(--md-sys-color-surface-container-lowest)',
            boxShadow: 'var(--hig-shadow-lg)',
            border: '1px solid var(--md-sys-color-primary)',
          }}
        >
          {/* Upward pointer caret aligned directly under LangCore */}
          <div
            className="absolute -top-1.5 left-6 w-3 h-3 rotate-45"
            style={{
              background: 'var(--md-sys-color-surface-container-lowest)',
              borderTop: '1px solid var(--md-sys-color-primary)',
              borderLeft: '1px solid var(--md-sys-color-primary)',
            }}
          />

          <div className="relative flex items-start justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Sparkles
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: 'var(--md-sys-color-primary)' }}
              />
              <span className="text-[12.5px] font-semibold leading-tight">{t.guideTitle}</span>
            </div>
            <button
              type="button"
              onClick={dismiss}
              aria-label={t.guideDismiss}
              className="w-5 h-5 rounded-full flex items-center justify-center cursor-pointer opacity-70 hover:opacity-100 shrink-0"
              style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <p
            className="mt-1 text-[11.5px] leading-snug"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            {t.guideDesc}
          </p>

          <div className="mt-2.5 flex items-center justify-between gap-2">
            <a
              href={X_POST_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={dismiss}
              className="md3-interactive inline-flex items-center gap-1 h-7 px-2.5 rounded-full text-[11px] font-medium"
              style={{
                background: 'var(--md-sys-color-surface-container-high)',
                color: 'var(--md-sys-color-on-surface)',
              }}
              title={t.xPostTooltip}
            >
              <XLogoIcon className="w-3 h-3" />
              <span>{t.xPostLabel}</span>
            </a>

            <a
              href={targetUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={dismiss}
              className="md3-interactive inline-flex items-center gap-1 h-7 px-3 rounded-full text-[11.5px] font-semibold"
              style={{
                background: 'var(--md-sys-color-primary)',
                color: 'var(--md-sys-color-on-primary)',
              }}
            >
              <span>{t.guideCta}</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
      )}
    </div>
  );
};
