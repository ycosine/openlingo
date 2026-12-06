import { createAnthropicProvider } from './providers/anthropic.js';
import { createDeepLProvider } from './providers/deepl.js';
import { createGoogleFreeProvider } from './providers/google-free.js';
import {
  createDeepSeekProvider,
  createOpenAICompatibleProvider,
  createOpenAIProvider,
} from './providers/openai-compatible.js';
import type { CredentialField, ProviderCredential, ProviderId, TranslationProvider } from './types.js';

export const getProvider = (id: ProviderId, cred: ProviderCredential): TranslationProvider => {
  switch (id) {
    case 'google-free':
      return createGoogleFreeProvider();
    case 'deepl':
      return createDeepLProvider(cred.apiKey ?? '');
    case 'anthropic':
      return createAnthropicProvider(cred);
    case 'deepseek':
      return createDeepSeekProvider(cred);
    case 'openai':
      return createOpenAIProvider(cred);
    case 'openai-compatible':
      return createOpenAICompatibleProvider(cred);
    default: {
      const _exhaustive: never = id;
      throw new Error(`Unknown provider: ${String(_exhaustive)}`);
    }
  }
};

export interface ProviderPreset {
  id: ProviderId;
  name: string;
  /** Short tier/variant label shown next to the name. May be overridden at runtime (e.g. DeepL Free vs Pro). */
  tier: string;
  /** Endpoint label for the success banner. */
  endpoint: string;
  defaults?: Partial<ProviderCredential>;
  credentialFields: CredentialField[];
}

/** Providers offered in the UI, in display order. `google-free` and
 *  `anthropic` still resolve in getProvider() so old settings keep working
 *  until they are normalized, but they are no longer selectable. */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    tier: 'GPT',
    endpoint: 'api.openai.com',
    defaults: {
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-6-luna',
    },
    credentialFields: ['baseUrl', 'model', 'apiKey', 'systemPrompt'],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    tier: 'Chat',
    endpoint: 'api.deepseek.com',
    defaults: {
      model: 'deepseek-flash',
    },
    credentialFields: ['model', 'apiKey', 'systemPrompt'],
  },
  {
    id: 'deepl',
    name: 'DeepL',
    tier: 'Free / Pro',
    endpoint: 'api.deepl.com',
    credentialFields: ['apiKey'],
  },
  {
    id: 'openai-compatible',
    name: 'Custom',
    tier: 'Any OpenAI API',
    endpoint: 'custom endpoint',
    credentialFields: ['baseUrl', 'model', 'apiKey', 'systemPrompt'],
  },
];

export const getProviderPreset = (id: ProviderId): ProviderPreset =>
  PROVIDER_PRESETS.find(p => p.id === id) ?? PROVIDER_PRESETS[0];
