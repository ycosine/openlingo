import { useStorage } from '@extension/shared';
import {
  asrCredentialsStorage,
  DOUBAO_DEFAULT_RESOURCE_ID,
  hasAsrCredentials,
  translationSettingsStorage,
} from '@extension/storage';
import HelpPopover from '@src/HelpPopover';
import Select from '@src/Select';
import {
  ACCENT,
  ACCENT_SOFT,
  BORDER as CARD_BORDER,
  DIVIDER,
  INK,
  INK_FAINT,
  INK_SOFT,
  INPUT_BORDER,
} from '@src/theme';
import { useEffect, useRef, useState } from 'react';
import type { AsrProviderId } from '@extension/shared';
import type {
  AsrCredentialsType,
  SubtitleFontScaleType,
  SubtitleStyleType,
  VideoSubtitlesSettingsType,
} from '@extension/storage';
import type { HelpContent } from '@src/HelpPopover';
import type { CSSProperties, ReactNode } from 'react';

/** Live transcription needs Chromium's tabCapture; Firefox ships without it. */
const ASR_AVAILABLE = typeof chrome !== 'undefined' && !!chrome.tabCapture;

const ASR_PROVIDER_IDS: AsrProviderId[] = ['elevenlabs', 'gemini', 'doubao'];

interface AsrFieldSpec {
  key: keyof AsrCredentialsType;
  label: string;
  placeholder: string;
  secret: boolean;
}

const ASR_PROVIDER_NAMES: Record<AsrProviderId, string> = {
  elevenlabs: 'ElevenLabs',
  gemini: 'Gemini',
  doubao: 'Doubao 豆包',
};

const ASR_FIELDS: Record<AsrProviderId, AsrFieldSpec[]> = {
  elevenlabs: [{ key: 'elevenlabsApiKey', label: 'API key', placeholder: 'sk_…', secret: true }],
  gemini: [{ key: 'geminiApiKey', label: 'API key', placeholder: 'AIza…', secret: true }],
  doubao: [
    { key: 'doubaoApiKey', label: 'API key', placeholder: 'X-Api-Key', secret: true },
    { key: 'doubaoResourceId', label: 'Resource ID', placeholder: DOUBAO_DEFAULT_RESOURCE_ID, secret: false },
  ],
};

/** Doubao's old console issues an App ID + Access Token pair instead of a key. */
const DOUBAO_LEGACY_FIELDS: AsrFieldSpec[] = [
  { key: 'doubaoAppId', label: 'App ID', placeholder: 'App ID', secret: false },
  { key: 'doubaoAccessToken', label: 'Access Token', placeholder: 'Access Token', secret: true },
];

const ASR_HELP: Record<AsrProviderId, HelpContent> = {
  elevenlabs: {
    title: 'Get an ElevenLabs API key',
    steps: [
      'Sign in to ElevenLabs.',
      'Open Developers → API Keys and create a key.',
      'Allow Speech to Text access, then paste the key here.',
    ],
    link: { href: 'https://elevenlabs.io/app/settings/api-keys', label: 'Open ElevenLabs API keys' },
  },
  gemini: {
    title: 'Get a Gemini API key',
    steps: [
      'Open Google AI Studio and sign in.',
      'Click "Create API key".',
      'Copy the key (it starts with AIza) and paste it here.',
    ],
    link: { href: 'https://aistudio.google.com/apikey', label: 'Open Google AI Studio' },
  },
  doubao: {
    title: 'Get a Doubao (Volcengine) API key',
    steps: [
      'Open the Volcengine console → 豆包语音 (Doubao Speech).',
      'Create an app and enable 流式语音识别大模型 (streaming ASR).',
      'Copy its API Key and paste it here. Keep the default Resource ID unless your plan says otherwise.',
    ],
    link: { href: 'https://console.volcengine.com/speech/app', label: 'Open Volcengine console' },
  },
};

const ASR_LANGUAGES = [
  { value: 'auto', label: 'Auto detect' },
  { value: 'en', label: 'English' },
  { value: 'zh', label: 'Chinese' },
  { value: 'ja', label: 'Japanese' },
  { value: 'ko', label: 'Korean' },
  { value: 'es', label: 'Spanish' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'ru', label: 'Russian' },
];

const cardStyle: CSSProperties = {
  background: '#FFFFFF',
  borderRadius: 12,
  border: `1px solid ${CARD_BORDER}`,
  padding: 24,
  marginBottom: 20,
};

const Card = ({ title, children }: { title: string; children: ReactNode }) => (
  <div style={cardStyle}>
    <div style={{ fontSize: 17, fontWeight: 600, letterSpacing: '-0.01em', marginBottom: 10 }}>{title}</div>
    <div>{children}</div>
  </div>
);

const Toggle = ({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) => (
  <button
    type="button"
    onClick={() => onChange(!value)}
    role="switch"
    aria-checked={value}
    style={{
      position: 'relative',
      width: 36,
      height: 20,
      border: 0,
      padding: 0,
      borderRadius: 999,
      cursor: 'pointer',
      flexShrink: 0,
      background: value ? ACCENT : '#D1D5DB',
      transition: 'background 0.15s',
      boxShadow: value ? `inset 0 1px 0 rgba(255,255,255,0.18)` : 'none',
    }}>
    <span
      style={{
        position: 'absolute',
        top: 2,
        left: value ? 18 : 2,
        width: 16,
        height: 16,
        borderRadius: 99,
        background: '#fff',
        boxShadow: '0 1px 3px rgba(17,24,39,0.25)',
        transition: 'left 0.15s cubic-bezier(.3,.7,.4,1)',
      }}
    />
  </button>
);

const Row = ({
  title,
  hint,
  control,
  indent,
}: {
  title: ReactNode;
  hint?: string;
  control: ReactNode;
  indent?: boolean;
}) => (
  <div
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 16,
      padding: '12px 0',
      paddingLeft: indent ? 18 : 0,
      borderTop: indent ? 'none' : `1px solid ${DIVIDER}`,
    }}>
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ fontSize: 14, fontWeight: 500, color: INK, letterSpacing: 0 }}>{title}</div>
      {hint && <div style={{ fontSize: 12.5, color: INK_FAINT, marginTop: 3, lineHeight: 1.5 }}>{hint}</div>}
    </div>
    <div style={{ flexShrink: 0 }}>{control}</div>
  </div>
);

const FONT_SCALE_OPTIONS: Array<{ id: SubtitleFontScaleType; label: string }> = [
  { id: 0.65, label: '65%' },
  { id: 0.75, label: '75%' },
  { id: 0.85, label: '85%' },
  { id: 1, label: '100%' },
];

const FontScaleSegmented = ({
  value,
  onChange,
}: {
  value: SubtitleFontScaleType;
  onChange: (v: SubtitleFontScaleType) => void;
}) => (
  <div
    style={{
      display: 'flex',
      padding: 2,
      background: '#F3F4F6',
      borderRadius: 8,
      gap: 1,
    }}>
    {FONT_SCALE_OPTIONS.map(o => {
      const active = value === o.id;
      return (
        <button
          type="button"
          key={o.id}
          onClick={() => onChange(o.id)}
          style={{
            border: 0,
            fontFamily: 'inherit',
            padding: '6px 12px',
            borderRadius: 6,
            cursor: 'pointer',
            fontSize: 13,
            fontWeight: 500,
            background: active ? '#FFFFFF' : 'transparent',
            color: active ? INK : INK_SOFT,
            boxShadow: active ? '0 1px 2px rgba(17,24,39,0.12)' : 'none',
            minWidth: 32,
          }}>
          {o.label}
        </button>
      );
    })}
  </div>
);

const StyleSegmented = ({
  value,
  onChange,
}: {
  value: SubtitleStyleType;
  onChange: (v: SubtitleStyleType) => void;
}) => {
  const options: Array<{ id: SubtitleStyleType; label: string }> = [
    { id: 'wenkai', label: '文楷' },
    { id: 'serif', label: 'Serif italic' },
    { id: 'sans', label: 'Sans' },
    { id: 'mono', label: 'Mono' },
  ];
  return (
    <div
      style={{
        display: 'flex',
        padding: 2,
        background: '#F3F4F6',
        borderRadius: 8,
        gap: 1,
      }}>
      {options.map(o => {
        const active = value === o.id;
        return (
          <button
            type="button"
            key={o.id}
            onClick={() => onChange(o.id)}
            style={{
              border: 0,
              fontFamily: 'inherit',
              padding: '6px 12px',
              borderRadius: 6,
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: 500,
              background: active ? '#FFFFFF' : 'transparent',
              color: active ? INK : INK_SOFT,
              boxShadow: active ? '0 1px 2px rgba(17,24,39,0.12)' : 'none',
            }}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
};

const PreviewPlayer = ({ style, fontScale }: { style: SubtitleStyleType; fontScale: SubtitleFontScaleType }) => {
  const fontStack =
    style === 'wenkai'
      ? '"OpenLingo LXGW WenKai Lite", "Kaiti SC", KaiTi, sans-serif'
      : style === 'serif'
        ? 'Georgia, "Times New Roman", serif'
        : style === 'mono'
          ? '"Geist Mono", ui-monospace, monospace'
          : '"Geist", system-ui, sans-serif';
  const italic = style === 'serif' ? 'italic' : 'normal';
  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: '16 / 7',
        background: '#0E1620',
        borderRadius: 10,
        overflow: 'hidden',
        fontFamily: '"Geist", system-ui, sans-serif',
        color: '#fff',
      }}>
      <div
        style={{
          position: 'absolute',
          top: 12,
          left: 14,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          fontSize: 10.5,
          color: 'rgba(255,255,255,0.45)',
          letterSpacing: 0,
        }}>
        Subtitle preview
      </div>
      <div
        style={{
          position: 'absolute',
          left: '50%',
          bottom: 18,
          transform: 'translateX(-50%)',
          maxWidth: '86%',
          textAlign: 'center',
          padding: '10px 18px',
          background: 'rgba(8,12,18,0.82)',
          borderRadius: 7,
        }}>
        <div style={{ fontSize: 13, fontWeight: 500, lineHeight: 1.35, textShadow: '0 1px 2px rgba(0,0,0,0.5)' }}>
          When you start something new, it&apos;s easy to feel overwhelmed by the size of the problem.
        </div>
        <div
          style={{
            marginTop: 4,
            fontFamily: fontStack,
            fontStyle: italic,
            opacity: 0.9,
            fontSize: 13 * fontScale * 0.9,
            lineHeight: 1.35,
            textShadow: '0 1px 2px rgba(0,0,0,0.5)',
          }}>
          当你开始一件新事时，很容易被问题的规模压得喘不过气。
        </div>
      </div>
    </div>
  );
};

const inputStyle: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  height: 40,
  padding: '0 12px',
  border: `1px solid ${INPUT_BORDER}`,
  borderRadius: 8,
  background: '#fff',
  color: INK,
  fontFamily: '"Geist Mono", ui-monospace, monospace',
  fontSize: 13,
};

const AsrField = ({
  field,
  value,
  onChange,
  help,
}: {
  field: AsrFieldSpec;
  value: string;
  onChange: (v: string) => void;
  help?: HelpContent;
}) => (
  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
    <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <label htmlFor={`asr-${field.key}`} style={{ fontSize: 13, fontWeight: 500, color: INK }}>
        {field.label}
      </label>
      {help && <HelpPopover content={help} />}
    </span>
    <input
      id={`asr-${field.key}`}
      className="ol-input"
      type={field.secret ? 'password' : 'text'}
      value={value}
      placeholder={field.placeholder}
      autoComplete="off"
      spellCheck={false}
      onChange={event => onChange(event.target.value)}
      style={inputStyle}
    />
  </div>
);

const SITES = ['Google Meet', 'Zoom', 'Microsoft Teams', 'YouTube', 'Podcasts', 'Any tab with audio'];

const VideoSubtitlesTab = () => {
  const settings = useStorage(translationSettingsStorage);
  const asrCredentials = useStorage(asrCredentialsStorage);
  const v = settings.videoSubtitles;
  const provider = v.asrProvider;
  const [asrDraft, setAsrDraft] = useState<AsrCredentialsType>(asrCredentials);
  const [asrValidating, setAsrValidating] = useState(false);
  const [asrResult, setAsrResult] = useState<{ ok: boolean; message?: string } | null>(null);
  const [showLegacy, setShowLegacy] = useState(
    () => !!(asrCredentials.doubaoAppId.trim() || asrCredentials.doubaoAccessToken.trim()),
  );
  const dirtyRef = useRef(false);

  const trim = (c: AsrCredentialsType): AsrCredentialsType =>
    Object.fromEntries(Object.entries(c).map(([key, value]) => [key, value.trim()])) as AsrCredentialsType;

  // Reload from storage unless it is just the echo of our own save.
  useEffect(() => {
    if (dirtyRef.current) return;
    setAsrDraft(prev => (JSON.stringify(trim(prev)) === JSON.stringify(asrCredentials) ? prev : asrCredentials));
  }, [asrCredentials]);

  // Auto-save credentials shortly after typing stops.
  useEffect(() => {
    if (!dirtyRef.current) return;
    const timer = setTimeout(() => {
      dirtyRef.current = false;
      void asrCredentialsStorage.set(trim(asrDraft));
    }, 500);
    return () => clearTimeout(timer);
  }, [asrDraft]);

  useEffect(() => {
    setAsrResult(null);
  }, [provider]);

  const update = (patch: Partial<VideoSubtitlesSettingsType>) =>
    translationSettingsStorage.set(prev => ({
      ...prev,
      videoSubtitles: { ...prev.videoSubtitles, ...patch },
    }));

  const editAsr = (field: keyof AsrCredentialsType, value: string) => {
    dirtyRef.current = true;
    setAsrDraft(prev => ({ ...prev, [field]: value }));
    setAsrResult(null);
  };

  const validateAsrKey = async () => {
    setAsrValidating(true);
    setAsrResult(null);
    try {
      const result = (await chrome.runtime.sendMessage({
        type: 'OL_ASR_VALIDATE',
        provider,
        credentials: trim(asrDraft),
      })) as { ok: boolean; message?: string };
      setAsrResult(result);
    } catch (err) {
      setAsrResult({ ok: false, message: (err as Error).message });
    } finally {
      setAsrValidating(false);
    }
  };

  const asrComplete = hasAsrCredentials(provider, asrDraft);
  const canTest = asrComplete && !asrValidating;

  return (
    <>
      <div style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
          <div style={{ fontSize: 17, fontWeight: 600, letterSpacing: '-0.01em' }}>Bilingual subtitles</div>
          <Toggle value={v.enabled} onChange={val => update({ enabled: val })} />
        </div>
        {v.enabled && (
          <div style={{ marginTop: 16 }}>
            <PreviewPlayer style={v.subtitleStyle} fontScale={v.subtitleFontScale} />
          </div>
        )}
      </div>

      {v.enabled && (
        <Card title="YouTube">
          <Row
            title="Auto-enable on YouTube"
            control={<Toggle value={v.youtubeAutoEnable} onChange={val => update({ youtubeAutoEnable: val })} />}
          />
          <Row
            title="Translate captions with OpenLingo"
            control={<Toggle value={v.youtubeTranslate} onChange={val => update({ youtubeTranslate: val })} />}
          />
          <Row
            title="Sentence re-segmentation"
            control={
              <Toggle value={v.youtubeBasicSegmentation} onChange={val => update({ youtubeBasicSegmentation: val })} />
            }
          />
          {ASR_AVAILABLE && (
            <Row
              title="Transcribe videos without captions"
              control={
                <Toggle
                  value={v.youtubeAsrFallbackEnabled}
                  onChange={val => update({ youtubeAsrFallbackEnabled: val })}
                />
              }
            />
          )}
        </Card>
      )}

      {ASR_AVAILABLE && (
        <Card title="Live transcript">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, paddingBottom: 14 }}>
            {SITES.map(site => (
              <span
                key={site}
                style={{
                  fontSize: 12.5,
                  padding: '4px 10px',
                  borderRadius: 99,
                  background: '#F3F4F6',
                  color: INK_SOFT,
                }}>
                {site}
              </span>
            ))}
          </div>
          <Row
            title="Include my microphone as “Me”"
            control={<Toggle value={v.asrMicEnabled} onChange={val => update({ asrMicEnabled: val })} />}
          />
        </Card>
      )}

      {ASR_AVAILABLE && (
        <Card title="Speech recognition">
          <div
            role="radiogroup"
            aria-label="Speech recognition service"
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
            {ASR_PROVIDER_IDS.map(id => {
              const active = id === provider;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => update({ asrProvider: id })}
                  style={{
                    height: 48,
                    padding: '0 14px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    fontSize: 14,
                    fontWeight: 600,
                    color: INK,
                    background: active ? ACCENT_SOFT : '#FFFFFF',
                    border: `1px solid ${active ? ACCENT : CARD_BORDER}`,
                    boxShadow: active ? `0 0 0 1px ${ACCENT}` : 'none',
                    borderRadius: 10,
                  }}>
                  <img src={`/options/logos/${id}.svg`} width={20} height={20} alt="" />
                  {ASR_PROVIDER_NAMES[id]}
                </button>
              );
            })}
          </div>

          <div
            style={{
              marginTop: 16,
              paddingTop: 16,
              borderTop: `1px solid ${DIVIDER}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}>
            {ASR_FIELDS[provider].map((field, index) => (
              <AsrField
                key={field.key}
                field={field}
                value={asrDraft[field.key]}
                onChange={val => editAsr(field.key, val)}
                help={index === 0 ? ASR_HELP[provider] : undefined}
              />
            ))}

            {provider === 'doubao' && (
              <>
                <button
                  type="button"
                  aria-expanded={showLegacy}
                  onClick={() => setShowLegacy(open => !open)}
                  style={{
                    alignSelf: 'flex-start',
                    border: 0,
                    padding: 0,
                    background: 'transparent',
                    color: ACCENT,
                    fontFamily: 'inherit',
                    fontSize: 13,
                    cursor: 'pointer',
                  }}>
                  {showLegacy ? 'Hide old-console credentials' : 'Use App ID + Access Token (old console)'}
                </button>
                {showLegacy && (
                  <div
                    style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
                    {DOUBAO_LEGACY_FIELDS.map(field => (
                      <AsrField
                        key={field.key}
                        field={field}
                        value={asrDraft[field.key]}
                        onChange={val => editAsr(field.key, val)}
                      />
                    ))}
                  </div>
                )}
              </>
            )}

            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 200px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 500, color: INK }}>Language</span>
                <Select
                  ariaLabel="Recognition language"
                  value={v.youtubeAsrLanguage}
                  onChange={lang => update({ youtubeAsrLanguage: lang })}
                  options={ASR_LANGUAGES}
                />
              </div>
              <button
                type="button"
                disabled={!canTest}
                onClick={() => void validateAsrKey()}
                style={{
                  height: 40,
                  padding: '0 16px',
                  border: `1px solid ${INPUT_BORDER}`,
                  borderRadius: 8,
                  background: '#fff',
                  color: INK,
                  cursor: canTest ? 'pointer' : 'default',
                  opacity: canTest ? 1 : 0.5,
                  fontFamily: 'inherit',
                  fontSize: 13.5,
                  fontWeight: 500,
                }}>
                {asrValidating ? 'Testing…' : 'Test connection'}
              </button>
            </div>

            {asrResult && (
              <div
                role={asrResult.ok ? 'status' : 'alert'}
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: asrResult.ok ? '#ECFDF5' : '#FEF2F2',
                  color: asrResult.ok ? '#065F46' : '#991B1B',
                  fontSize: 13,
                }}>
                {asrResult.ok
                  ? asrResult.message || `Connected. ${ASR_PROVIDER_NAMES[provider]} is ready.`
                  : asrResult.message || 'Test failed.'}
              </div>
            )}
          </div>
        </Card>
      )}

      {v.enabled && (
        <Card title="Subtitle appearance">
          <Row
            title="Filter out non-speech sounds"
            control={<Toggle value={v.filterAmbient} onChange={val => update({ filterAmbient: val })} />}
          />
          <Row
            title="Style"
            control={<StyleSegmented value={v.subtitleStyle} onChange={val => update({ subtitleStyle: val })} />}
          />
          <Row
            title="Size"
            control={
              <FontScaleSegmented value={v.subtitleFontScale} onChange={val => update({ subtitleFontScale: val })} />
            }
          />
        </Card>
      )}
    </>
  );
};

export default VideoSubtitlesTab;
