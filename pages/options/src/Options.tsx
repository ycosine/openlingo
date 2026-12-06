import '@src/Options.css';
import { useStorage, withErrorBoundary, withSuspense } from '@extension/shared';
import { providerCredentialsStorage, translationSettingsStorage } from '@extension/storage';
import { DEFAULT_SYSTEM_PROMPT_TEMPLATE, getProviderPreset, PROVIDER_PRESETS } from '@extension/translation';
import { ErrorDisplay, LoadingSpinner } from '@extension/ui';
import HelpPopover from '@src/HelpPopover';
import ProviderLogo from '@src/ProviderLogo';
import Select from '@src/Select';
import { ACCENT, ACCENT_SOFT, BORDER, DIVIDER, INK, INK_FAINT, INK_SOFT, INPUT_BORDER, PAGE_BG } from '@src/theme';
import VideoSubtitlesTab from '@src/VideoSubtitlesTab';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PageTranslationFontType } from '@extension/storage';
import type { ProviderCredential, ProviderId } from '@extension/translation';
import type { HelpContent } from '@src/HelpPopover';
import type { CSSProperties, ReactNode } from 'react';

type TabId = 'translation' | 'video';

const MONO = '"Geist Mono", ui-monospace, monospace';

const KEY_HELP: Partial<Record<ProviderId, HelpContent>> = {
  openai: {
    title: 'Get an OpenAI API key',
    steps: [
      'Sign in to the OpenAI Platform and add billing credit.',
      'Open API keys and click "Create new secret key".',
      'Copy the key (it starts with sk-) and paste it here.',
    ],
    link: { href: 'https://platform.openai.com/api-keys', label: 'Open OpenAI API keys' },
  },
  deepseek: {
    title: 'Get a DeepSeek API key',
    steps: [
      'Sign in to the DeepSeek Platform and top up your balance.',
      'Open API keys and click "Create new API key".',
      'Copy the key (it starts with sk-) and paste it here.',
    ],
    link: { href: 'https://platform.deepseek.com/api_keys', label: 'Open DeepSeek API keys' },
  },
  deepl: {
    title: 'Get a DeepL API key',
    steps: [
      'Sign up for a DeepL API plan (API Free works).',
      'Open your account → API Keys.',
      'Copy the key and paste it here. Keys ending in :fx are Free plan keys.',
    ],
    link: { href: 'https://www.deepl.com/your-account/keys', label: 'Open DeepL API keys' },
  },
};

const LANGS: Record<string, { native: string; english: string }> = {
  ZH: { native: '中文', english: 'Chinese' },
  'EN-US': { native: 'English', english: 'English (US)' },
  'EN-GB': { native: 'English', english: 'English (UK)' },
  JA: { native: '日本語', english: 'Japanese' },
  KO: { native: '한국어', english: 'Korean' },
  FR: { native: 'Français', english: 'French' },
  DE: { native: 'Deutsch', english: 'German' },
  ES: { native: 'Español', english: 'Spanish' },
  PT: { native: 'Português', english: 'Portuguese' },
  RU: { native: 'Русский', english: 'Russian' },
};

const PAGE_FONT_OPTIONS: Array<{ id: PageTranslationFontType; label: string; fontFamily: string }> = [
  {
    id: 'lxgw-wenkai-lite',
    label: 'LXGW WenKai Lite',
    fontFamily: '"OpenLingo LXGW WenKai Lite", "Kaiti SC", KaiTi, serif',
  },
  { id: 'page', label: 'Match webpage', fontFamily: 'inherit' },
  {
    id: 'sans',
    label: 'System sans',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans CJK SC", sans-serif',
  },
  {
    id: 'serif',
    label: 'System serif',
    fontFamily: 'Georgia, "Times New Roman", "Songti SC", SimSun, serif',
  },
];

const pageFontFamily = (font: PageTranslationFontType): string =>
  PAGE_FONT_OPTIONS.find(option => option.id === font)?.fontFamily ?? PAGE_FONT_OPTIONS[0].fontFamily;

// ─── Icons ──────────────────────────────────────────────────────────────────

const SpeechMark = ({ color = ACCENT, size = 22 }: { color?: string; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
    <rect x="2" y="3" width="13" height="10" rx="2.8" fill={color} fillOpacity="0.28" />
    <rect x="7.5" y="9" width="14.5" height="11" rx="2.8" fill={color} />
    <path d="M10.6 19 L9 22.7 L13.8 19.3 Z" fill={color} />
  </svg>
);

const Stroke = ({
  size,
  color,
  width = 2,
  children,
}: {
  size: number;
  color: string;
  width?: number;
  children: ReactNode;
}) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke={color}
    strokeWidth={width}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true">
    {children}
  </svg>
);

const CheckIcon = ({ size = 14, color = 'currentColor' }: { size?: number; color?: string }) => (
  <Stroke size={size} color={color} width={2.4}>
    <path d="M4 12 L10 18 L20 6" />
  </Stroke>
);

const AlertIcon = ({ size = 14, color = 'currentColor' }: { size?: number; color?: string }) => (
  <Stroke size={size} color={color} width={2.2}>
    <path d="M12 8 V13" />
    <circle cx="12" cy="16.5" r="0.6" fill={color} stroke="none" />
    <circle cx="12" cy="12" r="9.5" />
  </Stroke>
);

const ArrowIcon = ({ size = 18, color = 'currentColor' }: { size?: number; color?: string }) => (
  <Stroke size={size} color={color}>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </Stroke>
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

const GithubIcon = ({ size = 14, color = 'currentColor' }: { size?: number; color?: string }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill={color} aria-hidden="true">
    <path d="M12 .5C5.6.5.5 5.6.5 12c0 5.1 3.3 9.4 7.9 10.9.6.1.8-.2.8-.6V20c-3.2.7-3.9-1.4-3.9-1.4-.5-1.3-1.3-1.7-1.3-1.7-1.1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1.1 1.8 2.8 1.3 3.4 1 .1-.8.4-1.3.8-1.6-2.6-.3-5.3-1.3-5.3-5.8 0-1.3.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.1 0 0 1-.3 3.3 1.2.9-.3 1.9-.4 3-.4s2.1.1 3 .4c2.3-1.5 3.3-1.2 3.3-1.2.6 1.6.2 2.8.1 3.1.8.8 1.2 1.8 1.2 3.1 0 4.5-2.7 5.5-5.3 5.8.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6 4.6-1.5 7.9-5.8 7.9-10.9C23.5 5.6 18.4.5 12 .5z" />
  </svg>
);

const EyeIcon = ({ open, size = 16 }: { open: boolean; size?: number }) => (
  <Stroke size={size} color="currentColor" width={1.7}>
    {open ? (
      <>
        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z" />
        <circle cx="12" cy="12" r="3" />
      </>
    ) : (
      <>
        <path d="M3 3 L21 21" />
        <path d="M9.9 5.2 A11 11 0 0 1 23 12 c-.6 1.4-1.6 2.7-2.8 3.7 M6.2 6.6 A11 11 0 0 0 1 12 s4 8 11 8 c1.7 0 3.4-.4 4.8-1.1" />
      </>
    )}
  </Stroke>
);

const TranslateIcon = ({ size = 16 }: { size?: number }) => (
  <Stroke size={size} color="currentColor" width={1.8}>
    <path d="M4 5h9M8.5 3v2M6 5c0 4 2.5 7 6 8.5M11 5c-.5 3.5-3 6.5-7 8.5" />
    <path d="M13 21l4-9 4 9M14.5 18h5" />
  </Stroke>
);

const VideoIcon = ({ size = 16 }: { size?: number }) => (
  <Stroke size={size} color="currentColor" width={1.8}>
    <rect x="3" y="5" width="18" height="14" rx="2.5" />
    <path d="M7 14h4M13 14h4M7 11h10" />
  </Stroke>
);

// ─── Form primitives ────────────────────────────────────────────────────────

const inputBase: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  height: 40,
  padding: '0 12px',
  background: '#FFFFFF',
  border: `1px solid ${INPUT_BORDER}`,
  borderRadius: 8,
  fontFamily: 'inherit',
  fontSize: 14,
  color: INK,
};

const Card = ({ title, children }: { title: string; children: ReactNode }) => (
  <section
    style={{
      background: '#FFFFFF',
      border: `1px solid ${BORDER}`,
      borderRadius: 12,
      padding: 24,
    }}>
    <h2 style={{ margin: 0, fontSize: 17, fontWeight: 600, letterSpacing: '-0.01em' }}>{title}</h2>
    <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 16 }}>{children}</div>
  </section>
);

const Field = ({
  label,
  help,
  right,
  children,
}: {
  label: string;
  help?: HelpContent;
  right?: ReactNode;
  children: ReactNode;
}) => (
  <label style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
    <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 13, fontWeight: 500, color: INK }}>{label}</span>
        {help && <HelpPopover content={help} />}
      </span>
      {right}
    </span>
    {children}
  </label>
);

const TextInput = ({
  value,
  onChange,
  placeholder,
  monoFont,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  monoFont?: boolean;
}) => (
  <input
    type="text"
    className="ol-input"
    value={value}
    onChange={e => onChange(e.target.value)}
    placeholder={placeholder}
    spellCheck={false}
    autoCorrect="off"
    autoCapitalize="off"
    style={{ ...inputBase, ...(monoFont ? { fontFamily: MONO, fontSize: 13 } : null) }}
  />
);

const SecretInput = ({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) => {
  const [reveal, setReveal] = useState(false);
  return (
    <span style={{ position: 'relative', flex: '1 1 260px', minWidth: 0, display: 'block' }}>
      <input
        type={reveal ? 'text' : 'password'}
        className="ol-input"
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        autoComplete="off"
        style={{ ...inputBase, fontFamily: MONO, fontSize: 13, paddingRight: 40 }}
      />
      <button
        type="button"
        onClick={e => {
          e.preventDefault();
          setReveal(r => !r);
        }}
        aria-label={reveal ? 'Hide key' : 'Show key'}
        style={{
          position: 'absolute',
          right: 2,
          top: 2,
          width: 36,
          height: 36,
          border: 0,
          background: 'transparent',
          color: INK_FAINT,
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}>
        <EyeIcon open={reveal} />
      </button>
    </span>
  );
};

const secondaryBtn = (disabled: boolean): CSSProperties => ({
  height: 40,
  padding: '0 16px',
  borderRadius: 8,
  border: `1px solid ${INPUT_BORDER}`,
  background: '#FFFFFF',
  color: INK,
  fontFamily: 'inherit',
  fontSize: 13.5,
  fontWeight: 500,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  cursor: disabled ? 'default' : 'pointer',
  opacity: disabled ? 0.5 : 1,
  flexShrink: 0,
});

const Notice = ({ tone, children }: { tone: 'ok' | 'error' | 'info'; children: ReactNode }) => {
  const palette = {
    ok: { bg: '#ECFDF5', fg: '#065F46', icon: <CheckIcon size={15} color="#059669" /> },
    error: { bg: '#FEF2F2', fg: '#991B1B', icon: <AlertIcon size={15} color="#DC2626" /> },
    info: { bg: '#F3F4F6', fg: INK_SOFT, icon: <AlertIcon size={15} color={INK_FAINT} /> },
  }[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      style={{
        display: 'flex',
        gap: 8,
        alignItems: 'flex-start',
        padding: '10px 12px',
        borderRadius: 8,
        background: palette.bg,
        color: palette.fg,
        fontSize: 13,
        lineHeight: 1.45,
        animation: 'ol-fadeup 0.2s ease both',
      }}>
      <span style={{ flexShrink: 0, marginTop: 1, display: 'inline-flex' }}>{palette.icon}</span>
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
  );
};

const choiceStyle = (active: boolean): CSSProperties => ({
  textAlign: 'left',
  cursor: 'pointer',
  fontFamily: 'inherit',
  color: INK,
  background: active ? ACCENT_SOFT : '#FFFFFF',
  border: `1px solid ${active ? ACCENT : BORDER}`,
  boxShadow: active ? `0 0 0 1px ${ACCENT}` : 'none',
  borderRadius: 10,
  transition: 'border-color 0.12s, background 0.12s',
});

// ─── Sections ───────────────────────────────────────────────────────────────

type SaveState = 'idle' | 'saving' | 'saved';

/** The credential as it is persisted: trimmed, empty fields dropped. */
const toStored = (providerId: ProviderId, draft: ProviderCredential): ProviderCredential => {
  const prompt = draft.systemPrompt?.trim();
  return {
    apiKey: draft.apiKey?.trim() || undefined,
    baseUrl: draft.baseUrl?.trim() || undefined,
    model: draft.model?.trim() || undefined,
    systemPrompt: prompt && prompt !== DEFAULT_SYSTEM_PROMPT_TEMPLATE.trim() ? draft.systemPrompt : undefined,
    name: providerId === 'openai-compatible' ? draft.name?.trim() || undefined : undefined,
  };
};

/** Chat-model providers start with the built-in prompt filled in, so it can
 *  be edited in place. It is stored only once it differs from the default. */
const withDefaultPrompt = (providerId: ProviderId, cred: ProviderCredential): ProviderCredential =>
  providerId !== 'deepl' && !cred.systemPrompt?.trim()
    ? { ...cred, systemPrompt: DEFAULT_SYSTEM_PROMPT_TEMPLATE }
    : { ...cred };

const CRED_KEYS = ['apiKey', 'baseUrl', 'model', 'systemPrompt', 'name'] as const;

const sameCredential = (a: ProviderCredential, b: ProviderCredential): boolean =>
  CRED_KEYS.every(k => (a[k] || undefined) === (b[k] || undefined));

const EngineCard = ({ onSaveState }: { onSaveState: (s: SaveState) => void }) => {
  const settings = useStorage(translationSettingsStorage);
  const credsMap = useStorage(providerCredentialsStorage);
  const providerId = settings.provider;
  const preset = useMemo(() => getProviderPreset(providerId), [providerId]);
  const storedCred: ProviderCredential = useMemo(() => credsMap?.[providerId] ?? {}, [credsMap, providerId]);

  const [draft, setDraft] = useState<ProviderCredential>({});
  const [validating, setValidating] = useState(false);
  const [validateResult, setValidateResult] = useState<{ ok: boolean; message?: string } | null>(null);
  const dirtyRef = useRef(false);
  const loadedFor = useRef<ProviderId | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // Load stored credentials on provider switch, and when storage changes
  // elsewhere. Skip the echo of our own auto-save (it matches the draft once
  // trimmed) and never load over edits that have not been saved yet.
  useEffect(() => {
    if (loadedFor.current === providerId) {
      if (dirtyRef.current) return;
      if (sameCredential(toStored(providerId, draftRef.current), storedCred)) return;
    }
    loadedFor.current = providerId;
    dirtyRef.current = false;
    setDraft(withDefaultPrompt(providerId, storedCred));
    setValidateResult(null);
  }, [providerId, storedCred]);

  // Auto-save shortly after the user stops typing.
  useEffect(() => {
    if (!dirtyRef.current) return;
    onSaveState('saving');
    const timer = setTimeout(async () => {
      dirtyRef.current = false;
      await providerCredentialsStorage.setFor(providerId, toStored(providerId, draft));
      onSaveState('saved');
    }, 500);
    return () => clearTimeout(timer);
  }, [draft, providerId, onSaveState]);

  const update = (patch: Partial<ProviderCredential>) => {
    dirtyRef.current = true;
    setDraft(prev => ({ ...prev, ...patch }));
    setValidateResult(null);
  };

  const onProviderChange = (id: ProviderId) => {
    if (id === providerId) return;
    void translationSettingsStorage.set(prev => ({ ...prev, provider: id }));
  };

  const isCustom = providerId === 'openai-compatible';
  const isDeepl = providerId === 'deepl';
  const isOpenAI = providerId === 'openai';
  const trimmedKey = draft.apiKey?.trim() ?? '';
  const detectedTier = isDeepl && trimmedKey ? (trimmedKey.endsWith(':fx') ? 'Free' : 'Pro') : null;

  const endpointLabel = (() => {
    if (isDeepl) return trimmedKey.endsWith(':fx') ? 'api-free.deepl.com' : 'api.deepl.com';
    if (!isCustom && !(isOpenAI && draft.baseUrl?.trim())) return preset.endpoint;
    try {
      return new URL(draft.baseUrl?.trim() ?? '').host;
    } catch {
      return draft.baseUrl?.trim() || 'custom endpoint';
    }
  })();

  const canTest = isCustom ? !!(draft.baseUrl?.trim() && draft.model?.trim()) : !!trimmedKey;

  const test = async () => {
    setValidating(true);
    setValidateResult(null);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'TR_VALIDATE_KEY',
        providerId,
        credential: {
          apiKey: trimmedKey,
          baseUrl: draft.baseUrl?.trim(),
          model: draft.model?.trim(),
          systemPrompt: draft.systemPrompt,
        },
      })) as { ok: boolean; message?: string };
      setValidateResult(res);
    } catch (err) {
      setValidateResult({ ok: false, message: (err as Error).message });
    } finally {
      setValidating(false);
    }
  };

  const keyPlaceholder = isDeepl
    ? '00000000-0000-0000-0000-000000000000:fx'
    : isCustom
      ? 'Optional — leave empty for local servers'
      : 'sk-…';

  const promptField = (
    <Field
      label="System prompt"
      right={
        draft.systemPrompt?.trim() !== DEFAULT_SYSTEM_PROMPT_TEMPLATE.trim() ? (
          <button
            type="button"
            onClick={e => {
              e.preventDefault();
              update({ systemPrompt: DEFAULT_SYSTEM_PROMPT_TEMPLATE });
            }}
            style={{
              border: 0,
              background: 'transparent',
              padding: 0,
              color: ACCENT,
              fontSize: 12,
              fontFamily: 'inherit',
              cursor: 'pointer',
            }}>
            Reset to default
          </button>
        ) : null
      }>
      <textarea
        className="ol-input"
        value={draft.systemPrompt ?? ''}
        onChange={e => update({ systemPrompt: e.target.value })}
        placeholder={DEFAULT_SYSTEM_PROMPT_TEMPLATE}
        spellCheck={false}
        rows={isCustom ? 8 : 6}
        style={{
          ...inputBase,
          height: 'auto',
          padding: '10px 12px',
          fontFamily: MONO,
          fontSize: 12.5,
          lineHeight: 1.55,
          resize: 'vertical',
        }}
      />
    </Field>
  );

  return (
    <Card title="Translation engine">
      <div
        role="radiogroup"
        aria-label="Translation service"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
        {PROVIDER_PRESETS.map(p => {
          const active = p.id === providerId;
          const name = (p.id === 'openai-compatible' && credsMap?.[p.id]?.name?.trim()) || p.name;
          return (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onProviderChange(p.id)}
              style={{
                ...choiceStyle(active),
                padding: '0 14px',
                height: 48,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}>
              <ProviderLogo id={p.id} />
              <span
                style={{
                  fontSize: 14,
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}>
                {name}
              </span>
            </button>
          );
        })}
      </div>

      <div
        style={{
          borderTop: `1px solid ${DIVIDER}`,
          paddingTop: 18,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}>
        {isOpenAI && (
          <Field label="Base URL">
            <TextInput
              value={draft.baseUrl ?? ''}
              onChange={v => update({ baseUrl: v })}
              placeholder={preset.defaults?.baseUrl}
              monoFont
            />
          </Field>
        )}

        {isCustom && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
              <Field label="Name">
                <TextInput value={draft.name ?? ''} onChange={v => update({ name: v })} placeholder="Custom" />
              </Field>
              <Field label="Model">
                <TextInput
                  value={draft.model ?? ''}
                  onChange={v => update({ model: v })}
                  placeholder="model id"
                  monoFont
                />
              </Field>
            </div>
            <Field label="Base URL">
              <TextInput
                value={draft.baseUrl ?? ''}
                onChange={v => update({ baseUrl: v })}
                placeholder="https://…/v1"
                monoFont
              />
            </Field>
          </>
        )}

        <Field
          label="API key"
          help={KEY_HELP[providerId]}
          right={
            detectedTier && (
              <span style={{ fontSize: 12, color: INK_FAINT }}>
                Detected: <span style={{ color: INK, fontWeight: 500 }}>DeepL {detectedTier}</span>
              </span>
            )
          }>
          <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <SecretInput
              value={draft.apiKey ?? ''}
              onChange={v => update({ apiKey: v })}
              placeholder={keyPlaceholder}
            />
            <button
              type="button"
              onClick={e => {
                e.preventDefault();
                void test();
              }}
              disabled={!canTest || validating}
              style={secondaryBtn(!canTest || validating)}>
              {validating && <Spinner size={13} color={ACCENT} />}
              {validating ? 'Testing' : 'Test connection'}
            </button>
          </span>
        </Field>

        {validateResult &&
          (validateResult.ok ? (
            <Notice tone="ok">
              <strong style={{ fontWeight: 600 }}>Connected.</strong> {endpointLabel}
            </Notice>
          ) : (
            <Notice tone="error">
              <strong style={{ fontWeight: 600 }}>Test failed.</strong>{' '}
              {validateResult.message ?? `${preset.name} rejected the credentials.`}
            </Notice>
          ))}

        {isCustom && promptField}

        {!isCustom && !isDeepl && (
          <details className="ol-details" style={{ border: `1px solid ${BORDER}`, borderRadius: 8 }}>
            <summary
              style={{ padding: '10px 12px', cursor: 'pointer', fontSize: 13, fontWeight: 500, color: INK_SOFT }}>
              Advanced: model and prompt
            </summary>
            <div style={{ padding: '4px 12px 14px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              <Field label="Model">
                <TextInput
                  value={draft.model ?? ''}
                  onChange={v => update({ model: v })}
                  placeholder={preset.defaults?.model}
                  monoFont
                />
              </Field>
              {promptField}
            </div>
          </details>
        )}
      </div>
    </Card>
  );
};

const LanguageCard = () => {
  const settings = useStorage(translationSettingsStorage);
  const set = (patch: { sourceLang?: string; targetLang?: string }) =>
    translationSettingsStorage.set(prev => ({ ...prev, ...patch }));
  const options = Object.entries(LANGS).map(([k, l]) => ({ value: k, label: l.native, hint: l.english }));
  return (
    <Card title="Languages">
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 200px' }}>
          <Field label="From">
            <Select
              ariaLabel="Translate from"
              value={settings.sourceLang}
              onChange={v => set({ sourceLang: v })}
              options={[{ value: 'auto', label: 'Auto-detect' }, ...options]}
            />
          </Field>
        </div>
        <span style={{ height: 40, display: 'flex', alignItems: 'center', color: INK_FAINT }}>
          <ArrowIcon />
        </span>
        <div style={{ flex: '1 1 200px' }}>
          <Field label="To">
            <Select
              ariaLabel="Translate to"
              value={settings.targetLang}
              onChange={v => set({ targetLang: v })}
              options={options}
            />
          </Field>
        </div>
      </div>
    </Card>
  );
};

const AppearanceCard = () => {
  const settings = useStorage(translationSettingsStorage);
  const font = settings.pageTranslationFont;
  const onChange = (f: PageTranslationFontType) =>
    translationSettingsStorage.set(prev => ({ ...prev, pageTranslationFont: f }));
  return (
    <Card title="Translated text">
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <div
          role="radiogroup"
          aria-label="Translation font"
          style={{ flex: '1 1 220px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {PAGE_FONT_OPTIONS.map(o => {
            const active = o.id === font;
            return (
              <button
                key={o.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onChange(o.id)}
                style={{
                  ...choiceStyle(active),
                  borderRadius: 8,
                  padding: '10px 12px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}>
                <span style={{ fontSize: 13.5, fontWeight: 500 }}>{o.label}</span>
              </button>
            );
          })}
        </div>
        <div
          style={{
            flex: '2 1 300px',
            border: `1px solid ${BORDER}`,
            borderRadius: 10,
            padding: '16px 20px',
            background: '#FAFAFB',
          }}>
          <div style={{ fontSize: 11.5, color: INK_FAINT, marginBottom: 10 }}>Preview</div>
          <div
            style={{ fontFamily: 'Georgia, "Times New Roman", serif', fontSize: 16, fontWeight: 600, lineHeight: 1.4 }}>
            Small changes become visible when you keep going.
          </div>
          <div
            style={{ marginTop: 6, fontFamily: pageFontFamily(font), fontSize: 15, lineHeight: 1.65, color: ACCENT }}>
            只要持续前行，微小的改变终会清晰可见。
          </div>
          <div style={{ marginTop: 12, fontFamily: 'Georgia, serif', fontSize: 13, lineHeight: 1.6, color: INK_SOFT }}>
            A translation appears below each paragraph without replacing the original.
          </div>
          <div style={{ marginTop: 3, fontFamily: pageFontFamily(font), fontSize: 13, lineHeight: 1.7, color: ACCENT }}>
            译文会显示在每段原文下方，同时保留网页原有内容。
          </div>
        </div>
      </div>
    </Card>
  );
};

// ─── Main ───────────────────────────────────────────────────────────────────

const NAV: Array<{ id: TabId; label: string; icon: ReactNode }> = [
  { id: 'translation', label: 'Page translation', icon: <TranslateIcon /> },
  { id: 'video', label: 'Video translation', icon: <VideoIcon /> },
];

const Options = () => {
  const [tab, setTab] = useState<TabId>('translation');
  const [saveState, setSaveState] = useState<SaveState>('idle');

  useEffect(() => {
    if (saveState !== 'saved') return;
    const t = setTimeout(() => setSaveState('idle'), 1800);
    return () => clearTimeout(t);
  }, [saveState]);

  const statusLabel =
    saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'Saved' : 'Changes save automatically';

  return (
    <div
      style={{
        minHeight: '100vh',
        background: PAGE_BG,
        fontFamily: '"Geist", -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif',
        color: INK,
        fontSize: 14,
      }}>
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 5,
          background: '#FFFFFF',
          borderBottom: `1px solid ${BORDER}`,
          padding: '12px 28px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
        }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <SpeechMark size={22} />
          <span style={{ fontSize: 15, fontWeight: 600 }}>OpenLingo</span>
          <span style={{ fontSize: 13, color: INK_FAINT }}>Settings</span>
        </div>
        <span
          aria-live="polite"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 10px',
            borderRadius: 999,
            fontSize: 12,
            background: saveState === 'idle' ? '#F3F4F6' : '#ECFDF5',
            color: saveState === 'idle' ? INK_FAINT : '#047857',
          }}>
          {saveState === 'saving' ? (
            <Spinner size={11} color="#047857" />
          ) : (
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: 99,
                background: saveState === 'idle' ? '#9CA3AF' : '#10B981',
              }}
            />
          )}
          {statusLabel}
        </span>
      </header>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 32,
          maxWidth: 1040,
          margin: '0 auto',
          padding: '32px 28px 80px',
          boxSizing: 'border-box',
        }}>
        <nav
          aria-label="Settings sections"
          style={{ flex: '1 1 180px', maxWidth: 220, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {NAV.map(item => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setTab(item.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '9px 12px',
                  borderRadius: 8,
                  border: `1px solid ${active ? BORDER : 'transparent'}`,
                  background: active ? '#FFFFFF' : 'transparent',
                  color: active ? INK : INK_SOFT,
                  fontFamily: 'inherit',
                  fontSize: 14,
                  fontWeight: active ? 500 : 400,
                  textAlign: 'left',
                  cursor: 'pointer',
                }}>
                <span style={{ display: 'inline-flex', color: active ? ACCENT : INK_FAINT }}>{item.icon}</span>
                {item.label}
              </button>
            );
          })}
          <a
            href="https://github.com/ycosine/openlingo"
            target="_blank"
            rel="noreferrer noopener"
            style={{
              marginTop: 16,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '9px 12px',
              color: INK_FAINT,
              fontSize: 13,
              textDecoration: 'none',
            }}>
            <GithubIcon />
            GitHub
          </a>
        </nav>

        <main style={{ flex: '999 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 20 }}>
          {tab === 'translation' && (
            <>
              <EngineCard onSaveState={setSaveState} />
              <LanguageCard />
              <AppearanceCard />
            </>
          )}
          {tab === 'video' && <VideoSubtitlesTab />}
        </main>
      </div>
    </div>
  );
};

export default withErrorBoundary(withSuspense(Options, <LoadingSpinner />), ErrorDisplay);
