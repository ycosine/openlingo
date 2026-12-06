import '@src/Popup.css';
import { ASR_PROVIDER_LABELS, sidePanelMediaKey, useStorage, withErrorBoundary, withSuspense } from '@extension/shared';
import {
  asrCredentialsStorage,
  hasAsrCredentials,
  providerCredentialsStorage,
  translationSettingsStorage,
} from '@extension/storage';
import { getProviderPreset, PROVIDER_PRESETS } from '@extension/translation';
import { ErrorDisplay, LoadingSpinner } from '@extension/ui';
import { useEffect, useRef, useState } from 'react';
import type { AsrPrepareResponse, AsrSessionState, AsrStartResponse, YouTubeAsrContext } from '@extension/shared';
import type { ProviderId, ProviderPreset } from '@extension/translation';
import type { CSSProperties } from 'react';

type PageStatus = 'idle' | 'translating' | 'translated' | 'unknown';
type PopupState = 'noKey' | 'idle' | 'translating' | 'translated' | 'error';

const ACCENT = '#0F766E';
const BG = '#FFFFFF';
const FOOTER_BG = '#F6F7F9';
const INK = '#111827';
const INK_SOFT = '#4B5563';
const INK_FAINT = '#6B7280';
const CARD_BORDER = '#E5E7EB';
const ACCENT_SOFT = `${ACCENT}14`;

interface LangSpec {
  native: string;
  code: string;
  english: string;
}

const LANGS: Record<string, LangSpec> = {
  ZH: { native: '中文', code: 'ZH', english: 'Chinese' },
  'EN-US': { native: 'English', code: 'EN', english: 'English' },
  JA: { native: '日本語', code: 'JA', english: 'Japanese' },
  KO: { native: '한국어', code: 'KO', english: 'Korean' },
  FR: { native: 'Français', code: 'FR', english: 'French' },
  DE: { native: 'Deutsch', code: 'DE', english: 'German' },
  ES: { native: 'Español', code: 'ES', english: 'Spanish' },
  PT: { native: 'Português', code: 'PT', english: 'Portuguese' },
  RU: { native: 'Русский', code: 'RU', english: 'Russian' },
};

// ─── Icons ──────────────────────────────────────────────────────────────────

const SpeechMark = ({ color = ACCENT, size = 22 }: { color?: string; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
    <rect x="2" y="3" width="13" height="10" rx="2.8" fill={color} fillOpacity="0.28" />
    <rect x="7.5" y="9" width="14.5" height="11" rx="2.8" fill={color} />
    <path d="M10.6 19 L9 22.7 L13.8 19.3 Z" fill={color} />
  </svg>
);

const GearIcon = ({ size = 14, color = 'currentColor' }: { size?: number; color?: string }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke={color}
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true">
    <circle cx="12" cy="12" r="2.6" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6h.09A1.65 1.65 0 0 0 10 3.09V3a2 2 0 0 1 4 0v.09A1.65 1.65 0 0 0 15 4.6a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9v.09A1.65 1.65 0 0 0 20.91 10H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);

const KeyIcon = ({ size = 26, color = 'currentColor' }: { size?: number; color?: string }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke={color}
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true">
    <circle cx="7.5" cy="15.5" r="3.5" />
    <path d="M10 13 L20 3" />
    <path d="M16 7 L19 10" />
    <path d="M18.5 4.5 L21.5 7.5" />
  </svg>
);

const CheckIcon = ({ size = 12, color = 'currentColor' }: { size?: number; color?: string }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke={color}
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true">
    <path d="M4 12 L10 18 L20 6" />
  </svg>
);

const AlertIcon = ({ size = 12, color = 'currentColor' }: { size?: number; color?: string }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke={color}
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true">
    <path d="M12 9 V13" />
    <circle cx="12" cy="16.5" r="0.6" fill={color} stroke="none" />
    <path d="M10.6 3.6 L2.8 17.4 a1.6 1.6 0 0 0 1.4 2.4 H19.8 a1.6 1.6 0 0 0 1.4-2.4 L13.4 3.6 a1.6 1.6 0 0 0-2.8 0z" />
  </svg>
);

const ChevronIcon = ({ size = 12, color = 'currentColor' }: { size?: number; color?: string }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke={color}
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true">
    <path d="M6 9 L12 15 L18 9" />
  </svg>
);

const Spinner = ({ size = 14, color = 'currentColor' }: { size?: number; color?: string }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    aria-hidden="true"
    style={{ animation: 'ol-spin 0.9s linear infinite' }}>
    <circle cx="12" cy="12" r="9" fill="none" stroke={color} strokeOpacity="0.25" strokeWidth="2.5" />
    <path d="M21 12 A9 9 0 0 0 12 3" fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" />
  </svg>
);

// ─── Per-provider mini glyphs ──────────────────────────────────────────────

const ProviderGlyph = ({ id, color = ACCENT, size = 12 }: { id: ProviderId; color?: string; size?: number }) => {
  if (id === 'google-free') {
    // Google Translate: "A 文" letter-swap mark
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <text x="2" y="13" fontSize="11" fontWeight="700" fill={color} fontFamily="Geist, system-ui, sans-serif">
          A
        </text>
        <text
          x="11"
          y="21"
          fontSize="11"
          fontWeight="700"
          fill={color}
          fillOpacity="0.65"
          fontFamily="Geist, system-ui, sans-serif">
          文
        </text>
      </svg>
    );
  }
  if (id === 'deepl') {
    // DeepL: rounded blue square with a downward translation arrow
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <rect
          x="2"
          y="2"
          width="20"
          height="20"
          rx="4.5"
          fill={color}
          fillOpacity="0.16"
          stroke={color}
          strokeWidth="1.4"
        />
        <path
          d="M12 7 V16 M8 12.5 L12 16.5 L16 12.5"
          fill="none"
          stroke={color}
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (id === 'anthropic') {
    // Anthropic: A-frame mark
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <path
          d="M5 19 L12 5.5 L19 19 M8.2 13.5 h7.6"
          fill="none"
          stroke={color}
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (id === 'deepseek') {
    // DeepSeek: wave with a spout dot
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <path
          d="M3 14.5 C6 8.5, 10 8.5, 12 12 S18 16.5, 21 11"
          fill="none"
          stroke={color}
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <circle cx="18.5" cy="6.5" r="1.7" fill={color} />
      </svg>
    );
  }
  if (id === 'openai-compatible') {
    // Custom endpoint: slider knobs
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <g fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round">
          <path d="M3.5 8 H20.5 M3.5 16 H20.5" />
        </g>
        <circle cx="9" cy="8" r="2.4" fill={color} />
        <circle cx="15" cy="16" r="2.4" fill={color} />
      </svg>
    );
  }
  // OpenAI: simplified "Blossom" — three interlocking ellipses rotated around center
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <g fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round">
        <ellipse cx="12" cy="12" rx="8.5" ry="3.2" />
        <ellipse cx="12" cy="12" rx="8.5" ry="3.2" transform="rotate(60 12 12)" />
        <ellipse cx="12" cy="12" rx="8.5" ry="3.2" transform="rotate(120 12 12)" />
      </g>
    </svg>
  );
};

// ─── Helpers ────────────────────────────────────────────────────────────────

interface ProviderStatus {
  isReady: boolean;
  tier: string;
  detail: string;
}

const getProviderStatus = (
  providerId: ProviderId,
  cred: { apiKey?: string; baseUrl?: string; model?: string },
): ProviderStatus => {
  if (providerId === 'google-free') return { isReady: true, tier: 'Free', detail: 'free' };
  if (providerId === 'deepl') {
    const key = (cred.apiKey ?? '').trim();
    if (!key) return { isReady: false, tier: 'Free / Pro', detail: '' };
    const isFree = key.endsWith(':fx');
    const tail = key.replace(/:fx$/, '').slice(-3) || '···';
    return { isReady: true, tier: isFree ? 'Free' : 'Pro', detail: `··${tail}` };
  }
  if (providerId === 'anthropic' || providerId === 'deepseek' || providerId === 'openai') {
    // Fixed endpoint and a default model — only the key is required.
    const preset = getProviderPreset(providerId);
    const ready = !!cred.apiKey?.trim();
    return { isReady: ready, tier: preset.tier, detail: cred.model?.trim() || preset.defaults?.model || '' };
  }
  // Custom endpoint: the key is optional (local servers take none).
  const ready = !!(cred.baseUrl?.trim() && cred.model?.trim());
  return { isReady: ready, tier: 'Compatible', detail: cred.model?.trim() || 'custom' };
};

const sendToActiveTab = async <T,>(msg: { type: string }): Promise<T | undefined> => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return undefined;
    return (await chrome.tabs.sendMessage(tab.id, msg)) as T;
  } catch {
    return undefined;
  }
};

// ─── Style atoms ────────────────────────────────────────────────────────────

const iconBtn = (color: string): CSSProperties => ({
  width: 26,
  height: 26,
  borderRadius: 7,
  border: 0,
  padding: 0,
  background: 'transparent',
  color,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  transition: 'background 0.12s',
});

const linkBtn = (color: string): CSSProperties => ({
  background: 'transparent',
  border: 0,
  padding: 0,
  color,
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 'inherit',
});

const fieldLabel = (color: string): CSSProperties => ({
  fontSize: 11,
  fontWeight: 500,
  letterSpacing: 0,
  color,
  marginBottom: 6,
});

const langChip = (accent: string, ink: string, open: boolean): CSSProperties => ({
  width: '100%',
  textAlign: 'left',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '10px 13px',
  background: open ? '#FFFFFF' : '#FFFFFFAA',
  border: `0.5px solid ${accent}${open ? '55' : '26'}`,
  borderRadius: 11,
  color: ink,
  cursor: 'pointer',
  fontFamily: 'inherit',
  transition: 'background 0.12s, border-color 0.12s',
});

const primaryBtn = (accent: string, disabled = false): CSSProperties => ({
  position: 'relative',
  width: '100%',
  padding: '11px 14px',
  background: accent,
  color: '#fff',
  border: 0,
  borderRadius: 11,
  fontSize: 13.5,
  fontWeight: 600,
  letterSpacing: '-0.01em',
  cursor: disabled ? 'default' : 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  overflow: 'hidden',
  fontFamily: 'inherit',
});

const secondaryBtn = (ink: string): CSSProperties => ({
  width: '100%',
  padding: '11px 14px',
  background: 'rgba(17,24,39,0.06)',
  color: ink,
  border: '0.5px solid rgba(17,24,39,0.08)',
  borderRadius: 11,
  fontSize: 13.5,
  fontWeight: 500,
  letterSpacing: '-0.01em',
  cursor: 'pointer',
  fontFamily: 'inherit',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
});

// ─── Popovers ───────────────────────────────────────────────────────────────

const LanguageMenu = ({ active, onPick }: { active: string; onPick: (code: string) => void }) => (
  <div
    style={{
      position: 'absolute',
      top: 'calc(100% + 6px)',
      left: 0,
      right: 0,
      zIndex: 3,
      background: '#FFFFFF',
      border: '0.5px solid rgba(15,118,110,0.14)',
      borderRadius: 12,
      padding: 6,
      maxHeight: 240,
      overflowY: 'auto',
      animation: 'ol-popin 0.14s ease both',
    }}>
    {Object.entries(LANGS).map(([key, l]) => {
      const isActive = key === (active === 'EN-GB' ? 'EN-US' : active);
      return (
        <button
          key={key}
          onClick={() => onPick(key)}
          style={{
            width: '100%',
            textAlign: 'left',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '7px 10px',
            borderRadius: 8,
            border: 0,
            background: isActive ? `${ACCENT}12` : 'transparent',
            color: INK,
            cursor: 'pointer',
            fontFamily: 'inherit',
            transition: 'background 0.1s',
          }}
          onMouseEnter={e => {
            if (!isActive) e.currentTarget.style.background = 'rgba(15,118,110,0.04)';
          }}
          onMouseLeave={e => {
            if (!isActive) e.currentTarget.style.background = 'transparent';
          }}>
          <span style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ fontSize: 13.5, fontWeight: 500 }}>{l.native}</span>
            <span
              style={{
                fontSize: 10.5,
                color: INK_FAINT,
                fontFamily: '"Geist Mono", ui-monospace, monospace',
                letterSpacing: '0.04em',
              }}>
              {l.code}
            </span>
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 11, color: INK_FAINT }}>{l.english}</span>
            {isActive && (
              <span
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 99,
                  background: ACCENT,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}>
                <CheckIcon size={9} color="#fff" />
              </span>
            )}
          </span>
        </button>
      );
    })}
  </div>
);

const ProviderMenu = ({
  presets,
  active,
  customName,
  onPick,
}: {
  presets: ProviderPreset[];
  active: ProviderId;
  customName?: string;
  onPick: (id: ProviderId) => void;
}) => (
  <div
    style={{
      position: 'absolute',
      bottom: 'calc(100% + 4px)',
      right: 8,
      zIndex: 3,
      width: 220,
      background: '#FFFFFF',
      border: '0.5px solid rgba(15,118,110,0.14)',
      borderRadius: 12,
      padding: 6,
      animation: 'ol-popin 0.14s ease both',
      fontFamily: '"Geist", system-ui, sans-serif',
    }}>
    <div
      style={{
        padding: '6px 10px 4px',
        fontSize: 11,
        fontWeight: 500,
        letterSpacing: 0,
        color: INK_FAINT,
      }}>
      Provider
    </div>
    {presets.map(p => {
      const isActive = p.id === active;
      return (
        <button
          key={p.id}
          onClick={() => onPick(p.id)}
          style={{
            width: '100%',
            textAlign: 'left',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '8px 10px',
            borderRadius: 8,
            border: 0,
            background: isActive ? `${ACCENT}12` : 'transparent',
            color: INK,
            cursor: 'pointer',
            fontFamily: 'inherit',
            transition: 'background 0.1s',
          }}
          onMouseEnter={e => {
            if (!isActive) e.currentTarget.style.background = 'rgba(15,118,110,0.04)';
          }}
          onMouseLeave={e => {
            if (!isActive) e.currentTarget.style.background = 'transparent';
          }}>
          <span style={{ color: ACCENT, flexShrink: 0, display: 'inline-flex' }}>
            <ProviderGlyph id={p.id} color={ACCENT} size={14} />
          </span>
          <span style={{ flex: 1, display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
            <span style={{ fontSize: 13, fontWeight: 500 }}>
              {(p.id === 'openai-compatible' && customName) || p.name}
            </span>
            <span
              style={{
                fontSize: 10.5,
                color: INK_FAINT,
                fontFamily: '"Geist Mono", ui-monospace, monospace',
                letterSpacing: '0.03em',
              }}>
              {p.tier}
            </span>
          </span>
          {isActive && (
            <span
              style={{
                width: 16,
                height: 16,
                borderRadius: 99,
                background: ACCENT,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}>
              <CheckIcon size={9} color="#fff" />
            </span>
          )}
        </button>
      );
    })}
  </div>
);

// ─── Bodies ─────────────────────────────────────────────────────────────────

const BodyNoKey = ({
  providerId,
  providerName,
  onOpenOptions,
}: {
  providerId: ProviderId;
  providerName: string;
  onOpenOptions: () => void;
}) => {
  const title = providerId === 'deepl' ? `Add your ${providerName} API key` : 'Add a translation provider';
  const subtitle =
    providerId === 'deepl'
      ? `OpenLingo never sees it. Translations go straight from your browser to ${providerName}.`
      : 'Pick a model and add your credentials in Options. Your key stays in this browser.';
  return (
    <div style={{ padding: '8px 0 4px' }}>
      <div
        style={{
          margin: '6px auto 14px',
          width: 56,
          height: 56,
          borderRadius: 14,
          background: ACCENT_SOFT,
          border: `1px dashed ${ACCENT}33`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: ACCENT,
        }}>
        <KeyIcon size={26} color={ACCENT} />
      </div>
      <div style={{ textAlign: 'center', marginBottom: 14 }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: INK, marginBottom: 4, letterSpacing: '-0.01em' }}>
          {title}
        </div>
        <div style={{ fontSize: 12.5, color: INK_SOFT, lineHeight: 1.45, maxWidth: 280, margin: '0 auto' }}>
          {subtitle}
        </div>
      </div>
      <button onClick={onOpenOptions} style={primaryBtn(ACCENT)}>
        Open Options
        <span style={{ marginLeft: 6, opacity: 0.85 }}>→</span>
      </button>
    </div>
  );
};

interface BodyHasKeyProps {
  state: PopupState;
  targetLang: string;
  openMenu: 'lang' | 'provider' | null;
  setOpenMenu: (m: 'lang' | 'provider' | null) => void;
  onPickLang: (code: string) => void;
  errorCode?: string;
  errorMsg?: string;
  onTranslate: () => void;
  onRestore: () => void;
}

const BodyHasKey = ({
  state,
  targetLang,
  openMenu,
  setOpenMenu,
  onPickLang,
  errorCode,
  errorMsg,
  onTranslate,
  onRestore,
}: BodyHasKeyProps) => {
  const translating = state === 'translating';
  const translated = state === 'translated';
  const error = state === 'error';
  const targ = LANGS[targetLang === 'EN-GB' ? 'EN-US' : targetLang] ?? LANGS.ZH;

  return (
    <>
      <div style={{ marginTop: 4, position: 'relative' }}>
        <div style={fieldLabel(INK_FAINT)}>Translate to</div>
        <button
          onClick={() => setOpenMenu(openMenu === 'lang' ? null : 'lang')}
          disabled={translating}
          style={{ ...langChip(ACCENT, INK, openMenu === 'lang'), opacity: translating ? 0.55 : 1 }}>
          <span style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ fontSize: 15, fontWeight: 500, letterSpacing: '-0.01em' }}>{targ.native}</span>
            <span
              style={{
                fontSize: 11,
                color: INK_FAINT,
                fontFamily: '"Geist Mono", ui-monospace, monospace',
                letterSpacing: '0.04em',
              }}>
              {targ.code}
            </span>
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: INK_FAINT, fontSize: 11 }}>
            <span>from Auto</span>
            <ChevronIcon size={11} />
          </span>
        </button>

        {openMenu === 'lang' && <LanguageMenu active={targetLang} onPick={onPickLang} />}
      </div>

      {translated && (
        <div style={{ marginTop: 14, display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#2C7A5C' }}>
          <span
            style={{
              width: 18,
              height: 18,
              borderRadius: 99,
              background: '#2C7A5C',
              color: '#fff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}>
            <CheckIcon size={11} color="#fff" />
          </span>
          <span style={{ color: INK }}>Page translated</span>
        </div>
      )}

      <div style={{ marginTop: translated ? 8 : 14 }}>
        {translating ? (
          <button disabled style={primaryBtn(ACCENT, true)}>
            <Spinner size={13} color="#fff" />
            <span style={{ marginLeft: 9 }}>Translating…</span>
          </button>
        ) : translated ? (
          <button onClick={onRestore} style={secondaryBtn(INK)}>
            Restore original
          </button>
        ) : (
          <button onClick={onTranslate} style={primaryBtn(ACCENT)}>
            Translate this page
          </button>
        )}
      </div>

      {error && (
        <div
          style={{
            marginTop: 12,
            padding: '9px 11px',
            background: '#FBEAEA',
            border: '0.5px solid rgba(194,74,74,0.25)',
            borderRadius: 10,
            display: 'flex',
            gap: 9,
            alignItems: 'flex-start',
            fontSize: 12,
            color: '#7A2828',
            lineHeight: 1.4,
          }}>
          <span style={{ color: '#C24A4A', flexShrink: 0, marginTop: 1 }}>
            <AlertIcon size={13} color="#C24A4A" />
          </span>
          <div style={{ flex: 1, display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}>
            {errorCode && (
              <span
                style={{
                  fontFamily: '"Geist Mono", ui-monospace, monospace',
                  fontSize: 10.5,
                  fontWeight: 600,
                  letterSpacing: '0.06em',
                  color: '#C24A4A',
                }}>
                {errorCode}
              </span>
            )}
            <span style={{ color: '#7A2828' }}>{errorMsg}</span>
          </div>
        </div>
      )}
    </>
  );
};

// ─── Main ───────────────────────────────────────────────────────────────────

const Popup = () => {
  const settings = useStorage(translationSettingsStorage);
  const credsMap = useStorage(providerCredentialsStorage);
  const asrCredentials = useStorage(asrCredentialsStorage);
  const providerId = settings.provider;
  const preset = getProviderPreset(providerId);
  const cred = credsMap?.[providerId] ?? {};
  const status = getProviderStatus(providerId, cred);

  const [openMenu, setOpenMenu] = useState<'lang' | 'provider' | null>(null);
  const [pageStatus, setPageStatus] = useState<PageStatus>('unknown');
  const [errorCode, setErrorCode] = useState<string | undefined>(undefined);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  const [youtubeContext, setYoutubeContext] = useState<YouTubeAsrContext | null>(null);
  const [asrState, setAsrState] = useState<AsrSessionState | null>(null);
  const [asrPreparing, setAsrPreparing] = useState(false);
  const [asrPrepared, setAsrPrepared] = useState(false);
  const [asrError, setAsrError] = useState('');
  /** Any capturable tab (not only YouTube) can feed the side-panel transcript. */
  const [liveTab, setLiveTab] = useState<{ id: number; title: string } | null>(null);
  const [liveState, setLiveState] = useState<AsrSessionState | null>(null);
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveError, setLiveError] = useState('');
  const asrProvider = settings.videoSubtitles.asrProvider;
  const asrProviderLabel = ASR_PROVIDER_LABELS[asrProvider];
  const asrReady = hasAsrCredentials(asrProvider, asrCredentials);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const res = await sendToActiveTab<{ status: PageStatus; error?: string }>({ type: 'TR_PAGE_STATE' });
      if (cancelled) return;
      setPageStatus(res?.status ?? 'idle');
      if (res?.error) parseAndSetError(res.error);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    // Chromium-only: Firefox ships without the tabCapture permission.
    if (!chrome.tabCapture?.getMediaStreamId) return undefined;
    let cancelled = false;
    let timer = 0;
    void (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (cancelled || !tab?.id || !tab.url || !/(^|\.)youtube\.com$/.test(new URL(tab.url).hostname)) return;
      setActiveTabId(tab.id);
      const context = await sendToActiveTab<YouTubeAsrContext>({ type: 'YT_ASR_CONTEXT' });
      if (cancelled) return;
      setYoutubeContext(context ?? { ok: false, message: 'Open a YouTube video first' });

      const readState = async () => {
        const state = (await chrome.runtime.sendMessage({
          type: 'OL_ASR_GET_STATE',
          tabId: tab.id,
        })) as AsrSessionState;
        if (!cancelled) setAsrState(state);
      };
      await readState();
      timer = window.setInterval(() => void readState(), 700);

      if (context?.ok && !context.hasNativeCaptions && settings.videoSubtitles.youtubeAsrFallbackEnabled && asrReady) {
        setAsrPreparing(true);
        const prepared = (await chrome.runtime.sendMessage({
          type: 'OL_ASR_PREPARE',
          tabId: tab.id,
        })) as AsrPrepareResponse;
        if (!cancelled) {
          setAsrPrepared(!!prepared.ok && !!prepared.prepared);
          setAsrError(prepared.ok ? '' : (prepared.message ?? 'Unable to prepare live transcription'));
          setAsrPreparing(false);
        }
      }
    })().catch(err => {
      if (!cancelled) {
        setAsrPreparing(false);
        setAsrError((err as Error).message);
      }
    });
    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
    };
  }, [
    asrReady,
    asrProvider,
    settings.videoSubtitles.youtubeAsrFallbackEnabled,
    settings.videoSubtitles.youtubeAsrLanguage,
  ]);

  useEffect(() => {
    // Side-panel live transcript: Chromium only, any normal web page.
    if (!chrome.tabCapture?.getMediaStreamId || !chrome.sidePanel) return undefined;
    let cancelled = false;
    let timer = 0;
    void (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (cancelled || !tab?.id || !tab.url || !/^https?:/.test(tab.url)) return;
      const tabId = tab.id;
      setLiveTab({ id: tabId, title: tab.title ?? '' });
      const readState = async () => {
        const state = (await chrome.runtime.sendMessage({ type: 'OL_ASR_GET_STATE', tabId })) as AsrSessionState;
        if (!cancelled) setLiveState(state);
      };
      await readState();
      timer = window.setInterval(() => void readState(), 900);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [openMenu]);

  const parseAndSetError = (raw: string) => {
    const m = raw.match(/^([A-Z_]+):\s*(.*)$/);
    if (m) {
      setErrorCode(m[1]);
      setErrorMsg(m[2]);
    } else {
      setErrorCode(undefined);
      setErrorMsg(raw);
    }
  };

  const clearError = () => {
    setErrorCode(undefined);
    setErrorMsg('');
  };

  const onTranslate = async () => {
    clearError();
    setPageStatus('translating');
    const res = await sendToActiveTab<{ ok: boolean; message?: string }>({ type: 'TR_PAGE_TRANSLATE' });
    if (!res) {
      setPageStatus('idle');
      parseAndSetError('PAGE: Cannot translate this page (e.g. chrome:// or extension page).');
      return;
    }
    if (!res.ok) {
      setPageStatus('idle');
      parseAndSetError(res.message ?? 'Translation failed');
      return;
    }
    window.close();
  };

  const onRestore = async () => {
    clearError();
    await sendToActiveTab({ type: 'TR_PAGE_RESTORE' });
    setPageStatus('idle');
    window.close();
  };

  const onOpenOptions = () => chrome.runtime.openOptionsPage();

  const onStartAsr = async () => {
    if (!activeTabId || !youtubeContext?.ok || !youtubeContext.videoId) return;
    setAsrError('');
    try {
      const streamId = await new Promise<string>((resolve, reject) => {
        chrome.tabCapture.getMediaStreamId({ targetTabId: activeTabId }, id => {
          const error = chrome.runtime.lastError;
          if (error || !id) reject(new Error(error?.message ?? 'Chrome did not provide an audio stream'));
          else resolve(id);
        });
      });
      // The popup may have been open for a while; re-read the playback
      // position at click time so the transcript anchors correctly.
      const freshContext = await sendToActiveTab<YouTubeAsrContext>({ type: 'YT_ASR_CONTEXT' });
      const context = freshContext?.ok && freshContext.videoId ? freshContext : youtubeContext;
      const response = (await chrome.runtime.sendMessage({
        type: 'OL_ASR_START',
        tabId: activeTabId,
        streamId,
        context: {
          videoId: context.videoId,
          videoTimeMs: context.videoTimeMs ?? 0,
          playbackRate: context.playbackRate ?? 1,
        },
      })) as AsrStartResponse;
      if (!response.ok) {
        setAsrError(response.message ?? 'Unable to start live transcription');
        return;
      }
      window.close();
    } catch (err) {
      setAsrError((err as Error).message);
    }
  };

  const onStartLivePanel = async () => {
    if (!liveTab) return;
    const tabId = liveTab.id;
    setLiveError('');
    setLiveBusy(true);
    // Must be called synchronously inside the click, before any await.
    chrome.sidePanel.open({ tabId }).catch(() => undefined);
    try {
      const prepared = (await chrome.runtime.sendMessage({ type: 'OL_ASR_PREPARE', tabId })) as AsrPrepareResponse;
      if (!prepared?.ok) throw new Error(prepared?.message ?? 'Unable to prepare live transcription');
      const streamId = await new Promise<string>((resolve, reject) => {
        chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, id => {
          const error = chrome.runtime.lastError;
          if (error || !id) reject(new Error(error?.message ?? 'Chrome did not provide an audio stream'));
          else resolve(id);
        });
      });
      const response = (await chrome.runtime.sendMessage({
        type: 'OL_ASR_START',
        tabId,
        streamId,
        display: 'sidepanel',
        title: liveTab.title,
        context: { videoId: sidePanelMediaKey(tabId), videoTimeMs: 0, playbackRate: 1 },
      })) as AsrStartResponse;
      if (!response?.ok) throw new Error(response?.message ?? 'Unable to start live transcription');
      window.close();
    } catch (err) {
      setLiveError((err as Error).message);
    } finally {
      setLiveBusy(false);
    }
  };

  const onOpenLivePanel = () => {
    if (!liveTab) return;
    chrome.sidePanel.open({ tabId: liveTab.id }).catch(() => undefined);
    window.close();
  };

  const onStopLivePanel = async () => {
    if (!liveTab) return;
    await chrome.runtime.sendMessage({ type: 'OL_ASR_STOP', tabId: liveTab.id });
    setLiveState({ tabId: liveTab.id, videoId: '', status: 'idle' });
  };

  const liveRunning = !!liveState && liveState.status !== 'idle' && liveState.status !== 'error';
  const livePanelRunning = liveRunning && liveState?.display === 'sidepanel';
  const liveOverlayRunning = liveRunning && liveState?.display !== 'sidepanel';

  const onStopAsr = async () => {
    if (!activeTabId) return;
    await chrome.runtime.sendMessage({ type: 'OL_ASR_STOP', tabId: activeTabId });
    setAsrState({ tabId: activeTabId, videoId: youtubeContext?.videoId ?? '', status: 'idle' });
  };

  const onPickLang = (code: string) => {
    void translationSettingsStorage.set(prev => ({ ...prev, targetLang: code }));
    setOpenMenu(null);
  };

  const onPickProvider = (id: ProviderId) => {
    void translationSettingsStorage.set(prev => ({ ...prev, provider: id }));
    setOpenMenu(null);
  };

  const popupState: PopupState = !status.isReady
    ? 'noKey'
    : errorMsg
      ? 'error'
      : pageStatus === 'translating'
        ? 'translating'
        : pageStatus === 'translated'
          ? 'translated'
          : 'idle';
  // Only offer providers that are ready to use (key configured, or keyless
  // like Google); keep the active one visible so the selection is never hidden.
  const menuPresets = PROVIDER_PRESETS.filter(
    p => p.id === providerId || getProviderStatus(p.id, credsMap?.[p.id] ?? {}).isReady,
  );
  // The popup window sizes itself to the document and the root clips overflow,
  // so absolutely-positioned menus get cut off. Reserve height while one is
  // open; Chrome resizes the popup and shrinks it back on close.
  const rootMinHeight =
    openMenu === 'provider'
      ? menuPresets.length * 33 + 130
      : openMenu === 'lang'
        ? 420 + (activeTabId && youtubeContext ? 120 : 0) + (liveTab ? 120 : 0)
        : undefined;
  const customName = providerId === 'openai-compatible' ? credsMap?.[providerId]?.name?.trim() : undefined;
  const providerName = customName || preset.name;
  const providerSummary = !status.isReady
    ? `${providerName} · no key`
    : providerId === 'openai-compatible' ||
        providerId === 'anthropic' ||
        providerId === 'deepseek' ||
        providerId === 'openai'
      ? `${providerName} · ${status.detail}`
      : providerId === 'deepl'
        ? `${providerName} · ${status.tier}`
        : providerName;

  return (
    <div
      ref={rootRef}
      style={{
        width: 360,
        minHeight: rootMinHeight,
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
        background: BG,
        overflow: 'hidden',
        fontFamily: '"Geist", -apple-system, BlinkMacSystemFont, system-ui, sans-serif',
        color: INK,
        fontFeatureSettings: '"ss01", "cv11"',
      }}>
      <div
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 16px 10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <SpeechMark color={ACCENT} size={22} />
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 7 }}>
            <span style={{ fontSize: 15, fontWeight: 600, letterSpacing: '-0.01em' }}>OpenLingo</span>
            <span
              style={{
                fontSize: 10.5,
                color: INK_FAINT,
                fontFamily: '"Geist Mono", ui-monospace, monospace',
                letterSpacing: '0.02em',
              }}>
              v{chrome.runtime.getManifest().version}
            </span>
          </div>
        </div>
        <button onClick={onOpenOptions} title="Options" style={iconBtn(INK_SOFT)}>
          <GearIcon size={15} />
        </button>
      </div>

      <div style={{ padding: '4px 16px 14px', flex: '1 0 auto' }}>
        {activeTabId && youtubeContext && !livePanelRunning && (
          <div
            style={{
              marginBottom: 12,
              padding: '11px 12px',
              border: `0.5px solid ${CARD_BORDER}`,
              borderRadius: 10,
              background: '#FFFFFFAA',
            }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: INK }}>YouTube live transcription</div>
                <div style={{ marginTop: 3, fontSize: 11, lineHeight: 1.4, color: INK_SOFT }}>
                  {youtubeContext.hasNativeCaptions
                    ? 'YouTube captions detected. OpenLingo will use the original caption track.'
                    : asrState && asrState.status !== 'idle'
                      ? asrState.status === 'error'
                        ? asrState.error || 'Transcription error'
                        : `${asrProviderLabel} · ${asrState.status}`
                      : !settings.videoSubtitles.youtubeAsrFallbackEnabled
                        ? 'Enable live transcription in Video subtitle settings.'
                        : !asrReady
                          ? `Add ${asrProviderLabel} credentials in Options.`
                          : asrPreparing
                            ? 'Preparing live transcription…'
                            : 'No caption track detected. Capture starts only after you click below.'}
                </div>
              </div>
              {asrState && asrState.status !== 'idle' && asrState.status !== 'error' && (
                <span style={{ width: 7, height: 7, borderRadius: 99, background: '#2C7A5C', marginTop: 4 }} />
              )}
            </div>
            {!youtubeContext.hasNativeCaptions && (
              <div style={{ marginTop: 9 }}>
                {asrState && asrState.status !== 'idle' && asrState.status !== 'error' ? (
                  <button type="button" onClick={() => void onStopAsr()} style={secondaryBtn(INK)}>
                    Stop live transcription
                  </button>
                ) : asrReady ? (
                  <button
                    type="button"
                    disabled={!asrPrepared || asrPreparing || !youtubeContext.ok}
                    onClick={() => void onStartAsr()}
                    style={primaryBtn(ACCENT, !asrPrepared || asrPreparing || !youtubeContext.ok)}>
                    {asrPreparing ? 'Preparing…' : 'Start live transcription'}
                  </button>
                ) : (
                  <button type="button" onClick={onOpenOptions} style={secondaryBtn(INK)}>
                    Open Video subtitle settings
                  </button>
                )}
              </div>
            )}
            {asrError && <div style={{ marginTop: 7, color: '#9A3838', fontSize: 11 }}>{asrError}</div>}
          </div>
        )}
        {liveTab && !liveOverlayRunning && (
          <div
            style={{
              marginBottom: 12,
              padding: '11px 12px',
              border: `0.5px solid ${CARD_BORDER}`,
              borderRadius: 10,
              background: '#FFFFFFAA',
            }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: INK }}>Live transcript in side panel</div>
                <div style={{ marginTop: 3, fontSize: 11, lineHeight: 1.4, color: INK_SOFT }}>
                  {livePanelRunning
                    ? `${asrProviderLabel} · ${liveState?.status}`
                    : asrReady
                      ? 'Transcribes and translates this tab’s audio — meetings, videos, podcasts — as scrolling text.'
                      : `Add ${asrProviderLabel} credentials in Options to use it.`}
                </div>
              </div>
              {livePanelRunning && (
                <span style={{ width: 7, height: 7, borderRadius: 99, background: '#2C7A5C', marginTop: 4 }} />
              )}
            </div>
            <div style={{ marginTop: 9, display: 'flex', gap: 8 }}>
              {livePanelRunning ? (
                <>
                  <button type="button" onClick={onOpenLivePanel} style={primaryBtn(ACCENT)}>
                    Open side panel
                  </button>
                  <button type="button" onClick={() => void onStopLivePanel()} style={secondaryBtn(INK)}>
                    Stop
                  </button>
                </>
              ) : asrReady ? (
                <button
                  type="button"
                  disabled={liveBusy}
                  onClick={() => void onStartLivePanel()}
                  style={primaryBtn(ACCENT, liveBusy)}>
                  {liveBusy ? 'Starting…' : 'Start in side panel'}
                </button>
              ) : (
                <button type="button" onClick={onOpenOptions} style={secondaryBtn(INK)}>
                  Open Video subtitle settings
                </button>
              )}
            </div>
            {liveError && <div style={{ marginTop: 7, color: '#9A3838', fontSize: 11 }}>{liveError}</div>}
          </div>
        )}
        {popupState === 'noKey' ? (
          <BodyNoKey providerId={providerId} providerName={providerName} onOpenOptions={onOpenOptions} />
        ) : (
          <BodyHasKey
            state={popupState}
            targetLang={settings.targetLang}
            openMenu={openMenu}
            setOpenMenu={setOpenMenu}
            onPickLang={onPickLang}
            errorCode={errorCode}
            errorMsg={errorMsg}
            onTranslate={onTranslate}
            onRestore={onRestore}
          />
        )}
      </div>

      <div
        style={{
          borderTop: `0.5px solid ${CARD_BORDER}`,
          background: FOOTER_BG,
          padding: '7px 10px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          fontSize: 11.5,
          color: INK_SOFT,
          position: 'relative',
        }}>
        <button
          onClick={() => setOpenMenu(openMenu === 'provider' ? null : 'provider')}
          style={{
            ...linkBtn(INK_SOFT),
            display: 'flex',
            alignItems: 'center',
            gap: 7,
            padding: '4px 8px',
            borderRadius: 7,
            background: openMenu === 'provider' ? 'rgba(15,118,110,0.06)' : 'transparent',
            transition: 'background 0.12s',
            minWidth: 0,
            maxWidth: 230,
          }}>
          {!status.isReady && <span style={{ width: 5, height: 5, borderRadius: 99, background: '#C58B3A' }} />}
          <span
            style={{
              fontSize: 11.5,
              color: INK,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}>
            {providerSummary}
          </span>
          <span style={{ display: 'flex', flexShrink: 0 }}>
            <ChevronIcon size={10} color={INK_FAINT} />
          </span>
        </button>

        {openMenu === 'provider' && (
          <ProviderMenu
            presets={menuPresets}
            active={providerId}
            customName={credsMap?.['openai-compatible']?.name?.trim()}
            onPick={onPickProvider}
          />
        )}
      </div>
    </div>
  );
};

export default withErrorBoundary(withSuspense(Popup, <LoadingSpinner />), ErrorDisplay);
